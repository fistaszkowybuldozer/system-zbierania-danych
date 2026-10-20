import { Router, type IRouter } from "express";
import { createHash } from "node:crypto";
import { db } from "@workspace/db";
import {
  recordsTable,
  tagsTable,
  recordTagsTable,
  recordHistoryTable,
  recordCreationIdempotencyTable,
  recordSourceAttachmentsTable,
  usersTable,
  type RecordChangeSet,
} from "@workspace/db/schema";
import { eq, and, inArray, notInArray, gt, sql, desc, gte, lte, isNull, asc, type SQL } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/auth";
import { recordActivityWriteLock } from "../lib/record-activity-lock";
import { z } from "zod";
import {
  deletePrivateSourceImage,
  streamPrivateSourceImage,
} from "../lib/sourceAttachmentStorage";
import { logger } from "../lib/logger";
import { dispatchRecordActivityPush } from "../lib/record-push-notifications";

const router: IRouter = Router();

type TagRef = { id: number; name: string; color: string };
const tagIdSchema = z.number().int().positive().max(2_147_483_647);
const recordFiltersSchema = z.object({
  tagId: tagIdSchema.optional(),
  source: z.enum(["web_form", "mobile", "api"]).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
}).strict();
const recordSelectionSchema = z.union([
  z.object({
    recordIds: z.array(tagIdSchema).min(1).max(200).refine(
      (ids) => new Set(ids).size === ids.length,
      "Record IDs must be unique",
    ),
  }).strict(),
  z.object({
    filters: recordFiltersSchema,
    excludedRecordIds: z.array(tagIdSchema).max(200).default([]).refine(
      (ids) => new Set(ids).size === ids.length,
      "Excluded record IDs must be unique",
    ),
  }).strict(),
]);
const recordBulkTagChangeSchema = z.object({
  selection: recordSelectionSchema,
  tagIds: z.array(tagIdSchema).min(1).max(50).refine(
    (ids) => new Set(ids).size === ids.length,
    "Tag IDs must be unique",
  ),
  action: z.enum(["add", "remove"]),
}).strict();

function buildRecordFilterConditions(filters: z.infer<typeof recordFiltersSchema>): SQL[] {
  const conditions: SQL[] = [];
  if (filters.source) conditions.push(eq(recordsTable.source, filters.source));
  if (filters.from) conditions.push(gte(recordsTable.createdAt, filters.from));
  if (filters.to) conditions.push(lte(recordsTable.createdAt, filters.to));
  if (filters.tagId !== undefined) {
    conditions.push(
      inArray(
        recordsTable.id,
        db
          .select({ recordId: recordTagsTable.recordId })
          .from(recordTagsTable)
          .where(eq(recordTagsTable.tagId, filters.tagId)),
      ),
    );
  }
  return conditions;
}

type CreateRecordInput = {
  title: string;
  content: string;
  source: "web_form" | "mobile" | "api";
  tagIds: number[];
  attachmentId?: string;
};

type UpdateRecordInput = {
  expectedVersion: number;
  title?: string;
  content?: string;
  tagIds?: number[];
};

type RecordMutationResult =
  | { status: "invalid-tags" }
  | { status: "not-found" }
  | {
      status: "conflict";
      record: typeof recordsTable.$inferSelect;
      tags: TagRef[];
    }
  | {
      status: "ok";
      record: typeof recordsTable.$inferSelect;
      tags: TagRef[];
      changed: boolean;
    };
type CreateRecordResult =
  | { status: "invalid-tags" }
  | { status: "invalid-attachment" }
  | { status: "idempotency-conflict" }
  | { status: "replay"; response: RecordResponsePayload }
  | (Extract<RecordMutationResult, { status: "ok" }> & {
      response: RecordResponsePayload;
    });

type RecordResponsePayload = Omit<
  typeof recordsTable.$inferSelect,
  "createdAt" | "updatedAt"
> & {
  createdAt: string;
  updatedAt: string;
  tags: TagRef[];
  hasSourceDocument: boolean;
};

class InvalidRecordTagsError extends Error {}
class InvalidRecordAttachmentError extends Error {}

function makeRecordResponse(
  record: typeof recordsTable.$inferSelect,
  tags: TagRef[],
  hasSourceDocument = false,
): RecordResponsePayload {
  return {
    ...record,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    tags,
    hasSourceDocument,
  };
}

function hashCreateRecordPayload(input: CreateRecordInput): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function uniqueTagIds(tagIds: number[]): number[] {
  return [...new Set(tagIds)];
}

