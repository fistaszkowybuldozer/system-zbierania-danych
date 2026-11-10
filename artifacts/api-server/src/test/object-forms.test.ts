import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import express, { type Request } from "express";
import { eq, inArray } from "drizzle-orm";
import { db, runInWorkspace, workspacesTable, workspaceMembersTable, recordsTable, recordHistoryTable,
  recordCreationIdempotencyTable, objectTypesTable, objectTypeVersionsTable, usersTable, rolesTable } from "@workspace/db";
import router from "../routes";
import { createRequireAuth } from "../middlewares/auth";
import { FormInputError } from "../lib/object-forms";
import { verifyWorkspaceSecurity } from "../lib/workspace-security";

test("versioned forms enforce roles, workspace scope, immutable schemas, history and legacy compatibility", async () => {
  await verifyWorkspaceSecurity();
  const suffix = randomUUID();
  const roles = await db.select().from(rolesTable);
  const users = ["administrator", "operator", "viewer"].map((role) => ({
    id: `forms-${role}-${suffix}`, email: `forms-${role}-${suffix}@example.test`,
    roleId: roles.find((r) => r.name === role)!.id,
  }));
  await db.insert(usersTable).values(users);
  const spaces = await db.insert(workspacesTable).values([{ name: `forms-a-${suffix}` }, { name: `forms-b-${suffix}` }]).returning();
  for (const space of spaces) await db.insert(workspaceMembersTable).values(users.map((u, i) => ({
    userId: u.id, workspaceId: space.id, role: (["administrator", "operator", "viewer"] as const)[i],
  })));
  const app = express();
  app.use(express.json());
  app.use(createRequireAuth({ readAuth: ((req: Request) => {
    const user = users.find((u) => u.id === req.get("x-test-user"));
    return user ? { userId: user.id, sessionClaims: { email: user.email } } : null;
  }) as never }));
  app.use("/api", router);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error instanceof FormInputError ? 400 : 500).json({ error: (error as Error).message });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const request = async (actor: number, path: string, method = "GET", body?: unknown, workspace = spaces[0].id) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
      method, headers: { "x-test-user": users[actor].id, "X-Workspace-Id": String(workspace), "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() as any };
  };
  try {
    const input = { name: "Faktura", position: 0, retired: false };
    assert.equal((await request(1, "/object-types", "POST", input)).status, 403);
    assert.equal((await request(2, "/object-types", "POST", input)).status, 403);
    const type = await request(0, "/object-types", "POST", input);
    assert.equal(type.status, 201, JSON.stringify(type.data));
    const id = type.data.id;
    const root = `/object-types/${id}`;
    assert.equal((await request(0, "/object-types", "GET", undefined, spaces[1].id)).data.length, 0);
    assert.equal((await request(0, root, "PUT", input, spaces[1].id)).status, 404);
    await assert.rejects(runInWorkspace({ userId: users[1].id, workspaceId: spaces[0].id }, async () =>
      await db.update(objectTypesTable).set({ name: "Unauthorized" }).where(eq(objectTypesTable.id, id)).returning()
        .then((rows) => { if (!rows.length) throw new Error("denied"); })));
    const definition = { fields: [
      { key: "amount", label: "Kwota", kind: "number", required: true, min: 0 },
      { key: "status", label: "Status", kind: "select", options: ["paid", "due"] },
    ], recordTemplate: "Kwota {{amount}}", caseTemplate: "Sprawa {{status}}" };
    const first = await request(0, `${root}/versions`, "POST", { definition });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal(first.data.status, "draft");
    const typedObject = { typeId: id, schemaVersion: 1, values: { amount: 12, status: "due" } };
    const create = (typed = typedObject) => request(1, "/records", "POST", { title: "Typed", content: "Existing text", location: "Shelf", tagIds: [], typedObject: typed });
    assert.equal((await create()).status, 400);
    assert.equal((await request(1, `${root}/versions/1/status`, "PUT", { status: "published" })).status, 403);
    assert.equal((await request(0, `${root}/versions/1/status`, "PUT", { status: "published" })).status, 200);
    assert.equal((await create({ ...typedObject, values: { amount: -1, status: "due" } })).status, 400);
    assert.equal((await create({ ...typedObject, values: { amount: 1, status: "bogus" } })).status, 400);
    const record = await create();
    assert.equal(record.status, 201, JSON.stringify(record.data));
    assert.deepEqual(record.data.typedObject, typedObject);
    assert.equal(record.data.location, "Shelf");
    const rid = record.data.id;
    const second = await request(0, `${root}/versions`, "POST", { definition: { ...definition, fields: [{ key: "other", label: "Nowe", kind: "text" }], recordTemplate: "{{other}}", caseTemplate: "" } });
    assert.equal(second.status, 201);
    assert.equal(second.data.version, 2);
    assert.equal((await request(0, `${root}/versions/1/status`, "PUT", { status: "withdrawn" })).status, 200);
    assert.equal((await request(0, root, "PUT", { ...input, retired: true })).status, 200);
    assert.equal((await create()).status, 400);
    const edit = await request(1, `/records/${rid}`, "PUT", { expectedVersion: record.data.version, typedObject: { ...typedObject, values: { amount: 20, status: "paid" } } });
    assert.equal(edit.status, 200, JSON.stringify(edit.data));
    assert.equal(edit.data.typedObject.values.amount, 20);
    assert.equal(edit.data.content, "Existing text");
    const read = await request(2, `/records/${rid}`);
    assert.equal(read.data.typedObject.schemaVersion, 1);
    assert.equal(read.data.typedObject.values.status, "paid");
    assert.equal((await request(1, `/records/${rid}`, "PUT", { expectedVersion: edit.data.version, typedObject: { ...typedObject, schemaVersion: 2, values: { other: "No implicit conversion" } } })).status, 400);
    const history = await request(2, `/records/${rid}/history`);
    assert.ok(history.data.entries.some((e: any) => e.changes?.typedObject?.to.includes('"amount":20')));
    const legacy = await request(1, "/records", "POST", { title: "Legacy", content: "", tagIds: [] });
    assert.equal(legacy.status, 201);
    assert.equal(legacy.data.typedObject, null);
    assert.equal((await request(1, `/records/${legacy.data.id}`, "PUT", { expectedVersion: legacy.data.version, content: "Legacy updated" })).status, 200);
    const concurrent = await Promise.all([1, 2].map(() => request(0, `${root}/versions`, "POST", { definition })));
    assert.deepEqual(concurrent.map((r) => r.data.version).sort(), [3, 4]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const ids = spaces.map((s) => s.id);
    for (const table of [recordCreationIdempotencyTable, recordHistoryTable, recordsTable, objectTypeVersionsTable,
      objectTypesTable, workspaceMembersTable]) await db.delete(table).where(inArray(table.workspaceId, ids));
    await db.delete(workspacesTable).where(inArray(workspacesTable.id, ids));
    await db.delete(usersTable).where(inArray(usersTable.id, users.map((u) => u.id)));
  }
});
