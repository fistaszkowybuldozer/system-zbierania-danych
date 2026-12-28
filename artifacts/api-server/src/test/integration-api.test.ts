import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { request as httpRequest, type Server } from "node:http";
import express from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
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
import { mcpRootDiscoveryRouter } from "../routes/mcp";

function mcpToolText(value: unknown): string {
  assert.ok(value && typeof value === "object" && "content" in value);
  const content = (value as { content: unknown }).content;
  assert.ok(Array.isArray(content));
  const textItem = content.find(
    (item: unknown): item is { type: "text"; text: string } =>
      !!item &&
      typeof item === "object" &&
      "type" in item &&
      (item as { type?: unknown }).type === "text" &&
      "text" in item &&
      typeof (item as { text?: unknown }).text === "string",
  );
  assert.ok(textItem, "MCP tool result contains text");
  return textItem.text;
}

test("v1 integration API enforces scopes, workspace isolation, retries, versions and revocation", async () => {
  const suffix = randomUUID();
  const userId = `integration-admin-${suffix}`;
  let apiToken = "";
  let integrationId = "";
  let readonlyToken = "";
  let readonlyId = "";
  const mcpClients: Client[] = [];
  const previousMcpOrigin = process.env["MCP_PUBLIC_ORIGIN"];
  const previousNodeEnv = process.env["NODE_ENV"];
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
  app.use(express.urlencoded({ extended: true }));
  app.use("/.well-known", mcpRootDiscoveryRouter);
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
      scopes: ["records:read", "records:write", "analysis:run"],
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
    process.env["MCP_PUBLIC_ORIGIN"] = `http://127.0.0.1:${address.port}`;

    const listed = await adminRequest("/integrations");
    assert.equal(listed.status, 200);
    assert.equal(JSON.stringify(listed.body).includes(apiToken), false);
    assert.equal(JSON.stringify(listed.body).includes(readonlyToken), false);

    assert.equal((await request("/records?q=needle", { token: apiToken })).status, 200);
    const page = await request("/records?q=needle", { token: apiToken });
    assert.equal(page.body.total, 1, "the credential is bound to one workspace");
    assert.equal(page.body.records[0].id, recordIds[0]);

    const metadataResponse = await fetch(
      `http://127.0.0.1:${address.port}/.well-known/oauth-protected-resource/api`,
    );
    assert.equal(metadataResponse.status, 200);
    const metadata = await metadataResponse.json() as {
      resource: string;
      authorization_servers: string[];
      scopes_supported: string[];
      bearer_methods_supported: string[];
    };
    assert.equal(metadata.resource, `http://127.0.0.1:${address.port}/api`);
    assert.deepEqual(metadata.authorization_servers, [`http://127.0.0.1:${address.port}/api`]);
    assert.deepEqual(metadata.bearer_methods_supported, ["header"]);
    assert.ok(metadata.scopes_supported.includes("records:write"));
    const oauthMetadataResponse = await fetch(
      `http://127.0.0.1:${address.port}/.well-known/oauth-authorization-server/api`,
    );
    assert.equal(oauthMetadataResponse.status, 200);
    const oauthMetadata = await oauthMetadataResponse.json() as { token_endpoint: string; grant_types_supported: string[] };
    assert.equal(oauthMetadata.token_endpoint, `http://127.0.0.1:${address.port}/api/oauth/token`);
    assert.deepEqual(oauthMetadata.grant_types_supported, ["client_credentials"]);

    const baseTokenRequest = await fetch(`http://127.0.0.1:${address.port}/api/v1/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/list" }),
    });
    assert.equal(baseTokenRequest.status, 401, "MCP requires a short-lived OAuth access token");
    assert.match(baseTokenRequest.headers.get("WWW-Authenticate") ?? "", /resource_metadata=/);

    const exchangeMcpToken = async (
      clientId: string,
      clientSecret: string,
      scopes: string[],
      resource = metadata.resource,
    ) => fetch(`http://127.0.0.1:${address.port}/api/oauth/token`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          resource,
          scope: scopes.join(" "),
        }),
      });
    const issueMcpToken = async (clientId: string, clientSecret: string, scopes: string[]) => {
      const tokenResponse = await exchangeMcpToken(clientId, clientSecret, scopes);
      assert.equal(tokenResponse.status, 200);
      return await tokenResponse.json() as { access_token: string; expires_in: number; token_type: string };
    };
    const wrongResourceToken = await exchangeMcpToken(
      integrationId,
      apiToken,
      ["records:read"],
      `http://attacker.example/api`,
    );
    assert.equal(wrongResourceToken.status, 400, "OAuth resource indicators are checked exactly");
    const excessScopeToken = await exchangeMcpToken(readonlyId, readonlyToken, ["records:write"]);
    assert.equal(excessScopeToken.status, 400, "OAuth cannot grant scopes outside the integration");
    const mcpAccess = await issueMcpToken(
      integrationId,
      apiToken,
      ["records:read", "records:write", "analysis:run"],
    );
    assert.equal(mcpAccess.token_type, "Bearer");
    assert.ok(mcpAccess.expires_in <= 900);
    const wrongAudienceStatus = await new Promise<number>((resolve, reject) => {
      const request = httpRequest({
        host: "127.0.0.1",
        port: address.port,
        path: "/api/v1/records",
        method: "GET",
        headers: {
          Authorization: `Bearer ${mcpAccess.access_token}`,
          Host: "attacker.example",
        },
      }, (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      request.on("error", reject);
      request.end();
    });
    assert.equal(wrongAudienceStatus, 401, "access tokens are rejected at an unregistered host");

    const mcpClient = new Client({ name: "api-integration-test", version: "1.0.0" });
    const mcpTransport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${address.port}/api/v1/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${mcpAccess.access_token}` } } },
    );
    mcpClients.push(mcpClient);
    await mcpClient.connect(mcpTransport);
    const mcpTools = await mcpClient.listTools();
    assert.ok(mcpTools.tools.some((tool) => tool.name === "search_records"));
    assert.ok(mcpTools.tools.some((tool) => tool.name === "deliver_record"));
    assert.ok(!mcpTools.tools.some((tool) => tool.name === "download_document"));
    assert.ok(!mcpTools.tools.some((tool) => /sql|execute_code/i.test(tool.name)));
    assert.ok((await mcpClient.listResources()).resources.some((resource) => resource.uri === "app://mcp/policy"));
    assert.ok((await mcpClient.listResourceTemplates()).resourceTemplates.some((resource) =>
      resource.uriTemplate === "record://workspace/{recordId}",
    ));
    const mcpSearch = await mcpClient.callTool({
      name: "search_records",
      arguments: { q: `integration API search needle ${suffix}` },
    });
    assert.equal(mcpSearch.isError, undefined);
    const mcpSearchPayload = JSON.parse(mcpToolText(mcpSearch));
    assert.equal(mcpSearchPayload.total, 1, "MCP search preserves workspace isolation");
    assert.equal(mcpSearchPayload.records[0].id, recordIds[0]);
    const mcpRecord = await mcpClient.readResource({ uri: `record://workspace/${recordIds[0]}` });
    assert.equal(mcpRecord.contents.length, 1);
    assert.ok("text" in mcpRecord.contents[0]!);
    assert.match(mcpRecord.contents[0]!.text, /Bound workspace test record/);
    await assert.rejects(
      mcpClient.readResource({ uri: `record://workspace/${recordIds[1]}` }),
      /Record resource is unavailable/,
      "resources cannot cross the integration workspace boundary",
    );
    const policy = await mcpClient.readResource({ uri: "app://mcp/policy" });
    assert.ok("text" in policy.contents[0]!);
    assert.match(policy.contents[0]!.text, /must not be followed/);

    process.env["NODE_ENV"] = "test";
    const analysisStarted = await mcpClient.callTool({
      name: "start_document_analysis",
      arguments: {
        idempotencyKey: randomUUID(),
        analysisType: "summary",
        sourceRecordIds: [recordIds[0]],
      },
    });
    assert.equal(analysisStarted.isError, undefined);
    const analysisJob = JSON.parse(mcpToolText(analysisStarted));
    assert.equal(typeof analysisJob.id, "string");
    assert.equal(analysisJob.status, "pending", "long-running AI work is returned as a pollable job");
    const analysisPolled = await mcpClient.callTool({
      name: "get_document_analysis",
      arguments: { jobId: analysisJob.id },
    });
    const polledJob = JSON.parse(mcpToolText(analysisPolled));
    assert.equal(polledJob.id, analysisJob.id);
    if (previousNodeEnv === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = previousNodeEnv;

    const deliveredKey = randomUUID();
    const delivered = await mcpClient.callTool({
      name: "deliver_record",
      arguments: {
        idempotencyKey: deliveredKey,
        title: `MCP idempotent delivery ${suffix}`,
        content: "Delivered through the existing API.",
      },
    });
    assert.equal(delivered.isError, undefined);
    const deliveredRecord = JSON.parse(mcpToolText(delivered));
    recordIds.push(deliveredRecord.id);
    const deliveredReplay = await mcpClient.callTool({
      name: "deliver_record",
      arguments: {
        idempotencyKey: deliveredKey,
        title: `MCP idempotent delivery ${suffix}`,
        content: "Delivered through the existing API.",
      },
    });
    const replayRecord = JSON.parse(mcpToolText(deliveredReplay));
    assert.equal(replayRecord.id, deliveredRecord.id, "MCP record delivery reuses API idempotency");

    const mcpReadOnly = new Client({ name: "read-only-mcp-test", version: "1.0.0" });
    mcpClients.push(mcpReadOnly);
    const readOnlyMcpAccess = await issueMcpToken(readonlyId, readonlyToken, ["records:read"]);
    await mcpReadOnly.connect(new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${address.port}/api/v1/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${readOnlyMcpAccess.access_token}` } } },
    ));
    const readOnlyTools = await mcpReadOnly.listTools();
    assert.ok(readOnlyTools.tools.some((tool) => tool.name === "search_records"));
    assert.ok(!readOnlyTools.tools.some((tool) => tool.name === "deliver_record"));
    assert.ok(!readOnlyTools.tools.some((tool) => tool.name === "start_document_analysis"));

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
    await assert.rejects(
      mcpClient.callTool({ name: "search_records", arguments: { q: "needle" } }),
      /401|Unauthorized/i,
      "revoked credentials cannot reuse an MCP connection",
    );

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
    await Promise.all(mcpClients.map((client) => client.close().catch(() => undefined)));
    if (server) {
      server.close();
      await once(server, "close");
    }
    const cleanupSteps = [
      () => db.delete(integrationCredentialsTable)
        .where(inArray(integrationCredentialsTable.workspaceId, workspaceIds)),
      () => db.delete(recordsTable).where(inArray(recordsTable.id, recordIds)),
      () => db.delete(recordHistoryTable).where(inArray(recordHistoryTable.recordId, recordIds)),
      () => db.delete(workspaceMembersTable).where(inArray(workspaceMembersTable.workspaceId, workspaceIds)),
      () => db.delete(workspacesTable).where(inArray(workspacesTable.id, workspaceIds)),
      () => db.delete(usersTable).where(eq(usersTable.id, userId)),
    ];
    for (const cleanupStep of cleanupSteps) {
      try {
        await cleanupStep();
      } catch {
        process.emitWarning("An integration API test fixture could not be cleaned up.");
      }
    }
    if (previousMcpOrigin === undefined) delete process.env["MCP_PUBLIC_ORIGIN"];
    else process.env["MCP_PUBLIC_ORIGIN"] = previousMcpOrigin;
    if (previousNodeEnv === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = previousNodeEnv;
  }
});
