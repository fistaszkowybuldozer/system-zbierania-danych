import { Router, type IRouter } from "express";
import { createHash, randomUUID } from "node:crypto";
import { db, workspaceContext } from "@workspace/db";
import {
  recordsTable,
  tagsTable,
  recordTagsTable,
  recordHistoryTable,
  recordCreationIdempotencyTable,
  recordSourceAttachmentsTable,
  documentVersionsTable,
  usersTable,
  type RecordChangeSet,
  bulkTagJobsTable,
  bulkTagJobRecordsTable,
} from "@workspace/db/schema";
import { eq, and, inArray, notInArray, gt, sql, desc, gte, lte, isNull, asc, ilike, or, type SQL } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/auth";
import { recordActivityWriteLock } from "../lib/record-activity-lock";
import { z } from "zod";
import {
  streamPrivateSourceImage,
} from "../lib/sourceAttachmentStorage";
import { dispatchRecordActivityPush } from "../lib/record-push-notifications";
import { processNextBulkTagJob } from "../lib/bulkTagJobWorker";
import { retainedBulkTagJobs } from "../lib/bulkTagJobRetention";
import { recordPermissionSql } from "@workspace/db";
import { typedObjectSchema, validateTypedObject } from "../lib/object-forms";
import { initializeWorkflowForNewEntity } from "../lib/workflows";
import {
  computeDeadlineStatus,
  getActiveWorkspaceId,
  isWorkItemClosed,
  normalizeWorkFields,
  recordAssignmentReminder,
  resolveAssigneeLookup,
  validateAssigneeEligibility,
  WorkValidationError,
  type DeadlineStatus,
} from "../lib/work-management";
import { dispatchWorkReminderPush } from "../lib/work-reminders";
import type { WorkPriority } from "@workspace/db";
import type { TypedObject } from "@workspace/api-client-react/forms";

const router: IRouter = Router();

