import { Request, Response, NextFunction } from "express";
import { getAuth } from "@clerk/express";
import { db } from "@workspace/db";
import { usersTable, rolesTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";

export type UserRole = "administrator" | "operator" | "viewer";

declare global {
  namespace Express {
    interface Request {
      userId?: string;
      userRole?: UserRole;
    }
  }
}

/**
 * Look up the role name for a given roleId from the roles table.
 */
async function getRoleName(roleId: number): Promise<UserRole> {
  const [role] = await db
    .select({ name: rolesTable.name })
    .from(rolesTable)
    .where(eq(rolesTable.id, roleId))
    .limit(1);
  return (role?.name as UserRole) ?? "viewer";
}

/**
 * Get the viewer role id (default role for new users).
 */
async function getViewerRoleId(): Promise<number> {
  const [role] = await db
    .select({ id: rolesTable.id })
    .from(rolesTable)
    .where(eq(rolesTable.name, "viewer"))
    .limit(1);
  return role?.id ?? 3;
}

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

  const existing = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, clerkUserId))
    .limit(1);

  if (existing.length === 0) {
    // First login: create with viewer role
    const email =
      (auth.sessionClaims?.email as string) ??
      `${clerkUserId}@unknown.clerk`;
    const viewerRoleId = await getViewerRoleId();
    await db.insert(usersTable).values({
      id: clerkUserId,
      email,
      roleId: viewerRoleId,
    });
    req.userId = clerkUserId;
    req.userRole = "viewer";
  } else {
    req.userId = clerkUserId;
    req.userRole = await getRoleName(existing[0].roleId);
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
