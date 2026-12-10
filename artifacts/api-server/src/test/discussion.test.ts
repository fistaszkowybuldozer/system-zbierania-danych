import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import express, { type Request } from "express";
import { eq, inArray } from "drizzle-orm";
import {
  db,
  casesTable,
  discussionCommentsTable,
  discussionCommentHistoryTable,
  discussionMentionsTable,
  caseWorkingNotesTable,
  caseWorkingNoteHistoryTable,
  recordsTable,
  rolesTable,
  usersTable,
  workspaceAccessRulesTable,
  workspaceMembersTable,
  workspacesTable,
} from "@workspace/db";
import router from "../routes";
import { createRequireAuth } from "../middlewares/auth";
import { verifyWorkspaceSecurity } from "../lib/workspace-security";

test("discussion enforces context access, authorship, idempotency, revisions, pagination and mention privacy", async () => {
  await verifyWorkspaceSecurity();
  const suffix = randomUUID();
  const roles = await db.select().from(rolesTable);
  const roleIds = ["administrator", "operator", "viewer"].map((name) => {
    const role = roles.find((candidate) => candidate.name === name);
    assert.ok(role);
    return role.id;
  });
  const users = await db.insert(usersTable).values([
    { id: `discussion-admin-${suffix}`, email: `admin-${suffix}@example.test`, firstName: "Admin" },
    { id: `discussion-operator-${suffix}`, email: `operator-${suffix}@example.test`, firstName: "Operator" },
    { id: `discussion-viewer-${suffix}`, email: `viewer-${suffix}@example.test`, firstName: "Viewer" },
  ].map((user, index) => ({ ...user, roleId: roleIds[index] }))).returning();
  const [workspace] = await db.insert(workspacesTable).values({ name: `Discussion ${suffix}` }).returning();
  await db.insert(workspaceMembersTable).values(users.map((user, index) => ({
    workspaceId: workspace.id,
    userId: user.id,
    role: ["administrator", "operator", "viewer"][index] as "administrator" | "operator" | "viewer",
  })));
  const [record] = await db.insert(recordsTable).values({
    workspaceId: workspace.id,
    title: `Restricted record ${suffix}`,
    content: "Private body",
    source: "api",
    createdBy: users[1].id,
  }).returning();
  const [caseRow] = await db.insert(casesTable).values({
    workspaceId: workspace.id,
    subject: `Case ${suffix}`,
    description: "Original description",
    notes: "Existing case notes remain untouched",
  }).returning();
  const [rule] = await db.insert(workspaceAccessRulesTable).values({
    workspaceId: workspace.id,
    name: `Operator-only ${suffix}`,
    targetType: "record",
    targetId: record.id,
    grants: [{ kind: "user", id: users[1].id, write: false }],
  }).returning();

  const app = express();
  app.use(express.json());
  app.use(createRequireAuth({ readAuth: ((req: Request) => {
    const user = users.find((candidate) => candidate.id === req.get("x-test-user"));
    return user ? { userId: user.id, sessionClaims: { email: user.email } } : null;
  }) as never }));
  app.use("/api", router);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({
      error: String((error as Error)?.message ?? error),
      cause: String((error as Error & { cause?: unknown })?.cause ?? ""),
    });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const request = async (
    actorIndex: number,
    path: string,
    method = "GET",
    body?: unknown,
  ) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
      method,
      headers: {
        "x-test-user": users[actorIndex].id,
        "X-Workspace-Id": String(workspace.id),
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() as any };
  };
  const create = (
    actorIndex: number,
    entityType: "case" | "record",
    entityId: number,
    content: string,
    options: { parentId?: number | null; mentions?: string[]; requestId?: string } = {},
  ) => request(actorIndex, `/discussion/${entityType}/${entityId}`, "POST", {
    content,
    parentId: options.parentId ?? null,
    clientRequestId: options.requestId ?? randomUUID(),
    mentionedUserIds: options.mentions ?? [],
  });

  try {
    const deniedDetail = await request(2, `/discussion/record/${record.id}`);
    assert.equal(deniedDetail.status, 404);
    assert.equal((await request(2, `/discussion/record/${record.id}/mention-candidates?query=viewer`)).status, 404);

    const candidates = await request(1, `/discussion/record/${record.id}/mention-candidates?query=admin`);
    assert.equal(candidates.status, 200);
    assert.deepEqual(candidates.data.map((candidate: { userId: string }) => candidate.userId), [users[0].id]);
    const deniedCandidate = await request(1, `/discussion/record/${record.id}/mention-candidates?query=viewer`);
    assert.deepEqual(deniedCandidate.data, []);

    const requestId = randomUUID();
    const original = await create(1, "record", record.id, "Oznaczenie @Admin <img onerror=alert(1)>", {
      mentions: [users[0].id],
      requestId,
    });
    assert.equal(original.status, 201, JSON.stringify(original.data));
    assert.equal(original.data.content, "Oznaczenie @Admin <img onerror=alert(1)>");
    const retried = await create(1, "record", record.id, "Oznaczenie @Admin <img onerror=alert(1)>", {
      mentions: [users[0].id],
      requestId,
    });
    assert.equal(retried.status, 201);
    assert.equal(retried.data.id, original.data.id);
    assert.equal((await db.select().from(discussionMentionsTable).where(eq(discussionMentionsTable.commentId, original.data.id))).length, 1);
    assert.equal((await create(1, "record", record.id, "No visible mention", { mentions: [users[0].id] })).status, 400);

    const caseCandidates = await request(0, `/discussion/case/${caseRow.id}/mention-candidates?query=viewer`);
    assert.equal(caseCandidates.status, 200);
    assert.equal(caseCandidates.data[0].userId, users[2].id);
    const unauthorizedEditor = await request(0, `/discussion/comments/${original.data.id}`, "PATCH", {
      content: "Not the author",
      expectedVersion: original.data.version,
    });
    assert.equal(unauthorizedEditor.status, 404);

    const edited = await request(1, `/discussion/comments/${original.data.id}`, "PATCH", {
      content: "Edited @Admin safely",
      expectedVersion: original.data.version,
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.data));
    assert.equal(edited.data.version, original.data.version + 1);
    assert.equal((await db.select().from(discussionCommentHistoryTable)
      .where(eq(discussionCommentHistoryTable.commentId, original.data.id))).length, 1);
    assert.equal((await request(1, `/discussion/comments/${original.data.id}`, "PATCH", {
      content: "Stale edit",
      expectedVersion: original.data.version,
    })).status, 409);

    const root = await create(2, "case", caseRow.id, "Pierwszy wpis");
    assert.equal(root.status, 201, JSON.stringify(root.data));
    const reply = await create(2, "case", caseRow.id, "Odpowiedź", { parentId: root.data.id });
    assert.equal(reply.status, 201, JSON.stringify(reply.data));
    const pageOne = await request(2, `/discussion/case/${caseRow.id}?limit=1&offset=0`);
    const pageTwo = await request(2, `/discussion/case/${caseRow.id}?limit=1&offset=1`);
    assert.equal(pageOne.data.total, 2);
    assert.equal(pageOne.data.entries.length, 1);
    assert.equal(pageTwo.data.entries.length, 1);
    assert.notEqual(pageOne.data.entries[0].id, pageTwo.data.entries[0].id);
    assert.equal((await create(2, "case", caseRow.id, "Reply to reply", { parentId: reply.data.id })).status, 404);

    const beforeNote = await request(2, `/cases/${caseRow.id}/working-note`);
    assert.equal(beforeNote.data.note.version, 0);
    const savedNote = await request(2, `/cases/${caseRow.id}/working-note`, "PUT", {
      content: "Private work note",
      expectedVersion: 0,
    });
    assert.equal(savedNote.status, 200, JSON.stringify(savedNote.data));
    assert.equal(savedNote.data.note.version, 1);
    assert.equal(savedNote.data.history.length, 1);
    assert.equal((await request(2, `/cases/${caseRow.id}/working-note`, "PUT", {
      content: "Stale note overwrite",
      expectedVersion: 0,
    })).status, 409);
    assert.equal((await request(2, `/cases/${caseRow.id}`)).data.case.description, "Original description");
    assert.equal((await request(2, `/cases/${caseRow.id}`)).data.case.notes, "Existing case notes remain untouched");
    assert.equal((await db.select().from(caseWorkingNoteHistoryTable)
      .where(eq(caseWorkingNoteHistoryTable.caseId, caseRow.id))).length, 1);

    const generated = await Promise.all(Array.from({ length: 21 }, (_, index) =>
      create(2, "case", caseRow.id, `Pagination row ${index}`)));
    assert.ok(generated.every((result) => result.status === 201));
    const firstPage = await request(2, `/discussion/case/${caseRow.id}?limit=20&offset=0`);
    const lastPage = await request(2, `/discussion/case/${caseRow.id}?limit=20&offset=20`);
    assert.equal(firstPage.data.total, 23);
    assert.equal(firstPage.data.entries.length, 20);
    assert.equal(lastPage.data.entries.length, 3);

    const markedDeleted = await request(2, `/discussion/comments/${root.data.id}?expectedVersion=${root.data.version}`, "DELETE");
    assert.equal(markedDeleted.status, 200, JSON.stringify(markedDeleted.data));
    assert.equal((await request(2, `/discussion/case/${caseRow.id}?limit=1&offset=22`)).data.entries[0].content, "Ta wypowiedź została usunięta.");
    assert.equal((await db.select().from(discussionCommentHistoryTable)
      .where(eq(discussionCommentHistoryTable.commentId, root.data.id))).length, 1);

    const adminNotifications = await request(0, "/notifications");
    assert.equal(adminNotifications.status, 200);
    assert.equal(adminNotifications.data.mentions.filter((mention: { commentId: number }) => mention.commentId === original.data.id).length, 1);
    const viewerNotifications = await request(2, "/notifications");
    assert.equal(viewerNotifications.data.mentions.some((mention: { commentId: number }) => mention.commentId === original.data.id), false);
    const operatorMention = await create(0, "record", record.id, "Oznaczenie @Operator", {
      mentions: [users[1].id],
    });
    assert.equal(operatorMention.status, 201, JSON.stringify(operatorMention.data));
    assert.equal((await request(1, "/notifications")).data.mentions
      .some((mention: { commentId: number }) => mention.commentId === operatorMention.data.id), true);

    await db.update(workspaceAccessRulesTable).set({ grants: [] })
      .where(eq(workspaceAccessRulesTable.id, rule.id));
    assert.equal((await request(1, `/discussion/record/${record.id}`)).status, 404);
    assert.equal((await request(1, `/discussion/comments/${original.data.id}`, "PATCH", {
      content: "No longer authorized",
      expectedVersion: edited.data.version,
    })).status, 404);
    assert.equal((await request(1, "/notifications")).data.mentions
      .some((mention: { commentId: number }) => mention.commentId === operatorMention.data.id), false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const commentIds = await db.select({ id: discussionCommentsTable.id })
      .from(discussionCommentsTable).where(eq(discussionCommentsTable.workspaceId, workspace.id));
    const ids = commentIds.map((comment) => comment.id);
    if (ids.length) {
      await db.delete(discussionMentionsTable).where(inArray(discussionMentionsTable.commentId, ids));
      await db.delete(discussionCommentHistoryTable).where(inArray(discussionCommentHistoryTable.commentId, ids));
    }
    await db.delete(caseWorkingNoteHistoryTable).where(eq(caseWorkingNoteHistoryTable.workspaceId, workspace.id));
    await db.delete(caseWorkingNotesTable).where(eq(caseWorkingNotesTable.workspaceId, workspace.id));
    await db.delete(discussionCommentsTable).where(eq(discussionCommentsTable.workspaceId, workspace.id));
    await db.delete(workspaceAccessRulesTable).where(eq(workspaceAccessRulesTable.id, rule.id));
    await db.delete(casesTable).where(eq(casesTable.id, caseRow.id));
    await db.delete(recordsTable).where(eq(recordsTable.id, record.id));
    await db.delete(workspaceMembersTable).where(eq(workspaceMembersTable.workspaceId, workspace.id));
    await db.delete(workspacesTable).where(eq(workspacesTable.id, workspace.id));
    await db.delete(usersTable).where(inArray(usersTable.id, users.map((user) => user.id)));
  }
});
