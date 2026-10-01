import { Request, Response, NextFunction } from "express";
import { getAuth } from "@clerk/express";
import { db } from "@workspace/db";
import { usersTable, rolesTable } from "@workspace/db/schema";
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
    }
  }
}

const authRoleRepository: AuthRoleRepository = {
  async getUserRoleId(userId) {
    const [user] = await db
      .select({ roleId: usersTable.roleId })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    return user?.roleId ?? null;
  },
  async getRoleNameById(roleId) {
    const [role] = await db
      .select({ name: rolesTable.name })
      .from(rolesTable)
      .where(eq(rolesTable.id, roleId))
      .limit(1);
    return role?.name ?? null;
  },
  async getRoleIdByName(roleName) {
    const [role] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, roleName))
      .limit(1);
    return role?.id ?? null;
  },
  async createUser(input) {
    await db.insert(usersTable).values(input);
  },
};

/**
 * Middleware that verifies the Clerk session and lazily syncs the user
 * to the local users table on first request.
 */
export const requireAuth = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const auth = getAuth(req);
  const clerkUserId = auth?.userId;

  if (!clerkUserId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const email =
      (auth.sessionClaims?.email as string) ??
      `${clerkUserId}@unknown.clerk`;
    const user = await syncAuthenticatedUserRole(authRoleRepository, {
      id: clerkUserId,
      email,
    });
    req.userId = user.userId;
    req.userRole = user.role;
  } catch (err) {
    logger.error({ err }, "Auth middleware DB error — roles may not be seeded");
    res.status(503).json({
      error: "Service unavailable: role configuration is missing. Contact an administrator.",
    });
    return;
  }

  next();
};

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
