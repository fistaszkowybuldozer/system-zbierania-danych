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
  recordTagsTable,
  recordsTable,
  recordViewsTable,
  rolesTable,
  tagsTable,
  usersTable,
} from "@workspace/db/schema";
import { createRequireAuth } from "../middlewares/auth";
import recordsRouter from "../routes/records";
import recordViewsRouter from "../routes/recordViews";
import tagsRouter from "../routes/tags";

type RouteLayer = {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack?: { handle: RequestHandler }[];
  };
};
type TestIdentity = { userId: string; email: string };

function mountRecordViewRoute(
  target: Express,
  method: "get" | "post" | "put" | "delete",
  path: string,
  auth: RequestHandler,
) {
  const route = (recordViewsRouter as { stack: RouteLayer[] }).stack.find(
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

function mountTagDeleteRoute(target: Express, auth: RequestHandler) {
  const route = (tagsRouter as { stack: RouteLayer[] }).stack.find(
    (layer) =>
      layer.route?.path === "/tags/:id" &&
      layer.route.methods?.delete === true,
  )?.route;
  assert.ok(route, "DELETE /tags/:id should be registered");
  const handlers = route.stack?.map((entry, index) =>
    index === 0 ? auth : entry.handle,
  );
  assert.ok(handlers?.length);
  target.route("/tags/:id").delete(...handlers);
}

test("saved record views persist filters and cannot be read or changed by another user", async () => {
  const suffix = randomUUID();
  const ownerId = `record-view-owner-${suffix}`;
  const otherUserId = `record-view-other-${suffix}`;
  const ownerToken = randomUUID();
  const otherToken = randomUUID();
  const identities = new Map<string, TestIdentity>([
    [ownerToken, { userId: ownerId, email: `${ownerId}@example.test` }],
    [otherToken, { userId: otherUserId, email: `${otherUserId}@example.test` }],
  ]);
  let viewId: number | undefined;
  let fixtureTagId: number | undefined;
  let replacementTagId: number | undefined;
  const fixtureRecordIds: number[] = [];
  let server: ReturnType<Express["listen"]> | undefined;

  try {
    const [viewerRole] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, "viewer"))
      .limit(1);
    const [administratorRole] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, "administrator"))
      .limit(1);
    assert.ok(viewerRole, "viewer role should be seeded");
    assert.ok(administratorRole, "administrator role should be seeded");
    await db.insert(usersTable).values([
      { id: ownerId, email: `${ownerId}@example.test`, roleId: administratorRole.id },
      { id: otherUserId, email: `${otherUserId}@example.test`, roleId: viewerRole.id },
    ]);
    const [fixtureTag] = await db
      .insert(tagsTable)
      .values({ name: `record-view-test-${suffix}`, color: "#123456" })
      .returning({ id: tagsTable.id });
    fixtureTagId = fixtureTag.id;
    const fixtureRecords = await db
      .insert(recordsTable)
      .values([
        {
          title: `March newer ${suffix}`,
          source: "web_form",
          createdBy: ownerId,
          createdAt: new Date("2026-03-30T12:00:00.000Z"),
        },
        {
          title: `March older ${suffix}`,
          source: "web_form",
          createdBy: ownerId,
          createdAt: new Date("2026-03-15T12:00:00.000Z"),
        },
        {
          title: `Wrong source ${suffix}`,
          source: "api",
          createdBy: ownerId,
          createdAt: new Date("2026-03-20T12:00:00.000Z"),
        },
        {
          title: `Outside dates ${suffix}`,
          source: "web_form",
          createdBy: ownerId,
          createdAt: new Date("2026-02-28T12:00:00.000Z"),
        },
      ])
      .returning({ id: recordsTable.id });
    fixtureRecordIds.push(...fixtureRecords.map((record) => record.id));
    await db.insert(recordTagsTable).values(
      fixtureRecords.map((record) => ({ recordId: record.id, tagId: fixtureTag.id })),
    );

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
    mountRecordViewRoute(app, "get", "/record-views", testAuth);
    mountRecordViewRoute(app, "post", "/record-views", testAuth);
    mountRecordViewRoute(app, "put", "/record-views/:id", testAuth);
    mountRecordViewRoute(app, "delete", "/record-views/:id", testAuth);
    mountTagDeleteRoute(app, testAuth);
    const recordsListRoute = (recordsRouter as { stack: RouteLayer[] }).stack.find(
      (layer) =>
        layer.route?.path === "/records" && layer.route.methods?.get === true,
    )?.route;
    assert.ok(recordsListRoute, "GET /records should be registered");
    assert.ok(recordsListRoute.stack?.length);
    app.route("/records").get(
      testAuth,
      ...recordsListRoute.stack.slice(1).map((entry) => entry.handle),
    );

    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const request = (token: string, path: string, init: RequestInit = {}) =>
      fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          "content-type": "application/json",
          "x-api-test-auth": token,
          ...init.headers,
        },
      });

    const createResponse = await request(ownerToken, "/record-views", {
      method: "POST",
      body: JSON.stringify({
        name: "Form submissions",
        filters: {
          source: "web_form",
          tagId: fixtureTag.id,
          from: "2026-03-01",
          to: "2026-03-31",
        },
      }),
    });
    assert.equal(createResponse.status, 201);
    const created = (await createResponse.json()) as {
      id: number;
      ownerId: string;
      name: string;
      filters: Record<string, unknown>;
    };
    viewId = created.id;
    assert.equal(created.ownerId, ownerId);
    assert.deepEqual(created.filters, {
      source: "web_form",
      tagId: fixtureTag.id,
      from: "2026-03-01",
      to: "2026-03-31",
    });

    const ownerListResponse = await request(ownerToken, "/record-views");
    assert.equal(ownerListResponse.status, 200);
    assert.deepEqual(
      (await ownerListResponse.json() as { id: number }[]).map((view) => view.id),
      [viewId],
    );
    const otherListResponse = await request(otherToken, "/record-views");
    assert.equal(otherListResponse.status, 200);
    assert.deepEqual(await otherListResponse.json(), []);

    const pagedRecordsResponse = await request(
      ownerToken,
      `/records?source=web_form&tagId=${fixtureTag.id}&from=2026-03-01&to=2026-03-31&limit=1&offset=1`,
    );
    assert.equal(pagedRecordsResponse.status, 200);
    const pagedRecords = (await pagedRecordsResponse.json()) as {
      records: { title: string }[];
      total: number;
    };
    assert.equal(pagedRecords.total, 2);
    assert.deepEqual(pagedRecords.records.map((record) => record.title), [
      `March older ${suffix}`,
    ]);

    const deleteTagResponse = await request(ownerToken, `/tags/${fixtureTag.id}`, {
      method: "DELETE",
    });
    assert.equal(deleteTagResponse.status, 200);
    const staleViewResponse = await request(ownerToken, "/record-views");
    assert.equal(staleViewResponse.status, 200);
    assert.deepEqual(
      (await staleViewResponse.json() as { filters: Record<string, unknown> }[])[0]?.filters,
      {
        source: "web_form",
        tagId: fixtureTag.id,
        from: "2026-03-01",
        to: "2026-03-31",
      },
      "deleting a tag must not erase the saved view's stale reference or other filters",
    );

    const [replacementTag] = await db
      .insert(tagsTable)
      .values({ name: `record-view-replacement-${suffix}`, color: "#654321" })
      .returning({ id: tagsTable.id });
    replacementTagId = replacementTag.id;

    const forbiddenRename = await request(otherToken, `/record-views/${viewId}`, {
      method: "PUT",
      body: JSON.stringify({ name: "Changed by other user" }),
    });
    assert.equal(forbiddenRename.status, 404);
    const forbiddenDelete = await request(otherToken, `/record-views/${viewId}`, {
      method: "DELETE",
    });
    assert.equal(forbiddenDelete.status, 404);
    const stillOwned = await request(ownerToken, "/record-views");
    assert.equal((await stillOwned.json() as { name: string }[])[0]?.name, "Form submissions");

    const invalidFilters = await request(ownerToken, "/record-views", {
      method: "POST",
      body: JSON.stringify({
        name: "Invalid",
        filters: { source: "internal", query: "out of scope" },
      }),
    });
    assert.equal(invalidFilters.status, 400);

    const renameResponse = await request(ownerToken, `/record-views/${viewId}`, {
      method: "PUT",
      body: JSON.stringify({ name: "Renamed view" }),
    });
    assert.equal(renameResponse.status, 200);
    assert.equal((await renameResponse.json() as { name: string }).name, "Renamed view");

    const repairResponse = await request(ownerToken, `/record-views/${viewId}`, {
      method: "PUT",
      body: JSON.stringify({
        filters: {
          source: "web_form",
          tagId: replacementTag.id,
          from: "2026-03-01",
          to: "2026-03-31",
        },
      }),
    });
    assert.equal(repairResponse.status, 200);
    assert.deepEqual((await repairResponse.json() as { filters: Record<string, unknown> }).filters, {
      source: "web_form",
      tagId: replacementTag.id,
      from: "2026-03-01",
      to: "2026-03-31",
    });

    const clearStaleTagResponse = await request(ownerToken, `/record-views/${viewId}`, {
      method: "PUT",
      body: JSON.stringify({
        filters: {
          source: "web_form",
          from: "2026-03-01",
          to: "2026-03-31",
        },
      }),
    });
    assert.equal(clearStaleTagResponse.status, 200);
    assert.deepEqual((await clearStaleTagResponse.json() as { filters: Record<string, unknown> }).filters, {
      source: "web_form",
      from: "2026-03-01",
      to: "2026-03-31",
    });

    const emptyUpdate = await request(ownerToken, `/record-views/${viewId}`, {
      method: "PUT",
      body: JSON.stringify({}),
    });
    assert.equal(emptyUpdate.status, 400);

    const deleteResponse = await request(ownerToken, `/record-views/${viewId}`, {
      method: "DELETE",
    });
    assert.equal(deleteResponse.status, 200);
    assert.deepEqual(await (await request(ownerToken, "/record-views")).json(), []);
  } finally {
    if (server) {
      server.close();
      await once(server, "close");
    }
    if (fixtureRecordIds.length > 0) {
      await db.delete(recordTagsTable).where(
        inArray(recordTagsTable.recordId, fixtureRecordIds),
      );
      await db.delete(recordsTable).where(
        inArray(recordsTable.id, fixtureRecordIds),
      );
    }
    if (fixtureTagId !== undefined) {
      await db.delete(entityHistoryTable).where(and(
        eq(entityHistoryTable.entityType, "tag"),
        eq(entityHistoryTable.entityId, fixtureTagId),
      ));
      await db.delete(tagsTable).where(eq(tagsTable.id, fixtureTagId));
    }
    if (replacementTagId !== undefined) {
      await db.delete(tagsTable).where(eq(tagsTable.id, replacementTagId));
    }
    await db.delete(recordViewsTable).where(
      inArray(recordViewsTable.ownerId, [ownerId, otherUserId]),
    );
    await db.delete(usersTable).where(
      inArray(usersTable.id, [ownerId, otherUserId]),
    );
  }
});
