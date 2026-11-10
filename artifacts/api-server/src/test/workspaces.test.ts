import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import express, { type Request } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db, runInWorkspace, workspacesTable, workspaceMembersTable, workspaceGroupsTable, workspaceAccessRulesTable,
  recordsTable, tagsTable, recordHistoryTable, recordTagsTable, usersTable, rolesTable, reportDefinitionsTable,
  entityHistoryTable, recordCreationIdempotencyTable, bulkTagJobsTable, bulkTagJobRecordsTable,
  recordSourceAttachmentsTable, ocrJobsTable } from "@workspace/db";
import router from "../routes";
import { createRequireAuth } from "../middlewares/auth";
import { processNextBulkTagJob } from "../lib/bulkTagJobWorker";

test("workspace authorization covers HTTP reads, reports, history, files, roles, rules and revocation", async () => {
  const suffix = randomUUID();
  const ids = ["admin", "operator", "viewer", "outsider"].map((role) => `workspace-test-${role}-${suffix}`);
  const [adminId, operatorId, viewerId, outsiderId] = ids;
  const roles = await db.select().from(rolesTable);
  const users = ids.map((id, index) => ({ id, email: `${id}@example.test`,
    roleId: roles.find((r) => r.name === (index === 0 ? "administrator" : index === 1 ? "operator" : "viewer"))!.id }));
  await db.insert(usersTable).values(users);
  const spaces = await db.insert(workspacesTable).values([{ name: `A-${suffix}` }, { name: `B-${suffix}` }]).returning();
  const [a, b] = spaces;
  await db.insert(workspaceMembersTable).values([
    { userId: adminId, workspaceId: a.id, role: "administrator" },
    { userId: adminId, workspaceId: b.id, role: "administrator" },
    { userId: operatorId, workspaceId: a.id, role: "operator" },
    { userId: operatorId, workspaceId: b.id, role: "viewer" },
    { userId: viewerId, workspaceId: a.id, role: "viewer" },
  ]);
  const app = express();
  app.use(express.json());
  app.use(createRequireAuth({ readAuth: ((req: Request) => {
    const user = users.find((u) => u.id === req.get("x-test-user"));
    return user ? { userId: user.id, sessionClaims: { email: user.email } } : null;
  }) as never }));
  app.use("/api", router);
  // The production app has the same centralized auth/scope router; only Clerk's
  // credential verification is substituted, not membership or database policies.
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ error: String((error as Error)?.message ?? error), cause: String((error as Error)?.cause ?? "") });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const request = async (userId: string, workspaceId: number, path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
      method, headers: { "x-test-user": userId, "X-Workspace-Id": String(workspaceId), "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() as any };
  };
  const create = (user: string, space: number, title: string, tagIds: number[] = []) =>
    request(user, space, "/records", "POST", { title, content: "private body", source: "api", tagIds });
  try {
    const listed = await request(operatorId, a.id, "/workspaces");
    assert.deepEqual(new Set(listed.data.workspaces.map((s: any) => s.id)), new Set([a.id, b.id]));
    assert.equal((await request(outsiderId, a.id, "/records")).status, 403);
    assert.equal((await request(viewerId, b.id, "/records/1")).status, 403);
    const first = await create(operatorId, a.id, "Private in A");
    assert.equal(first.status, 201, JSON.stringify(first.data));
    const second = await create(adminId, b.id, "Private in B");
    assert.equal(second.status, 201, JSON.stringify(second.data));
    const rid = first.data.id;
    assert.equal((await request(operatorId, b.id, `/records/${rid}`)).status, 404);
    assert.equal((await request(operatorId, b.id, `/records/${rid}/source`)).status, 404);
    assert.equal((await request(operatorId, b.id, `/records/${rid}/history`)).data.entries.length, 0);
    assert.equal((await create(operatorId, b.id, "Viewer cannot create")).status, 403);
    assert.equal((await create(viewerId, a.id, "Viewer cannot create")).status, 403);
    assert.equal((await request(operatorId, a.id, "/users")).status, 403);
    assert.equal((await request(operatorId, a.id, "/users/me")).data.role, "operator");
    assert.equal((await request(operatorId, b.id, "/users/me")).data.role, "viewer");
    const tagA = await request(adminId, a.id, "/tags", "POST", { name: `shared-${suffix}`, color: "#123456" });
    const tagB = await request(adminId, b.id, "/tags", "POST", { name: `shared-${suffix}`, color: "#123456" });
    assert.equal(tagA.status, 201, JSON.stringify(tagA.data));
    assert.equal(tagB.status, 201, JSON.stringify(tagB.data));
    assert.equal((await create(operatorId, a.id, "Foreign tag", [tagB.data.id])).status, 400);
    assert.equal((await request(operatorId, a.id, "/tags")).data.some((t: any) => t.id === tagB.data.id), false);
    const group = await request(adminId, a.id, `/workspaces/${a.id}/groups`, "POST", { name: "Readers", userIds: [operatorId] });
    assert.equal(group.status, 201);
    const rule = await request(adminId, a.id, `/workspaces/${a.id}/access-rules`, "POST", {
      name: "Read-only group", targetType: "collection", targetId: 0, recordIds: [rid],
      grants: [{ kind: "group", id: String(group.data.id), write: false }],
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.data));
    assert.equal((await request(operatorId, a.id, `/records/${rid}`)).status, 200);
    const viewerRecords = await request(viewerId, a.id, "/records");
    assert.equal(viewerRecords.status, 200);
    assert.equal(viewerRecords.data.records.length, 0);
    assert.equal((await request(viewerId, a.id, `/records/${rid}`)).status, 404);
    assert.equal((await request(viewerId, a.id, "/notifications")).data.unreadCount, 0);
    assert.equal((await request(viewerId, a.id, `/records/${rid}/history`)).data.entries.length, 0);
    const report = await request(adminId, a.id, "/report-definitions", "POST", { name: "Scoped", queryConfig: { type: "count_by_source" } });
    assert.equal(report.status, 201);
    assert.deepEqual((await request(viewerId, a.id, `/report-definitions/${report.data.id}/run`)).data.data, []);
    assert.equal((await request(adminId, b.id, `/report-definitions/${report.data.id}/run`)).status, 404);
    await assert.rejects(runInWorkspace({ userId: operatorId, workspaceId: a.id }, () =>
      db.update(recordsTable).set({ title: "Not permitted" }).where(eq(recordsTable.id, rid)).returning()).then((rows) => {
        if (!rows.length) throw new Error("denied");
      }));
    assert.equal((await request(adminId, a.id, `/records/${rid}`)).data.title, "Private in A");
    // Intersecting rules: an individual rule can further restrict a group grant.
    const deny = await request(adminId, a.id, `/workspaces/${a.id}/access-rules`, "POST", {
      name: "Admin only", targetType: "record", targetId: rid, recordIds: [], grants: [],
    });
    assert.equal(deny.status, 201);
    assert.equal((await request(operatorId, a.id, `/records/${rid}`)).status, 404);
    assert.equal((await request(operatorId, a.id, `/workspaces/${a.id}/members`)).status, 404);
    // New source and OCR metadata cannot bypass record restrictions.
    const attachmentId = randomUUID();
    await db.insert(recordSourceAttachmentsTable).values({ id: attachmentId, workspaceId: a.id, ownerId: operatorId,
      recordId: rid, objectPath: `/test/${suffix}`, fileName: "private.png", contentType: "image/png", size: 3, expiresAt: new Date(Date.now() + 60000) });
    const [ocr] = await db.insert(ocrJobsTable).values({ id: randomUUID(), workspaceId: a.id, ownerId: operatorId,
      attachmentId, idempotencyKey: randomUUID(), imageSha256: "test", status: "completed", result: { title: "secret", content: "secret", suggestedTags: [] } }).returning();
    assert.equal((await request(operatorId, a.id, `/ocr/jobs/${ocr.id}`)).status, 404);
    assert.equal((await request(operatorId, a.id, `/ocr/jobs/${ocr.id}/image`)).status, 404);
    await request(adminId, a.id, `/workspaces/${a.id}/access-rules/${deny.data.id}`, "DELETE");
    await request(adminId, a.id, `/workspaces/${a.id}/groups/${group.data.id}`, "PUT", { name: "Readers", userIds: [] });
    assert.equal((await request(operatorId, a.id, `/records/${rid}`)).status, 404);
    const preferences = await request(viewerId, a.id, "/notifications/preferences", "PATCH", { created: false });
    assert.equal(preferences.status, 200);
    assert.equal((await request(operatorId, b.id, "/notifications/preferences")).data.created, true);
    // Revocation blocks even queued work accepted earlier; the job stays readable
    // only to system cleanup and is finalized without changing the record.
    await request(adminId, a.id, `/workspaces/${a.id}/members/${operatorId}`, "DELETE");
    const [job] = await db.insert(bulkTagJobsTable).values({ id: randomUUID(), workspaceId: a.id, ownerId: operatorId,
      tagIds: [tagA.data.id], action: "add", targetCount: 1 }).returning();
    await db.insert(bulkTagJobRecordsTable).values({ jobId: job.id, recordId: rid });
    await processNextBulkTagJob();
    assert.equal((await db.select().from(bulkTagJobsTable).where(eq(bulkTagJobsTable.id, job.id)))[0].status, "partial_failure");
    assert.equal((await request(operatorId, a.id, "/records", "POST", { title: "late", content: "", tagIds: [] })).status, 403);
    assert.equal((await request(operatorId, a.id, "/notifications")).status, 403);
    assert.equal((await request(operatorId, a.id, `/records/${rid}/source`)).status, 403);
    assert.equal((await request(operatorId, b.id, "/records")).status, 200);
    // A missing context must not linger on a pooled connection.
    const scoped = await Promise.all([a, b].map((space) => runInWorkspace({ userId: adminId, workspaceId: space.id },
      () => db.select().from(recordsTable))));
    assert.ok(scoped[0].every((r) => r.workspaceId === a.id));
    assert.ok(scoped[1].every((r) => r.workspaceId === b.id));
    await assert.rejects(runInWorkspace({ userId: adminId, workspaceId: a.id }, () => db.transaction(async (tx) => {
      await tx.select().from(recordsTable); throw new Error("rollback");
    })));
    assert.ok((await runInWorkspace({ userId: adminId, workspaceId: b.id }, () => db.select().from(recordsTable))).every((r) => r.workspaceId === b.id));
    const removeLastAdmin = await request(adminId, a.id, `/workspaces/${a.id}/members/${adminId}`, "DELETE");
    assert.equal(removeLastAdmin.status, 409);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const spaceIds = spaces.map((s) => s.id);
    for (const table of [ocrJobsTable, recordSourceAttachmentsTable, recordCreationIdempotencyTable, bulkTagJobsTable,
      recordHistoryTable, recordsTable, entityHistoryTable, tagsTable, reportDefinitionsTable, workspaceAccessRulesTable,
      workspaceGroupsTable, workspaceMembersTable]) {
      await db.delete(table).where(inArray(table.workspaceId, spaceIds));
    }
    await db.delete(workspacesTable).where(inArray(workspacesTable.id, spaceIds));
    await db.delete(usersTable).where(inArray(usersTable.id, ids));
  }
});
