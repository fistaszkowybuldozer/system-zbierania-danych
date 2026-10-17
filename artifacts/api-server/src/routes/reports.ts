import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import {
  entityHistoryTable,
  reportDefinitionsTable,
  recordsTable,
  tagsTable,
  recordTagsTable,
} from "@workspace/db/schema";
import { eq, sql, desc, inArray } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/auth";
import { z } from "zod";
import {
  diffEntityHistoryChanges,
  getAuditActorName,
  listEntityHistory,
} from "../lib/entity-history";
import {
  reportQueryConfigSchema,
  type ReportQueryConfig,
} from "../lib/report-query-config";

const router: IRouter = Router();
const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
});

function parseId(value: string | string[]) {
  const id = Number(Array.isArray(value) ? value[0] : value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// GET /report-definitions
router.get("/report-definitions", requireAuth, async (_req, res) => {
  const reports = await db
    .select()
    .from(reportDefinitionsTable)
    .orderBy(reportDefinitionsTable.name);
  res.json(reports);
});

// GET /report-definitions/history — includes report definitions that were deleted.
router.get("/report-definitions/history", requireAuth, async (req, res) => {
  const parsed = historyQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return void res.status(400).json({ error: parsed.error.flatten() });
  }
  const response = await listEntityHistory(
    "report_definition",
    undefined,
    parsed.data.limit,
    parsed.data.offset,
  );
  res.json(response);
});

// GET /report-definitions/:id/history — addressable after deletion.
router.get(
  "/report-definitions/:id/history",
  requireAuth,
  async (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) return void res.status(400).json({ error: "Invalid report id" });
    const parsed = historyQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return void res.status(400).json({ error: parsed.error.flatten() });
    }
    const response = await listEntityHistory(
      "report_definition",
      id,
      parsed.data.limit,
      parsed.data.offset,
    );
    res.json(response);
  },
);

// POST /report-definitions (admin only)
router.post(
  "/report-definitions",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const schema = z.object({
      name: z.string().min(1).max(200),
      description: z.string().default(""),
      queryConfig: reportQueryConfigSchema.default({ type: "count_by_tag" }),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });

    const actorName = await getAuditActorName(req.userId);
    const report = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(reportDefinitionsTable)
        .values(parsed.data)
        .returning();
      const changes = diffEntityHistoryChanges(
        {},
        created,
        ["name", "description", "queryConfig"],
      );
      await tx.insert(entityHistoryTable).values({
        entityType: "report_definition",
        entityId: created.id,
        entityName: created.name,
        action: "created",
        changes,
        userId: req.userId ?? null,
        actorName,
      });
      return created;
    });
    res.status(201).json(report);
  },
);

// PUT /report-definitions/:id (admin only)
router.put(
  "/report-definitions/:id",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) return void res.status(400).json({ error: "Invalid report id" });
    const schema = z.object({
      name: z.string().min(1).max(200).optional(),
      description: z.string().optional(),
      queryConfig: reportQueryConfigSchema.optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });

    const actorName = await getAuditActorName(req.userId);
    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(reportDefinitionsTable)
        .where(eq(reportDefinitionsTable.id, id))
        .for("update");
      if (!existing) return null;

      const nextValues = { ...existing, ...parsed.data };
      const changes = diffEntityHistoryChanges(
        existing,
        nextValues,
        ["name", "description", "queryConfig"],
      );
      if (!changes) return existing;

      const [next] = await tx
        .update(reportDefinitionsTable)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(eq(reportDefinitionsTable.id, id))
        .returning();
      await tx.insert(entityHistoryTable).values({
        entityType: "report_definition",
        entityId: next.id,
        entityName: next.name,
        action: "updated",
        changes,
        userId: req.userId ?? null,
        actorName,
      });
      return next;
    });
    if (!updated) return void res.status(404).json({ error: "Report not found" });
    res.json(updated);
  },
);

// DELETE /report-definitions/:id (admin only)
router.delete(
  "/report-definitions/:id",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) return void res.status(400).json({ error: "Invalid report id" });
    const actorName = await getAuditActorName(req.userId);
    const deleted = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(reportDefinitionsTable)
        .where(eq(reportDefinitionsTable.id, id))
        .for("update");
      if (!existing) return false;

      await tx
        .delete(reportDefinitionsTable)
        .where(eq(reportDefinitionsTable.id, id));
      await tx.insert(entityHistoryTable).values({
        entityType: "report_definition",
        entityId: existing.id,
        entityName: existing.name,
        action: "deleted",
        changes: null,
        userId: req.userId ?? null,
        actorName,
      });
      return true;
    });
    if (!deleted) return void res.status(404).json({ error: "Report not found" });
    res.json({ success: true });
  },
);

async function runReportQuery(config: ReportQueryConfig) {
  if (config.type === "count_by_tag") {
    return db
      .select({
        tagId: tagsTable.id,
        tagName: tagsTable.name,
        tagColor: tagsTable.color,
        count: sql<number>`count(*)::int`,
      })
      .from(recordTagsTable)
      .innerJoin(tagsTable, eq(recordTagsTable.tagId, tagsTable.id))
      .groupBy(tagsTable.id, tagsTable.name, tagsTable.color)
      .orderBy(desc(sql<number>`count(*)`));
  }

  if (config.type === "count_by_source") {
    return db
      .select({
        source: recordsTable.source,
        count: sql<number>`count(*)::int`,
      })
      .from(recordsTable)
      .groupBy(recordsTable.source);
  }

  if (config.type === "count_by_month") {
    return db
      .select({
        month: sql<string>`to_char(created_at, 'YYYY-MM')`,
        count: sql<number>`count(*)::int`,
      })
      .from(recordsTable)
      .groupBy(sql`to_char(created_at, 'YYYY-MM')`)
      .orderBy(sql`to_char(created_at, 'YYYY-MM')`);
  }

  const [tag] = await db
    .select({ id: tagsTable.id })
    .from(tagsTable)
    .where(eq(tagsTable.id, config.tagId))
    .limit(1);
  if (!tag) return null;

  const linked = await db
    .select({ recordId: recordTagsTable.recordId })
    .from(recordTagsTable)
    .where(eq(recordTagsTable.tagId, config.tagId));
  const ids = linked.map((record) => record.recordId);
  return ids.length > 0
    ? db
        .select()
        .from(recordsTable)
        .where(inArray(recordsTable.id, ids))
        .orderBy(desc(recordsTable.createdAt))
    : [];
}

// POST /report-definitions/preview (admin only)
router.post(
  "/report-definitions/preview",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const parsed = reportQueryConfigSchema.safeParse(req.body?.queryConfig);
    if (!parsed.success) {
      return void res.status(400).json({ error: parsed.error.flatten() });
    }
    const data = await runReportQuery(parsed.data);
    if (data === null) {
      return void res.status(400).json({ error: "Tag not found" });
    }
    res.json({ data });
  },
);

// GET /report-definitions/:id/run — execute report
router.get(
  "/report-definitions/:id/run",
  requireAuth,
  async (req, res) => {
    const id = Number(req.params.id);
    const [report] = await db
      .select()
      .from(reportDefinitionsTable)
      .where(eq(reportDefinitionsTable.id, id))
      .limit(1);
    if (!report) return void res.status(404).json({ error: "Report not found" });

    const config = reportQueryConfigSchema.safeParse(report.queryConfig);
    if (!config.success) {
      return void res.status(400).json({ error: "Invalid report configuration" });
    }
    const data = await runReportQuery(config.data);
    if (data === null) {
      return void res.status(400).json({ error: "Report tag no longer exists" });
    }

    res.json({ report, data });
  },
);

export default router;