type TagRef = { id: number; name: string; color: string };
const tagIdSchema = z.number().int().positive().max(2_147_483_647);
const workPrioritySchema = z.enum(["low", "normal", "high", "urgent"]);
const deadlineStatusSchema = z.enum(["none", "upcoming", "due_soon", "overdue", "closed"]);
const recordFiltersSchema = z.object({
  tagId: tagIdSchema.optional(),
  source: z.enum(["web_form", "mobile", "api"]).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  assigneeId: z.string().min(1).max(200).optional(),
  priority: workPrioritySchema.optional(),
  deadlineStatus: deadlineStatusSchema.optional(),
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

function buildRecordFilterConditions(
  filters: z.infer<typeof recordFiltersSchema>,
  userId?: string,
): SQL[] {
  const conditions: SQL[] = [];
  if (filters.source) conditions.push(eq(recordsTable.source, filters.source));
  if (filters.from) conditions.push(gte(recordsTable.createdAt, filters.from));
  if (filters.to) conditions.push(lte(recordsTable.createdAt, filters.to));
  if (filters.priority) conditions.push(eq(recordsTable.priority, filters.priority));
  if (filters.assigneeId) {
    if (filters.assigneeId === "me" && userId) {
      conditions.push(eq(recordsTable.assigneeId, userId));
    } else if (filters.assigneeId === "unassigned") {
      conditions.push(isNull(recordsTable.assigneeId));
    } else {
      conditions.push(eq(recordsTable.assigneeId, filters.assigneeId));
    }
  }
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
  typedObject?: TypedObject;
  title: string;
  content: string;
  location?: string | null;
  source: "web_form" | "mobile" | "api";
  tagIds: number[];
  attachmentId?: string;
  assigneeId?: string | null;
  dueAt?: string | null;
  dueTimezone?: string | null;
  priority?: WorkPriority | null;
};

type UpdateRecordInput = {
  typedObject?: TypedObject;
  acceptSchemaChange?: boolean;
  expectedVersion: number;
  title?: string;
  content?: string;
  location?: string | null;
  tagIds?: number[];
  assigneeId?: string | null;
  dueAt?: string | null;
  dueTimezone?: string | null;
  priority?: WorkPriority | null;
};

type RecordMutationResult =
  | { status: "invalid-tags" }
  | { status: "invalid-work"; message: string }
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
  | { status: "invalid-work"; message: string }
  | { status: "invalid-attachment" }
  | { status: "idempotency-conflict" }
  | { status: "replay"; response: RecordResponsePayload }
  | (Extract<RecordMutationResult, { status: "ok" }> & {
      response: RecordResponsePayload;
    });

type RecordResponsePayload = Omit<
  typeof recordsTable.$inferSelect,
  "createdAt" | "updatedAt" | "dueAt"
> & {
  createdAt: string;
  updatedAt: string;
  dueAt: string | null;
  assigneeName: string | null;
  assigneeEmail: string | null;
  assigneeActive: boolean;
  deadlineStatus: DeadlineStatus;
  tags: TagRef[];
  hasSourceDocument: boolean;
};

class InvalidRecordTagsError extends Error {}
class InvalidRecordAttachmentError extends Error {}

function makeRecordResponse(
  record: typeof recordsTable.$inferSelect,
  tags: TagRef[],
  hasSourceDocument = false,
  assigneeMeta?: { displayName: string; email: string; active: boolean },
): RecordResponsePayload {
  const closed = isWorkItemClosed(record);
  return {
    ...record,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    dueAt: record.dueAt ? record.dueAt.toISOString() : null,
    dueTimezone: record.dueTimezone ?? null,
    priority: record.priority ?? null,
    assigneeName: assigneeMeta?.displayName ?? null,
    assigneeEmail: assigneeMeta?.email ?? null,
    assigneeActive: record.assigneeId ? (assigneeMeta?.active ?? false) : true,
    deadlineStatus: computeDeadlineStatus(record.dueAt, closed),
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
    location: z.string().max(1000).nullable().optional(),
    tags: z.array(z.string().max(100)).max(50),
  })).min(1).max(IMPORT_MAX_ROWS),
});
const recordImportSchema = z.object({
  rows: z.array(z.object({
    rowNumber: z.number().int().positive(),
    title: z.string().min(1).max(500),
    content: z.string().max(10_000),
    location: z.string().max(1000).nullable().optional(),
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
              recordCreationIdempotencyTable.workspaceId,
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

      if (input.typedObject) await validateTypedObject(tx, input.typedObject);
      const workspaceId = getActiveWorkspaceId();
      const normalizedWork = normalizeWorkFields({
        assigneeId: input.assigneeId,
        dueAt: input.dueAt,
        dueTimezone: input.dueTimezone,
        priority: input.priority,
      });
      const validatedAssignee = await validateAssigneeEligibility(
        tx,
        workspaceId,
        normalizedWork.assigneeId ?? null,
      );
      const [insertedRecord] = await tx
        .insert(recordsTable)
        .values({
          title: input.title,
          content: input.content,
          location: input.location || null,
          source: input.source,
          createdBy: userId,
          typedObject: input.typedObject,
          assigneeId: normalizedWork.assigneeId ?? null,
          dueAt: normalizedWork.dueAt ?? null,
          dueTimezone: normalizedWork.dueAt ? (normalizedWork.dueTimezone ?? "UTC") : null,
          priority: normalizedWork.priority ?? null,
        })
        .returning();

      let record = insertedRecord;
      if (record.typedObject) {
        const initialWorkflow = await initializeWorkflowForNewEntity(
          tx,
          "record",
          record.id,
          record.typedObject.typeId,
          userId,
          record.version,
        );
        if (initialWorkflow) {
          const [withWorkflow] = await tx
            .update(recordsTable)
            .set({ workflowState: initialWorkflow })
            .where(eq(recordsTable.id, record.id))
            .returning();
          record = withWorkflow;
        }
      }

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
        changes: {
          ...(record.location ? { location: { from: "", to: record.location } } : {}),
          ...(record.typedObject ? { typedObject: { from: "", to: JSON.stringify(record.typedObject) } } : {}),
          ...(validatedAssignee ? { assignee: { from: null, to: validatedAssignee.displayName } } : {}),
          ...(record.dueAt ? { dueAt: { from: null, to: record.dueAt.toISOString(), timezone: record.dueTimezone } } : {}),
          ...(record.priority ? { priority: { from: null, to: record.priority } } : {}),
        },
        tagIds,
        userId: userId ?? null,
        createdAt: sql`clock_timestamp()`,
      });

      if (record.assigneeId && !isWorkItemClosed(record)) {
        const reminder = await recordAssignmentReminder(tx, {
          workspaceId,
          entityType: "record",
          entityId: record.id,
          entityTitle: record.title,
          entityVersion: record.version,
          recipientUserId: record.assigneeId,
          actorUserId: userId,
          dueAt: record.dueAt,
          dueTimezone: record.dueTimezone,
          priority: record.priority,
          workflowStatusLabel: record.workflowState?.statusLabel ?? null,
        });
        if (reminder) {
          dispatchWorkReminderPush({
            ...reminder,
            entityType: "record",
            entityId: record.id,
            entityTitle: record.title,
            ruleKey: "assigned",
          });
        }
      }

      const assigneeLookup = await resolveAssigneeLookup(tx, workspaceId, [record.assigneeId]);
      const response = makeRecordResponse(
        record,
        tagRows,
        !!sourceAttachment,
        record.assigneeId ? assigneeLookup.get(record.assigneeId) : undefined,
      );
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
    if (error instanceof WorkValidationError) {
      return { status: "invalid-work", message: error.message };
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
      .where(and(eq(recordsTable.id, id), workspaceContext.getStore() ? sql.raw(recordPermissionSql('"records".id', true)) : undefined))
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

    const workspaceId = getActiveWorkspaceId();
    let normalizedWork;
    try {
      normalizedWork = normalizeWorkFields({
        assigneeId: input.assigneeId,
        dueAt: input.dueAt,
        dueTimezone: input.dueTimezone,
        priority: input.priority,
      });
    } catch (error) {
      if (error instanceof WorkValidationError) {
        return { status: "invalid-work", message: error.message };
      }
      throw error;
    }

    const nextAssigneeId =
      normalizedWork.assigneeId !== undefined ? normalizedWork.assigneeId : existing.assigneeId;
    let validatedNextAssignee: Awaited<ReturnType<typeof validateAssigneeEligibility>> = null;
    try {
      validatedNextAssignee = await validateAssigneeEligibility(tx, workspaceId, nextAssigneeId, {
        recordId: id,
        previousAssigneeId: existing.assigneeId,
      });
    } catch (error) {
      if (error instanceof WorkValidationError) {
        return { status: "invalid-work", message: error.message };
      }
      throw error;
    }

    const nextDueAt = normalizedWork.dueAt !== undefined ? normalizedWork.dueAt : existing.dueAt;
    const nextDueTimezone =
      nextDueAt === null
        ? null
        : normalizedWork.dueTimezone !== undefined
          ? normalizedWork.dueTimezone
          : (existing.dueTimezone ?? "UTC");
    const nextPriority =
      normalizedWork.priority !== undefined ? normalizedWork.priority : existing.priority;

    const changes: RecordChangeSet = {};
    if (input.typedObject !== undefined) {
      await validateTypedObject(tx, input.typedObject, existing.typedObject, input.acceptSchemaChange);
      if (JSON.stringify(input.typedObject) !== JSON.stringify(existing.typedObject)) {
        changes.typedObject = { from: JSON.stringify(existing.typedObject), to: JSON.stringify(input.typedObject) };
      }
    }
    if (input.title !== undefined && input.title !== existing.title) {
      changes.title = { from: existing.title, to: input.title };
    }
    if (input.content !== undefined && input.content !== existing.content) {
      changes.content = { from: existing.content, to: input.content };
    }
    if (input.location !== undefined && (input.location || null) !== existing.location) {
      changes.location = { from: existing.location ?? "", to: input.location || "" };
    }
    if (nextAssigneeId !== existing.assigneeId) {
      const prevLookup = await resolveAssigneeLookup(tx, workspaceId, [existing.assigneeId]);
      const prevName = existing.assigneeId
        ? (prevLookup.get(existing.assigneeId)?.displayName ?? existing.assigneeId)
        : null;
      changes.assignee = {
        from: prevName,
        to: validatedNextAssignee?.displayName ?? null,
      };
    }
    const prevDueIso = existing.dueAt ? existing.dueAt.toISOString() : null;
    const nextDueIso = nextDueAt ? nextDueAt.toISOString() : null;
    if (prevDueIso !== nextDueIso || existing.dueTimezone !== nextDueTimezone) {
      changes.dueAt = {
        from: prevDueIso,
        to: nextDueIso,
        timezone: nextDueTimezone,
      };
    }
    if (nextPriority !== existing.priority) {
      changes.priority = {
        from: existing.priority ?? null,
        to: nextPriority ?? null,
      };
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
          ...(input.location !== undefined ? { location: input.location || null } : {}),
          ...(input.typedObject !== undefined ? { typedObject: input.typedObject } : {}),
          assigneeId: nextAssigneeId,
          dueAt: nextDueAt,
          dueTimezone: nextDueTimezone,
          priority: nextPriority,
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

      if (record.assigneeId && record.assigneeId !== existing.assigneeId && !isWorkItemClosed(record)) {
        const reminder = await recordAssignmentReminder(tx, {
          workspaceId,
          entityType: "record",
          entityId: record.id,
          entityTitle: record.title,
          entityVersion: record.version,
          recipientUserId: record.assigneeId,
          actorUserId: userId,
          dueAt: record.dueAt,
          dueTimezone: record.dueTimezone,
          priority: record.priority,
          workflowStatusLabel: record.workflowState?.statusLabel ?? null,
        });
        if (reminder) {
          dispatchWorkReminderPush({
            ...reminder,
            entityType: "record",
            entityId: record.id,
            entityTitle: record.title,
            ruleKey: "assigned",
          });
        }
      }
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
      .where(and(eq(recordsTable.id, id), workspaceContext.getStore() ? sql.raw(recordPermissionSql('"records".id', true)) : undefined))
      .for("update")
      .limit(1);
    if (!record) return false;

    const sources = await tx.select().from(recordSourceAttachmentsTable).where(eq(recordSourceAttachmentsTable.recordId,id));
    for (const source of sources) {
      // Keep a durable deletion receipt before legacy metadata cascades away.
      await tx.insert(documentVersionsTable).values({
        id:source.id,recordId:id,ownerId:source.ownerId,attachmentId:source.id,
        version:0,retryKey:randomUUID(),fileName:source.fileName,
        contentType:source.contentType,size:source.size,sha256:"",
        status:"deleting",storageKind:"source",expiresAt:new Date(),
      }).onConflictDoNothing();
    }
    await tx.update(documentVersionsTable).set({status:"deleting"})
      .where(and(eq(documentVersionsTable.recordId,id),notInArray(documentVersionsTable.status,["deleted"])));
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
        location: row.location ?? null,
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
            location: row.location || null,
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
          changes: record.location ? { location: { from: "", to: record.location } } : null,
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
        .map((row) => ({ action: "created" as const, recordId: row.recordId! })),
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

function publicBulkTagJob(job: typeof bulkTagJobsTable.$inferSelect) {
  return {
    id: job.id,
    action: job.action,
    status: job.status,
    targetCount: job.targetCount,
    requestedCount: job.requestedCount,
    changedCount: job.changedCount,
    unchangedCount: job.requestedCount - job.changedCount,
    errorMessage: job.errorMessage,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

// POST /records/bulk-tags — enqueue a durable, chunked tag change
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
      const tags = await tx
        .select({ id: tagsTable.id })
        .from(tagsTable)
        .where(inArray(tagsTable.id, tagIds))
        .for("key share");
      if (tags.length !== tagIds.length) return { status: "invalid-tag" as const };
      let explicitRecords: { id: number }[] | undefined;
      if ("recordIds" in selection) {
        explicitRecords = await tx
          .select({ id: recordsTable.id })
          .from(recordsTable)
          .where(inArray(recordsTable.id, selection.recordIds))
          .orderBy(asc(recordsTable.id))
          .for("key share");
        if (explicitRecords.length !== selection.recordIds.length) {
          return { status: "missing-records" as const };
        }
      }
      const jobId = randomUUID();
      const [job] = await tx
        .insert(bulkTagJobsTable)
        .values({
          id: jobId,
          ownerId: req.userId!,
          tagIds,
          action,
          targetCount: 0,
        })
        .returning();
      if ("recordIds" in selection) {
        await tx.insert(bulkTagJobRecordsTable).values(
          explicitRecords!.map((record) => ({ jobId, recordId: record.id })),
        );
      } else {
        const filters = buildRecordFilterConditions(selection.filters, req.userId);
        const conditions = [...filters];
        if (selection.excludedRecordIds.length > 0) {
          conditions.push(notInArray(recordsTable.id, selection.excludedRecordIds));
        }
        const selectionQuery = tx
          .select({
            jobId: sql<string>`${jobId}::uuid`.as("jobId"),
            recordId: recordsTable.id,
          })
          .from(recordsTable)
          .where(and(...conditions));
        await tx.insert(bulkTagJobRecordsTable).select(selectionQuery);
      }
      const [counts] = await tx
        .select({ targetCount: sql<number>`count(*)::int` })
        .from(bulkTagJobRecordsTable)
        .where(eq(bulkTagJobRecordsTable.jobId, jobId));
      const [updatedJob] = await tx
        .update(bulkTagJobsTable)
        .set({
          targetCount: counts.targetCount,
          recordIds: sql`ARRAY(SELECT record_id FROM bulk_tag_job_records WHERE job_id=${jobId}::uuid ORDER BY record_id)`,
          updatedAt: new Date(),
        })
        .where(eq(bulkTagJobsTable.id, job.id))
        .returning();
      return { status: "ok" as const, job: updatedJob };
    }, { isolationLevel: "read committed" });

    if (result.status === "invalid-tag") {
      res.status(400).json({ error: "One or more tag IDs are invalid" });
      return;
    }
    if (result.status === "missing-records") {
      res.status(404).json({ error: "One or more records were not found" });
      return;
    }
    void processNextBulkTagJob().catch((error) => {
      req.log.error({ err: error, jobId: result.job.id }, "Bulk tag job could not be started");
    });
    res.status(202).json(publicBulkTagJob(result.job));
  },
);

router.get(
  "/records/bulk-tags/jobs",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res): Promise<void> => {
    const jobs = await db
      .select()
      .from(bulkTagJobsTable)
      .where(and(eq(bulkTagJobsTable.ownerId, req.userId!), retainedBulkTagJobs()))
      .orderBy(desc(bulkTagJobsTable.createdAt), desc(bulkTagJobsTable.id))
      .limit(10);
    res.json(jobs.map(publicBulkTagJob));
  },
);

router.get(
  "/records/bulk-tags/jobs/:jobId",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res): Promise<void> => {
    const parsedId = z.string().uuid().safeParse(req.params.jobId);
    if (!parsedId.success) {
      res.status(400).json({ error: "Nieprawidłowy identyfikator zadania." });
      return;
    }
    const [job] = await db
      .select()
      .from(bulkTagJobsTable)
      .where(
        and(
          eq(bulkTagJobsTable.id, parsedId.data),
          eq(bulkTagJobsTable.ownerId, req.userId!),
          retainedBulkTagJobs(),
        ),
      )
      .limit(1);
    if (!job) {
      res.status(404).json({ error: "Nie znaleziono zadania zmiany tagów." });
      return;
    }
    res.json(publicBulkTagJob(job));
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
    assigneeId: z.string().optional(),
    priority: workPrioritySchema.optional(),
    deadlineStatus: deadlineStatusSchema.optional(),
    q: z.string().trim().min(1).max(200).optional(),
    limit: z.coerce.number().min(1).max(200).default(50),
    offset: z.coerce.number().min(0).default(0),
  });
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const { tagId, source, from, to, assigneeId, priority, deadlineStatus, q, limit, offset } = parsed.data;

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
  if (priority) conditions.push(eq(recordsTable.priority, priority));
  if (q) {
    const escaped = q.replace(/[\\%_]/g, "\\$&");
    const pattern = `%${escaped}%`;
    conditions.push(or(ilike(recordsTable.title, pattern), ilike(recordsTable.content, pattern))!);
  }
  if (assigneeId) {
    if (assigneeId === "me") {
      conditions.push(eq(recordsTable.assigneeId, req.userId!));
    } else if (assigneeId === "unassigned") {
      conditions.push(isNull(recordsTable.assigneeId));
    } else {
      conditions.push(eq(recordsTable.assigneeId, assigneeId));
    }
  }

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

  let records: (typeof recordsTable.$inferSelect)[];
  let total: number;
  if (deadlineStatus) {
    const allMatched = await db
      .select()
      .from(recordsTable)
      .where(whereClause)
      .orderBy(desc(recordsTable.createdAt));
    const now = new Date();
    const filtered = allMatched.filter(
      (r) => computeDeadlineStatus(r.dueAt, isWorkItemClosed(r), now) === deadlineStatus,
    );
    total = filtered.length;
    records = filtered.slice(offset, offset + limit);
  } else {
    const [pageRecords, [countRow]] = await Promise.all([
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
    records = pageRecords;
    total = countRow?.count ?? 0;
  }

  const ids = records.map((r) => r.id);
  const workspaceId = getActiveWorkspaceId();
  const [tagLinks, sourceLinks, assigneeLookup] = await Promise.all([
    ids.length > 0
      ? db
          .select({
            recordId: recordTagsTable.recordId,
            tagId: tagsTable.id,
            tagName: tagsTable.name,
            tagColor: tagsTable.color,
          })
          .from(recordTagsTable)
          .innerJoin(tagsTable, eq(recordTagsTable.tagId, tagsTable.id))
          .where(inArray(recordTagsTable.recordId, ids))
      : Promise.resolve([]),
    ids.length > 0
      ? db
          .select({ recordId: recordSourceAttachmentsTable.recordId })
          .from(recordSourceAttachmentsTable)
          .where(inArray(recordSourceAttachmentsTable.recordId, ids))
      : Promise.resolve([]),
    resolveAssigneeLookup(
      db,
      workspaceId,
      records.map((r) => r.assigneeId),
    ),
  ]);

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
  const result = records.map((r) =>
    makeRecordResponse(
      r,
      tagsByRecord[r.id] ?? [],
      recordsWithSource.has(r.id),
      r.assigneeId ? assigneeLookup.get(r.assigneeId) : undefined,
    ),
  );
  res.json({ records: result, total });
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

  const [tags, [source], assigneeLookup] = await Promise.all([
    db
      .select({ id: tagsTable.id, name: tagsTable.name, color: tagsTable.color })
      .from(recordTagsTable)
      .innerJoin(tagsTable, eq(recordTagsTable.tagId, tagsTable.id))
      .where(eq(recordTagsTable.recordId, id)),
    db
      .select({ id: recordSourceAttachmentsTable.id })
      .from(recordSourceAttachmentsTable)
      .where(eq(recordSourceAttachmentsTable.recordId, id))
      .limit(1),
    resolveAssigneeLookup(db, getActiveWorkspaceId(), [record.assigneeId]),
  ]);

  res.json(
    makeRecordResponse(
      record,
      tags,
      !!source,
      record.assigneeId ? assigneeLookup.get(record.assigneeId) : undefined,
    ),
  );
});

// POST /records — create record (admin or operator)
router.post(
  "/records",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const schema = z.object({
      title: z.string().min(1).max(500),
      typedObject: typedObjectSchema.optional(),
      content: z.string().default(""),
      location: z.string().max(1000).nullable().optional(),
      source: z.enum(["web_form", "mobile", "api"]).default("web_form"),
      tagIds: z.array(tagIdSchema).default([]),
      attachmentId: z.string().uuid().optional(),
      assigneeId: z.string().nullable().optional(),
      dueAt: z.string().nullable().optional(),
      dueTimezone: z.string().max(100).nullable().optional(),
      priority: workPrioritySchema.nullable().optional(),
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
    if (result.status === "invalid-work") {
      res.status(400).json({ error: result.message });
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
    dispatchRecordActivityPush([{ action: "created", recordId: result.record.id }], req.userId);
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
      typedObject: typedObjectSchema.optional(),
      acceptSchemaChange: z.boolean().optional(),
      title: z.string().min(1).max(500).optional(),
      content: z.string().optional(),
      location: z.string().max(1000).nullable().optional(),
      tagIds: z.array(tagIdSchema).optional(),
      assigneeId: z.string().nullable().optional(),
      dueAt: z.string().nullable().optional(),
      dueTimezone: z.string().max(100).nullable().optional(),
      priority: workPrioritySchema.nullable().optional(),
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
      const [[source], assigneeLookup] = await Promise.all([
        db
          .select({ id: recordSourceAttachmentsTable.id })
          .from(recordSourceAttachmentsTable)
          .where(eq(recordSourceAttachmentsTable.recordId, id))
          .limit(1),
        resolveAssigneeLookup(db, getActiveWorkspaceId(), [result.record.assigneeId]),
      ]);
      res.status(409).json({
        code: "record_version_conflict",
        message: "The record was changed by someone else. Review the current version before saving again.",
        current: makeRecordResponse(
          result.record,
          result.tags,
          !!source,
          result.record.assigneeId ? assigneeLookup.get(result.record.assigneeId) : undefined,
        ),
      });
      return;
    }
    if (result.status === "invalid-tags") {
      res.status(400).json({ error: "One or more tag IDs are invalid" });
      return;
    }
    if (result.status === "invalid-work") {
      res.status(400).json({ error: result.message });
      return;
    }
    if (result.changed) {
      dispatchRecordActivityPush([{ action: "updated", recordId: id }], req.userId);
    }
    const [[source], assigneeLookup] = await Promise.all([
      db
        .select({ id: recordSourceAttachmentsTable.id })
        .from(recordSourceAttachmentsTable)
        .where(eq(recordSourceAttachmentsTable.recordId, id))
        .limit(1),
      resolveAssigneeLookup(db, getActiveWorkspaceId(), [result.record.assigneeId]),
    ]);
    res.json(
      makeRecordResponse(
        result.record,
        result.tags,
        !!source,
        result.record.assigneeId ? assigneeLookup.get(result.record.assigneeId) : undefined,
      ),
    );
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
    const deleted = await deleteRecordWithHistory(id, req.userId);
    if (!deleted) {
      res.status(404).json({ error: "Record not found" });
      return;
    }
    dispatchRecordActivityPush([{ action: "deleted", recordId: id }], req.userId);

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