const IMPORT_MAX_ROWS = 500;
const recordImportPreviewSchema = z.object({
  rows: z.array(z.object({
    rowNumber: z.number().int().positive(),
    title: z.string().max(500),
    content: z.string().max(10_000),
    tags: z.array(z.string().max(100)).max(50),
  })).min(1).max(IMPORT_MAX_ROWS),
});
const recordImportSchema = z.object({
  rows: z.array(z.object({
    rowNumber: z.number().int().positive(),
    title: z.string().min(1).max(500),
    content: z.string().max(10_000),
    tagIds: z.array(tagIdSchema).max(50),
  })).min(1).max(IMPORT_MAX_ROWS),
});
const RECORD_IMPORT_LOCK_KEY = 1_417_201_008;

function normalizeImportText(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function importDuplicateKey(title: string, content: string): string {
  return `${normalizeImportText(title)}\u0000${normalizeImportText(content)}`;
}

export async function createRecordWithHistory(
  input: CreateRecordInput,
  userId?: string,
  idempotencyKey?: string,
): Promise<CreateRecordResult> {
  if (input.attachmentId && !userId) {
    return { status: "invalid-attachment" };
  }
  if (idempotencyKey && !userId) {
    throw new Error(
      "An authenticated owner is required for idempotent creation",
    );
  }

  try {
    return await db.transaction(async (tx): Promise<CreateRecordResult> => {
      let receiptId: number | undefined;
      const payloadHash = idempotencyKey
        ? hashCreateRecordPayload(input)
        : undefined;

      if (idempotencyKey && userId) {
        const [claimedReceipt] = await tx
          .insert(recordCreationIdempotencyTable)
          .values({
            ownerId: userId,
            idempotencyKey,
            payloadHash: payloadHash!,
          })
          .onConflictDoNothing({
            target: [
              recordCreationIdempotencyTable.ownerId,
              recordCreationIdempotencyTable.idempotencyKey,
            ],
          })
          .returning({ id: recordCreationIdempotencyTable.id });

        if (!claimedReceipt) {
          const [existingReceipt] = await tx
            .select()
            .from(recordCreationIdempotencyTable)
            .where(
              and(
                eq(recordCreationIdempotencyTable.ownerId, userId),
                eq(
                  recordCreationIdempotencyTable.idempotencyKey,
                  idempotencyKey,
                ),
              ),
            )
            .limit(1);

          if (!existingReceipt) {
            throw new Error(
              "Idempotency receipt was not available after conflict",
            );
          }
          if (existingReceipt.payloadHash !== payloadHash) {
            return { status: "idempotency-conflict" };
          }
          if (!existingReceipt.response) {
            throw new Error(
              "A committed idempotency receipt is missing its response",
            );
          }
          return {
            status: "replay",
            response: existingReceipt.response as RecordResponsePayload,
          };
        }
        receiptId = claimedReceipt.id;
      }

      await tx.execute(recordActivityWriteLock);
      const tagIds = uniqueTagIds(input.tagIds);
      const tagRows =
        tagIds.length > 0
          ? await tx
              .select({
                id: tagsTable.id,
                name: tagsTable.name,
                color: tagsTable.color,
              })
              .from(tagsTable)
              .where(inArray(tagsTable.id, tagIds))
              .for("key share")
          : [];
      if (tagRows.length !== tagIds.length) {
        if (receiptId !== undefined) throw new InvalidRecordTagsError();
        return { status: "invalid-tags" };
      }

      let sourceAttachment:
        | typeof recordSourceAttachmentsTable.$inferSelect
        | undefined;
      if (input.attachmentId) {
        [sourceAttachment] = await tx
          .select()
          .from(recordSourceAttachmentsTable)
          .where(
            and(
              eq(recordSourceAttachmentsTable.id, input.attachmentId),
              eq(recordSourceAttachmentsTable.ownerId, userId!),
              isNull(recordSourceAttachmentsTable.recordId),
              gte(recordSourceAttachmentsTable.expiresAt, new Date()),
            ),
          )
          .for("update")
          .limit(1);
        if (!sourceAttachment) {
          if (receiptId !== undefined) throw new InvalidRecordAttachmentError();
          return { status: "invalid-attachment" };
        }
      }

      const [record] = await tx
        .insert(recordsTable)
        .values({
          title: input.title,
          content: input.content,
          source: input.source,
          createdBy: userId,
        })
        .returning();

      if (sourceAttachment) {
        await tx
          .update(recordSourceAttachmentsTable)
          .set({ recordId: record.id })
          .where(eq(recordSourceAttachmentsTable.id, sourceAttachment.id));
      }

      if (tagIds.length > 0) {
        await tx
          .insert(recordTagsTable)
          .values(tagIds.map((tagId) => ({ recordId: record.id, tagId })));
      }
      await tx.insert(recordHistoryTable).values({
        recordId: record.id,
        recordTitle: record.title,
        action: "created",
        tagIds,
        userId: userId ?? null,
        createdAt: sql`clock_timestamp()`,
      });

      const response = makeRecordResponse(record, tagRows, !!sourceAttachment);
      if (receiptId !== undefined) {
        await tx
          .update(recordCreationIdempotencyTable)
          .set({ response })
          .where(eq(recordCreationIdempotencyTable.id, receiptId));
      }

      return { status: "ok", record, tags: tagRows, response, changed: true };
    });
  } catch (error) {
    if (error instanceof InvalidRecordTagsError) {
      return { status: "invalid-tags" };
    }
    if (error instanceof InvalidRecordAttachmentError) {
      return { status: "invalid-attachment" };
    }
    throw error;
  }
}

export async function updateRecordWithHistory(
  id: number,
  input: UpdateRecordInput,
  userId?: string,
): Promise<RecordMutationResult> {
  return db.transaction(async (tx) => {
    await tx.execute(recordActivityWriteLock);
    const [existing] = await tx
      .select()
      .from(recordsTable)
      .where(eq(recordsTable.id, id))
      .for("update")
      .limit(1);
    if (!existing) return { status: "not-found" };
    if (existing.version !== input.expectedVersion) {
      const tags = await tx
        .select({
          id: tagsTable.id,
          name: tagsTable.name,
          color: tagsTable.color,
        })
        .from(recordTagsTable)
        .innerJoin(tagsTable, eq(recordTagsTable.tagId, tagsTable.id))
        .where(eq(recordTagsTable.recordId, id));
      return { status: "conflict", record: existing, tags };
    }

    const tagIds =
      input.tagIds === undefined ? undefined : uniqueTagIds(input.tagIds);
    const nextTags =
      tagIds && tagIds.length > 0
        ? await tx
            .select({
              id: tagsTable.id,
              name: tagsTable.name,
              color: tagsTable.color,
            })
            .from(tagsTable)
            .where(inArray(tagsTable.id, tagIds))
            .for("key share")
        : [];
    if (tagIds && nextTags.length !== tagIds.length) {
      return { status: "invalid-tags" };
    }

    const previousTags = await tx
      .select({
        id: tagsTable.id,
        name: tagsTable.name,
        color: tagsTable.color,
      })
      .from(recordTagsTable)
      .innerJoin(tagsTable, eq(recordTagsTable.tagId, tagsTable.id))
      .where(eq(recordTagsTable.recordId, id));

    const changes: RecordChangeSet = {};
    if (input.title !== undefined && input.title !== existing.title) {
      changes.title = { from: existing.title, to: input.title };
    }
    if (input.content !== undefined && input.content !== existing.content) {
      changes.content = { from: existing.content, to: input.content };
    }
    if (tagIds !== undefined) {
      const previousIds = new Set(previousTags.map((tag) => tag.id));
      const nextIds = new Set(nextTags.map((tag) => tag.id));
      const added = nextTags
        .filter((tag) => !previousIds.has(tag.id))
        .map((tag) => tag.name);
      const removed = previousTags
        .filter((tag) => !nextIds.has(tag.id))
        .map((tag) => tag.name);
      if (added.length > 0 || removed.length > 0) {
        changes.tags = { added, removed };
      }
    }

    const hasChanges = Object.keys(changes).length > 0;
    let record = existing;
    if (hasChanges) {
      const [updated] = await tx
        .update(recordsTable)
        .set({
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.content !== undefined ? { content: input.content } : {}),
          updatedAt: new Date(),
          version: sql`${recordsTable.version} + 1`,
        })
        .where(eq(recordsTable.id, id))
        .returning();
      record = updated;

      if (tagIds !== undefined && changes.tags) {
        await tx.delete(recordTagsTable).where(eq(recordTagsTable.recordId, id));
        if (tagIds.length > 0) {
          await tx
            .insert(recordTagsTable)
            .values(tagIds.map((tagId) => ({ recordId: id, tagId })));
        }
      }

      await tx.insert(recordHistoryTable).values({
        recordId: id,
        recordTitle: record.title,
        action: "updated",
        changes,
        tagIds: [
          ...new Set(
            (tagIds === undefined
              ? previousTags.map((tag) => tag.id)
              : [...previousTags, ...nextTags].map((tag) => tag.id)),
          ),
        ],
        userId: userId ?? null,
        createdAt: sql`clock_timestamp()`,
      });
    }

    return {
      status: "ok",
      record,
      changed: hasChanges,
      tags:
        tagIds === undefined
          ? await tx
              .select({
                id: tagsTable.id,
                name: tagsTable.name,
                color: tagsTable.color,
              })
              .from(recordTagsTable)
              .innerJoin(tagsTable, eq(recordTagsTable.tagId, tagsTable.id))
              .where(eq(recordTagsTable.recordId, id))
          : nextTags,
    };
  });
}

