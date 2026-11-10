import { and, asc, inArray, lt, not, sql } from "drizzle-orm";
import { db, bulkTagJobsTable } from "@workspace/db";

export const BULK_TAG_RESULT_RETENTION_DAYS = 30;
export const BULK_TAG_CLEANUP_BATCH_SIZE = 100;
export const BULK_TAG_CLEANUP_INTERVAL_MS = 60_000;

// Terminal jobs are never updated again, so updatedAt is their completion time.
// Use the database clock for both reads and cleanup (including legacy jobs).
export function expiredBulkTagJobs() {
  return and(
    inArray(bulkTagJobsTable.status, ["completed", "partial_failure"]),
    lt(
      bulkTagJobsTable.updatedAt,
      sql`now() - ${BULK_TAG_RESULT_RETENTION_DAYS} * interval '1 day'`,
    ),
  )!;
}

export function retainedBulkTagJobs() {
  return not(expiredBulkTagJobs());
}

export async function cleanupExpiredBulkTagJobs(
  database: Pick<typeof db, "select" | "delete"> = db,
  scope?: import("drizzle-orm").SQL,
): Promise<number> {
  if (database === db) return db.transaction((tx) => cleanupExpiredBulkTagJobs(tx, scope));
  // Limit each pass to keep a large backlog from blocking normal job processing.
  // The job-record selection is removed by its existing ON DELETE CASCADE FK.
  const expiredRows = await database
    .select({ id: bulkTagJobsTable.id })
    .from(bulkTagJobsTable)
    .where(and(expiredBulkTagJobs(), scope))
    .orderBy(asc(bulkTagJobsTable.updatedAt), asc(bulkTagJobsTable.id))
    .limit(BULK_TAG_CLEANUP_BATCH_SIZE)
    .for("update", { skipLocked: true });
  if (!expiredRows.length) return 0;
  const removed = await database
    .delete(bulkTagJobsTable)
    .where(and(inArray(bulkTagJobsTable.id, expiredRows.map((row) => row.id)), expiredBulkTagJobs(), scope))
    .returning({ id: bulkTagJobsTable.id });
  return removed.length;
}
