import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import type { Express, Request, RequestHandler } from "express";
import express from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  entityHistoryTable,
  reportDefinitionsTable,
  rolesTable,
  usersTable,
} from "@workspace/db/schema";
import { createRequireAuth } from "../middlewares/auth";
import reportsRouter from "../routes/reports";

type RouteLayer = {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack?: { handle: RequestHandler }[];
  };
};
type TestIdentity = { userId: string; email: string };
type ApiMethod = "get" | "post" | "put" | "delete";

function mountReportRoute(
  target: Express,
  method: ApiMethod,
  path: string,
  auth: RequestHandler,
) {
  const route = (reportsRouter as { stack: RouteLayer[] }).stack.find(
    (layer) =>
      layer.route?.path === path && layer.route.methods?.[method] === true,
  )?.route;
  assert.ok(route, `${method.toUpperCase()} ${path} should be registered`);
  const handlers = route.stack?.map((entry, index) =>
    index === 0 ? auth : entry.handle,
  );
  assert.ok(handlers?.length);
  const endpoint = target.route(path);
  if (method === "get") endpoint.get(...handlers);
  else if (method === "post") endpoint.post(...handlers);
  else if (method === "put") endpoint.put(...handlers);
  else endpoint.delete(...handlers);
}

test("report definitions are admin-managed, validated, previewable, and audited", async () => {
  const suffix = randomUUID();
  const administratorId = `report-admin-${suffix}`;
  const operatorId = `report-operator-${suffix}`;
  const viewerId = `report-viewer-${suffix}`;
  const adminToken = randomUUID();
  const operatorToken = randomUUID();
  const viewerToken = randomUUID();
  const reportName = `report-definition-${suffix}`;
  const identities = new Map<string, TestIdentity>([
    [adminToken, { userId: administratorId, email: `${administratorId}@example.test` }],
    [operatorToken, { userId: operatorId, email: `${operatorId}@example.test` }],
    [viewerToken, { userId: viewerId, email: `${viewerId}@example.test` }],
  ]);
  const userIds = [administratorId, operatorId, viewerId];
  let reportId: number | undefined;
  let server: ReturnType<Express["listen"]> | undefined;

  try {
    const roleRows = await db
      .select({ id: rolesTable.id, name: rolesTable.name })
      .from(rolesTable)
      .where(inArray(rolesTable.name, ["administrator", "operator", "viewer"]));
    const roleIds = new Map(roleRows.map((role) => [role.name, role.id]));
    for (const requiredRole of ["administrator", "operator", "viewer"]) {
      assert.ok(roleIds.has(requiredRole), `${requiredRole} role should be seeded`);
    }
    await db.insert(usersTable).values([
      { id: administratorId, email: `${administratorId}@example.test`, roleId: roleIds.get("administrator")! },
      { id: operatorId, email: `${operatorId}@example.test`, roleId: roleIds.get("operator")! },
      { id: viewerId, email: `${viewerId}@example.test`, roleId: roleIds.get("viewer")! },
    ]);

    const app = express();
    app.use(express.json());
    const testAuth = createRequireAuth({
      database: db,
      readAuth: ((req: Request) => {
        const identity = identities.get(req.get("x-api-test-auth") ?? "");
        return identity
          ? { userId: identity.userId, sessionClaims: { email: identity.email } }
          : null;
      }) as never,
    });
    mountReportRoute(app, "get", "/report-definitions", testAuth);
    mountReportRoute(app, "post", "/report-definitions", testAuth);
    mountReportRoute(app, "post", "/report-definitions/preview", testAuth);
    mountReportRoute(app, "get", "/report-definitions/history", testAuth);
    mountReportRoute(app, "put", "/report-definitions/:id", testAuth);
    mountReportRoute(app, "delete", "/report-definitions/:id", testAuth);

    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const request = (path: string, token?: string, init?: RequestInit) =>
      fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          ...(init?.body ? { "content-type": "application/json" } : {}),
          ...(token ? { "x-api-test-auth": token } : {}),
          ...init?.headers,
        },
      });

    const deniedPreview = await request(
      "/report-definitions/preview",
      operatorToken,
      { method: "POST", body: JSON.stringify({ queryConfig: { type: "count_by_tag" } }) },
    );
    assert.equal(deniedPreview.status, 403, "non-admins cannot preview/manage definitions");
    const deniedCreate = await request("/report-definitions", viewerToken, {
      method: "POST",
      body: JSON.stringify({ name: reportName, queryConfig: { type: "count_by_tag" } }),
    });
    assert.equal(deniedCreate.status, 403, "viewers cannot create definitions");

    const invalidConfig = await request("/report-definitions", adminToken, {
      method: "POST",
      body: JSON.stringify({ name: reportName, queryConfig: { type: "raw_sql", sql: "select 1" } }),
    });
    assert.equal(invalidConfig.status, 400, "unsupported report types are rejected");
    const missingTagId = await request("/report-definitions/preview", adminToken, {
      method: "POST",
      body: JSON.stringify({ queryConfig: { type: "records_by_tag" } }),
    });
    assert.equal(missingTagId.status, 400, "tag reports require a valid tag id");

    const preview = await request("/report-definitions/preview", adminToken, {
      method: "POST",
      body: JSON.stringify({ queryConfig: { type: "count_by_source" } }),
    });
    assert.equal(preview.status, 200, "supported configurations can be previewed without saving");
    assert.ok(Array.isArray((await preview.json() as { data: unknown }).data));
    assert.equal(
      (await db.select({ id: reportDefinitionsTable.id })
        .from(reportDefinitionsTable)
        .where(eq(reportDefinitionsTable.name, reportName))).length,
      0,
      "preview must not persist a definition",
    );

    const createdResponse = await request("/report-definitions", adminToken, {
      method: "POST",
      body: JSON.stringify({
        name: reportName,
        description: "Initial description",
        queryConfig: { type: "count_by_tag" },
      }),
    });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json() as { id: number };
    reportId = created.id;

    const updatedResponse = await request(`/report-definitions/${reportId}`, adminToken, {
      method: "PUT",
      body: JSON.stringify({
        name: `${reportName}-updated`,
        queryConfig: { type: "count_by_month" },
      }),
    });
    assert.equal(updatedResponse.status, 200);
    const updateHistory = await db
      .select()
      .from(entityHistoryTable)
      .where(and(
        eq(entityHistoryTable.entityType, "report_definition"),
        eq(entityHistoryTable.entityId, reportId),
      ));
    assert.deepEqual(
      updateHistory.map((entry) => entry.action).sort(),
      ["created", "updated"],
      "create and update actions must remain in the audit history",
    );

    const deletedResponse = await request(`/report-definitions/${reportId}`, adminToken, {
      method: "DELETE",
    });
    assert.equal(deletedResponse.status, 200);
    const allHistory = await db
      .select()
      .from(entityHistoryTable)
      .where(and(
        eq(entityHistoryTable.entityType, "report_definition"),
        eq(entityHistoryTable.entityId, reportId),
      ));
    assert.deepEqual(
      allHistory.map((entry) => entry.action).sort(),
      ["created", "deleted", "updated"],
      "delete must preserve the complete audit trail",
    );
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server!.close((error) => error ? reject(error) : resolve()),
      );
    }
    if (reportId !== undefined) {
      await db.delete(entityHistoryTable).where(and(
        eq(entityHistoryTable.entityType, "report_definition"),
        eq(entityHistoryTable.entityId, reportId),
      ));
      await db.delete(reportDefinitionsTable).where(eq(reportDefinitionsTable.id, reportId));
    }
    await db.delete(entityHistoryTable).where(and(
      eq(entityHistoryTable.entityType, "report_definition"),
      eq(entityHistoryTable.entityName, reportName),
    ));
    await db.delete(reportDefinitionsTable).where(eq(reportDefinitionsTable.name, reportName));
    await db.delete(reportDefinitionsTable).where(eq(reportDefinitionsTable.name, `${reportName}-updated`));
    await db.delete(usersTable).where(inArray(usersTable.id, userIds));
  }
});