export async function deleteRecordWithHistory(
  id: number,
  userId?: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(recordActivityWriteLock);
    const [record] = await tx
      .select()
      .from(recordsTable)
      .where(eq(recordsTable.id, id))
      .for("update")
      .limit(1);
    if (!record) return false;

    const tagRows = await tx
      .select({ tagId: recordTagsTable.tagId })
      .from(recordTagsTable)
      .where(eq(recordTagsTable.recordId, id));
    await tx.delete(recordsTable).where(eq(recordsTable.id, id));
    await tx.insert(recordHistoryTable).values({
      recordId: id,
      recordTitle: record.title,
      action: "deleted",
      tagIds: tagRows.map((tag) => tag.tagId),
      userId: userId ?? null,
      createdAt: sql`clock_timestamp()`,
    });
    return true;
  });
}

// POST /records/import/preview — validate rows and find duplicates without saving
router.post(
  "/records/import/preview",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res): Promise<void> => {
    const parsed = recordImportPreviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const submittedRows = parsed.data.rows;
    const normalizedTitles = [...new Set(
      submittedRows.map((row) => normalizeImportText(row.title)).filter(Boolean),
    )];
    const existingRows = normalizedTitles.length > 0
      ? await db
          .select({ title: recordsTable.title, content: recordsTable.content })
          .from(recordsTable)
          .where(inArray(
            sql<string>`lower(regexp_replace(btrim(${recordsTable.title}), '[[:space:]]+', ' ', 'g'))`,
            normalizedTitles,
          ))
      : [];
    const existingKeys = new Set(existingRows.map((row) =>
      importDuplicateKey(row.title, row.content),
    ));
    const earlierRows = new Map<string, number>();
    const allTags = await db
      .select({ id: tagsTable.id, name: tagsTable.name })
      .from(tagsTable);
    const tagsByName = new Map(
      allTags.map((tag) => [normalizeImportText(tag.name), tag]),
    );

    const rows = submittedRows.map((row) => {
      const errors: string[] = [];
      const trimmedTitle = row.title.trim();
      if (!trimmedTitle) errors.push("Tytuł jest wymagany.");
      if (row.tags.some((tagName) => !tagName.trim())) {
        errors.push("Tag nie może być pusty.");
      }

      const requestedTagNames = [...new Set(
        row.tags.map((tagName) => normalizeImportText(tagName)).filter(Boolean),
      )];
      const tagIds: number[] = [];
      for (const tagName of requestedTagNames) {
        const tag = tagsByName.get(tagName);
        if (!tag) errors.push(`Nie znaleziono tagu „${tagName}”.`);
        else tagIds.push(tag.id);
      }

      const duplicateKey = importDuplicateKey(trimmedTitle, row.content);
      const duplicateOfRow = earlierRows.get(duplicateKey) ?? null;
      if (errors.length === 0) earlierRows.set(duplicateKey, row.rowNumber);
      const isDuplicate =
        errors.length === 0 &&
        (duplicateOfRow !== null || existingKeys.has(duplicateKey));

      return {
        rowNumber: row.rowNumber,
        title: row.title,
        content: row.content,
        status: errors.length > 0 ? "error" as const : isDuplicate ? "duplicate" as const : "ready" as const,
        errors: isDuplicate
          ? ["Taki rekord już istnieje lub został wcześniej zgłoszony w pliku."]
          : errors,
        tagIds,
        duplicateOfRow,
      };
    });

    res.json({ rows });
  },
);

