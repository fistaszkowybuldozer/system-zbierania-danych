import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Express, Request, RequestHandler } from "express";
import express from "express";
import { and, asc, eq, inArray } from "drizzle-orm";
import { test } from "node:test";
import { db } from "@workspace/db";
import {
  recordCreationIdempotencyTable,
  recordHistoryTable,
  aiFieldExtractionJobsTable,
  ocrJobsTable,
  recordSourceAttachmentsTable,
  recordTagsTable,
  recordsTable,
  rolesTable,
  tagsTable,
  usersTable,
  workspaceMembersTable,
} from "@workspace/db/schema";
import ocrRouter from "../routes/ocr";
import fieldExtractionsRouter from "../routes/field-extractions";
import recordsRouter from "../routes/records";
import { createRequireAuth, requireRole } from "../middlewares/auth";
import { requireWorkspace } from "../middlewares/workspace";
import { recordActivityReadLock } from "../lib/record-activity-lock";
import { deletePrivateSourceImage } from "../lib/sourceAttachmentStorage";
import {
  createOcrQueuePump,
  OCR_CONCURRENCY,
  startOcrJobWorker,
} from "../lib/ocrJobWorker";
import { processNextBulkTagJob } from "../lib/bulkTagJobWorker";

/**
 * Development-database integration coverage only. The runner supplies
 * test-only OCR provider env values and rejects production environments.
 * This test uses the configured development DATABASE_URL with UUID-scoped
 * temporary rows and cleanup. Clerk credential verification is an ephemeral
 * in-memory stub, not a persisted credential or production Clerk session.
 */
type RouteLayer = {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack?: { handle: RequestHandler }[];
  };
};

type ApiMethod = "get" | "post" | "put" | "delete";
type TestIdentity = { userId: string; email: string };

function mountRouteWithTestAuth(
  source: unknown,
  target: Express,
  method: ApiMethod,
  path: string,
  auth: RequestHandler,
  preRouteHandlers: RequestHandler[] = [],
): void {
  const route = (source as { stack: RouteLayer[] }).stack.find(
    (layer) =>
      layer.route?.path === path && layer.route.methods?.[method] === true,
  )?.route;
  assert.ok(route, `${method.toUpperCase()} ${path} should be registered`);

  const handlers = route.stack?.flatMap((entry, index) =>
    index === 0 ? [auth, requireWorkspace, ...preRouteHandlers] : [entry.handle],
  );
  assert.ok(handlers?.length, `${method.toUpperCase()} ${path} needs handlers`);

  const endpoint = target.route(path);
  if (method === "get") endpoint.get(...handlers);
  else if (method === "post") endpoint.post(...handlers);
  else if (method === "put") endpoint.put(...handlers);
  else endpoint.delete(...handlers);
}

function createTestHttpApp(authByToken: Map<string, TestIdentity>): Express {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true }));

  // This replaces only Clerk's credential verifier. The actual auth middleware
  // still syncs the identity against PostgreSQL, and the route's real role and
  // upload middleware remain in place.
  const testAuth = createRequireAuth({
    database: db,
    readAuth: ((req: Request) => {
      const identity = authByToken.get(req.get("x-api-test-auth") ?? "");
      return identity
        ? {
            userId: identity.userId,
            sessionClaims: { email: identity.email },
          }
        : null;
    }) as never,
  });

  const apiRoutes = express();
  mountRouteWithTestAuth(recordsRouter, apiRoutes, "get", "/records", testAuth);
  mountRouteWithTestAuth(recordsRouter, apiRoutes, "get", "/records/:id", testAuth);
  mountRouteWithTestAuth(recordsRouter, apiRoutes, "get", "/records/:id/source", testAuth);
  mountRouteWithTestAuth(recordsRouter, apiRoutes, "post", "/records", testAuth);
  mountRouteWithTestAuth(recordsRouter, apiRoutes, "put", "/records/:id", testAuth);
  mountRouteWithTestAuth(recordsRouter, apiRoutes, "post", "/records/bulk-tags", testAuth);
  mountRouteWithTestAuth(recordsRouter, apiRoutes, "get", "/records/bulk-tags/jobs", testAuth);
  mountRouteWithTestAuth(
    recordsRouter,
    apiRoutes,
    "get",
    "/records/bulk-tags/jobs/:jobId",
    testAuth,
  );
  mountRouteWithTestAuth(recordsRouter, apiRoutes, "post", "/records/import/preview", testAuth);
  mountRouteWithTestAuth(recordsRouter, apiRoutes, "post", "/records/import", testAuth);
  mountRouteWithTestAuth(recordsRouter, apiRoutes, "delete", "/records/:id", testAuth);
  mountRouteWithTestAuth(ocrRouter, apiRoutes, "post", "/ocr", testAuth);
  mountRouteWithTestAuth(ocrRouter, apiRoutes, "get", "/ocr/jobs", testAuth);
  mountRouteWithTestAuth(ocrRouter, apiRoutes, "get", "/ocr/jobs/:jobId", testAuth);
  mountRouteWithTestAuth(ocrRouter, apiRoutes, "get", "/ocr/jobs/:jobId/image", testAuth);
  mountRouteWithTestAuth(ocrRouter, apiRoutes, "post", "/ocr/jobs/:jobId/retry", testAuth);
  mountRouteWithTestAuth(
    fieldExtractionsRouter,
    apiRoutes,
    "post",
    "/records/:id/attachments/:versionId/field-extractions",
    testAuth,
    [requireRole(["administrator", "operator"])],
  );
  mountRouteWithTestAuth(fieldExtractionsRouter, apiRoutes, "get", "/field-extractions/:jobId", testAuth);
  mountRouteWithTestAuth(fieldExtractionsRouter, apiRoutes, "post", "/field-extractions/:jobId/retry", testAuth);
  app.use("/api", apiRoutes);
  return app;
}

