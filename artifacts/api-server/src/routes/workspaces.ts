import { Router, type Request, type Response, type NextFunction } from "express";
import { db, workspacesTable as spaces, workspaceMembersTable as members, workspaceGroupsTable as groups,
  workspaceAccessRulesTable as rules, usersTable, recordsTable } from "@workspace/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { CreateWorkspaceBody, RenameWorkspaceBody, SaveWorkspaceMemberBody, CreateWorkspaceGroupBody,
  CreateWorkspaceAccessRuleBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/auth";

const router = Router();
router.use("/workspaces", requireAuth);
const wid = (req: Request) => Number(req.params.workspaceId);
const error = (res: Response, status: number, message: string) => { res.status(status).json({ error: message }); };
const bumpAccess = (workspaceId: number) => db.update(spaces)
  .set({ accessRevision: sql`${spaces.accessRevision}+1` }).where(eq(spaces.id, workspaceId));
async function admin(req: Request, res: Response, next: NextFunction) {
  const id = wid(req);
  if (!Number.isSafeInteger(id) || id < 1) return error(res, 404, "Not found");
  const [member] = await db.select().from(members).where(and(eq(members.workspaceId, id), eq(members.userId, req.userId!)));
  // A global administrator can recover a workspace without enrolling themselves.
  if (req.globalRole !== "administrator" && member?.role !== "administrator") return error(res, 404, "Not found");
  const [workspace] = await db.select().from(spaces).where(eq(spaces.id, id));
  if (!workspace) return error(res, 404, "Not found");
  next();
}

router.get("/workspaces", async (req, res) => {
  const workspaces = await db.select({ id: spaces.id, name: spaces.name, role: members.role, accessRevision: spaces.accessRevision }).from(members)
    .innerJoin(spaces, eq(members.workspaceId, spaces.id)).where(eq(members.userId, req.userId!)).orderBy(spaces.name);
  res.json({ workspaces, globalAdministrator: req.globalRole === "administrator" });
});
router.post("/workspaces", async (req, res) => {
  if (req.globalRole !== "administrator") return error(res, 403, "Forbidden");
  const parsed = CreateWorkspaceBody.safeParse(req.body);
  if (!parsed.success || !parsed.data.name.trim()) return error(res, 400, "Invalid workspace");
  const workspace = await db.transaction(async (tx) => {
    const [created] = await tx.insert(spaces).values({ name: parsed.data.name.trim() }).returning();
    await tx.insert(members).values({ workspaceId: created.id, userId: req.userId!, role: "administrator" });
    return created;
  });
  res.status(201).json({ ...workspace, role: "administrator" });
});
router.patch("/workspaces/:workspaceId", admin, async (req, res) => {
  const parsed = RenameWorkspaceBody.safeParse(req.body);
  if (!parsed.success || !parsed.data.name.trim()) return error(res, 400, "Invalid workspace");
  const [workspace] = await db.update(spaces).set({ name: parsed.data.name.trim() }).where(eq(spaces.id, wid(req))).returning();
  res.json({ ...workspace, role: "administrator" });
});
router.get("/workspaces/:workspaceId/members", admin, async (req, res) => {
  res.json(await db.select({ userId: members.userId, email: usersTable.email, role: members.role })
    .from(members).innerJoin(usersTable, eq(members.userId, usersTable.id)).where(eq(members.workspaceId, wid(req))).orderBy(usersTable.email));
});