// POST /records/import — create only submitted rows; duplicates are skipped, never updated
router.post(
  "/records/import",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res): Promise<void> => {
    const parsed = recordImportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const results = await db.transaction(async (tx) => {
      // Serialize batch imports so concurrent requests cannot both create the
      // same normalized title/content pair after their duplicate checks.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${RECORD_IMPORT_LOCK_KEY})`);
      await tx.execute(recordActivityWriteLock);

      const rows = parsed.data.rows;
      const normalizedTitles = [...new Set(
        rows.map((row) => normalizeImportText(row.title)),
      )];
      const existingRows = await tx
        .select({ title: recordsTable.title, content: recordsTable.content })
        .from(recordsTable)
        .where(inArray(
          sql<string>`lower(regexp_replace(btrim(${recordsTable.title}), '[[:space:]]+', ' ', 'g'))`,
          normalizedTitles,
        ));
      const seenKeys = new Set(existingRows.map((row) =>
        importDuplicateKey(row.title, row.content),
      ));
      const requestedTagIds = [...new Set(rows.flatMap((row) => row.tagIds))];
      const knownTagIds = requestedTagIds.length > 0
        ? new Set((await tx
            .select({ id: tagsTable.id })
            .from(tagsTable)
            .where(inArray(tagsTable.id, requestedTagIds))
            .for("key share")).map((tag) => tag.id))
        : new Set<number>();

      const itemResults: {
        rowNumber: number;
        status: "created" | "skipped_duplicate" | "error";
        message: string | null;
        recordId: number | null;
      }[] = [];

      for (const row of rows) {
        if (!row.title.trim()) {
          itemResults.push({
            rowNumber: row.rowNumber,
            status: "error",
            message: "Tytuł jest wymagany.",
            recordId: null,
          });
          continue;
        }
        const tagIds = uniqueTagIds(row.tagIds);
        if (tagIds.some((tagId) => !knownTagIds.has(tagId))) {
          itemResults.push({
            rowNumber: row.rowNumber,
            status: "error",
            message: "Jeden lub więcej tagów został usunięty lub jest nieprawidłowy.",
            recordId: null,
          });
          continue;
        }

        const duplicateKey = importDuplicateKey(row.title, row.content);
        if (seenKeys.has(duplicateKey)) {
          itemResults.push({
            rowNumber: row.rowNumber,
            status: "skipped_duplicate",
            message: "Rekord o takim tytule i treści już istnieje; nie został nadpisany.",
            recordId: null,
          });
          continue;
        }

        const [record] = await tx
          .insert(recordsTable)
          .values({
            title: row.title.trim(),
            content: row.content,
            source: "web_form",
            createdBy: req.userId,
          })
          .returning();
        if (tagIds.length > 0) {
          await tx.insert(recordTagsTable).values(
            tagIds.map((tagId) => ({ recordId: record.id, tagId })),
          );
        }
        await tx.insert(recordHistoryTable).values({
          recordId: record.id,
          recordTitle: record.title,
          action: "created",
          tagIds,
          userId: req.userId ?? null,
          createdAt: sql`clock_timestamp()`,
        });
        seenKeys.add(duplicateKey);
        itemResults.push({
          rowNumber: row.rowNumber,
          status: "created",
          message: null,
          recordId: record.id,
        });
      }

      return itemResults;
    });

    dispatchRecordActivityPush(
      results
        .filter((row) => row.status === "created")
        .map(() => ({ action: "created" as const })),
      req.userId,
    );
    res.json({
      created: results.filter((row) => row.status === "created").length,
      skipped: results.filter((row) => row.status === "skipped_duplicate").length,
      errors: results.filter((row) => row.status === "error").length,
      rows: results,
    });
  },
);

