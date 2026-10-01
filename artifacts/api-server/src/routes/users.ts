import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { usersTable, rolesTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/auth";
import {
  updateUserRole,
  type UserRoleUpdateRepository,
} from "../lib/role-management";

const router: IRouter = Router();

const userRoleUpdateRepository: UserRoleUpdateRepository = {
  async getRoleIdByName(roleName) {
    const [role] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, roleName))
      .limit(1);
    return role?.id ?? null;
  },
  async updateUserRole(userId, roleId) {
    const updated = await db
      .update(usersTable)
      .set({ roleId, updatedAt: new Date() })
      .where(eq(usersTable.id, userId))
      .returning({ id: usersTable.id });
    return updated.length > 0;
  },
};

// GET /users/me — current user info with role name
router.get("/users/me", requireAuth, async (req, res) => {
  const [user] = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
      role: rolesTable.name,
      roleId: usersTable.roleId,
      createdAt: usersTable.createdAt,
      updatedAt: usersTable.updatedAt,
    })
    .from(usersTable)
    .innerJoin(rolesTable, eq(usersTable.roleId, rolesTable.id))
    .where(eq(usersTable.id, req.userId!))
    .limit(1);
  if (!user) return void res.status(404).json({ error: "User not found" });
  res.json(user);
});

// GET /users — list all users with role names (admin only)
router.get("/users", requireAuth, requireRole(["administrator"]), async (_req, res) => {
  const users = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
      role: rolesTable.name,
      roleId: usersTable.roleId,
      createdAt: usersTable.createdAt,
      updatedAt: usersTable.updatedAt,
    })
    .from(usersTable)
    .innerJoin(rolesTable, eq(usersTable.roleId, rolesTable.id))
    .orderBy(usersTable.createdAt);
  res.json(users);
});

// PUT /users/:id/role — change user role by name (admin only)
router.put(
  "/users/:id/role",
  requireAuth,
  requireRole(["administrator"]),
  async (req, res) => {
    const userId = String(req.params.id);
    const result = await updateUserRole(
      userRoleUpdateRepository,
      userId,
      req.body?.role,
    );
    if (result.status === "invalid-role") {
      return void res.status(400).json({ error: "Invalid role" });
    }
    if (result.status === "role-not-found") {
      return void res.status(400).json({ error: "Role not found in database" });
    }
    if (result.status === "user-not-found") {
      return void res.status(404).json({ error: "User not found" });
    }
    const [user] = await db
      .select({
        id: usersTable.id,
        email: usersTable.email,
        firstName: usersTable.firstName,
        lastName: usersTable.lastName,
        role: rolesTable.name,
        roleId: usersTable.roleId,
        createdAt: usersTable.createdAt,
        updatedAt: usersTable.updatedAt,
      })
      .from(usersTable)
      .innerJoin(rolesTable, eq(usersTable.roleId, rolesTable.id))
      .where(eq(usersTable.id, userId))
      .limit(1);
    res.json(user);
  },
);

export default router;
