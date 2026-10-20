import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  recordHistoryTable,
  recordsTable,
  rolesTable,
  tagsTable,
  usersTable,
} from "@workspace/db/schema";
import {
  createRecordWithHistory,
  deleteRecordWithHistory,
  updateRecordWithHistory,
} from "../routes/records";

test("record CRUD history is atomic, diffs tags accurately, and rejects invalid tag IDs", async () => {
  const suffix = randomUUID();
  const userId = `record-history-${suffix}`;
  const tagNames = [`record-tag-a-${suffix}`, `record-tag-b-${suffix}`];
  const invalidTitle = `invalid-record-${suffix}`;
  let recordId: number | undefined;
  let tagIds: number[] = [];

  try {
    const [role] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, "operator"))
      .limit(1);
    assert.ok(role, "operator role must be seeded for database tests");
    await db.insert(usersTable).values({
      id: userId,
      email: `${userId}@example.test`,
      roleId: role.id,
    });
    const insertedTags = await db
      .insert(tagsTable)
      .values(tagNames.map((name) => ({ name })))
      .returning({ id: tagsTable.id, name: tagsTable.name });
    tagIds = insertedTags.map((tag) => tag.id);
    const firstTagId = insertedTags.find((tag) => tag.name === tagNames[0])!.id;
    const secondTagId = insertedTags.find((tag) => tag.name === tagNames[1])!.id;

    const created = await createRecordWithHistory(
      {
        title: `record-${suffix}`,
        content: "initial content",
        source: "api",
        tagIds: [firstTagId, firstTagId],
      },
      userId,
    );
    assert.equal(created.status, "ok");
    if (created.status !== "ok") assert.fail("record creation should succeed");
    recordId = created.record.id;
    assert.deepEqual(created.tags.map((tag) => tag.id), [firstTagId]);

    const historyAfterCreate = await db
      .select()
      .from(recordHistoryTable)
      .where(eq(recordHistoryTable.recordId, recordId));
    assert.equal(historyAfterCreate.length, 1);
    assert.equal(historyAfterCreate[0].action, "created");
    assert.deepEqual(historyAfterCreate[0].tagIds, [firstTagId]);

    const noOp = await updateRecordWithHistory(
      recordId,
      {
        expectedVersion: created.record.version,
        title: created.record.title,
        tagIds: [firstTagId, firstTagId],
      },
      userId,
    );
    assert.equal(noOp.status, "ok");
    assert.deepEqual(
      (await db
        .select()
        .from(recordHistoryTable)
        .where(eq(recordHistoryTable.recordId, recordId))).length,
      1,
      "same fields and duplicate tag IDs must not create a history row",
    );

    const tagChange = await updateRecordWithHistory(
      recordId,
      {
        expectedVersion: created.record.version,
        tagIds: [secondTagId, secondTagId],
      },
      userId,
    );
    assert.equal(tagChange.status, "ok");
    if (tagChange.status !== "ok") assert.fail("tag update should succeed");
    assert.deepEqual(tagChange.tags.map((tag) => tag.id), [secondTagId]);
    const afterTagChange = await db
      .select()
      .from(recordHistoryTable)
      .where(eq(recordHistoryTable.recordId, recordId))
      .orderBy(desc(recordHistoryTable.createdAt), desc(recordHistoryTable.id));
    assert.deepEqual(afterTagChange[0].changes?.tags, {
      added: [tagNames[1]],
      removed: [tagNames[0]],
    });
    assert.deepEqual(afterTagChange[0].tagIds?.sort(), [firstTagId, secondTagId].sort());

    const beforeInvalidCreate = await db
      .select({ id: recordsTable.id })
      .from(recordsTable)
      .where(eq(recordsTable.title, invalidTitle));
    const invalidCreate = await createRecordWithHistory(
      {
        title: invalidTitle,
        content: "must not persist",
        source: "api",
        tagIds: [2_147_483_647],
      },
      userId,
    );
    assert.deepEqual(invalidCreate, { status: "invalid-tags" });
    assert.equal(
      (await db
        .select({ id: recordsTable.id })
        .from(recordsTable)
        .where(eq(recordsTable.title, invalidTitle))).length,
      beforeInvalidCreate.length,
      "invalid create tags must not leave a record behind",
    );

    const historyCountBeforeInvalidUpdate = afterTagChange.length;
    const invalidUpdate = await updateRecordWithHistory(
      recordId,
      {
        expectedVersion: tagChange.record.version,
        title: "must not update",
        tagIds: [2_147_483_647],
      },
      userId,
    );
    assert.deepEqual(invalidUpdate, { status: "invalid-tags" });
    const [afterInvalidUpdate] = await db
      .select()
      .from(recordsTable)
      .where(eq(recordsTable.id, recordId));
    assert.equal(afterInvalidUpdate.title, created.record.title);
    assert.equal(
      (await db
        .select()
        .from(recordHistoryTable)
        .where(eq(recordHistoryTable.recordId, recordId))).length,
      historyCountBeforeInvalidUpdate,
      "invalid update tags must not leave partial field or history writes",
    );

    const [beforeConcurrentUpdates] = await db
      .select()
      .from(recordsTable)
      .where(eq(recordsTable.id, recordId));
    const concurrentUpdates = await Promise.all([
      updateRecordWithHistory(
        recordId,
        {
          expectedVersion: beforeConcurrentUpdates.version,
          title: "Concurrent title",
        },
        userId,
      ),
      updateRecordWithHistory(
        recordId,
        {
          expectedVersion: beforeConcurrentUpdates.version,
          content: "Concurrent content",
        },
        userId,
      ),
    ]);
    assert.deepEqual(
      concurrentUpdates.map((result) => result.status).sort(),
      ["conflict", "ok"],
      "only one concurrent edit based on the same version can succeed",
    );
    const [afterConcurrentUpdates] = await db
      .select()
      .from(recordsTable)
      .where(eq(recordsTable.id, recordId));
    assert.equal(afterConcurrentUpdates.version, beforeConcurrentUpdates.version + 1);
    assert.ok(
      afterConcurrentUpdates.title === "Concurrent title" ||
        afterConcurrentUpdates.content === "Concurrent content",
      "the winning edit is applied",
    );
    assert.ok(
      afterConcurrentUpdates.title === created.record.title ||
        afterConcurrentUpdates.content === "initial content",
      "the losing edit is not partially applied",
    );

    assert.equal(await deleteRecordWithHistory(recordId, userId), true);
    assert.equal(
      (await db
        .select()
        .from(recordsTable)
        .where(eq(recordsTable.id, recordId))).length,
      0,
    );
    const afterDelete = await db
      .select()
      .from(recordHistoryTable)
      .where(eq(recordHistoryTable.recordId, recordId))
      .orderBy(desc(recordHistoryTable.createdAt), desc(recordHistoryTable.id));
    assert.equal(afterDelete[0].action, "deleted");
    assert.equal(afterDelete[0].recordTitle, afterConcurrentUpdates.title);
    assert.deepEqual(afterDelete[0].tagIds, [secondTagId]);
  } finally {
    if (recordId !== undefined) {
      await db
        .delete(recordHistoryTable)
        .where(eq(recordHistoryTable.recordId, recordId));
      await db.delete(recordsTable).where(eq(recordsTable.id, recordId));
    }
    await db
      .delete(recordHistoryTable)
      .where(eq(recordHistoryTable.recordTitle, invalidTitle));
    if (tagIds.length > 0) {
      await db.delete(tagsTable).where(inArray(tagsTable.id, tagIds));
    }
    await db.delete(usersTable).where(eq(usersTable.id, userId));
  }
});