// POST /records/bulk-tags — atomically add or remove multiple existing tags
router.post(
  "/records/bulk-tags",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res): Promise<void> => {
    const parsed = recordBulkTagChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const { selection, tagIds, action } = parsed.data;
    const result = await db.transaction(async (tx) => {
      await tx.execute(recordActivityWriteLock);
      const tags = await tx
        .select({ id: tagsTable.id, name: tagsTable.name })
        .from(tagsTable)
        .where(inArray(tagsTable.id, tagIds))
        .for("key share");
      if (tags.length !== tagIds.length) return { status: "invalid-tag" as const };
      const tagNames = new Map(tags.map((tag) => [tag.id, tag.name]));

      let requestedCount = 0;
      let changedCount = 0;
      const processBatch = async (records: { id: number; title: string }[]) => {
        if (records.length === 0) return;
        requestedCount += records.length;
        const ids = records.map((record) => record.id);
        const linkedRows = await tx
          .select({
            recordId: recordTagsTable.recordId,
            tagId: recordTagsTable.tagId,
          })
          .from(recordTagsTable)
          .where(inArray(recordTagsTable.recordId, ids));
        const linkedTagIdsByRecord = new Map<number, Set<number>>();
        for (const row of linkedRows) {
          const linkedTagIds = linkedTagIdsByRecord.get(row.recordId) ?? new Set<number>();
          linkedTagIds.add(row.tagId);
          linkedTagIdsByRecord.set(row.recordId, linkedTagIds);
        }
        const changesByRecord = new Map<
          number,
          {
            addedIds: number[];
            removedIds: number[];
            added: string[];
            removed: string[];
          }
        >();
        for (const record of records) {
          const linkedTagIds = linkedTagIdsByRecord.get(record.id) ?? new Set<number>();
          const addedIds = action === "add"
            ? tagIds.filter((tagId) => !linkedTagIds.has(tagId))
            : [];
          const removedIds = action === "remove"
            ? tagIds.filter((tagId) => linkedTagIds.has(tagId))
            : [];
          if (addedIds.length > 0 || removedIds.length > 0) {
            changesByRecord.set(record.id, {
              addedIds,
              removedIds,
              added: addedIds.map((tagId) => tagNames.get(tagId)!),
              removed: removedIds.map((tagId) => tagNames.get(tagId)!),
            });
          }
        }
        const changedRecords = records.filter((record) => changesByRecord.has(record.id));
        if (changedRecords.length === 0) return;

        changedCount += changedRecords.length;
        const changedIds = changedRecords.map((record) => record.id);
        if (action === "add") {
          await tx
            .insert(recordTagsTable)
            .values(changedRecords.flatMap((record) =>
              (changesByRecord.get(record.id)?.addedIds ?? []).map((tagId) => ({
                recordId: record.id,
                tagId,
              })),
            ));
        } else {
          await tx
            .delete(recordTagsTable)
            .where(
              and(
                inArray(recordTagsTable.recordId, changedIds),
                inArray(recordTagsTable.tagId, tagIds),
              ),
            );
        }

        await tx
          .update(recordsTable)
          .set({
            updatedAt: new Date(),
            version: sql`${recordsTable.version} + 1`,
          })
          .where(inArray(recordsTable.id, changedIds));

        await tx.insert(recordHistoryTable).values(
          changedRecords.map((record) => ({
            recordId: record.id,
            recordTitle: record.title,
            action: "updated" as const,
            changes: {
              tags: {
                added: changesByRecord.get(record.id)!.added,
                removed: changesByRecord.get(record.id)!.removed,
              },
            },
            tagIds: [
              ...new Set([
                ...(linkedTagIdsByRecord.get(record.id) ?? []),
                ...changesByRecord.get(record.id)!.addedIds,
              ]),
            ],
            userId: req.userId,
            createdAt: sql`clock_timestamp()`,
          })),
        );
      };

      if ("recordIds" in selection) {
        const records = await tx
          .select({ id: recordsTable.id, title: recordsTable.title })
          .from(recordsTable)
          .where(inArray(recordsTable.id, selection.recordIds))
          .orderBy(asc(recordsTable.id))
          .for("update");
        if (records.length !== selection.recordIds.length) {
          return { status: "missing-records" as const };
        }
        await processBatch(records);
      } else {
        const filters = buildRecordFilterConditions(selection.filters);
        const conditions = [...filters];
        if (selection.excludedRecordIds.length > 0) {
          conditions.push(notInArray(recordsTable.id, selection.excludedRecordIds));
        }

        let lastRecordId = 0;
        while (true) {
          const records = await tx
            .select({ id: recordsTable.id, title: recordsTable.title })
            .from(recordsTable)
            .where(and(...conditions, gt(recordsTable.id, lastRecordId)))
            .orderBy(asc(recordsTable.id))
            .limit(500)
            .for("update");
          if (records.length === 0) break;
          await processBatch(records);
          lastRecordId = records[records.length - 1].id;
        }
      }

      return {
        status: "ok" as const,
        requestedCount,
        changedCount,
        unchangedCount: requestedCount - changedCount,
      };
    }, { isolationLevel: "repeatable read" });

    if (result.status === "invalid-tag") {
      res.status(400).json({ error: "One or more tag IDs are invalid" });
      return;
    }
    if (result.status === "missing-records") {
      res.status(404).json({ error: "One or more records were not found" });
      return;
    }
    if (result.changedCount > 0) {
      dispatchRecordActivityPush(
        Array.from({ length: result.changedCount }, () => ({
          action: "updated" as const,
        })),
        req.userId,
      );
    }
    res.json({
      requestedCount: result.requestedCount,
      changedCount: result.changedCount,
      unchangedCount: result.unchangedCount,
    });
  },
);

