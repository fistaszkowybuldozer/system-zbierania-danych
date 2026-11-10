import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import express, { type Request } from "express";
import { eq, inArray } from "drizzle-orm";
import {
  db, runInWorkspace, pool, workspacesTable, workspaceMembersTable, workspaceAccessRulesTable,
  recordsTable, casesTable, foldersTable, caseLinksTable, organizationHistoryTable, objectTypesTable,
  objectTypeVersionsTable, recordHistoryTable, recordCreationIdempotencyTable, usersTable, rolesTable,
} from "@workspace/db";
import router from "../routes";
import { createRequireAuth } from "../middlewares/auth";
import { FormInputError } from "../lib/object-forms";
import { verifyWorkspaceSecurity } from "../lib/workspace-security";

test("folders and cases preserve documents and enforce hierarchy, versioning and workspace visibility", async () => {
  await verifyWorkspaceSecurity();
  const suffix = randomUUID();
  const roles = await db.select().from(rolesTable);
  const users = await db.insert(usersTable).values(["administrator", "operator", "viewer", "viewer"].map((role, i) => ({
    id: `organization-${i}-${suffix}`, email: `organization-${i}-${suffix}@example.test`,
    roleId: roles.find((r) => r.name === role)!.id,
  }))).returning();
  const spaces = await db.insert(workspacesTable).values([{ name: `Case A ${suffix}` }, { name: `Case B ${suffix}` }]).returning();
  const [a, b] = spaces;
  await db.insert(workspaceMembersTable).values(users.slice(0, 3).flatMap((u, i) => spaces.map((s) => ({
    userId: u.id, workspaceId: s.id, role: (["administrator", "operator", "viewer"] as const)[i],
  }))));
  const app = express();
  app.use(express.json());
  app.use(createRequireAuth({ readAuth: ((req: Request) => {
    const u = users.find((candidate) => candidate.id === req.get("x-test-user"));
    return u ? { userId: u.id, sessionClaims: { email: u.email } } : null;
  }) as never }));
  app.use("/api", router);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err instanceof FormInputError ? 400 : 500).json({ error: (err as Error).message });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const req = async (path: string, method = "GET", body?: unknown, user = 1, workspace = a.id) => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
      method, headers: { "x-test-user": users[user].id, "X-Workspace-Id": String(workspace), "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: result.status, data: await result.json() as any };
  };
  const makeFolder = async (name: string, parentId: number | null = null, workspace = a.id) => {
    const result = await req("/folders", "POST", { name, parentId }, 1, workspace);
    assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data;
  };
  const makeCase = async (subject: string, folderId: number | null = null, extras = {}, workspace = a.id) => {
    const result = await req("/cases", "POST", { subject, description: "", notes: "", folderId, ...extras }, 1, workspace);
    assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data;
  };
  const currentCase = async (id: number) => (await req(`/cases/${id}`)).data.case;
  const updateCase = (c: any, extra: object) => req(`/cases/${c.id}`, "PUT", {
    subject: c.subject, description: c.description, notes: c.notes, folderId: c.folderId,
    ...(c.typedObject ? { typedObject: c.typedObject } : {}),
    archived: c.archived, expectedVersion: c.version, ...extra,
  });
  const updateFolder = (f: any, extra: object) => req(`/folders/${f.id}`, "PUT", {
    name: f.name, parentId: f.parentId, archived: f.archived, expectedVersion: f.version, ...extra,
  });
  try {
    assert.equal((await req("/cases", "GET", undefined, 3)).status, 403);
    assert.equal((await req("/folders", "POST", { name: "Denied", parentId: null }, 2)).status, 403);
    assert.equal((await req("/cases", "POST", { subject: "Denied", folderId: null, description: "", notes: "" }, 2)).status, 403);
    assert.equal((await req("/folders", "POST", { name: " ", parentId: null })).status, 400);
    assert.equal((await req("/folders/1.5/impact")).status, 400);
    assert.equal((await req("/cases/1.5")).status, 400);
    const root = await makeFolder("Root");
    let child = await makeFolder("Child", root.id);
    const grandchild = await makeFolder("Grandchild", child.id);
    const other = await makeFolder("Other");
    const foreign = await makeFolder("Foreign", null, b.id);
    assert.equal((await updateFolder(root, { parentId: grandchild.id })).status, 400);
    assert.equal((await updateFolder(root, { parentId: root.id })).status, 400);
    assert.equal((await updateFolder(root, { parentId: foreign.id })).status, 404);
    assert.equal((await req("/folders", "POST", { name: "Foreign", parentId: foreign.id })).status, 404);
    let moved = await updateFolder(child, { parentId: other.id, name: "Moved" });
    assert.equal(moved.status, 200); child = moved.data;
    assert.equal((await updateFolder(child, { parentId: root.id, expectedVersion: 1 })).status, 409);
    // Concurrent opposite moves cannot introduce a cycle.
    const x = await makeFolder("X"); const y = await makeFolder("Y");
    const concurrent = await Promise.all([updateFolder(x, { parentId: y.id }), updateFolder(y, { parentId: x.id })]);
    assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 400]);
    const c1 = await makeCase("Case one", child.id);
    const c2 = await makeCase("Case two");
    const foreignCase = await makeCase("Other space", null, {}, b.id);
    assert.equal((await updateCase(c1, { folderId: foreign.id })).status, 404);
    assert.equal((await req(`/cases/${foreignCase.id}`)).status, 404);
    const makeRecord = async (title: string, workspace = a.id, typedObject?: unknown) => {
      const r = await req("/records", "POST", { title, content: "Preserve original", source: "api", tagIds: [], typedObject }, 1, workspace);
      assert.equal(r.status, 201, JSON.stringify(r.data)); return r.data;
    };
    const r = await makeRecord("Shared document");
    const foreignRecord = await makeRecord("Foreign document", b.id);
    const link = { recordId: r.id, kind: "document" };
    assert.equal((await req(`/cases/${c1.id}/links`, "PUT", link)).status, 200);
    assert.equal((await req(`/cases/${c1.id}/links`, "PUT", link)).status, 200);
    assert.equal((await req(`/cases/${c2.id}/links`, "PUT", link)).status, 200);
    assert.equal((await req(`/records/${r.id}/cases`)).data.length, 2);
    assert.equal((await req(`/cases/${c1.id}`)).data.links.length, 1);
    assert.equal((await req(`/cases/${c1.id}/links`, "PUT", { recordId: foreignRecord.id, kind: "document" })).status, 404);
    assert.equal((await req(`/cases/${c1.id}/links`, "PUT", { recordId: r.id, kind: "object" })).status, 400);
    assert.equal((await req(`/cases/${c1.id}/links`, "DELETE", link, 2)).status, 403);
    assert.equal((await req(`/cases/${c1.id}/links`, "DELETE", link)).status, 200);
    assert.equal((await req(`/records/${r.id}/cases`)).data.length, 1);
    assert.equal((await req(`/records/${r.id}`)).data.content, "Preserve original");
    // Restriction added after linking must hide both the relation and its count.
    const [restriction] = await db.insert(workspaceAccessRulesTable).values({
      workspaceId: a.id, name: "Hidden", targetType: "record", targetId: r.id, grants: [],
    }).returning();
    assert.equal((await req(`/cases/${c2.id}`)).data.links.length, 0);
    assert.equal((await req(`/cases/${c2.id}/impact`)).data.visibleLinks, 0);
    assert.equal((await req(`/records/${r.id}/cases`)).status, 404);
    assert.equal((await req(`/cases/${c1.id}/links`, "PUT", link)).status, 404);
    assert.equal((await req(`/cases/${c2.id}`, "GET", undefined, 0)).data.links.length, 1);
    await db.delete(workspaceAccessRulesTable).where(eq(workspaceAccessRulesTable.id, restriction.id));
    // Real immutable form versions drive custom case fields and typed relations.
    const [type] = await db.insert(objectTypesTable).values({ workspaceId: a.id, name: "Invoice" }).returning();
    const definition = { fields: [{ key: "amount", label: "Amount", kind: "number", required: true }],
      recordTemplate: "{{amount}}", caseTemplate: "Invoice {{amount}}" };
    await db.insert(objectTypeVersionsTable).values({ workspaceId: a.id, typeId: type.id, version: 1, status: "published", definition });
    const typedObject = { typeId: type.id, schemaVersion: 1, values: { amount: 42 } };
    const typed = await makeRecord("Invoice", a.id, typedObject);
    const c3 = await makeCase("Custom", null, { typedObject, description: "Invoice 42" });
    assert.deepEqual((await req(`/cases/${c3.id}`)).data.case.typedObject, typedObject);
    assert.equal((await req(`/cases/${c3.id}/links`, "PUT", { recordId: typed.id, kind: "object" })).status, 200);
    assert.equal((await req(`/cases/${c3.id}`)).data.links[0].typeId, type.id);
    assert.equal((await req("/cases", "POST", { subject: "Bad", folderId: null, description: "", notes: "", typedObject: {
      ...typedObject, values: { amount: "not a number" },
    } })).status, 400);
    const formInOtherWorkspace = await req("/cases", "POST", {
      subject: "Foreign form", folderId: null, description: "", notes: "", typedObject,
    }, 1, b.id);
    assert.equal(formInOtherWorkspace.status, 400);
    const changed = await updateCase(await currentCase(c1.id), { subject: "Renamed", description: "Description", notes: "Notes", folderId: other.id });
    assert.equal(changed.status, 200);
    assert.equal((await updateCase(c1, { notes: "Stale" })).status, 409);
    const archive = await updateFolder(other, { archived: true });
    assert.equal(archive.status, 200);
    assert.equal((await req("/cases", "POST", { subject: "No", description: "", notes: "", folderId: other.id })).status, 400);
    const c2fresh = await currentCase(c2.id);
    assert.equal((await updateCase(c2fresh, { archived: true })).status, 200);
    assert.equal((await req(`/cases/${c2.id}`)).data.links.length, 1);
    assert.equal((await req(`/cases/${c2.id}/links`, "DELETE", link)).status, 409);
    const c2archived = await currentCase(c2.id);
    assert.equal((await updateCase(c2archived, { archived: false })).status, 200);
    assert.equal((await req(`/folders/${other.id}?expectedVersion=${archive.data.version}`, "DELETE")).status, 409);
    assert.ok((await req(`/folders/${other.id}/impact`)).data.message.includes("Dokumenty"));
    const preview = (await req(`/cases/${c2.id}/impact`)).data;
    await req(`/cases/${c2.id}/links`, "PUT", { recordId: typed.id, kind: "document" });
    assert.equal((await req(`/cases/${c2.id}?expectedVersion=${preview.version}`, "DELETE")).status, 409);
    const updatedPreview = (await req(`/cases/${c2.id}/impact`)).data;
    assert.equal((await req(`/cases/${c2.id}?expectedVersion=${updatedPreview.version}`, "DELETE")).status, 200);
    assert.equal((await req(`/records/${r.id}`)).status, 200);
    assert.equal((await req(`/records/${typed.id}`)).status, 200);
    const empty = await makeFolder("Empty");
    assert.equal((await req(`/folders/${empty.id}?expectedVersion=${empty.version}`, "DELETE")).status, 200);
    // Even owner-level inserts cannot relate different workspaces.
    await assert.rejects(db.insert(caseLinksTable).values({ workspaceId: a.id, caseId: c1.id, recordId: foreignRecord.id, kind: "document" }));
    await assert.rejects(db.insert(casesTable).values({ workspaceId: a.id, subject: "Foreign folder", folderId: foreign.id }));
    const audit = await db.select().from(organizationHistoryTable).where(eq(organizationHistoryTable.workspaceId, a.id));
    assert.ok(audit.some((e) => e.action === "deleted" && e.entityId === c2.id));
    assert.ok(audit.some((e) => e.action === "unlinked"));
    assert.equal((await runInWorkspace({ userId: users[1].id, workspaceId: b.id },
      () => db.select().from(casesTable))).some((c) => c.id === c1.id), false);
    await db.delete(workspaceMembersTable).where(eq(workspaceMembersTable.userId, users[1].id));
    assert.equal((await req("/cases")).status, 403);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const ids = spaces.map((s) => s.id);
    await db.delete(casesTable).where(inArray(casesTable.workspaceId, ids));
    // Remove hierarchy edges before cleaning all folder fixtures.
    await db.update(foldersTable).set({ parentId: null }).where(inArray(foldersTable.workspaceId, ids));
    for (const table of [foldersTable, organizationHistoryTable, recordHistoryTable, recordCreationIdempotencyTable,
      recordsTable, objectTypeVersionsTable, objectTypesTable, workspaceAccessRulesTable, workspaceMembersTable]) {
      await db.delete(table).where(inArray(table.workspaceId, ids));
    }
    await db.delete(workspacesTable).where(inArray(workspacesTable.id, ids));
    await db.delete(usersTable).where(inArray(usersTable.id, users.map((u) => u.id)));
    await pool.end();
  }
});
