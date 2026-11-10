import type { Request, Response, NextFunction } from "express";
import { db, runInWorkspace, workspaceMembersTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { isUserRole } from "../lib/role-management";

declare global {
  namespace Express {
    interface Request {
      workspaceId?: number;
      globalRole?: import("../lib/role-management").UserRole;
    }
  }
}

export async function requireWorkspace(req: Request, res: Response, next: NextFunction) {
  const raw = req.get("X-Workspace-Id") ?? "1";
  const workspaceId = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(workspaceId) || workspaceId > 2147483647) {
    res.status(400).json({ error: "Invalid workspace" }); return;
  }
  const [member] = await db.select({ role: workspaceMembersTable.role }).from(workspaceMembersTable)
    .where(and(eq(workspaceMembersTable.userId, req.userId!), eq(workspaceMembersTable.workspaceId, workspaceId)));
  if (!member || !isUserRole(member.role)) {
    res.status(403).json({ error: "Workspace access denied" }); return;
  }
  req.workspaceId = workspaceId;
  req.userRole = member.role;
  runInWorkspace({ userId: req.userId!, workspaceId }, next);
}