async function startTestServer(app: Express): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/api`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

type BulkTagJobResult = {
  id: string;
  status: "pending" | "processing" | "completed" | "partial_failure";
  targetCount: number;
  requestedCount: number;
  changedCount: number;
  unchangedCount: number;
  errorMessage: string | null;
};

async function waitForBulkTagJob(
  baseUrl: string,
  token: string,
  jobId: string,
  fetchImpl: typeof fetch,
): Promise<BulkTagJobResult> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const response = await fetchImpl(
      `${baseUrl}/records/bulk-tags/jobs/${jobId}`,
      { headers: { "x-api-test-auth": token } },
    );
    assert.equal(response.status, 200);
    const job = await response.json() as BulkTagJobResult;
    if (job.status === "completed" || job.status === "partial_failure") {
      return job;
    }
    await processNextBulkTagJob();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`Bulk tag job ${jobId} did not finish before the test timeout`);
}

function mockChatCompletion(content: string): Response {
  return Response.json({
    id: "chatcmpl-api-integration",
    object: "chat.completion",
    created: 1,
    model: "gpt-4o",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

test("HTTP OCR multipart and authenticated record save/list/retry use real route middleware", async () => {
  const suffix = randomUUID();
  const userId = `api-integration-${suffix}`;
  const viewerUserId = `api-integration-viewer-${suffix}`;
  const administratorUserId = `api-integration-admin-${suffix}`;
  const otherOperatorUserId = `api-integration-other-operator-${suffix}`;
  const email = `${userId}@example.test`;
  const viewerEmail = `${viewerUserId}@example.test`;
  const administratorEmail = `${administratorUserId}@example.test`;
  const otherOperatorEmail = `${otherOperatorUserId}@example.test`;
  const token = randomUUID();
  const viewerToken = randomUUID();
  const administratorToken = randomUUID();
  const otherOperatorToken = randomUUID();
  const authByToken = new Map<string, TestIdentity>([
    [token, { userId, email }],
    [viewerToken, { userId: viewerUserId, email: viewerEmail }],
    [administratorToken, { userId: administratorUserId, email: administratorEmail }],
    [otherOperatorToken, { userId: otherOperatorUserId, email: otherOperatorEmail }],
  ]);
  const recordTitle = `api-integration-record-${suffix}`;
  const csvExistingTitle = `csv-existing-${suffix}`;
  const csvImportedTitle = `csv-imported-${suffix}`;
  const concurrentCsvImportedTitle = `csv-concurrent-import-${suffix}`;
  const concurrentCsvImportedContent = "same content in concurrent imports";
  const csvTagName = `csv-tag-${suffix}`;
  const secondBulkTagName = `bulk-tag-second-${suffix}`;
  const largeBulkFilterTagName = `bulk-filter-${suffix}`;
  const concurrentBulkFilterTagName = `bulk-concurrent-filter-${suffix}`;
  const concurrentBulkTagName = `bulk-concurrent-${suffix}`;
  const snapshotFilterTagName = `bulk-snapshot-filter-${suffix}`;
  const viewerDeniedTitle = `api-integration-viewer-denied-${suffix}`;
  const foreignOwnerTitle = `api-integration-foreign-owner-${suffix}`;
  const idempotencyKey = randomUUID();
  const secondIdempotencyKey = randomUUID();
  const savedRecordIds: number[] = [];
  const largeBulkRecordIds: number[] = [];
  let csvTagId: number | undefined;
  let secondBulkTagId: number | undefined;
  let largeBulkFilterTagId: number | undefined;
  let concurrentBulkFilterTagId: number | undefined;
  let concurrentBulkTagId: number | undefined;
  let snapshotFilterTagId: number | undefined;
  const originalFetch = globalThis.fetch;
  let http: Awaited<ReturnType<typeof startTestServer>> | undefined;
  let providerCallCount = 0;
  let sentImageDataUrl: string | undefined;
  let holdConcurrentProviderResponses = false;
  let concurrentProviderActive = 0;
  let peakConcurrentProviderCalls = 0;

  try {
    const [operatorRole] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, "operator"))
      .limit(1);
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
    assert.ok(operatorRole, "operator role must be seeded for API tests");
    assert.ok(viewerRole, "viewer role must be seeded for API tests");
    assert.ok(administratorRole, "administrator role must be seeded for API tests");
    await db.insert(usersTable).values([
      { id: userId, email, roleId: operatorRole.id },
      { id: viewerUserId, email: viewerEmail, roleId: viewerRole.id },
      { id: administratorUserId, email: administratorEmail, roleId: administratorRole.id },
      { id: otherOperatorUserId, email: otherOperatorEmail, roleId: operatorRole.id },
    ]);
    await db.insert(workspaceMembersTable).values([
      { userId, workspaceId: 1, role: "operator" },
      { userId: viewerUserId, workspaceId: 1, role: "viewer" },
      { userId: administratorUserId, workspaceId: 1, role: "administrator" },
      { userId: otherOperatorUserId, workspaceId: 1, role: "operator" },
    ]);
    const [csvTag] = await db
      .insert(tagsTable)
      .values({ name: csvTagName })
      .returning({ id: tagsTable.id });
    csvTagId = csvTag.id;
    const [secondBulkTag] = await db
      .insert(tagsTable)
      .values({ name: secondBulkTagName })
      .returning({ id: tagsTable.id });
    secondBulkTagId = secondBulkTag.id;
    const [largeBulkFilterTag] = await db
      .insert(tagsTable)
      .values({ name: largeBulkFilterTagName })
      .returning({ id: tagsTable.id });
    largeBulkFilterTagId = largeBulkFilterTag.id;
    const [concurrentBulkFilterTag] = await db
      .insert(tagsTable)
      .values({ name: concurrentBulkFilterTagName })
      .returning({ id: tagsTable.id });
    concurrentBulkFilterTagId = concurrentBulkFilterTag.id;
    const [concurrentBulkTag] = await db
      .insert(tagsTable)
      .values({ name: concurrentBulkTagName })
      .returning({ id: tagsTable.id });
    concurrentBulkTagId = concurrentBulkTag.id;
    const [snapshotFilterTag] = await db
      .insert(tagsTable)
      .values({ name: snapshotFilterTagName })
      .returning({ id: tagsTable.id });
    snapshotFilterTagId = snapshotFilterTag.id;

    const testApp = createTestHttpApp(authByToken);
    const runningHttpServer = await startTestServer(testApp);
    http = runningHttpServer;

    const previewCsvImport = (authToken: string, rows: unknown[]) =>
      originalFetch(`${runningHttpServer.baseUrl}/records/import/preview`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-test-auth": authToken,
        },
        body: JSON.stringify({ rows }),
      });
    const commitCsvImport = (authToken: string, rows: unknown[]) =>
      originalFetch(`${runningHttpServer.baseUrl}/records/import`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-test-auth": authToken,
        },
        body: JSON.stringify({ rows }),
      });

    const existingCsvRecord = await originalFetch(
      `${runningHttpServer.baseUrl}/records`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-test-auth": token,
        },
        body: JSON.stringify({
          title: csvExistingTitle,
          content: "already saved",
          source: "web_form",
          tagIds: [],
        }),
      },
    );
    assert.equal(existingCsvRecord.status, 201);
    const existingCsvRecordJson = (await existingCsvRecord.json()) as { id: number };
    savedRecordIds.push(existingCsvRecordJson.id);

    assert.equal(
      (await previewCsvImport("", [])).status,
      401,
      "CSV preview requires authentication",
    );
    assert.equal(
      (await previewCsvImport(viewerToken, [{
        rowNumber: 2,
        title: "viewer-import-denied",
        content: "",
        tags: [],
      }])).status,
      403,
      "viewers cannot preview imports",
    );
    const mappedCsvImportRow = {
      rowNumber: 2,
      title: csvImportedTitle,
      content: "new import content",
      location: '<b>Archiwum</b> file:///USB/folder',
      tags: [csvTagName],
    };
    const csvPreviewResponse = await previewCsvImport(token, [
      mappedCsvImportRow,
      {
        rowNumber: 3,
        title: csvExistingTitle,
        content: "already saved",
        tags: [],
      },
      {
        rowNumber: 4,
        title: csvImportedTitle,
        content: "new import content",
        location: "Inna lokalizacja nie zmienia reguły duplikatu",
        tags: [csvTagName],
      },
      {
        rowNumber: 5,
        title: `unknown-tag-${suffix}`,
        content: "",
        tags: [`missing-tag-${suffix}`],
      },
      { rowNumber: 6, title: "  ", content: "", tags: [] },
    ]);
    assert.equal(csvPreviewResponse.status, 200);
    const csvPreview = (await csvPreviewResponse.json()) as {
      rows: {
        rowNumber: number;
        title: string;
        content: string;
        location?: string | null;
        status: string;
        errors: string[];
        tagIds: number[];
        duplicateOfRow: number | null;
      }[];
    };
    assert.deepEqual(
      csvPreview.rows.map(({ rowNumber, status }) => [rowNumber, status]),
      [[2, "ready"], [3, "duplicate"], [4, "duplicate"], [5, "error"], [6, "error"]],
    );
    assert.deepEqual(
      {
        title: csvPreview.rows[0].title,
        content: csvPreview.rows[0].content,
      },
      {
        title: mappedCsvImportRow.title,
        content: mappedCsvImportRow.content,
      },
      "the preview preserves the mapped CSV title and content",
    );
    assert.equal(csvPreview.rows[0].tagIds[0], csvTagId);
    assert.equal(csvPreview.rows[0].location, mappedCsvImportRow.location);
    assert.equal(csvPreview.rows[2].duplicateOfRow, 2);
    assert.match(csvPreview.rows[3].errors.join(" "), /Nie znaleziono tagu/);

    const csvImportResponse = await commitCsvImport(token, [
      {
        rowNumber: 2,
        title: csvPreview.rows[0].title,
        content: csvPreview.rows[0].content,
        location: csvPreview.rows[0].location,
        tagIds: csvPreview.rows[0].tagIds,
      },
      {
        rowNumber: 3,
        title: csvExistingTitle,
        content: "already saved",
        tagIds: [],
      },
      {
        rowNumber: 4,
        title: csvImportedTitle,
        content: "new import content",
        tagIds: [csvTagId],
      },
      {
        rowNumber: 5,
        title: `invalid-tag-${suffix}`,
        content: "",
        tagIds: [2_147_483_647],
      },
    ]);
    assert.equal(csvImportResponse.status, 200);
    const csvImport = (await csvImportResponse.json()) as {
      created: number;
      skipped: number;
      errors: number;
      rows: { rowNumber: number; status: string; recordId: number | null }[];
    };
    assert.deepEqual(
      { created: csvImport.created, skipped: csvImport.skipped, errors: csvImport.errors },
      { created: 1, skipped: 2, errors: 1 },
      "the import reports successful, skipped duplicate, and invalid rows independently",
    );
    assert.deepEqual(
      csvImport.rows.map(({ rowNumber, status }) => [rowNumber, status]),
      [[2, "created"], [3, "skipped_duplicate"], [4, "skipped_duplicate"], [5, "error"]],
    );
    const importedRecordId = csvImport.rows[0].recordId;
    assert.ok(importedRecordId);
    savedRecordIds.push(importedRecordId);
    const [importedRecord] = await db
      .select()
      .from(recordsTable)
      .where(eq(recordsTable.id, importedRecordId));
    assert.equal(importedRecord.createdBy, userId);
    assert.equal(importedRecord.title, csvImportedTitle);
    assert.equal(importedRecord.content, "new import content");
    assert.equal(importedRecord.location, mappedCsvImportRow.location);
    assert.deepEqual(
      (await db
        .select({ tagId: tagsTable.id })
        .from(recordTagsTable)
        .innerJoin(
          tagsTable,
          eq(recordTagsTable.tagId, tagsTable.id),
        )
        .where(eq(recordTagsTable.recordId, importedRecordId)))
        .map(({ tagId }) => tagId),
      csvPreview.rows[0].tagIds,
      "the saved tags match the tag mapping shown by the preview",
    );
    assert.equal(
      (await db
        .select({ tagId: tagsTable.id })
        .from(recordTagsTable)
        .innerJoin(
          tagsTable,
          eq(recordTagsTable.tagId, tagsTable.id),
        )
        .where(eq(recordTagsTable.recordId, importedRecordId))).length,
      1,
      "the import preserves selected tags",
    );
    const importedHistory = await db
      .select()
      .from(recordHistoryTable)
      .where(eq(recordHistoryTable.recordId, importedRecordId));
    assert.equal(importedHistory.length, 1);
    assert.equal(importedHistory[0].action, "created");
    assert.equal(importedHistory[0].userId, userId);
    assert.equal(importedHistory[0].changes?.location?.to, mappedCsvImportRow.location);

    const locationCreateResponse = await originalFetch(`${runningHttpServer.baseUrl}/records`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-test-auth": administratorToken },
      body: JSON.stringify({ title: `location-${suffix}`, location: mappedCsvImportRow.location }),
    });
    assert.equal(locationCreateResponse.status, 201);
    type LocationRecord = { id: number; location: string | null; version: number };
    const readLocationRecord = async (response: Response) => await response.json() as LocationRecord;
    const locationCreated = await readLocationRecord(locationCreateResponse);
    savedRecordIds.push(locationCreated.id);
    assert.equal(locationCreated.location, mappedCsvImportRow.location);
    assert.equal((await originalFetch(`${runningHttpServer.baseUrl}/records`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-test-auth": token },
      body: JSON.stringify({ title: "too long location", location: "x".repeat(1001) }),
    })).status, 400);
    const locationRequest = (authToken: string, method: string, body?: unknown) =>
      originalFetch(`${runningHttpServer.baseUrl}/records/${locationCreated.id}`, {
        method,
        headers: { "content-type": "application/json", "x-api-test-auth": authToken },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    assert.equal((await locationRequest(viewerToken, "PUT", { expectedVersion: 1, location: "forbidden" })).status, 403);
    assert.equal((await locationRequest(viewerToken, "GET").then(readLocationRecord)).location, mappedCsvImportRow.location);
    assert.equal((await locationRequest(token, "PUT", { expectedVersion: 1, location: "x".repeat(1001) })).status, 400);
    const updatedLocation = await locationRequest(token, "PUT", { expectedVersion: 1, location: "Półka B" });
    assert.equal(updatedLocation.status, 200);
    const updatedLocationJson = await readLocationRecord(updatedLocation);
    assert.equal(updatedLocationJson.location, "Półka B");
    const omittedLocation = await locationRequest(token, "PUT", { expectedVersion: updatedLocationJson.version });
    assert.equal(omittedLocation.status, 200);
    assert.equal((await readLocationRecord(omittedLocation)).location, "Półka B");
    const staleLocation = await locationRequest(administratorToken, "PUT", { expectedVersion: 1, location: "stale" });
    assert.equal(staleLocation.status, 409);
    assert.equal(((await staleLocation.json()) as { current: LocationRecord }).current.location, "Półka B");
    const clearLocation = await locationRequest(administratorToken, "PUT", { expectedVersion: updatedLocationJson.version, location: "" });
    assert.equal(clearLocation.status, 200);
    const clearedLocationJson = await readLocationRecord(clearLocation);
    assert.equal(clearedLocationJson.location, null);
    assert.equal((await locationRequest(viewerToken, "GET").then(readLocationRecord)).location, null);
    const nullLocation = await locationRequest(token, "PUT", { expectedVersion: clearedLocationJson.version, location: null });
    assert.equal(nullLocation.status, 200);
    assert.equal((await readLocationRecord(nullLocation)).version, clearedLocationJson.version);
    const locationHistory = await db.select().from(recordHistoryTable)
      .where(eq(recordHistoryTable.recordId, locationCreated.id)).orderBy(asc(recordHistoryTable.id));
    assert.deepEqual(locationHistory.slice(-2).map((entry) => entry.changes?.location), [
      { from: mappedCsvImportRow.location, to: "Półka B" },
      { from: "Półka B", to: "" },
    ]);
    assert.equal((await previewCsvImport(token, [{ ...mappedCsvImportRow, location: "x".repeat(1001) }])).status, 400);
    assert.equal((await commitCsvImport(token, [{ rowNumber: 2, title: "oversized", content: "", tagIds: [], location: "x".repeat(1001) }])).status, 400);

    const concurrentImportRows = [{
      rowNumber: 2,
      title: concurrentCsvImportedTitle,
      content: concurrentCsvImportedContent,
      tagIds: [],
    }];
    const concurrentImportResponses = await Promise.all([
      commitCsvImport(token, concurrentImportRows),
      commitCsvImport(token, concurrentImportRows),
    ]);
    assert.deepEqual(
      concurrentImportResponses.map(({ status }) => status),
      [200, 200],
      "both concurrent import requests should finish successfully",
    );
    const concurrentImportResults = await Promise.all(
      concurrentImportResponses.map(async (response) =>
        await response.json() as {
          created: number;
          skipped: number;
          errors: number;
          rows: {
            status: string;
            message: string | null;
            recordId: number | null;
          }[];
        },
      ),
    );
    const concurrentImportRowResults = concurrentImportResults.flatMap(
      ({ rows }) => rows,
    );
    for (const row of concurrentImportRowResults) {
      if (row.status === "created" && row.recordId !== null) {
        savedRecordIds.push(row.recordId);
      }
    }
    assert.deepEqual(
      concurrentImportResults.reduce(
        (totals, result) => ({
          created: totals.created + result.created,
          skipped: totals.skipped + result.skipped,
          errors: totals.errors + result.errors,
        }),
        { created: 0, skipped: 0, errors: 0 },
      ),
      { created: 1, skipped: 1, errors: 0 },
      "exactly one concurrent import creates the record and the other skips it",
    );
    const skippedConcurrentRow = concurrentImportRowResults.find(
      ({ status }) => status === "skipped_duplicate",
    );
    assert.match(
      skippedConcurrentRow?.message ?? "",
      /już istnieje/i,
      "the skipped result clearly identifies the duplicate",
    );
    const concurrentImportedRecords = await db
      .select({ id: recordsTable.id })
      .from(recordsTable)
      .where(and(
        eq(recordsTable.title, concurrentCsvImportedTitle),
        eq(recordsTable.content, concurrentCsvImportedContent),
      ));
    assert.equal(
      concurrentImportedRecords.length,
      1,
      "parallel import requests must leave exactly one matching record",
    );

    const bulkRecordIds = [existingCsvRecordJson.id, importedRecordId];
    const enqueueBulkChangeTag = (authToken: string, body: unknown) =>
      originalFetch(`${runningHttpServer.baseUrl}/records/bulk-tags`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-test-auth": authToken,
        },
        body: JSON.stringify(body),
      });
    const bulkChangeTag = async (authToken: string, body: unknown) => {
      const response = await enqueueBulkChangeTag(authToken, body);
      if (response.status !== 202) return response;
      const accepted = await response.json() as { id: string };
      const job = await waitForBulkTagJob(
        runningHttpServer.baseUrl,
        authToken,
        accepted.id,
        originalFetch,
      );
      assert.equal(job.status, "completed", job.errorMessage ?? "Bulk tag job failed");
      return Response.json(
        {
          requestedCount: job.requestedCount,
          changedCount: job.changedCount,
          unchangedCount: job.unchangedCount,
        },
        { status: 200 },
      );
    };
    const bulkBody = {
      selection: { recordIds: bulkRecordIds },
      tagIds: [csvTagId, secondBulkTagId],
      action: "add",
    };
    assert.equal(
      (await bulkChangeTag("", bulkBody)).status,
      401,
      "bulk tag changes require authentication",
    );
    assert.equal(
      (await bulkChangeTag(viewerToken, bulkBody)).status,
      403,
      "viewers cannot change tags in bulk",
    );
    const historyCountBeforeInvalidBulk = (
      await db
        .select()
        .from(recordHistoryTable)
        .where(eq(recordHistoryTable.recordId, existingCsvRecordJson.id))
    ).length;
    const invalidBulkRecords = await bulkChangeTag(token, {
      ...bulkBody,
      selection: { recordIds: [existingCsvRecordJson.id, 2_147_483_647] },
    });
    assert.equal(invalidBulkRecords.status, 404);
    assert.equal(
      (await db
        .select()
        .from(recordTagsTable)
        .where(eq(recordTagsTable.recordId, existingCsvRecordJson.id))).length,
      0,
      "a missing record rejects the entire batch without changing existing records",
    );
    assert.equal(
      (await db
        .select()
        .from(recordHistoryTable)
        .where(eq(recordHistoryTable.recordId, existingCsvRecordJson.id))).length,
      historyCountBeforeInvalidBulk,
      "a rejected batch must not write partial history",
    );
    assert.equal(
      (await bulkChangeTag(token, {
        ...bulkBody,
        tagIds: [csvTagId, 2_147_483_647],
      })).status,
      400,
      "a batch with one unknown tag is rejected before changing any records",
    );
    assert.equal(
      (await db
        .select()
        .from(recordTagsTable)
        .where(eq(recordTagsTable.recordId, existingCsvRecordJson.id))).length,
      0,
      "invalid tag lists leave the entire selected record batch unchanged",
    );
    assert.equal(
      (await db
        .select()
        .from(recordHistoryTable)
        .where(eq(recordHistoryTable.recordId, existingCsvRecordJson.id))).length,
      historyCountBeforeInvalidBulk,
      "invalid tag lists do not create partial history",
    );
    assert.equal(
      (await bulkChangeTag(token, {
        ...bulkBody,
        tagIds: [csvTagId, csvTagId],
      })).status,
      400,
      "duplicate tag IDs are rejected",
    );
    assert.equal(
      (await bulkChangeTag(token, {
        ...bulkBody,
        selection: {
          recordIds: [existingCsvRecordJson.id, existingCsvRecordJson.id],
        },
      })).status,
      400,
      "duplicate record IDs are rejected",
    );

    const bulkAddResponse = await enqueueBulkChangeTag(token, bulkBody);
    assert.equal(bulkAddResponse.status, 202);
    const bulkAddJob = await bulkAddResponse.json() as { id: string };
    const completedBulkAddJob = await waitForBulkTagJob(
      runningHttpServer.baseUrl,
      token,
      bulkAddJob.id,
      originalFetch,
    );
    assert.equal(completedBulkAddJob.status, "completed");
    assert.deepEqual(
      {
        requestedCount: completedBulkAddJob.requestedCount,
        changedCount: completedBulkAddJob.changedCount,
        unchangedCount: completedBulkAddJob.unchangedCount,
      },
      {
      requestedCount: 2,
      changedCount: 2,
      unchangedCount: 0,
      },
    );
    assert.equal(
      (await originalFetch(
        `${runningHttpServer.baseUrl}/records/bulk-tags/jobs`,
      )).status,
      401,
      "bulk job history requires authentication",
    );
    assert.equal(
      (await originalFetch(
        `${runningHttpServer.baseUrl}/records/bulk-tags/jobs`,
        { headers: { "x-api-test-auth": viewerToken } },
      )).status,
      403,
      "viewers cannot inspect bulk tag jobs",
    );
    assert.equal(
      (await originalFetch(
        `${runningHttpServer.baseUrl}/records/bulk-tags/jobs/${bulkAddJob.id}`,
        { headers: { "x-api-test-auth": otherOperatorToken } },
      )).status,
      404,
      "operators cannot inspect another user's bulk tag job",
    );
    const bulkHistory = await db
      .select()
      .from(recordHistoryTable)
      .where(eq(recordHistoryTable.recordId, existingCsvRecordJson.id))
      .orderBy(asc(recordHistoryTable.id));
    assert.equal(bulkHistory.length, 2);
    assert.equal(bulkHistory[1].action, "updated");
    assert.deepEqual(bulkHistory[1].changes?.tags, {
      added: [csvTagName, secondBulkTagName],
      removed: [],
    });
    assert.equal(bulkHistory[1].userId, userId);
    const importedBulkHistory = await db
      .select()
      .from(recordHistoryTable)
      .where(eq(recordHistoryTable.recordId, importedRecordId))
      .orderBy(asc(recordHistoryTable.id));
    assert.equal(
      importedBulkHistory.length,
      2,
      "a record gets one history entry when at least one selected tag changes",
    );
    assert.deepEqual(importedBulkHistory[1].changes?.tags, {
      added: [secondBulkTagName],
      removed: [],
    }, "history lists only the tag that was actually added to this record");
    const repeatedBulkAddResponse = await bulkChangeTag(token, bulkBody);
    assert.equal(repeatedBulkAddResponse.status, 200);
    assert.deepEqual(await repeatedBulkAddResponse.json(), {
      requestedCount: 2,
      changedCount: 0,
      unchangedCount: 2,
    }, "repeating a completed tag change reports all records as unchanged");
    assert.equal(
      (await db
        .select()
        .from(recordHistoryTable)
        .where(eq(recordHistoryTable.recordId, importedRecordId))).length,
      2,
      "unchanged records do not get duplicate history entries",
    );

    const concurrentFilteredBulkBody = {
      selection: { filters: { tagId: concurrentBulkFilterTagId } },
      tagIds: [concurrentBulkTagId],
      action: "add",
    };
    const concurrentBulkRecords = await db
      .insert(recordsTable)
      .values(
        Array.from({ length: 2 }, (_, index) => ({
          title: `bulk-concurrent-record-${suffix}-${index}`,
          content: "",
          source: "web_form" as const,
          createdBy: userId,
        })),
      )
      .returning({ id: recordsTable.id });
    const concurrentBulkRecordIds = concurrentBulkRecords.map(({ id }) => id);
    savedRecordIds.push(...concurrentBulkRecordIds);
    await db.insert(recordTagsTable).values(
      concurrentBulkRecordIds.map((recordId) => ({
        recordId,
        tagId: concurrentBulkFilterTagId!,
      })),
    );
    const concurrentBulkHistoryBefore = await db
      .select({
        recordId: recordHistoryTable.recordId,
        id: recordHistoryTable.id,
      })
      .from(recordHistoryTable)
      .where(inArray(recordHistoryTable.recordId, concurrentBulkRecordIds));
    const concurrentBulkResponses = await Promise.all([
      bulkChangeTag(token, concurrentFilteredBulkBody),
      bulkChangeTag(otherOperatorToken, concurrentFilteredBulkBody),
    ]);
    assert.deepEqual(
      concurrentBulkResponses.map(({ status }) => status),
      [200, 200],
      "overlapping filtered tag changes both complete successfully",
    );
    const concurrentBulkResults = await Promise.all(
      concurrentBulkResponses.map(async (response) =>
        await response.json() as {
          requestedCount: number;
          changedCount: number;
          unchangedCount: number;
        },
      ),
    );
    assert.deepEqual(
      concurrentBulkResults.reduce(
        (totals, result) => ({
          requestedCount: totals.requestedCount + result.requestedCount,
          changedCount: totals.changedCount + result.changedCount,
          unchangedCount: totals.unchangedCount + result.unchangedCount,
        }),
        { requestedCount: 0, changedCount: 0, unchangedCount: 0 },
      ),
      { requestedCount: 4, changedCount: 2, unchangedCount: 2 },
      "overlapping requests count each filtered record as changed only once",
    );
    assert.deepEqual(
      concurrentBulkResults.map(({ changedCount, unchangedCount }) => [
        changedCount,
        unchangedCount,
      ]).sort((left, right) => left[0] - right[0]),
      [[0, 2], [2, 0]],
      "one request makes the changes and the other reports both records unchanged",
    );
    const concurrentBulkTagLinks = await db
      .select({
        recordId: recordTagsTable.recordId,
        tagId: recordTagsTable.tagId,
      })
      .from(recordTagsTable)
      .where(and(
        inArray(recordTagsTable.recordId, concurrentBulkRecordIds),
        eq(recordTagsTable.tagId, concurrentBulkTagId!),
      ));
    assert.deepEqual(
      concurrentBulkTagLinks.map(({ recordId }) => recordId).sort((a, b) => a - b),
      [...concurrentBulkRecordIds].sort((a, b) => a - b),
      "every matching record ends with the requested tag exactly once",
    );
    const concurrentBulkHistoryAfter = await db
      .select({
        recordId: recordHistoryTable.recordId,
        changes: recordHistoryTable.changes,
      })
      .from(recordHistoryTable)
      .where(inArray(recordHistoryTable.recordId, concurrentBulkRecordIds));
    const concurrentBulkHistory = concurrentBulkHistoryAfter.filter(
      (entry) =>
        entry.changes?.tags?.added.includes(concurrentBulkTagName),
    );
    assert.deepEqual(
      concurrentBulkHistory.map(({ recordId }) => recordId).sort((a, b) => a - b),
      [...concurrentBulkRecordIds].sort((a, b) => a - b),
      "each record gets one history entry for the concurrent tag change",
    );
    assert.equal(
      concurrentBulkHistoryAfter.length,
      concurrentBulkHistoryBefore.length + concurrentBulkRecordIds.length,
      "the losing request does not create duplicate history",
    );

    const snapshotRecords = await db
      .insert(recordsTable)
      .values(
        Array.from({ length: 2 }, (_, index) => ({
          title: `bulk-snapshot-record-${suffix}-${index}`,
          content: "",
          source: "web_form" as const,
          createdBy: userId,
        })),
      )
      .returning({ id: recordsTable.id });
    const snapshotRecordIds = snapshotRecords.map(({ id }) => id);
    savedRecordIds.push(...snapshotRecordIds);
    await db.insert(recordTagsTable).values(
      snapshotRecordIds.map((recordId) => ({
        recordId,
        tagId: snapshotFilterTagId!,
      })),
    );
    let lateMatchingRecordId: number | undefined;
    let snapshotJobId: string | undefined;
    await db.transaction(async (tx) => {
      // Hold the worker's activity lock until after changing filter membership.
      await tx.execute(recordActivityReadLock);
      const acceptedSnapshotJob = await enqueueBulkChangeTag(token, {
        selection: { filters: { tagId: snapshotFilterTagId } },
        tagIds: [secondBulkTagId],
        action: "add",
      });
      assert.equal(acceptedSnapshotJob.status, 202);
      snapshotJobId = (await acceptedSnapshotJob.json() as { id: string }).id;

      await tx
        .delete(recordTagsTable)
        .where(and(
          eq(recordTagsTable.recordId, snapshotRecordIds[0]),
          eq(recordTagsTable.tagId, snapshotFilterTagId!),
        ));
      const [lateRecord] = await tx
        .insert(recordsTable)
        .values({
          title: `bulk-snapshot-late-${suffix}`,
          content: "",
          source: "web_form",
          createdBy: userId,
        })
        .returning({ id: recordsTable.id });
      lateMatchingRecordId = lateRecord.id;
      await tx.insert(recordTagsTable).values({
        recordId: lateRecord.id,
        tagId: snapshotFilterTagId!,
      });
    });
    assert.ok(snapshotJobId);
    assert.ok(lateMatchingRecordId);
    savedRecordIds.push(lateMatchingRecordId);
    const snapshotJobResult = await waitForBulkTagJob(
      runningHttpServer.baseUrl,
      token,
      snapshotJobId,
      originalFetch,
    );
    assert.equal(snapshotJobResult.status, "completed");
    assert.deepEqual(
      {
        targetCount: snapshotJobResult.targetCount,
        requestedCount: snapshotJobResult.requestedCount,
        changedCount: snapshotJobResult.changedCount,
      },
      { targetCount: 2, requestedCount: 2, changedCount: 2 },
      "the job processes exactly the immutable selection captured when it was accepted",
    );
    const snapshotResultTagLinks = await db
      .select({ recordId: recordTagsTable.recordId })
      .from(recordTagsTable)
      .where(and(
        inArray(recordTagsTable.recordId, [
          ...snapshotRecordIds,
          lateMatchingRecordId,
        ]),
        eq(recordTagsTable.tagId, secondBulkTagId!),
      ));
    assert.deepEqual(
      snapshotResultTagLinks.map(({ recordId }) => recordId).sort((a, b) => a - b),
      [...snapshotRecordIds].sort((a, b) => a - b),
      "records leaving the filter remain selected, while new matches are excluded",
    );

    const filterBulkResponse = await bulkChangeTag(token, {
      selection: { filters: { tagId: csvTagId } },
      tagIds: [csvTagId, secondBulkTagId],
      action: "add",
    });
    assert.equal(filterBulkResponse.status, 200);
    assert.deepEqual(await filterBulkResponse.json(), {
      requestedCount: 2,
      changedCount: 0,
      unchangedCount: 2,
    }, "filter selection applies to every matching record without sending their IDs");
    const excludedFilterBulkResponse = await bulkChangeTag(token, {
      selection: {
        filters: { tagId: csvTagId },
        excludedRecordIds: [importedRecordId],
      },
      tagIds: [csvTagId, secondBulkTagId],
      action: "add",
    });
    assert.equal(excludedFilterBulkResponse.status, 200);
    assert.deepEqual(await excludedFilterBulkResponse.json(), {
      requestedCount: 1,
      changedCount: 0,
      unchangedCount: 1,
    }, "filter selection can exclude a bounded set of records");

    const largeBulkRecords = await db
      .insert(recordsTable)
      .values(
        Array.from({ length: 503 }, (_, index) => ({
          title: `bulk-large-${suffix}-${index}`,
          content: "",
          source: "web_form" as const,
          createdBy: userId,
        })),
      )
      .returning({ id: recordsTable.id });
    largeBulkRecordIds.push(...largeBulkRecords.map(({ id }) => id));
    await db.insert(recordTagsTable).values(
      largeBulkRecordIds.map((recordId) => ({
        recordId,
        tagId: largeBulkFilterTagId!,
      })),
    );
    const excludedLargeRecordId = largeBulkRecordIds[largeBulkRecordIds.length - 1];
    const largeFilteredBulkBody = {
      selection: {
        filters: { tagId: largeBulkFilterTagId },
        excludedRecordIds: [excludedLargeRecordId],
      },
      tagIds: [secondBulkTagId],
      action: "add",
    };
    const largeFilteredBulkResponse = await bulkChangeTag(token, largeFilteredBulkBody);
    assert.equal(largeFilteredBulkResponse.status, 200);
    assert.deepEqual(await largeFilteredBulkResponse.json(), {
      requestedCount: 502,
      changedCount: 502,
      unchangedCount: 0,
    }, "a filtered selection spanning multiple 500-record batches reports exact totals");

    const largeBulkTagLinks = await db
      .select({
        recordId: recordTagsTable.recordId,
        tagId: recordTagsTable.tagId,
      })
      .from(recordTagsTable)
      .where(inArray(recordTagsTable.recordId, largeBulkRecordIds));
    assert.equal(largeBulkTagLinks.length, 1005);
    assert.equal(
      largeBulkTagLinks.filter(({ tagId }) => tagId === largeBulkFilterTagId).length,
      503,
      "all fixture records remain in the shared filter selection",
    );
    assert.equal(
      largeBulkTagLinks.filter(({ tagId }) => tagId === secondBulkTagId).length,
      502,
      "every included record receives the tag exactly once",
    );
    assert.equal(
      largeBulkTagLinks.filter(
        ({ recordId, tagId }) =>
          recordId === excludedLargeRecordId && tagId === secondBulkTagId,
      ).length,
      0,
      "the explicitly excluded record remains unchanged",
    );
    const largeBulkHistory = await db
      .select({ recordId: recordHistoryTable.recordId })
      .from(recordHistoryTable)
      .where(inArray(recordHistoryTable.recordId, largeBulkRecordIds));
    assert.equal(largeBulkHistory.length, 502);
    assert.equal(
      new Set(largeBulkHistory.map(({ recordId }) => recordId)).size,
      502,
      "each changed record gets exactly one history entry",
    );
    const repeatedLargeFilteredBulkResponse = await bulkChangeTag(
      token,
      largeFilteredBulkBody,
    );
    assert.equal(repeatedLargeFilteredBulkResponse.status, 200);
    assert.deepEqual(await repeatedLargeFilteredBulkResponse.json(), {
      requestedCount: 502,
      changedCount: 0,
      unchangedCount: 502,
    }, "repeating the large selection does not count or change records twice");
    assert.equal(
      (await db
        .select({ recordId: recordHistoryTable.recordId })
        .from(recordHistoryTable)
        .where(inArray(recordHistoryTable.recordId, largeBulkRecordIds))).length,
      502,
      "repeating the change does not create duplicate history",
    );

    const bulkRemoveResponse = await bulkChangeTag(administratorToken, {
      ...bulkBody,
      action: "remove",
    });
    assert.equal(bulkRemoveResponse.status, 200);
    assert.deepEqual(await bulkRemoveResponse.json(), {
      requestedCount: 2,
      changedCount: 2,
      unchangedCount: 0,
    });
    const adminBulkHistory = await db
      .select()
      .from(recordHistoryTable)
      .where(eq(recordHistoryTable.recordId, existingCsvRecordJson.id))
      .orderBy(asc(recordHistoryTable.id));
    const adminBulkRemovalHistory = adminBulkHistory.find((entry) =>
      entry.changes?.tags?.removed.includes(csvTagName),
    );
    assert.deepEqual(adminBulkRemovalHistory?.changes?.tags, {
      added: [],
      removed: [csvTagName, secondBulkTagName],
    });
    assert.equal(adminBulkRemovalHistory?.userId, administratorUserId);

    const getRecord = (recordId: number) =>
      originalFetch(`${runningHttpServer.baseUrl}/records/${recordId}`, {
        headers: { "x-api-test-auth": token },
      });
    const updateRecord = (recordId: number, body: unknown) =>
      originalFetch(`${runningHttpServer.baseUrl}/records/${recordId}`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-api-test-auth": token,
        },
        body: JSON.stringify(body),
      });
    const currentRecordResponse = await getRecord(existingCsvRecordJson.id);
    assert.equal(currentRecordResponse.status, 200);
    const currentRecord = (await currentRecordResponse.json()) as {
      id: number;
      title: string;
      content: string;
      version: number;
      tags: { id: number }[];
    };
    assert.ok(Number.isInteger(currentRecord.version));
    const viewerUpdateAttempt = await originalFetch(
      `${runningHttpServer.baseUrl}/records/${existingCsvRecordJson.id}`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-api-test-auth": viewerToken,
        },
        body: JSON.stringify({
          expectedVersion: currentRecord.version,
          title: "viewer-must-not-edit-this-record",
        }),
      },
    );
    assert.equal(
      viewerUpdateAttempt.status,
      403,
      "the server must reject record updates from read-only viewers",
    );
    const concurrentBodies = [
      {
        expectedVersion: currentRecord.version,
        title: `${csvExistingTitle}-concurrent-a`,
        content: "First concurrent edit",
        tagIds: [csvTagId],
      },
      {
        expectedVersion: currentRecord.version,
        title: `${csvExistingTitle}-concurrent-b`,
        content: "Second concurrent edit",
        tagIds: [],
      },
    ];
    const concurrentResponses = await Promise.all(
      concurrentBodies.map((body) =>
        updateRecord(existingCsvRecordJson.id, body),
      ),
    );
    assert.deepEqual(
      concurrentResponses.map((response) => response.status).sort(),
      [200, 409],
      "only one edit based on the same version can be saved",
    );
    const successfulEditResponse = concurrentResponses.find(
      (response) => response.status === 200,
    )!;
    const staleEditResponse = concurrentResponses.find(
      (response) => response.status === 409,
    )!;
    const successfulEdit = (await successfulEditResponse.json()) as {
      title: string;
      content: string;
      version: number;
      tags: { id: number }[];
    };
    const staleConflict = (await staleEditResponse.json()) as {
      code: string;
      message: string;
      current: typeof successfulEdit;
    };
    assert.equal(staleConflict.code, "record_version_conflict");
    assert.match(staleConflict.message, /changed by someone else/);
    assert.deepEqual(
      staleConflict.current,
      successfulEdit,
      "the conflict returns the complete latest record so the client can decide what to do",
    );
    assert.equal(successfulEdit.version, currentRecord.version + 1);

    const recordAfterConcurrentEdits = await db
      .select()
      .from(recordsTable)
      .where(eq(recordsTable.id, existingCsvRecordJson.id));
    assert.equal(recordAfterConcurrentEdits[0].title, successfulEdit.title);
    assert.equal(recordAfterConcurrentEdits[0].content, successfulEdit.content);
    assert.equal(recordAfterConcurrentEdits[0].version, successfulEdit.version);
    const tagsAfterConcurrentEdits = await db
      .select({ tagId: recordTagsTable.tagId })
      .from(recordTagsTable)
      .where(eq(recordTagsTable.recordId, existingCsvRecordJson.id));
    assert.deepEqual(
      tagsAfterConcurrentEdits.map((tag) => tag.tagId).sort(),
      successfulEdit.tags.map((tag) => tag.id).sort(),
    );
    const historyAfterConcurrentEdits = await db
      .select()
      .from(recordHistoryTable)
      .where(eq(recordHistoryTable.recordId, existingCsvRecordJson.id))
      .orderBy(asc(recordHistoryTable.id));
    assert.equal(
      historyAfterConcurrentEdits.length,
      4,
      "the rejected concurrent edit does not write another history entry",
    );
    assert.equal(
      historyAfterConcurrentEdits[3].recordTitle,
      successfulEdit.title,
    );

    const recordBeforeStaleRetry = recordAfterConcurrentEdits[0];
    const tagsBeforeStaleRetry = tagsAfterConcurrentEdits;
    const historyBeforeStaleRetry = historyAfterConcurrentEdits;
    const staleTagIds =
      successfulEdit.tags.length > 0 ? [] : [csvTagId];
    const staleRetryResponse = await updateRecord(existingCsvRecordJson.id, {
      expectedVersion: currentRecord.version,
      title: `${csvExistingTitle}-stale-overwrite`,
      content: "This stale payload must not be applied",
      tagIds: staleTagIds,
    });
    assert.equal(staleRetryResponse.status, 409);
    const staleRetryConflict = (await staleRetryResponse.json()) as {
      code: string;
      current: { version: number };
    };
    assert.equal(staleRetryConflict.code, "record_version_conflict");
    assert.equal(staleRetryConflict.current.version, successfulEdit.version);
    const recordAfterStaleRetry = await db
      .select()
      .from(recordsTable)
      .where(eq(recordsTable.id, existingCsvRecordJson.id));
    const tagsAfterStaleRetry = await db
      .select({ tagId: recordTagsTable.tagId })
      .from(recordTagsTable)
      .where(eq(recordTagsTable.recordId, existingCsvRecordJson.id));
    const historyAfterStaleRetry = await db
      .select()
      .from(recordHistoryTable)
      .where(eq(recordHistoryTable.recordId, existingCsvRecordJson.id))
      .orderBy(asc(recordHistoryTable.id));
    assert.deepEqual(
      recordAfterStaleRetry[0],
      recordBeforeStaleRetry,
      "a rejected stale write leaves record fields and version unchanged",
    );
    assert.deepEqual(
      tagsAfterStaleRetry,
      tagsBeforeStaleRetry,
      "a rejected stale write leaves tags unchanged",
    );
    assert.deepEqual(
      historyAfterStaleRetry,
      historyBeforeStaleRetry,
      "a rejected stale write leaves history unchanged",
    );

    const malformedCsvImport = await commitCsvImport(token, []);
    assert.equal(malformedCsvImport.status, 400, "an empty import is rejected");

    // Route code creates the real OpenAI client. Intercept only requests to the
    // test provider origin; API HTTP requests still travel through Node fetch
    // into the local Express server.
    const providerBaseUrl = "https://ocr-provider.invalid/v1";
    globalThis.fetch = async (input, init) => {
      const requestUrl =
        input instanceof Request ? input.url : String(input);
      if (!requestUrl.startsWith(providerBaseUrl)) {
        return originalFetch(input, init);
      }

      providerCallCount += 1;
      if (holdConcurrentProviderResponses) {
        concurrentProviderActive += 1;
        peakConcurrentProviderCalls = Math.max(
          peakConcurrentProviderCalls,
          concurrentProviderActive,
        );
        await new Promise((resolve) => setTimeout(resolve, 350));
        concurrentProviderActive -= 1;
      }
      const requestBody =
        typeof init?.body === "string"
          ? JSON.parse(init.body)
          : undefined;
      const content = requestBody?.messages?.[0]?.content as
        | { type: string; image_url?: { url?: string } }[]
        | undefined;
      sentImageDataUrl = content?.find((item) => item.type === "image_url")
        ?.image_url?.url;
      if (providerCallCount === 3 || providerCallCount >= 5) {
        return Response.json(
          { error: { message: "test provider rejected the request" } },
          { status: 401 },
        );
      }
      // The first response exercises malformed output. Later HTTP errors test
      // the durable retry path and the finite per-job attempt budget.
      return mockChatCompletion(
        providerCallCount === 1
          ? "not-json"
          : JSON.stringify({
              title: recordTitle,
              content: "Invoice total: 42.00",
              suggestedTags: ["Invoice"],
            }),
      );
    };

    const noAuthOcr = await originalFetch(`${runningHttpServer.baseUrl}/ocr`, {
      method: "POST",
      body: new FormData(),
    });
    assert.equal(noAuthOcr.status, 401, "OCR must reject missing auth");
    assert.equal(providerCallCount, 0, "unauthenticated OCR must not call AI");

    const noAuthList = await originalFetch(`${runningHttpServer.baseUrl}/records`);
    assert.equal(noAuthList.status, 401, "record listing must require auth");
    const noAuthSource = await originalFetch(
      `${runningHttpServer.baseUrl}/records/1/source`,
    );
    assert.equal(noAuthSource.status, 401, "source documents must require auth");

    const noAuthSave = await originalFetch(`${runningHttpServer.baseUrl}/records`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "unauthenticated-save",
        content: "",
        source: "mobile",
        tagIds: [],
      }),
    });
    assert.equal(noAuthSave.status, 401, "record creation must reject missing auth");

    const inaccessibleExtractionPath = `/records/2147483647/attachments/${randomUUID()}/field-extractions`;
    const extractionBody = {
      idempotencyKey: randomUUID(),
      objectTypeId: 1,
      schemaVersion: 1,
    };
    const noAuthExtraction = await originalFetch(`${runningHttpServer.baseUrl}${inaccessibleExtractionPath}`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": extractionBody.idempotencyKey },
      body: JSON.stringify(extractionBody),
    });
    assert.equal(noAuthExtraction.status, 401, "field extraction must require authentication");
    const viewerExtraction = await originalFetch(`${runningHttpServer.baseUrl}${inaccessibleExtractionPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-test-auth": viewerToken,
        "Idempotency-Key": extractionBody.idempotencyKey,
      },
      body: JSON.stringify(extractionBody),
    });
    assert.equal(viewerExtraction.status, 403, "viewers must not create field extraction jobs");
    const inaccessibleExtraction = await originalFetch(`${runningHttpServer.baseUrl}${inaccessibleExtractionPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-test-auth": token,
        "Idempotency-Key": extractionBody.idempotencyKey,
      },
      body: JSON.stringify(extractionBody),
    });
    assert.equal(inaccessibleExtraction.status, 404, "field extraction must not reveal inaccessible records");
    const noAuthExtractionResult = await originalFetch(
      `${runningHttpServer.baseUrl}/field-extractions/${randomUUID()}`,
    );
    assert.equal(noAuthExtractionResult.status, 401, "field extraction results must require authentication");
    assert.equal(providerCallCount, 0, "denied field extraction must not call AI");

    const missingImage = await originalFetch(`${runningHttpServer.baseUrl}/ocr`, {
      method: "POST",
      headers: { "x-api-test-auth": token },
      body: new FormData(),
    });
    assert.equal(missingImage.status, 400, "OCR requires the image field");

    const wrongTypeForm = new FormData();
    wrongTypeForm.append(
      "image",
      new Blob(["not an image"], { type: "text/plain" }),
      "notes.txt",
    );
    const unsupportedType = await originalFetch(`${runningHttpServer.baseUrl}/ocr`, {
      method: "POST",
      headers: { "x-api-test-auth": token },
      body: wrongTypeForm,
    });
    assert.equal(unsupportedType.status, 415, "OCR rejects unsupported MIME");

    const oversizedForm = new FormData();
    oversizedForm.append(
      "image",
      new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], {
        type: "image/png",
      }),
      "oversized-scan.png",
    );
    const oversizedUpload = await originalFetch(
      `${runningHttpServer.baseUrl}/ocr`,
      {
        method: "POST",
        headers: { "x-api-test-auth": token },
        body: oversizedForm,
      },
    );
    assert.equal(
      oversizedUpload.status,
      413,
      "OCR must reject files one byte over its 10 MB limit",
    );
    assert.equal(providerCallCount, 0, "rejected uploads must not call AI");

    const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const uploadImage = async (
      authToken = token,
      key = randomUUID(),
      bytes = imageBytes,
    ) => {
      const form = new FormData();
      form.append(
        "image",
        new Blob([bytes], { type: "image/png" }),
        "original-scan.png",
      );
      form.append("idempotencyKey", key);
      return originalFetch(`${runningHttpServer.baseUrl}/ocr`, {
        method: "POST",
        headers: { "x-api-test-auth": authToken },
        body: form,
      });
    };
    const getOcrJob = (authToken: string, jobId: string) =>
      originalFetch(`${runningHttpServer.baseUrl}/ocr/jobs/${jobId}`, {
        headers: { "x-api-test-auth": authToken },
      });
    const waitForOcrJob = async (authToken: string, jobId: string) => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const response = await getOcrJob(authToken, jobId);
        assert.equal(response.status, 200);
        const job = (await response.json()) as {
          status: string;
          attemptCount: number;
          attachmentId: string;
          result: null | { title: string; content: string; suggestedTags: string[] };
          errorMessage: string | null;
        };
        if (job.status === "completed" || job.status === "retry_needed") return job;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail(`OCR job ${jobId} did not leave its active state`);
    };

    const viewerOcr = await uploadImage(viewerToken);
    assert.equal(
      viewerOcr.status,
      403,
      "an authenticated viewer must not be allowed to use OCR",
    );
    assert.equal(providerCallCount, 0, "denied OCR must not call AI");

    const firstJobKey = randomUUID();
    const firstOcrAttempt = await uploadImage(token, firstJobKey);
    assert.equal(firstOcrAttempt.status, 202, "upload returns an accepted job without waiting for OCR");
    const createdJob = (await firstOcrAttempt.json()) as {
      id: string;
      status: string;
      attemptCount: number;
      attachmentId: string;
    };
    assert.equal(createdJob.status, "pending");
    assert.match(createdJob.id, /^[0-9a-f-]{36}$/i);
    assert.equal(createdJob.attemptCount, 0);
    const malformedJob = await waitForOcrJob(token, createdJob.id);
    assert.equal(malformedJob.status, "retry_needed");
    assert.equal(malformedJob.attemptCount, 1);
    assert.ok(malformedJob.errorMessage);
    assert.equal(providerCallCount, 1);
    assert.equal(
      sentImageDataUrl,
      `data:image/png;base64,${imageBytes.toString("base64")}`,
      "the uploaded multipart photo must reach the OCR provider unchanged",
    );

    const duplicateUpload = await uploadImage(token, firstJobKey);
    assert.equal(duplicateUpload.status, 202);
    assert.equal(
      ((await duplicateUpload.json()) as { id: string }).id,
      createdJob.id,
      "repeating the same upload key returns the original durable job",
    );
    const mismatchedDuplicate = await uploadImage(
      token,
      firstJobKey,
      Buffer.from([...imageBytes, 0x01]),
    );
    assert.equal(mismatchedDuplicate.status, 409, "the same key cannot represent a different image");
    const foreignJob = await getOcrJob(otherOperatorToken, createdJob.id);
    assert.equal(foreignJob.status, 404, "OCR results are isolated to their owner");
    assert.equal(
      (await originalFetch(`${runningHttpServer.baseUrl}/ocr/jobs`, {
        headers: { "x-api-test-auth": viewerToken },
      })).status,
      403,
      "viewers cannot inspect OCR jobs",
    );
    const ownJobsResponse = await originalFetch(`${runningHttpServer.baseUrl}/ocr/jobs`, {
      headers: { "x-api-test-auth": token },
    });
    assert.equal(ownJobsResponse.status, 200);
    assert.deepEqual(
      ((await ownJobsResponse.json()) as { id: string }[]).map((job) => job.id),
      [createdJob.id],
    );
    const imageResponse = await originalFetch(
      `${runningHttpServer.baseUrl}/ocr/jobs/${createdJob.id}/image`,
      { headers: { "x-api-test-auth": token } },
    );
    assert.equal(imageResponse.status, 200, "the original image remains available after OCR failure");
    assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), imageBytes);

    const retryAccepted = await originalFetch(
      `${runningHttpServer.baseUrl}/ocr/jobs/${createdJob.id}/retry`,
      { method: "POST", headers: { "x-api-test-auth": token } },
    );
    assert.equal(retryAccepted.status, 202);
    const completedJob = await waitForOcrJob(token, createdJob.id);
    assert.equal(completedJob.status, "completed");
    assert.equal(completedJob.attemptCount, 2);
    assert.equal(completedJob.result?.title, recordTitle);
    assert.equal(completedJob.result?.content, "Invoice total: 42.00");
    assert.deepEqual(completedJob.result?.suggestedTags, ["Invoice"]);
    const ocrResult = {
      ...completedJob.result!,
      attachmentId: completedJob.attachmentId,
    };
    assert.equal(providerCallCount, 2);

    const providerErrorAttempt = await uploadImage();
    assert.equal(providerErrorAttempt.status, 202);
    const providerErrorJob = (await providerErrorAttempt.json()) as { id: string };
    const providerErrorResult = await waitForOcrJob(token, providerErrorJob.id);
    assert.equal(providerErrorResult.status, "retry_needed");
    assert.equal(providerErrorResult.attemptCount, 1);
    assert.equal(providerCallCount, 3);
    const providerErrorRetry = await originalFetch(
      `${runningHttpServer.baseUrl}/ocr/jobs/${providerErrorJob.id}/retry`,
      { method: "POST", headers: { "x-api-test-auth": token } },
    );
    assert.equal(providerErrorRetry.status, 202);
    assert.equal((await waitForOcrJob(token, providerErrorJob.id)).status, "completed");
    assert.equal(providerCallCount, 4);

    const exhaustedResponse = await uploadImage();
    assert.equal(exhaustedResponse.status, 202);
    const exhaustedJob = (await exhaustedResponse.json()) as { id: string };
    assert.equal((await waitForOcrJob(token, exhaustedJob.id)).status, "retry_needed");
    for (const expectedAttempt of [2, 3]) {
      const retry = await originalFetch(
        `${runningHttpServer.baseUrl}/ocr/jobs/${exhaustedJob.id}/retry`,
        { method: "POST", headers: { "x-api-test-auth": token } },
      );
      assert.equal(retry.status, 202);
      const failed = await waitForOcrJob(token, exhaustedJob.id);
      assert.equal(failed.status, "retry_needed");
      assert.equal(failed.attemptCount, expectedAttempt);
    }
    const exhaustedAgain = await originalFetch(
      `${runningHttpServer.baseUrl}/ocr/jobs/${exhaustedJob.id}/retry`,
      { method: "POST", headers: { "x-api-test-auth": token } },
    );
    assert.equal(exhaustedAgain.status, 409, "the fixed attempt budget prevents repeated AI calls");
    assert.equal(providerCallCount, 7);

    // Simulate an API restart after a previously successful job was claimed
    // again but before the worker could finish. The durable row keeps its
    // earlier result, source attachment, and consumed attempt count.
    const interruptedAt = new Date(Date.now() - 11 * 60_000);
    await db
      .update(ocrJobsTable)
      .set({
        status: "processing",
        updatedAt: interruptedAt,
      })
      .where(eq(ocrJobsTable.id, createdJob.id));

    const stopRestartedWorker = startOcrJobWorker();
    let recoveredJob: Awaited<ReturnType<typeof waitForOcrJob>>;
    try {
      recoveredJob = await waitForOcrJob(token, createdJob.id);
    } finally {
      stopRestartedWorker();
    }
    assert.equal(recoveredJob.status, "retry_needed");
    assert.equal(
      recoveredJob.attemptCount,
      2,
      "recovery does not consume another OCR attempt",
    );
    assert.deepEqual(
      recoveredJob.result,
      completedJob.result,
      "recovery retains the result already stored on the durable job",
    );
    assert.match(recoveredJob.errorMessage ?? "", /przerwana/i);
    const recoveredImage = await originalFetch(
      `${runningHttpServer.baseUrl}/ocr/jobs/${createdJob.id}/image`,
      { headers: { "x-api-test-auth": token } },
    );
    assert.equal(recoveredImage.status, 200);
    assert.deepEqual(
      Buffer.from(await recoveredImage.arrayBuffer()),
      imageBytes,
      "recovery retains the original uploaded image",
    );

    const recoveredRetry = await originalFetch(
      `${runningHttpServer.baseUrl}/ocr/jobs/${createdJob.id}/retry`,
      { method: "POST", headers: { "x-api-test-auth": token } },
    );
    assert.equal(recoveredRetry.status, 202);
    const exhaustedRecoveredJob = await waitForOcrJob(token, createdJob.id);
    assert.equal(exhaustedRecoveredJob.status, "retry_needed");
    assert.equal(
      exhaustedRecoveredJob.attemptCount,
      3,
      "retry after recovery consumes only the remaining allowed attempt",
    );
    assert.deepEqual(exhaustedRecoveredJob.result, completedJob.result);
    const overLimitRecoveredRetry = await originalFetch(
      `${runningHttpServer.baseUrl}/ocr/jobs/${createdJob.id}/retry`,
      { method: "POST", headers: { "x-api-test-auth": token } },
    );
    assert.equal(overLimitRecoveredRetry.status, 409);
    assert.equal(providerCallCount, 8, "the exhausted retry is not sent to the provider");

    const concurrentProviderCallStart = providerCallCount;
    peakConcurrentProviderCalls = 0;
    holdConcurrentProviderResponses = true;
    let concurrentJobIds: string[] = [];
    try {
      const concurrentJobResponses = await Promise.all(
        Array.from({ length: 4 }, () => uploadImage()),
      );
      const concurrentJobs = await Promise.all(
        concurrentJobResponses.map(async (response) => {
          assert.equal(response.status, 202);
          return (await response.json()) as { id: string };
        }),
      );
      concurrentJobIds = concurrentJobs.map((job) => job.id);
      const independentWorkerPumps = [createOcrQueuePump(), createOcrQueuePump()];
      await Promise.all(independentWorkerPumps.map((pump) => pump()));
      const concurrentResults = await Promise.all(
        concurrentJobIds.map((jobId) => waitForOcrJob(token, jobId)),
      );
      assert.ok(
        concurrentResults.every((job) => job.attemptCount === 1),
        "independent workers must not claim the same queued job twice",
      );
    } finally {
      holdConcurrentProviderResponses = false;
    }
    assert.equal(
      providerCallCount - concurrentProviderCallStart,
      concurrentJobIds.length,
      "each queued job is sent to the provider exactly once",
    );
    assert.equal(
      peakConcurrentProviderCalls,
      OCR_CONCURRENCY,
      `multiple workers must saturate, but never exceed, the shared limit of ${OCR_CONCURRENCY}`,
    );

    assert.equal(
      (await db
        .select({ id: recordSourceAttachmentsTable.id })
        .from(recordSourceAttachmentsTable)
        .where(eq(recordSourceAttachmentsTable.ownerId, userId))).length,
      7,
      "each durable job retains exactly one staged source image",
    );
    const saveBody: {
      title: string;
      content: string;
      source: string;
      tagIds: number[];
      attachmentId?: string;
    } = {
      title: ocrResult.title,
      content: ocrResult.content,
      source: "mobile",
      tagIds: [],
      attachmentId: ocrResult.attachmentId,
    };
    const viewerSave = await originalFetch(
      `${runningHttpServer.baseUrl}/records`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-test-auth": viewerToken,
        },
        body: JSON.stringify({
          ...saveBody,
          title: viewerDeniedTitle,
        }),
      },
    );
    assert.equal(
      viewerSave.status,
      403,
      "an authenticated viewer must not be allowed to save records",
    );

    const saveRecord = (key: string, body: typeof saveBody) =>
      originalFetch(`${runningHttpServer.baseUrl}/records`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-test-auth": token,
          "Idempotency-Key": key,
        },
        body: JSON.stringify(body),
      });

    const rejectedAttachmentSave = await saveRecord(idempotencyKey, {
      ...saveBody,
      attachmentId: randomUUID(),
    });
    assert.equal(rejectedAttachmentSave.status, 400);
    assert.equal(
      (await db
        .select({ id: recordsTable.id })
        .from(recordsTable)
        .where(eq(recordsTable.title, recordTitle))).length,
      0,
      "an invalid attachment must not create a record",
    );

    const foreignOwnerSave = await originalFetch(
      `${runningHttpServer.baseUrl}/records`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-test-auth": otherOperatorToken,
          "Idempotency-Key": randomUUID(),
        },
        body: JSON.stringify({ ...saveBody, title: foreignOwnerTitle }),
      },
    );
    assert.equal(foreignOwnerSave.status, 400);
    assert.equal(
      (await db
        .select({ id: recordsTable.id })
        .from(recordsTable)
        .where(eq(recordsTable.title, foreignOwnerTitle))).length,
      0,
      "another operator cannot attach an image uploaded by someone else",
    );

    const firstSave = await saveRecord(idempotencyKey, saveBody);
    assert.equal(firstSave.status, 201, "authenticated operator can save");
    const firstSavedRecord = (await firstSave.json()) as {
      id: number;
      title: string;
      content: string;
      source: string;
      tags: unknown[];
      hasSourceDocument: boolean;
    };
    savedRecordIds.push(firstSavedRecord.id);
    assert.equal(firstSavedRecord.title, recordTitle);
    assert.equal(firstSavedRecord.source, "mobile");
    assert.equal(firstSavedRecord.hasSourceDocument, true);

    const exhaustedExtractionId = randomUUID();
    await db.insert(aiFieldExtractionJobsTable).values({
      id: exhaustedExtractionId,
      ownerId: userId,
      recordId: firstSavedRecord.id,
      recordVersion: 1,
      sourceVersionId: ocrResult.attachmentId,
      sourceIsLegacy: 1,
      objectTypeId: 1,
      schemaVersion: 1,
      definitionSnapshot: { fields: [], recordTemplate: "", caseTemplate: "" },
      idempotencyKey: randomUUID(),
      status: "retry_needed",
      attemptCount: 3,
    });
    const exhaustedRetry = await originalFetch(
      `${runningHttpServer.baseUrl}/field-extractions/${exhaustedExtractionId}/retry`,
      {
        method: "POST",
        headers: { "x-api-test-auth": token },
      },
    );
    assert.equal(exhaustedRetry.status, 409, "field extraction retries stop at the configured attempt limit");

    const sourceForViewer = await originalFetch(
      `${runningHttpServer.baseUrl}/records/${firstSavedRecord.id}/source`,
      { headers: { "x-api-test-auth": viewerToken } },
    );
    assert.equal(sourceForViewer.status, 200, "authenticated record readers can open the original");
    assert.equal(
      sourceForViewer.headers.get("cache-control"),
      "private, no-store, max-age=0",
    );
    assert.equal(sourceForViewer.headers.get("content-type"), "image/png");
    assert.deepEqual(
      Buffer.from(await sourceForViewer.arrayBuffer()),
      imageBytes,
      "source retrieval returns the original image bytes",
    );

    const retrySave = await saveRecord(idempotencyKey, saveBody);
    assert.equal(retrySave.status, 201, "retry replays the original save");
    assert.deepEqual(
      await retrySave.json(),
      firstSavedRecord,
      "an idempotent retry returns the same record instead of a duplicate",
    );

    const { attachmentId: _attachmentId, ...recordWithoutAttachment } = saveBody;
    const secondSave = await saveRecord(secondIdempotencyKey, {
      ...recordWithoutAttachment,
      title: `${recordTitle}-changed`,
    });
    assert.equal(secondSave.status, 201);
    const changedSavedRecord = (await secondSave.json()) as {
      id: number;
    };
    savedRecordIds.push(changedSavedRecord.id);

    const reusedKeyWithDifferentPayload = await saveRecord(idempotencyKey, {
      ...saveBody,
      content: "different retry payload",
    });
    assert.equal(
      reusedKeyWithDifferentPayload.status,
      409,
      "the same idempotency key cannot silently save a different payload",
    );

    const listResponse = await originalFetch(
      `${runningHttpServer.baseUrl}/records?source=mobile`,
      { headers: { "x-api-test-auth": token } },
    );
    assert.equal(listResponse.status, 200);
    const listed = (await listResponse.json()) as {
      records: { id: number; title: string; source: string }[];
      total: number;
    };
    const matchingSavedRecords = listed.records.filter((record) =>
      savedRecordIds.includes(record.id),
    );
    assert.equal(matchingSavedRecords.length, 2);
    assert.equal(listed.total >= 2, true);
    assert.deepEqual(
      matchingSavedRecords.map((record) => record.id).sort((a, b) => a - b),
      [firstSavedRecord.id, changedSavedRecord.id].sort((a, b) => a - b),
      "the list route exposes saved records while the retry remains one row",
    );

    const firstRecordRows = await db
      .select({ id: recordsTable.id })
      .from(recordsTable)
      .where(
        and(
          eq(recordsTable.createdBy, userId),
          eq(recordsTable.title, recordTitle),
        ),
      );
    assert.equal(
      firstRecordRows.length,
      1,
      "retrying the same save must not create a duplicate row",
    );
    assert.equal(
      (
        await db
          .select()
          .from(recordHistoryTable)
          .where(eq(recordHistoryTable.recordId, firstSavedRecord.id))
      ).length,
      1,
      "a retried save must write only one created-history entry",
    );

    const deletedSourceRecord = await originalFetch(
      `${runningHttpServer.baseUrl}/records/${firstSavedRecord.id}`,
      {
        method: "DELETE",
        headers: { "x-api-test-auth": administratorToken },
      },
    );
    assert.equal(deletedSourceRecord.status, 200);
    const sourceAfterDelete = await originalFetch(
      `${runningHttpServer.baseUrl}/records/${firstSavedRecord.id}/source`,
      { headers: { "x-api-test-auth": viewerToken } },
    );
    assert.equal(sourceAfterDelete.status, 404, "deleting the record removes access to its source");
  } finally {
    globalThis.fetch = originalFetch;
    await http?.close();

    const remainingAttachments = await db
      .select({
        id: recordSourceAttachmentsTable.id,
        objectPath: recordSourceAttachmentsTable.objectPath,
      })
      .from(recordSourceAttachmentsTable)
      .where(
        inArray(recordSourceAttachmentsTable.ownerId, [
          userId,
          otherOperatorUserId,
        ]),
      );
    for (const attachment of remainingAttachments) {
      await deletePrivateSourceImage(attachment.objectPath).catch(() => {});
    }
    await db
      .delete(recordSourceAttachmentsTable)
      .where(
        inArray(recordSourceAttachmentsTable.ownerId, [
          userId,
          otherOperatorUserId,
        ]),
      );

    const titleRows = await db
      .select({ id: recordsTable.id })
      .from(recordsTable)
      .where(
        and(
          inArray(recordsTable.createdBy, [userId, otherOperatorUserId]),
          inArray(recordsTable.title, [
            recordTitle,
            `${recordTitle}-changed`,
            foreignOwnerTitle,
            concurrentCsvImportedTitle,
          ]),
        ),
      );
    const recordIds = [
      ...new Set([
        ...savedRecordIds,
        ...largeBulkRecordIds,
        ...titleRows.map((row) => row.id),
      ]),
    ];
    if (recordIds.length > 0) {
      await db
        .delete(recordHistoryTable)
        .where(inArray(recordHistoryTable.recordId, recordIds));
      await db.delete(recordsTable).where(inArray(recordsTable.id, recordIds));
    }
    const testTagIds = [
      csvTagId,
      secondBulkTagId,
      largeBulkFilterTagId,
      concurrentBulkFilterTagId,
      concurrentBulkTagId,
      snapshotFilterTagId,
    ].filter(
      (tagId): tagId is number => tagId !== undefined,
    );
    if (testTagIds.length > 0) {
      await db.delete(tagsTable).where(inArray(tagsTable.id, testTagIds));
    }
    await db
      .delete(recordCreationIdempotencyTable)
      .where(
        inArray(recordCreationIdempotencyTable.ownerId, [
          userId,
          otherOperatorUserId,
        ]),
      );
    await db
      .delete(usersTable)
      .where(
        inArray(usersTable.id, [
          userId,
          viewerUserId,
          administratorUserId,
          otherOperatorUserId,
        ]),
      );
  }
});