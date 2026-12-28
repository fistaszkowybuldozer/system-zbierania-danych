import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { and, eq, inArray } from "drizzle-orm";
import test from "node:test";
import {
  db,
  integrationAccessEventsTable,
  integrationCredentialsTable,
  recordHistoryTable,
  recordsTable,
  rolesTable,
  usersTable,
  workspaceMembersTable,
  workspacesTable,
  runInWorkspace,
} from "@workspace/db";
import apiRouter from "../routes";
import integrationsAdminRouter from "../routes/integrations";

test("v1 integration API enforces scopes, workspace isolation, retries, versions and revocation", async () => {
  const suffix = randomUUID();
  const userId = `integration-admin-${suffix}`;
  let apiToken = "";
  let integrationId = "";
  let readonlyToken = "";
  let readonlyId = "";
  const workspaceIds: number[] = [];
  let recordIds: number[] = [];
  let server: Server | undefined;

  const roles = await db.select().from(rolesTable);
  const administratorRole = roles.find((role) => role.name === "administrator");
  assert.ok(administratorRole, "administrator role is seeded");
  const [user] = await db.insert(usersTable).values({
    id: userId,
    email: `${userId}@example.test`,
    roleId: administratorRole.id,
  }).returning();
  const workspaces = await db.insert(workspacesTable).values([
    { name: `Integration API A ${suffix}` },
    { name: `Integration API B ${suffix}` },
  ]).returning();
  workspaceIds.push(...workspaces.map((workspace) => workspace.id));
  await db.insert(workspaceMembersTable).values(workspaces.map((workspace) => ({
    workspaceId: workspace.id,
    userId: user!.id,
    role: "administrator" as const,
  })));
  const seededRecords = await Promise.all(workspaces.map((workspace, index) =>
    db.transaction(async (tx) => {
      const [record] = await tx.insert(recordsTable).values({
        workspaceId: workspace.id,
        title: `integration API search needle ${suffix} ${index}`,
        content: "Bound workspace test record",
        source: "api",
        createdBy: user!.id,
      }).returning();
      return record;
    }),
  ));
  recordIds = seededRecords.map((record) => record!.id);
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use("/api", apiRouter);
  app.use("/admin-test", (req, _res, next) => {
    req.userId = user!.id;
    req.userRole = "administrator";
    req.globalRole = "administrator";
    req.workspaceId = workspaceIds[0]!;
    runInWorkspace({ userId: user!.id, workspaceId: workspaceIds[0]! }, next);
  });
  app.use("/admin-test", integrationsAdminRouter);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ error: (error as Error).message });
  });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const request = async (path: string, options: { token?: string; method?: string; body?: unknown; idempotencyKey?: string } = {}) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1${path}`, {
      method: options.method ?? "GET",
      headers: {
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const body = response.headers.get("content-type")?.includes("application/json")
      ? await response.json() as any
      : await response.text();
    return { status: response.status, retryAfter: response.headers.get("Retry-After"), body };
  };
  const adminRequest = async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/admin-test${path}`, {
      method,
      ...(body === undefined ? {} : {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    return {
      status: response.status,
      body: response.headers.get("content-type")?.includes("application/json")
        ? await response.json() as any
        : await response.text(),
    };
  };

  try {
    const create = await adminRequest("/integrations", "POST", {
      name: "API route test",
      scopes: ["records:read", "records:write"],
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    });
    assert.equal(create.status, 201);
    apiToken = create.body.token;
    integrationId = create.body.id;
    assert.equal(create.body.tokenHash, undefined, "token hash is not returned");

    const readonlyCreate = await adminRequest("/integrations", "POST", {
      name: "Read-only route test",
      scopes: ["records:read"],
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    });
    assert.equal(readonlyCreate.status, 201);
    readonlyToken = readonlyCreate.body.token;
    readonlyId = readonlyCreate.body.id;

    const listed = await adminRequest("/integrations");
    assert.equal(listed.status, 200);
    assert.equal(JSON.stringify(listed.body).includes(apiToken), false);
    assert.equal(JSON.stringify(listed.body).includes(readonlyToken), false);

    assert.equal((await request("/records?q=needle", { token: apiToken })).status, 200);
    const page = await request("/records?q=needle", { token: apiToken });
    assert.equal(page.body.total, 1, "the credential is bound to one workspace");
    assert.equal(page.body.records[0].id, recordIds[0]);

    const readOnlyWrite = await request("/records", {
      token: readonlyToken,
      method: "POST",
      body: { title: `must not create ${suffix}`, content: "", source: "api", tagIds: [] },
    });
    assert.equal(readOnlyWrite.status, 403, "read-only scope blocks mutations");
    assert.equal((await request(`/records/${recordIds[0]}/attachments/${randomUUID()}`, { token: apiToken })).status, 403,
      "file content requires the separate download scope");
    assert.equal((await request("/document-analyses", {
      token: apiToken, method: "POST", body: {},
    })).status, 403, "AI job endpoints require the separate analysis scope");

    const key = randomUUID();
    const payload = {
      title: `idempotent integration delivery ${suffix}`,
      content: "first delivery",
      source: "api",
      tagIds: [],
    };
    const first = await request("/records", {
      token: apiToken, method: "POST", body: payload, idempotencyKey: key,
    });
    const replay = await request("/records", {
      token: apiToken, method: "POST", body: payload, idempotencyKey: key,
    });
    assert.equal(first.status, 201);
    assert.equal(replay.status, 201);
    assert.equal(replay.body.id, first.body.id, "retry returns the original record");
    recordIds.push(first.body.id);
    const conflictingReplay = await request("/records", {
      token: apiToken,
      method: "POST",
      body: { ...payload, content: "different content" },
      idempotencyKey: key,
    });
    assert.equal(conflictingReplay.status, 409, "same key with a different payload conflicts");

    const update = await request(`/records/${first.body.id}`, {
      token: apiToken,
      method: "PUT",
      body: { expectedVersion: 1, content: "updated content" },
    });
    assert.equal(update.status, 200);
    assert.equal(update.body.version, 2);
    const staleUpdate = await request(`/records/${first.body.id}`, {
      token: apiToken,
      method: "PUT",
      body: { expectedVersion: 1, content: "stale update" },
    });
    assert.equal(staleUpdate.status, 409, "stale expectedVersion conflicts");

    await db.update(integrationCredentialsTable).set({
      rateWindowAt: new Date(),
      rateWindowCount: 120,
    }).where(eq(integrationCredentialsTable.id, integrationId));
    const limited = await request("/records", { token: apiToken });
    assert.equal(limited.status, 429);
    assert.equal(limited.retryAfter, "60");

    const revoked = await adminRequest(`/integrations/${integrationId}/revoke`, "POST");
    assert.equal(revoked.status, 200);
    assert.equal((await request("/records", { token: apiToken })).status, 401, "revocation applies on the next request");

    let events: typeof integrationAccessEventsTable.$inferSelect[] = [];
    for (let attempt = 0; attempt < 30; attempt++) {
      events = await db.select().from(integrationAccessEventsTable)
        .where(eq(integrationAccessEventsTable.integrationId, integrationId));
      if (events.length >= 10) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const readonlyEvents = await db.select().from(integrationAccessEventsTable)
      .where(eq(integrationAccessEventsTable.integrationId, readonlyId));
    assert.ok(readonlyEvents.some((event) => event.statusCode === 403));
    assert.ok(events.some((event) => event.statusCode === 409));
    const usage = await adminRequest(`/integrations/${integrationId}/usage?limit=20`);
    assert.equal(usage.status, 200);
    assert.ok(usage.body.length >= 10);
    assert.equal(JSON.stringify(usage.body).includes(apiToken), false);
    assert.equal(JSON.stringify(usage.body).includes("updated content"), false);
  } finally {
    if (server) {
      server.close();
      await once(server, "close");
    }
    await db.delete(integrationCredentialsTable)
      .where(inArray(integrationCredentialsTable.workspaceId, workspaceIds));
    await db.delete(recordsTable).where(inArray(recordsTable.id, recordIds));
    await db.delete(recordHistoryTable).where(inArray(recordHistoryTable.recordId, recordIds));
    await db.delete(workspaceMembersTable).where(inArray(workspaceMembersTable.workspaceId, workspaceIds));
    await db.delete(workspacesTable).where(inArray(workspacesTable.id, workspaceIds));
    await db.delete(usersTable).where(eq(usersTable.id, userId));
  }
});
