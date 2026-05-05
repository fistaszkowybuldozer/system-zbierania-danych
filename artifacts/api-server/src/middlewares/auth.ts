import { Request, Response, NextFunction } from "express";
import { getAuth } from "@clerk/express";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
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
    const email =
      (auth.sessionClaims?.email as string) ??
      `${clerkUserId}@unknown.clerk`;
    await db.insert(usersTable).values({
      id: clerkUserId,
      email,
      role: "viewer",
    });
    req.userId = clerkUserId;
    req.userRole = "viewer";
  } else {
    req.userId = clerkUserId;
    req.userRole = existing[0].role as UserRole;
  }

  next();
};

export const requireRole = (roles: UserRole[]) => {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.userRole || !roles.includes(req.userRole)) {
      res.status(403).json({ error: "Forbidden: insufficient role" });
      return;
    }
    next();
  };
};
