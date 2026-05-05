import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import {
  reportDefinitionsTable,
  recordsTable,
  tagsTable,
  recordTagsTable,
} from "@workspace/db/schema";
import { eq, sql, desc, inArray } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/auth";
import { z } from "zod";

const router: IRouter = Router();

// GET /report-definitions
router.get("/report-definitions", requireAuth, async (_req, res) => {
  const reports = await db
    .select()
    .from(reportDefinitionsTable)
    .orderBy(reportDefinitionsTable.name);
  res.json(reports);
});

// POST /report-definitions (admin only)
router.post(
  "/report-definitions",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const schema = z.object({
      name: z.string().min(1).max(200),
      description: z.string().default(""),
      queryConfig: z.record(z.string(), z.unknown()).default({}),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });

    const [report] = await db
      .insert(reportDefinitionsTable)
      .values(parsed.data)
      .returning();
    res.status(201).json(report);
  },
);

// PUT /report-definitions/:id (admin only)
router.put(
  "/report-definitions/:id",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const id = Number(req.params.id);
    const schema = z.object({
      name: z.string().min(1).max(200).optional(),
      description: z.string().optional(),
      queryConfig: z.record(z.string(), z.unknown()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });

    const updated = await db
      .update(reportDefinitionsTable)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(reportDefinitionsTable.id, id))
      .returning();
    if (updated.length === 0) return void res.status(404).json({ error: "Report not found" });
    res.json(updated[0]);
  },
);

// DELETE /report-definitions/:id (admin only)
router.delete(
  "/report-definitions/:id",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const deleted = await db
      .delete(reportDefinitionsTable)
      .where(eq(reportDefinitionsTable.id, Number(req.params.id)))
      .returning();
    if (deleted.length === 0) return void res.status(404).json({ error: "Report not found" });
    res.json({ success: true });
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

    const config = report.queryConfig as Record<string, unknown>;
    const type = config.type as string;

    let data: unknown;

    if (type === "count_by_tag") {
      data = await db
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
    } else if (type === "count_by_source") {
      data = await db
        .select({
          source: recordsTable.source,
          count: sql<number>`count(*)::int`,
        })
        .from(recordsTable)
        .groupBy(recordsTable.source);
    } else if (type === "count_by_month") {
      data = await db
        .select({
          month: sql<string>`to_char(created_at, 'YYYY-MM')`,
          count: sql<number>`count(*)::int`,
        })
        .from(recordsTable)
        .groupBy(sql`to_char(created_at, 'YYYY-MM')`)
        .orderBy(sql`to_char(created_at, 'YYYY-MM')`);
    } else if (type === "records_by_tag") {
      const tagId = config.tagId as number;
      const linked = await db
        .select({ recordId: recordTagsTable.recordId })
        .from(recordTagsTable)
        .where(eq(recordTagsTable.tagId, tagId));
      const ids = linked.map((r) => r.recordId);
      data = ids.length > 0
        ? await db
            .select()
            .from(recordsTable)
            .where(inArray(recordsTable.id, ids))
            .orderBy(desc(recordsTable.createdAt))
        : [];
    } else {
      return void res.status(400).json({ error: `Unknown report type: ${type}` });
    }

    res.json({ report, data });
  },
);

export default router;