// GET /records/summary — must be defined before /records/:id
router.get("/records/summary", requireAuth, async (_req, res) => {
  const [totalRow, bySource, byMonth, byTag] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(recordsTable),
    db
      .select({ source: recordsTable.source, count: sql<number>`count(*)::int` })
      .from(recordsTable)
      .groupBy(recordsTable.source),
    db
      .select({
        month: sql<string>`to_char(created_at, 'YYYY-MM')`,
        count: sql<number>`count(*)::int`,
      })
      .from(recordsTable)
      .groupBy(sql`to_char(created_at, 'YYYY-MM')`)
      .orderBy(sql`to_char(created_at, 'YYYY-MM')`),
    db
      .select({
        tagId: tagsTable.id,
        tagName: tagsTable.name,
        tagColor: tagsTable.color,
        count: sql<number>`count(*)::int`,
      })
      .from(recordTagsTable)
      .innerJoin(tagsTable, eq(recordTagsTable.tagId, tagsTable.id))
      .groupBy(tagsTable.id, tagsTable.name, tagsTable.color)
      .orderBy(desc(sql<number>`count(*)`)),
  ]);

  res.json({
    total: totalRow[0]?.count ?? 0,
    bySource,
    byMonth,
    byTag,
  });
});

// GET /records — list records with optional filters
router.get("/records", requireAuth, async (req, res) => {
  const querySchema = z.object({
    tagId: z.coerce.number().optional(),
    source: z.enum(["web_form", "mobile", "api"]).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    limit: z.coerce.number().min(1).max(200).default(50),
    offset: z.coerce.number().min(0).default(0),
  });
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const { tagId, source, from, to, limit, offset } = parsed.data;

  // Validate ISO date strings before constructing Date objects
  if (from && isNaN(Date.parse(from))) {
    res.status(400).json({ error: "Invalid 'from' date — must be ISO 8601 format" });
    return;
  }
  if (to && isNaN(Date.parse(to))) {
    res.status(400).json({ error: "Invalid 'to' date — must be ISO 8601 format" });
    return;
  }

  const conditions = [];
  if (source) conditions.push(eq(recordsTable.source, source));
  if (from) conditions.push(gte(recordsTable.createdAt, new Date(from)));
  if (to) conditions.push(lte(recordsTable.createdAt, new Date(to)));

  if (tagId !== undefined) {
    const linked = await db
      .select({ recordId: recordTagsTable.recordId })
      .from(recordTagsTable)
      .where(eq(recordTagsTable.tagId, tagId));
    const recordIds = linked.map((r) => r.recordId);
    if (recordIds.length === 0) {
      res.json({ records: [], total: 0 });
      return;
    }
    conditions.push(inArray(recordsTable.id, recordIds));
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [records, [countRow]] = await Promise.all([
    db
      .select()
      .from(recordsTable)
      .where(whereClause)
      .orderBy(desc(recordsTable.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(recordsTable)
      .where(whereClause),
  ]);

  const ids = records.map((r) => r.id);
  const tagLinks =
    ids.length > 0
      ? await db
          .select({
            recordId: recordTagsTable.recordId,
            tagId: tagsTable.id,
            tagName: tagsTable.name,
            tagColor: tagsTable.color,
          })
          .from(recordTagsTable)
          .innerJoin(tagsTable, eq(recordTagsTable.tagId, tagsTable.id))
          .where(inArray(recordTagsTable.recordId, ids))
      : [];
  const sourceLinks =
    ids.length > 0
      ? await db
          .select({ recordId: recordSourceAttachmentsTable.recordId })
          .from(recordSourceAttachmentsTable)
          .where(inArray(recordSourceAttachmentsTable.recordId, ids))
      : [];

  const tagsByRecord: Record<number, { id: number; name: string; color: string }[]> = {};
  for (const link of tagLinks) {
    if (!tagsByRecord[link.recordId]) tagsByRecord[link.recordId] = [];
    tagsByRecord[link.recordId].push({ id: link.tagId, name: link.tagName, color: link.tagColor });
  }

  const recordsWithSource = new Set(
    sourceLinks
      .map((attachment) => attachment.recordId)
      .filter((recordId): recordId is number => recordId !== null),
  );
  const result = records.map((r) => ({
    ...r,
    tags: tagsByRecord[r.id] ?? [],
    hasSourceDocument: recordsWithSource.has(r.id),
  }));
  res.json({ records: result, total: countRow?.count ?? 0 });
});

// GET /records/:id/source — stream an authenticated record source image
router.get("/records/:id/source", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid record id — must be a positive integer" });
    return;
  }

  const [attachment] = await db
    .select({
      objectPath: recordSourceAttachmentsTable.objectPath,
      fileName: recordSourceAttachmentsTable.fileName,
    })
    .from(recordSourceAttachmentsTable)
    .where(eq(recordSourceAttachmentsTable.recordId, id))
    .limit(1);
  if (!attachment) {
    res.status(404).json({ error: "Source document not found" });
    return;
  }
  if (!(await streamPrivateSourceImage(attachment.objectPath, attachment.fileName, res))) {
    res.status(404).json({ error: "Source document not found" });
  }
});

// GET /records/:id — single record with tags
router.get("/records/:id", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid record id — must be a positive integer" });
    return;
  }
  const [record] = await db
    .select()
    .from(recordsTable)
    .where(eq(recordsTable.id, id))
    .limit(1);
  if (!record) {
    res.status(404).json({ error: "Record not found" });
    return;
  }

  const tags = await db
    .select({ id: tagsTable.id, name: tagsTable.name, color: tagsTable.color })
    .from(recordTagsTable)
    .innerJoin(tagsTable, eq(recordTagsTable.tagId, tagsTable.id))
    .where(eq(recordTagsTable.recordId, id));

  const [source] = await db
    .select({ id: recordSourceAttachmentsTable.id })
    .from(recordSourceAttachmentsTable)
    .where(eq(recordSourceAttachmentsTable.recordId, id))
    .limit(1);

  res.json({ ...record, tags, hasSourceDocument: !!source });
});

