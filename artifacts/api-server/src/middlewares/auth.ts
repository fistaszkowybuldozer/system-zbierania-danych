import { Request, Response, NextFunction } from "express";
import { getAuth } from "@clerk/express";
import { db } from "@workspace/db";
import { usersTable, rolesTable, workspaceMembersTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { logger } from "../lib/logger";
import {
  syncAuthenticatedUserRole,
  type AuthRoleRepository,
  type UserRole,
} from "../lib/role-management";

declare global {
  namespace Express {
    interface Request {
      userId?: string;
      userRole?: UserRole;
      integrationId?: string;
      integrationScopes?: import("@workspace/db/schema").IntegrationScope[];
    }
  }
}

type AuthDatabase = Pick<typeof db, "insert" | "select">;

function createAuthRoleRepository(database: AuthDatabase): AuthRoleRepository {
  return {
    async getUserRoleId(userId) {
      const [user] = await database
        .select({ roleId: usersTable.roleId })
        .from(usersTable)
        .where(eq(usersTable.id, userId))
        .limit(1);
      return user?.roleId ?? null;
    },
    async getRoleNameById(roleId) {
      const [role] = await database
        .select({ name: rolesTable.name })
        .from(rolesTable)
        .where(eq(rolesTable.id, roleId))
        .limit(1);
      return role?.name ?? null;
    },
    async getRoleIdByName(roleName) {
      const [role] = await database
        .select({ id: rolesTable.id })
        .from(rolesTable)
        .where(eq(rolesTable.name, roleName))
        .limit(1);
      return role?.id ?? null;
    },
    async createUser(input) {
      await database.insert(usersTable).values(input);
      // Only a newly created identity is enrolled. Never restore revoked membership.
      await database.insert(workspaceMembersTable).values({
        userId: input.id, workspaceId: 1, role: "viewer",
      });
    },
  };
}

/**
 * Middleware that verifies the Clerk session and lazily syncs the user
 * to the local users table on first request.
 */
export function createRequireAuth(
  options: {
    database?: AuthDatabase;
    readAuth?: typeof getAuth;
  } = {},
) {
  const database = options.database ?? db;
  const roleRepository = createAuthRoleRepository(database);
  const readAuth = options.readAuth ?? getAuth;

  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.userId) { next(); return; }
    const auth = readAuth(req);
    const clerkUserId = auth?.userId;

    if (!clerkUserId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    try {
      const email =
        (auth.sessionClaims?.email as string) ?? `${clerkUserId}@unknown.clerk`;
      const user = await syncAuthenticatedUserRole(roleRepository, {
        id: clerkUserId,
        email,
      });
      req.userId = user.userId;
      req.userRole = user.role;
      req.globalRole = user.role;
    } catch (err) {
      logger.error(
        { err },
        "Auth middleware DB error — roles may not be seeded",
      );
      res.status(503).json({
        error:
          "Service unavailable: role configuration is missing. Contact an administrator.",
      });
      return;
    }

    next();
  };
}

export const requireAuth = createRequireAuth();

/**
 * Middleware factory that checks the user has one of the required roles.
 * Must be used after requireAuth.
 */
export const requireRole = (roles: UserRole[]) => {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.userRole || !roles.includes(req.userRole)) {
      res.status(403).json({ error: "Forbidden: insufficient role" });
      return;
    }
    next();
  };
};
