import { Router, type IRouter } from "express";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { recordViewsTable } from "@workspace/db/schema";
import { requireAuth } from "../middlewares/auth";
import { z } from "zod";

const router: IRouter = Router();

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Date must be a valid YYYY-MM-DD calendar date");

const filtersSchema = z.object({
  source: z.enum(["web_form", "mobile", "api"]).optional(),
  tagId: z.number().int().positive().max(2_147_483_647).optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  assigneeId: z.string().min(1).max(200).optional(),
  priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
  deadlineStatus: z.enum(["none", "upcoming", "due_soon", "overdue", "closed"]).optional(),
}).strict();

const createRecordViewSchema = z.object({
  name: z.string().trim().min(1).max(100),
  filters: filtersSchema,
}).strict();

const updateRecordViewSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  filters: filtersSchema.optional(),
}).strict().refine((value) => Object.keys(value).length > 0);

function parseId(value: string | string[]): number | null {
  const id = Number(Array.isArray(value) ? value[0] : value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

router.get("/record-views", requireAuth, async (req, res): Promise<void> => {
  const views = await db
    .select()
    .from(recordViewsTable)
    .where(eq(recordViewsTable.ownerId, req.userId!))
    .orderBy(desc(recordViewsTable.updatedAt), desc(recordViewsTable.id));
  res.json(views);
});

router.post("/record-views", requireAuth, async (req, res): Promise<void> => {
  const parsed = createRecordViewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const [view] = await db
    .insert(recordViewsTable)
    .values({ ...parsed.data, ownerId: req.userId! })
    .returning();
  res.status(201).json(view);
});

router.put("/record-views/:id", requireAuth, async (req, res): Promise<void> => {
  const id = parseId(req.params.id);
  if (id === null) {
    res.status(400).json({ error: "Invalid record view id" });
    return;
  }
  const parsed = updateRecordViewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const [view] = await db
    .update(recordViewsTable)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(and(
      eq(recordViewsTable.id, id),
      eq(recordViewsTable.ownerId, req.userId!),
    ))
    .returning();
  if (!view) {
    res.status(404).json({ error: "Record view not found" });
    return;
  }
  res.json(view);
});

router.delete("/record-views/:id", requireAuth, async (req, res): Promise<void> => {
  const id = parseId(req.params.id);
  if (id === null) {
    res.status(400).json({ error: "Invalid record view id" });
    return;
  }

  const [view] = await db
    .delete(recordViewsTable)
    .where(and(
      eq(recordViewsTable.id, id),
      eq(recordViewsTable.ownerId, req.userId!),
    ))
    .returning({ id: recordViewsTable.id });
  if (!view) {
    res.status(404).json({ error: "Record view not found" });
    return;
  }
  res.json({ success: true });
});

export default router;