// Serialize membership edits with workspace row locks, including last-admin checks.
router.put("/workspaces/:workspaceId/members", admin, async (req, res) => {
  const parsed = SaveWorkspaceMemberBody.safeParse(req.body);
  if (!parsed.success) return error(res, 400, "Invalid membership");
  const [user] = await db.select({ id: usersTable.id }).from(usersTable)
    .where(sql`lower(${usersTable.email})=lower(${parsed.data.email.trim()})`);
  if (!user) return error(res, 400, "Użytkownik musi najpierw zalogować się do aplikacji.");
  const saved = await db.transaction(async (tx) => {
    await tx.select().from(spaces).where(eq(spaces.id, wid(req))).for("update");
    const existing = await tx.select().from(members).where(eq(members.workspaceId, wid(req)));
    if (parsed.data.role !== "administrator" && existing.find((m) => m.userId === user.id)?.role === "administrator"
      && existing.filter((m) => m.role === "administrator").length === 1) return false;
    await tx.insert(members).values({ workspaceId: wid(req), userId: user.id, role: parsed.data.role })
      .onConflictDoUpdate({ target: [members.workspaceId, members.userId], set: { role: parsed.data.role } });
    await tx.update(spaces).set({ accessRevision: sql`${spaces.accessRevision}+1` }).where(eq(spaces.id, wid(req)));
    return true;
  });
  if (!saved) return error(res, 409, "Nie można odebrać uprawnień ostatniemu administratorowi.");
  res.json({ success: true });
});
router.delete("/workspaces/:workspaceId/members/:userId", admin, async (req, res) => {
  const userId = String(req.params.userId);
  const saved = await db.transaction(async (tx) => {
    await tx.select().from(spaces).where(eq(spaces.id, wid(req))).for("update");
    const existing = await tx.select().from(members).where(eq(members.workspaceId, wid(req)));
    if (existing.find((m) => m.userId === userId)?.role === "administrator"
      && existing.filter((m) => m.role === "administrator").length === 1) return false;
    await tx.delete(members).where(and(eq(members.workspaceId, wid(req)), eq(members.userId, userId)));
    // A later re-enrolment must not silently resurrect old group grants.
    await tx.update(groups).set({ userIds: sql`array_remove(${groups.userIds},${userId})` }).where(eq(groups.workspaceId, wid(req)));
    await tx.update(spaces).set({ accessRevision: sql`${spaces.accessRevision}+1` }).where(eq(spaces.id, wid(req)));
    return true;
  });
  if (!saved) return error(res, 409, "Nie można usunąć ostatniego administratora.");
  res.json({ success: true });
});
router.get("/workspaces/:workspaceId/groups", admin, async (req, res) => {
  res.json(await db.select().from(groups).where(eq(groups.workspaceId, wid(req))).orderBy(groups.name));
});
async function saveGroup(req: Request, res: Response) {
  const parsed = CreateWorkspaceGroupBody.safeParse(req.body);
  if (!parsed.success || !parsed.data.name.trim()) return error(res, 400, "Invalid group");
  const users = await db.select({ userId: members.userId }).from(members).where(eq(members.workspaceId, wid(req)));
  if (parsed.data.userIds.some((id) => !users.some((u) => u.userId === id))) return error(res, 400, "Invalid members");
  const values = { ...parsed.data, name: parsed.data.name.trim(), userIds: [...new Set(parsed.data.userIds)], workspaceId: wid(req) };
  const [group] = req.params.groupId
    ? await db.update(groups).set(values).where(and(eq(groups.workspaceId, wid(req)), eq(groups.id, Number(req.params.groupId)))).returning()
    : await db.insert(groups).values(values).returning();
  if (!group) return error(res, 404, "Not found");
  await bumpAccess(wid(req));
  res.status(req.params.groupId ? 200 : 201).json(group);
}
router.post("/workspaces/:workspaceId/groups", admin, saveGroup);
router.put("/workspaces/:workspaceId/groups/:groupId", admin, saveGroup);
router.delete("/workspaces/:workspaceId/groups/:groupId", admin, async (req, res) => {
  await db.delete(groups).where(and(eq(groups.workspaceId, wid(req)), eq(groups.id, Number(req.params.groupId))));
  await bumpAccess(wid(req));
  res.json({ success: true });
});
router.get("/workspaces/:workspaceId/access-rules", admin, async (req, res) => {
  res.json(await db.select().from(rules).where(eq(rules.workspaceId, wid(req))).orderBy(rules.id));
});
async function saveRule(req: Request, res: Response) {
  const parsed = CreateWorkspaceAccessRuleBody.safeParse(req.body);
  if (!parsed.success || !parsed.data.name.trim()) return error(res, 400, "Invalid rule");
  const data = parsed.data;
  const ids = [...new Set(data.targetType === "record" ? [data.targetId] : data.recordIds)];
  if (!ids.length || ids.some((id) => !Number.isInteger(id) || id < 1)) return error(res, 400, "Invalid records");
  const valid = await db.select({ id: recordsTable.id }).from(recordsTable)
    .where(and(eq(recordsTable.workspaceId, wid(req)), inArray(recordsTable.id, ids)));
  if (valid.length !== ids.length) return error(res, 400, "Invalid records");
  const users = await db.select({ id: members.userId }).from(members).where(eq(members.workspaceId, wid(req)));
  const userGroups = await db.select({ id: groups.id }).from(groups).where(eq(groups.workspaceId, wid(req)));
  if (data.grants.some((g) => g.kind === "user" ? !users.some((u) => u.id === g.id) : !userGroups.some((u) => String(u.id) === g.id))) {
    return error(res, 400, "Invalid grants");
  }
  const values = { ...data, name: data.name.trim(), recordIds: data.targetType === "collection" ? ids : [], workspaceId: wid(req) };
  const [rule] = req.params.ruleId
    ? await db.update(rules).set(values).where(and(eq(rules.workspaceId, wid(req)), eq(rules.id, Number(req.params.ruleId)))).returning()
    : await db.insert(rules).values(values).returning();
  if (!rule) return error(res, 404, "Not found");
  await bumpAccess(wid(req));
  res.status(req.params.ruleId ? 200 : 201).json(rule);
}
router.post("/workspaces/:workspaceId/access-rules", admin, saveRule);
router.put("/workspaces/:workspaceId/access-rules/:ruleId", admin, saveRule);
router.delete("/workspaces/:workspaceId/access-rules/:ruleId", admin, async (req, res) => {
  await db.delete(rules).where(and(eq(rules.workspaceId, wid(req)), eq(rules.id, Number(req.params.ruleId))));
  await bumpAccess(wid(req));
  res.json({ success: true });
});
export default router;
