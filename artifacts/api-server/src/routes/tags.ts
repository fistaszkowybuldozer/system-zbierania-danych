import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { tagsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/auth";
import { z } from "zod";

const router: IRouter = Router();

// GET /tags — list all tags (any authenticated user)
router.get("/tags", requireAuth, async (_req, res) => {
  const tags = await db.select().from(tagsTable).orderBy(tagsTable.name);
  res.json(tags);
});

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
    const [tag] = await db.insert(tagsTable).values(parsed.data).returning();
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
    const updated = await db
      .update(tagsTable)
      .set(parsed.data)
      .where(eq(tagsTable.id, Number(req.params.id)))
      .returning();
    if (updated.length === 0) return void res.status(404).json({ error: "Tag not found" });
    res.json(updated[0]);
  },
);

// DELETE /tags/:id — delete tag (admin only)
router.delete(
  "/tags/:id",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const deleted = await db
      .delete(tagsTable)
      .where(eq(tagsTable.id, Number(req.params.id)))
      .returning();
    if (deleted.length === 0) return void res.status(404).json({ error: "Tag not found" });
    res.json({ success: true });
  },
);

export default router;
