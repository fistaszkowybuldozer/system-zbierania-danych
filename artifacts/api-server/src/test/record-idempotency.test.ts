import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  recordCreationIdempotencyTable,
  recordHistoryTable,
  recordsTable,
  rolesTable,
  usersTable,
} from "@workspace/db/schema";
import recordsRouter from "../routes/records";
import { deleteRecordWithHistory } from "../routes/records";

type RouteLayer = {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack?: { handle: unknown }[];
  };
};

type CreateBody = {
  title: string;
  content: string;
  source: "mobile";
  tagIds: number[];
};

type RouteResult = { status: number; body: unknown };
type Handler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => void | Promise<void>;

function getCreateHandler(): Handler {
  const route = (
    recordsRouter as unknown as { stack: RouteLayer[] }
  ).stack.find(
    (layer) =>
      layer.route?.path === "/records" && layer.route.methods?.post === true,
  )?.route;
  assert.ok(route, "POST /records should be registered");
  const handler = route.stack?.at(-1)?.handle as Handler | undefined;
  assert.ok(handler, "POST /records should have a request handler");
  return handler;
}

async function invokeCreate(
  handler: Handler,
  body: CreateBody,
  userId: string,
  key: string,
): Promise<RouteResult> {
  let status = 200;
  let responseBody: unknown;
  const req = {
    body,
    userId,
    get: (name: string) =>
      name.toLowerCase() === "idempotency-key" ? key : undefined,
  } as unknown as Request;
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json(value: unknown) {
      responseBody = value;
      return this;
    },
  } as unknown as Response;

  await handler(req, res, (() => undefined) as NextFunction);
  return { status, body: responseBody };
}

test("POST /records idempotency is atomic, owner-scoped, and survives record deletion", async () => {
  const suffix = randomUUID();
  const firstUserId = `record-idempotency-a-${suffix}`;
  const secondUserId = `record-idempotency-b-${suffix}`;
  const key = randomUUID();
  const invalidKey = "not-a-uuid";
  const invalidTagsKey = randomUUID();
  const body: CreateBody = {
    title: `idempotent-record-${suffix}`,
    content: "saved once",
    source: "mobile",
    tagIds: [],
  };
  const invalidTagsBody: CreateBody = {
    ...body,
    title: `invalid-idempotency-record-${suffix}`,
    tagIds: [2_147_483_647],
  };
  const [operatorRole] = await db
    .select({ id: rolesTable.id })
    .from(rolesTable)
    .where(eq(rolesTable.name, "operator"))
    .limit(1);
  assert.ok(operatorRole, "operator role must be seeded for database tests");
  await db.insert(usersTable).values([
    {
      id: firstUserId,
      email: `${firstUserId}@example.test`,
      roleId: operatorRole.id,
    },
    {
      id: secondUserId,
      email: `${secondUserId}@example.test`,
      roleId: operatorRole.id,
    },
  ]);

  const handler = getCreateHandler();
  const recordIds: number[] = [];
  try {
    const malformed = await invokeCreate(
      handler,
      body,
      firstUserId,
      invalidKey,
    );
    assert.equal(malformed.status, 400);

    const invalidTags = await invokeCreate(
      handler,
      invalidTagsBody,
      firstUserId,
      invalidTagsKey,
    );
    assert.equal(invalidTags.status, 400);

    // A failed request must roll back its claim, so the corrected retry may
    // reuse that key with its now-valid payload.
    const correctedRetry = await invokeCreate(
      handler,
      body,
      firstUserId,
      invalidTagsKey,
    );
    assert.equal(correctedRetry.status, 201);
    const correctedRecordId = (correctedRetry.body as { id: number }).id;
    recordIds.push(correctedRecordId);

    const concurrent = await Promise.all([
      invokeCreate(handler, body, firstUserId, key),
      invokeCreate(handler, body, firstUserId, key),
      invokeCreate(handler, body, firstUserId, key),
    ]);
    assert.deepEqual(
      concurrent.map((result) => result.status),
      [201, 201, 201],
    );
    assert.deepEqual(concurrent[0].body, concurrent[1].body);
    assert.deepEqual(concurrent[0].body, concurrent[2].body);
    const firstRecordId = (concurrent[0].body as { id: number }).id;
    recordIds.push(firstRecordId);

    const createdHistory = await db
      .select()
      .from(recordHistoryTable)
      .where(eq(recordHistoryTable.recordId, firstRecordId));
    assert.equal(createdHistory.length, 1);
    assert.equal(createdHistory[0].action, "created");

    const mismatchedRetry = await invokeCreate(
      handler,
      { ...body, content: "different payload" },
      firstUserId,
      key,
    );
    assert.equal(mismatchedRetry.status, 409);

    // The same UUID belongs to a separate keyspace for each authenticated user.
    const otherOwner = await invokeCreate(handler, body, secondUserId, key);
    assert.equal(otherOwner.status, 201);
    const otherOwnerRecordId = (otherOwner.body as { id: number }).id;
    recordIds.push(otherOwnerRecordId);
    assert.notEqual(otherOwnerRecordId, firstRecordId);

    assert.equal(
      await deleteRecordWithHistory(firstRecordId, firstUserId),
      true,
    );
    const replayAfterDelete = await invokeCreate(
      handler,
      body,
      firstUserId,
      key,
    );
    assert.equal(replayAfterDelete.status, 201);
    assert.deepEqual(replayAfterDelete.body, concurrent[0].body);
    assert.equal(
      (
        await db
          .select({ id: recordsTable.id })
          .from(recordsTable)
          .where(eq(recordsTable.id, firstRecordId))
      ).length,
      0,
      "replay returns the stored response without recreating a deleted record",
    );
    assert.equal(
      (
        await db
          .select()
          .from(recordHistoryTable)
          .where(eq(recordHistoryTable.recordId, firstRecordId))
      ).length,
      2,
      "replay does not add another creation or history row after deletion",
    );
    assert.equal(
      (
        await db
          .select()
          .from(recordCreationIdempotencyTable)
          .where(eq(recordCreationIdempotencyTable.idempotencyKey, key))
      ).length,
      2,
      "both owners retain their independent successful receipts",
    );
  } finally {
    if (recordIds.length > 0) {
      await db
        .delete(recordHistoryTable)
        .where(inArray(recordHistoryTable.recordId, recordIds));
      await db.delete(recordsTable).where(inArray(recordsTable.id, recordIds));
    }
    await db
      .delete(recordCreationIdempotencyTable)
      .where(
        inArray(recordCreationIdempotencyTable.ownerId, [
          firstUserId,
          secondUserId,
        ]),
      );
    await db
      .delete(recordHistoryTable)
      .where(eq(recordHistoryTable.recordTitle, invalidTagsBody.title));
    await db
      .delete(usersTable)
      .where(inArray(usersTable.id, [firstUserId, secondUserId]));
  }
});
