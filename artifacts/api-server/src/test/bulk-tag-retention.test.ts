import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import {
  db,
  pool,
  bulkTagJobsTable,
  bulkTagJobRecordsTable,
  rolesTable,
  usersTable,
  type BulkTagJobStatus,
} from "@workspace/db";
import {
  BULK_TAG_CLEANUP_BATCH_SIZE,
  BULK_TAG_RESULT_RETENTION_DAYS,
  cleanupExpiredBulkTagJobs,
  retainedBulkTagJobs,
} from "../lib/bulkTagJobRetention";

after(() => pool.end());

test("retention removes only expired final results in bounded batches, cascading selections", async () => {
  const rollback = new Error("Rollback retention test fixtures");
  await assert.rejects(db.transaction(async (tx) => {
    const [role] = await tx.select({ id: rolesTable.id }).from(rolesTable).limit(1);
    assert.ok(role, "Development database must have a seeded role");
    const ownerId = `retention-test-${randomUUID()}`;
    await tx.insert(usersTable).values({
      id: ownerId,
      email: `${ownerId}@example.test`,
      roleId: role.id,
    });
    const makeJob = (status: BulkTagJobStatus, updatedAt: Date | ReturnType<typeof sql>) => ({
      id: randomUUID(), ownerId, tagIds: [], action: "add" as const,
      status, targetCount: 1, updatedAt,
      // Even a very old job must remain if it only just finished.
      createdAt: new Date("1999-01-01T00:00:00Z"),
    });
    const expired = Array.from({ length: BULK_TAG_CLEANUP_BATCH_SIZE + 1 }, (_, i) =>
      makeJob(i % 2 === 0 ? "completed" : "partial_failure", new Date("2000-01-01T00:00:00Z")),
    );
    const protectedJobs = [
      makeJob("pending", new Date("2000-01-01T00:00:00Z")),
      makeJob("processing", new Date("2000-01-01T00:00:00Z")),
      makeJob("completed", sql`now()`),
      makeJob("partial_failure", sql`now()`),
      makeJob("completed", sql`now() - ${BULK_TAG_RESULT_RETENTION_DAYS} * interval '1 day'`),
      makeJob("partial_failure", sql`now() - ${BULK_TAG_RESULT_RETENTION_DAYS} * interval '1 day'`),
    ];
    const jobs = [...expired, ...protectedJobs];
    await tx.insert(bulkTagJobsTable).values(jobs);
    await tx.insert(bulkTagJobRecordsTable).values(
      jobs.map((job) => ({ jobId: job.id, recordId: 1 })),
    );
    const visible = await tx.select({ id: bulkTagJobsTable.id })
      .from(bulkTagJobsTable).where(retainedBulkTagJobs());
    const visibleIds = new Set(visible.map((row) => row.id));
    for (const job of expired) assert.equal(visibleIds.has(job.id), false);
    for (const job of protectedJobs) assert.equal(visibleIds.has(job.id), true);

    assert.equal(await cleanupExpiredBulkTagJobs(tx, eq(bulkTagJobsTable.ownerId, ownerId)), BULK_TAG_CLEANUP_BATCH_SIZE);
    const remainingExpired = await tx.select().from(bulkTagJobsTable)
      .where(inArray(bulkTagJobsTable.id, expired.map((job) => job.id)));
    assert.equal(remainingExpired.length, 1);
    await cleanupExpiredBulkTagJobs(tx, eq(bulkTagJobsTable.ownerId, ownerId));
    const remaining = await tx.select({ id: bulkTagJobsTable.id }).from(bulkTagJobsTable)
      .where(eq(bulkTagJobsTable.ownerId, ownerId));
    assert.deepEqual(new Set(remaining.map((row) => row.id)), new Set(protectedJobs.map((job) => job.id)));
    const selections = await tx.select().from(bulkTagJobRecordsTable)
      .where(inArray(bulkTagJobRecordsTable.jobId, jobs.map((job) => job.id)));
    assert.deepEqual(new Set(selections.map((row) => row.jobId)), new Set(protectedJobs.map((job) => job.id)));
    throw rollback;
  }), (error) => error === rollback);
});
