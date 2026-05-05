import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/auth";
import { z } from "zod";

const router: IRouter = Router();

// GET /users/me — current user info (must be before /users/:id pattern)
router.get("/users/me", requireAuth, async (req, res) => {
  const [user] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, req.userId!))
    .limit(1);
  if (!user) return void res.status(404).json({ error: "User not found" });
  res.json(user);
});

// GET /users — list all users (admin only)
router.get("/users", requireAuth, requireRole(["administrator"]), async (_req, res) => {
  const users = await db.select().from(usersTable).orderBy(usersTable.createdAt);
  res.json(users);
});

// PUT /users/:id/role — change user role (admin only)
router.put(
  "/users/:id/role",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const schema = z.object({ role: z.enum(["administrator", "operator", "viewer"]) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return void res.status(400).json({ error: "Invalid role" });
    }
    const userId = String(req.params.id);
    const updated = await db
      .update(usersTable)
      .set({ role: parsed.data.role, updatedAt: new Date() })
      .where(eq(usersTable.id, userId))
      .returning();
    if (updated.length === 0) {
      return void res.status(404).json({ error: "User not found" });
    }
    res.json(updated[0]);
  },
);

export default router;