// POST /records — create record (admin or operator)
router.post(
  "/records",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const schema = z.object({
      title: z.string().min(1).max(500),
      content: z.string().default(""),
      source: z.enum(["web_form", "mobile", "api"]).default("web_form"),
      tagIds: z.array(tagIdSchema).default([]),
      attachmentId: z.string().uuid().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const rawIdempotencyKey = req.get("Idempotency-Key");
    let idempotencyKey: string | undefined;
    if (rawIdempotencyKey !== undefined) {
      const parsedKey = z.string().uuid().safeParse(rawIdempotencyKey);
      if (!parsedKey.success) {
        res.status(400).json({ error: "Idempotency-Key must be a UUID" });
        return;
      }
      idempotencyKey = parsedKey.data;
    }

    const result = await createRecordWithHistory(
      parsed.data,
      req.userId,
      idempotencyKey,
    );
    if (result.status === "invalid-tags") {
      res.status(400).json({ error: "One or more tag IDs are invalid" });
      return;
    }
    if (result.status === "invalid-attachment") {
      res.status(400).json({
        error: "Załącznik jest nieprawidłowy, wygasł albo należy do innego użytkownika.",
      });
      return;
    }
    if (result.status === "idempotency-conflict") {
      res.status(409).json({
        error: "Idempotency-Key was already used with a different payload",
      });
      return;
    }
    if (result.status === "replay") {
      res.status(201).json(result.response);
      return;
    }
    dispatchRecordActivityPush([{ action: "created" }], req.userId);
    res.status(201).json(result.response);
  },
);

// PUT /records/:id — update record (admin or operator)
router.put(
  "/records/:id",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid record id — must be a positive integer" });
      return;
    }
    const schema = z.object({
      expectedVersion: z.number().int().positive(),
      title: z.string().min(1).max(500).optional(),
      content: z.string().optional(),
      tagIds: z.array(tagIdSchema).optional(),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const result = await updateRecordWithHistory(id, parsed.data, req.userId);
    if (result.status === "not-found") {
      res.status(404).json({ error: "Record not found" });
      return;
    }
    if (result.status === "conflict") {
      const [source] = await db
        .select({ id: recordSourceAttachmentsTable.id })
        .from(recordSourceAttachmentsTable)
        .where(eq(recordSourceAttachmentsTable.recordId, id))
        .limit(1);
      res.status(409).json({
        code: "record_version_conflict",
        message: "The record was changed by someone else. Review the current version before saving again.",
        current: {
          ...result.record,
          tags: result.tags,
          hasSourceDocument: !!source,
        },
      });
      return;
    }
    if (result.status === "invalid-tags") {
      res.status(400).json({ error: "One or more tag IDs are invalid" });
      return;
    }
    if (result.changed) {
      dispatchRecordActivityPush([{ action: "updated" }], req.userId);
    }
    const [source] = await db
      .select({ id: recordSourceAttachmentsTable.id })
      .from(recordSourceAttachmentsTable)
      .where(eq(recordSourceAttachmentsTable.recordId, id))
      .limit(1);
    res.json({ ...result.record, tags: result.tags, hasSourceDocument: !!source });
  },
);

// DELETE /records/:id — delete record (admin only)
router.delete(
  "/records/:id",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid record id — must be a positive integer" });
      return;
    }
    const [attachment] = await db
      .select({ objectPath: recordSourceAttachmentsTable.objectPath })
      .from(recordSourceAttachmentsTable)
      .where(eq(recordSourceAttachmentsTable.recordId, id))
      .limit(1);
    const deleted = await deleteRecordWithHistory(id, req.userId);
    if (!deleted) {
      res.status(404).json({ error: "Record not found" });
      return;
    }
    dispatchRecordActivityPush([{ action: "deleted" }], req.userId);

    // The record deletion cascades attachment metadata, so fetch and remove the
    // private object after the database cascade. If file deletion fails, the
    // object is no longer addressable through the API and the failure is logged.
    if (attachment) {
      await deletePrivateSourceImage(attachment.objectPath).catch((err) => {
        logger.error(
          { err, recordId: id },
          "Record was deleted but its private source file could not be removed",
        );
      });
    }

    res.json({ success: true });
  },
);

// GET /records/:id/history — chronological change log for a record
router.get("/records/:id/history", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid record id — must be a positive integer" });
    return;
  }

  const entries = await db
    .select({
      id: recordHistoryTable.id,
      recordId: recordHistoryTable.recordId,
      recordTitle: recordHistoryTable.recordTitle,
      action: recordHistoryTable.action,
      changes: recordHistoryTable.changes,
      createdAt: recordHistoryTable.createdAt,
      userId: recordHistoryTable.userId,
      userEmail: usersTable.email,
      userFirstName: usersTable.firstName,
      userLastName: usersTable.lastName,
    })
    .from(recordHistoryTable)
    .leftJoin(usersTable, eq(recordHistoryTable.userId, usersTable.id))
    .where(eq(recordHistoryTable.recordId, id))
    .orderBy(desc(recordHistoryTable.createdAt), desc(recordHistoryTable.id));

  res.json({ entries });
});

export default router;
