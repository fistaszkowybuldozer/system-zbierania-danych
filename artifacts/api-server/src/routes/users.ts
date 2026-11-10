import { Router, type IRouter } from "express";
import { db, workspaceContext } from "@workspace/db";
import { usersTable, rolesTable, workspaceMembersTable } from "@workspace/db/schema";
import { and, eq } from "drizzle-orm";
import { requireAuth, requireRole } from "../middlewares/auth";
import {
  updateUserRole as applyUserRole,
  type UserRoleUpdateRepository,
} from "../lib/role-management";

const router: IRouter = Router();

type RoleUpdateExecutor = Pick<typeof db, "select" | "update">;

type RoleUpdateResult =
  | { status: 200; body: Record<string, unknown> }
  | { status: 400; body: { error: string } }
  | { status: 404; body: { error: string } };

function createUserRoleUpdateRepository(
  executor: RoleUpdateExecutor,
): UserRoleUpdateRepository {
  return {
    async getRoleIdByName(roleName) {
      const [role] = await executor
        .select({ id: rolesTable.id })
        .from(rolesTable)
        .where(eq(rolesTable.name, roleName))
        .limit(1);
      return role?.id ?? null;
    },
    async updateUserRole(userId, roleId) {
      const updated = await executor
        .update(usersTable)
        .set({ roleId, updatedAt: new Date() })
        .where(eq(usersTable.id, userId))
        .returning({ id: usersTable.id });
      const [role] = await executor.select({ name: rolesTable.name }).from(rolesTable).where(eq(rolesTable.id, roleId));
      if (updated.length && role && ["administrator", "operator", "viewer"].includes(role.name)) {
        // Preserve the legacy role editor's effect in the legacy workspace.
        // UPDATE only: a role change must never resurrect revoked membership.
        await executor.update(workspaceMembersTable).set({ role: role.name as "administrator" | "operator" | "viewer" })
          .where(and(eq(workspaceMembersTable.userId, userId), eq(workspaceMembersTable.workspaceId, 1)));
      }
      return updated.length > 0;
    },
  };
}

/**
 * Validate and apply a role change. Kept separate from the HTTP handler so the
 * accepted role set and "invalid input does not mutate" behavior can be tested.
 */
export async function updateUserRole(
  userId: string,
  input: unknown,
  executor: RoleUpdateExecutor = db,
): Promise<RoleUpdateResult> {
  const requestedRole =
    typeof input === "object" && input !== null && "role" in input
      ? input.role
      : undefined;
  const result = await applyUserRole(
    createUserRoleUpdateRepository(executor),
    userId,
    requestedRole,
  );

  if (result.status === "invalid-role") {
    return { status: 400, body: { error: "Invalid role" } };
  }
  if (result.status === "role-not-found") {
    return { status: 400, body: { error: "Role not found in database" } };
  }
  if (result.status === "user-not-found") {
    return { status: 404, body: { error: "User not found" } };
  }

  const [user] = await executor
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

  if (!user) {
    return { status: 404, body: { error: "User not found" } };
  }
  return { status: 200, body: user };
}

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
  res.json({ ...user, role: req.userRole });
});

// GET /users — list all users with role names (admin only)
router.get(
  "/users",
  requireAuth,
  async (req, res) => {
    if (req.globalRole !== "administrator") return void res.status(403).json({ error: "Forbidden" });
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
  },
);

// PUT /users/:id/role — change user role by name (admin only)
router.put(
  "/users/:id/role",
  requireAuth,
  async (req, res) => {
    if (req.globalRole !== "administrator") return void res.status(403).json({ error: "Forbidden" });
    const userId = String(req.params.id);
    // Global account administration is never delegated to a workspace admin.
    const result = await workspaceContext.exit(() => updateUserRole(userId, req.body));
    res.status(result.status).json(result.body);
  },
);

export default router;
