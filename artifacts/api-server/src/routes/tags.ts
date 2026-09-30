import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { entityHistoryTable, tagsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/auth";
import { z } from "zod";
import {
  diffEntityHistoryChanges,
  getAuditActorName,
  listEntityHistory,
} from "../lib/entity-history";

const router: IRouter = Router();
const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
});

function parseId(value: string | string[]) {
  const id = Number(Array.isArray(value) ? value[0] : value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// GET /tags — list all tags (any authenticated user)
router.get("/tags", requireAuth, async (_req, res) => {
  const tags = await db.select().from(tagsTable).orderBy(tagsTable.name);
  res.json(tags);
});

// GET /tags/history — recent history, including tags that no longer exist.
router.get(
  "/tags/history",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const parsed = historyQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return void res.status(400).json({ error: parsed.error.flatten() });
    }
    const response = await listEntityHistory(
      "tag",
      undefined,
      parsed.data.limit,
      parsed.data.offset,
    );
    res.json(response);
  },
);

// GET /tags/:id/history — history remains addressable after the tag is deleted.
router.get(
  "/tags/:id/history",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) return void res.status(400).json({ error: "Invalid tag id" });
    const parsed = historyQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return void res.status(400).json({ error: parsed.error.flatten() });
    }
    const response = await listEntityHistory(
      "tag",
      id,
      parsed.data.limit,
      parsed.data.offset,
    );
    res.json(response);
  },
);

// POST /tags — create tag (admin or operator)
router.post(
  "/tags",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const schema = z.object({
      name: z.string().min(1).max(100),
      color: z.string().optional().default("#6366f1"),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return void res.status(400).json({ error: parsed.error.flatten() });
    }
    const actorName = await getAuditActorName(req.userId);
    const tag = await db.transaction(async (tx) => {
      const [created] = await tx.insert(tagsTable).values(parsed.data).returning();
      const changes = diffEntityHistoryChanges(
        {},
        created,
        ["name", "color"],
      );
      await tx.insert(entityHistoryTable).values({
        entityType: "tag",
        entityId: created.id,
        entityName: created.name,
        action: "created",
        changes,
        userId: req.userId ?? null,
        actorName,
      });
      return created;
    });
    res.status(201).json(tag);
  },
);

// PUT /tags/:id — update tag (admin or operator)
router.put(
  "/tags/:id",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const schema = z.object({
      name: z.string().min(1).max(100).optional(),
      color: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return void res.status(400).json({ error: parsed.error.flatten() });
    }
    const id = parseId(req.params.id);
    if (id === null) return void res.status(400).json({ error: "Invalid tag id" });
    const actorName = await getAuditActorName(req.userId);
    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(tagsTable)
        .where(eq(tagsTable.id, id))
        .for("update");
      if (!existing) return null;

      const nextValues = { ...existing, ...parsed.data };
      const changes = diffEntityHistoryChanges(existing, nextValues, ["name", "color"]);
      if (!changes) return existing;

      const [next] = await tx
        .update(tagsTable)
        .set(parsed.data)
        .where(eq(tagsTable.id, id))
        .returning();
      await tx.insert(entityHistoryTable).values({
        entityType: "tag",
        entityId: next.id,
        entityName: next.name,
        action: "updated",
        changes,
        userId: req.userId ?? null,
        actorName,
      });
      return next;
    });
    if (!updated) return void res.status(404).json({ error: "Tag not found" });
    res.json(updated);
  },
);

// DELETE /tags/:id — delete tag (admin only)
router.delete(
  "/tags/:id",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) return void res.status(400).json({ error: "Invalid tag id" });
    const actorName = await getAuditActorName(req.userId);
    const deleted = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(tagsTable)
        .where(eq(tagsTable.id, id))
        .for("update");
      if (!existing) return false;

      await tx.delete(tagsTable).where(eq(tagsTable.id, id));
      await tx.insert(entityHistoryTable).values({
        entityType: "tag",
        entityId: existing.id,
        entityName: existing.name,
        action: "deleted",
        changes: null,
        userId: req.userId ?? null,
        actorName,
      });
      return true;
    });
    if (!deleted) return void res.status(404).json({ error: "Tag not found" });
    res.json({ success: true });
  },
);

export default router;
