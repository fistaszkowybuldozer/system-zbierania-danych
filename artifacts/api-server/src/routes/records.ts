import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import {
  recordsTable,
  tagsTable,
  recordTagsTable,
  recordHistoryTable,
  usersTable,
  type RecordChangeSet,
} from "@workspace/db/schema";
import { eq, and, inArray, sql, desc, gte, lte } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/auth";
import { z } from "zod";

const router: IRouter = Router();

type TagRef = { id: number; name: string; color: string };

async function getRecordTags(recordId: number): Promise<TagRef[]> {
  return db
    .select({ id: tagsTable.id, name: tagsTable.name, color: tagsTable.color })
    .from(recordTagsTable)
    .innerJoin(tagsTable, eq(recordTagsTable.tagId, tagsTable.id))
    .where(eq(recordTagsTable.recordId, recordId));
}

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

  const tagsByRecord: Record<number, { id: number; name: string; color: string }[]> = {};
  for (const link of tagLinks) {
    if (!tagsByRecord[link.recordId]) tagsByRecord[link.recordId] = [];
    tagsByRecord[link.recordId].push({ id: link.tagId, name: link.tagName, color: link.tagColor });
  }

  const result = records.map((r) => ({ ...r, tags: tagsByRecord[r.id] ?? [] }));
  res.json({ records: result, total: countRow?.count ?? 0 });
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

  res.json({ ...record, tags });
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
      tagIds: z.array(z.number()).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const { tagIds, ...data } = parsed.data;
    const [record] = await db
      .insert(recordsTable)
      .values({ ...data, createdBy: req.userId })
      .returning();

    if (tagIds.length > 0) {
      await db.insert(recordTagsTable).values(
        tagIds.map((tagId) => ({ recordId: record.id, tagId })),
      );
    }

    const tags =
      tagIds.length > 0
        ? await db
            .select({ id: tagsTable.id, name: tagsTable.name, color: tagsTable.color })
            .from(tagsTable)
            .where(inArray(tagsTable.id, tagIds))
        : [];

    await db.insert(recordHistoryTable).values({
      recordId: record.id,
      recordTitle: record.title,
      action: "created",
      userId: req.userId ?? null,
    });

    res.status(201).json({ ...record, tags });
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
      title: z.string().min(1).max(500).optional(),
      content: z.string().optional(),
      tagIds: z.array(z.number()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const { tagIds, ...data } = parsed.data;

    // Verify record exists BEFORE touching tags to avoid FK-driven 500s.
    // Fetch full previous state so we can log a field-level diff afterwards.
    const [existing] = await db
      .select()
      .from(recordsTable)
      .where(eq(recordsTable.id, id))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: "Record not found" });
      return;
    }
    const previousTags = tagIds !== undefined ? await getRecordTags(id) : [];

    if (Object.keys(data).length > 0) {
      await db
        .update(recordsTable)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(recordsTable.id, id));
    }

    if (tagIds !== undefined) {
      await db.delete(recordTagsTable).where(eq(recordTagsTable.recordId, id));
      if (tagIds.length > 0) {
        await db.insert(recordTagsTable).values(
          tagIds.map((tagId) => ({ recordId: id, tagId })),
        );
      }
    }

    const [record] = await db
      .select()
      .from(recordsTable)
      .where(eq(recordsTable.id, id))
      .limit(1);

    const tags = await getRecordTags(id);

    const changes: RecordChangeSet = {};
    if (data.title !== undefined && data.title !== existing.title) {
      changes.title = { from: existing.title, to: data.title };
    }
    if (data.content !== undefined && data.content !== existing.content) {
      changes.content = { from: existing.content, to: data.content };
    }
    if (tagIds !== undefined) {
      const previousNames = new Set(previousTags.map((t) => t.name));
      const nextNames = new Set(tags.map((t) => t.name));
      const added = tags.map((t) => t.name).filter((n) => !previousNames.has(n));
      const removed = previousTags
        .map((t) => t.name)
        .filter((n) => !nextNames.has(n));
      if (added.length > 0 || removed.length > 0) {
        changes.tags = { added, removed };
      }
    }
    if (Object.keys(changes).length > 0) {
      await db.insert(recordHistoryTable).values({
        recordId: id,
        recordTitle: record.title,
        action: "updated",
        changes,
        userId: req.userId ?? null,
      });
    }

    res.json({ ...record, tags });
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
    const deleted = await db
      .delete(recordsTable)
      .where(eq(recordsTable.id, id))
      .returning();
    if (deleted.length === 0) {
      res.status(404).json({ error: "Record not found" });
      return;
    }

    await db.insert(recordHistoryTable).values({
      recordId: id,
      recordTitle: deleted[0].title,
      action: "deleted",
      userId: req.userId ?? null,
    });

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
    .orderBy(desc(recordHistoryTable.createdAt));

  res.json({ entries });
});

export default router;
