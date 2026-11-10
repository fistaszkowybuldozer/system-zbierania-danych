import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { db, runInWorkspace, workspaceContext, workspaceMembersTable } from "@workspace/db";
import {
  bulkTagJobsTable,
  bulkTagJobRecordsTable,
  recordHistoryTable,
  recordTagsTable,
  recordsTable,
  tagsTable,
} from "@workspace/db/schema";
import { logger } from "./logger";
import { recordActivityWriteLock } from "./record-activity-lock";
import { dispatchRecordActivityPush } from "./record-push-notifications";
import {
  BULK_TAG_CLEANUP_INTERVAL_MS,
  cleanupExpiredBulkTagJobs,
} from "./bulkTagJobRetention";

const BULK_TAG_BATCH_SIZE = 100;
const INITIAL_POLL_DELAY_MS = 250;
const MAX_POLL_DELAY_MS = 30_000;

class BulkTagJobUserError extends Error {}

async function processJobBatch(jobId: string): Promise<void> {
  const result = await db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(bulkTagJobsTable)
      .where(eq(bulkTagJobsTable.id, jobId))
      .for("update");
    if (!job && workspaceContext.getStore()) throw new BulkTagJobUserError("Dostęp do wybranych rekordów został cofnięty.");
    if (!job || job.status === "completed" || job.status === "partial_failure") {
      return null;
    }

    await tx.execute(recordActivityWriteLock);
    const tags = await tx
      .select({ id: tagsTable.id, name: tagsTable.name })
      .from(tagsTable)
      .where(inArray(tagsTable.id, job.tagIds))
      .for("key share");
    if (tags.length !== job.tagIds.length) {
      throw new BulkTagJobUserError("Jeden z wybranych tagów nie jest już dostępny.");
    }
    const tagNames = new Map(tags.map((tag) => [tag.id, tag.name]));

    const selectedRows = await tx
      .select({ recordId: bulkTagJobRecordsTable.recordId })
      .from(bulkTagJobRecordsTable)
      .where(
        and(
          eq(bulkTagJobRecordsTable.jobId, job.id),
          gt(bulkTagJobRecordsTable.recordId, job.cursor),
        ),
      )
      .orderBy(asc(bulkTagJobRecordsTable.recordId))
      .limit(BULK_TAG_BATCH_SIZE);
    if (selectedRows.length === 0) {
      await tx
        .update(bulkTagJobsTable)
        .set({ status: "completed", updatedAt: new Date() })
        .where(eq(bulkTagJobsTable.id, job.id));
      return { changedCount: 0, ownerId: job.ownerId, recordIds: [] as number[] };
    }

    const selectedIds = selectedRows.map((row) => row.recordId);
    const records = await tx
      .select({ id: recordsTable.id, title: recordsTable.title })
      .from(recordsTable)
      .where(inArray(recordsTable.id, selectedIds))
      .orderBy(asc(recordsTable.id))
      .for("update");
    if (records.length !== selectedIds.length) {
      throw new BulkTagJobUserError("Jeden z wybranych rekordów nie jest już dostępny.");
    }
    const nextCursor = selectedIds[selectedIds.length - 1];
    const requestedInBatch = selectedRows.length;

    const recordIds = records.map((record) => record.id);
    const linkedRows = await tx
      .select({
        recordId: recordTagsTable.recordId,
        tagId: recordTagsTable.tagId,
      })
      .from(recordTagsTable)
      .where(inArray(recordTagsTable.recordId, recordIds));
    const linkedTagIdsByRecord = new Map<number, Set<number>>();
    for (const row of linkedRows) {
      const linkedTagIds = linkedTagIdsByRecord.get(row.recordId) ?? new Set<number>();
      linkedTagIds.add(row.tagId);
      linkedTagIdsByRecord.set(row.recordId, linkedTagIds);
    }

    const changesByRecord = new Map<
      number,
      { addedIds: number[]; added: string[]; removed: string[] }
    >();
    for (const record of records) {
      const linkedTagIds = linkedTagIdsByRecord.get(record.id) ?? new Set<number>();
      const addedIds = job.action === "add"
        ? job.tagIds.filter((tagId) => !linkedTagIds.has(tagId))
        : [];
      const removedIds = job.action === "remove"
        ? job.tagIds.filter((tagId) => linkedTagIds.has(tagId))
        : [];
      if (addedIds.length > 0 || removedIds.length > 0) {
        changesByRecord.set(record.id, {
          addedIds,
          added: addedIds.map((tagId) => tagNames.get(tagId)!),
          removed: removedIds.map((tagId) => tagNames.get(tagId)!),
        });
      }
    }
    const changedRecords = records.filter((record) => changesByRecord.has(record.id));
    if (changedRecords.length > 0) {
      const changedIds = changedRecords.map((record) => record.id);
      if (job.action === "add") {
        await tx
          .insert(recordTagsTable)
          .values(changedRecords.flatMap((record) =>
            (changesByRecord.get(record.id)?.addedIds ?? []).map((tagId) => ({
              recordId: record.id,
              tagId,
            })),
          ));
      } else {
        await tx
          .delete(recordTagsTable)
          .where(
            and(
              inArray(recordTagsTable.recordId, changedIds),
              inArray(recordTagsTable.tagId, job.tagIds),
            ),
          );
      }

      await tx
        .update(recordsTable)
        .set({
          updatedAt: new Date(),
          version: sql`${recordsTable.version} + 1`,
        })
        .where(inArray(recordsTable.id, changedIds));

      await tx.insert(recordHistoryTable).values(
        changedRecords.map((record) => ({
          recordId: record.id,
          recordTitle: record.title,
          action: "updated" as const,
          changes: {
            tags: {
              added: changesByRecord.get(record.id)!.added,
              removed: changesByRecord.get(record.id)!.removed,
            },
          },
          tagIds: [
            ...new Set([
              ...(linkedTagIdsByRecord.get(record.id) ?? []),
              ...changesByRecord.get(record.id)!.addedIds,
            ]),
          ],
          userId: job.ownerId,
          createdAt: sql`clock_timestamp()`,
        })),
      );
    }

    await tx
      .update(bulkTagJobsTable)
      .set({
        status: "processing",
        cursor: nextCursor,
        requestedCount: sql`${bulkTagJobsTable.requestedCount} + ${requestedInBatch}`,
        changedCount: sql`${bulkTagJobsTable.changedCount} + ${changedRecords.length}`,
        updatedAt: new Date(),
      })
      .where(eq(bulkTagJobsTable.id, job.id));

    return { changedCount: changedRecords.length, ownerId: job.ownerId, recordIds: changedRecords.map((r) => r.id) };
  }, { isolationLevel: "read committed" });

  if (result && result.changedCount > 0) {
    dispatchRecordActivityPush(
      result.recordIds.map((recordId) => ({ action: "updated" as const, recordId })),
      result.ownerId,
    );
  }
}

async function markJobFailed(jobId: string, error: unknown): Promise<void> {
  const message = error instanceof BulkTagJobUserError
    ? error.message
    : "Nie udało się dokończyć operacji. Sprawdź zapisane liczniki przed ponowną próbą.";
  try {
    await db
      .update(bulkTagJobsTable)
      .set({
        status: "partial_failure",
        errorMessage: message,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(bulkTagJobsTable.id, jobId),
          inArray(bulkTagJobsTable.status, ["pending", "processing"]),
        ),
      );
  } catch (updateError) {
    logger.error(
      { err: updateError, jobId },
      "Bulk tag job failure state could not be saved",
    );
  }
}

export async function processNextBulkTagJob(): Promise<void> {
  // Claim discovery is a system operation, including when requested by an HTTP handler.
  return workspaceContext.exit(processNextSystemJob);
}
async function processNextSystemJob(): Promise<void> {
  const [job] = await db
    .select({ id: bulkTagJobsTable.id, ownerId: bulkTagJobsTable.ownerId, workspaceId: bulkTagJobsTable.workspaceId })
    .from(bulkTagJobsTable)
    .where(inArray(bulkTagJobsTable.status, ["pending", "processing"]))
    .orderBy(asc(bulkTagJobsTable.createdAt))
    .limit(1);
  if (!job) return;
  try {
    const [member] = await db.select().from(workspaceMembersTable)
      .where(and(eq(workspaceMembersTable.userId, job.ownerId), eq(workspaceMembersTable.workspaceId, job.workspaceId)));
    if (!member || !["administrator", "operator"].includes(member.role)) throw new BulkTagJobUserError("Dostęp do przestrzeni został cofnięty.");
    await runInWorkspace({ userId: job.ownerId, workspaceId: job.workspaceId }, () => processJobBatch(job.id));
  } catch (error) {
    logger.error({ err: error, jobId: job.id }, "Bulk tag job batch failed");
    await markJobFailed(job.id, error);
  }
}

function isMissingJobsTable(error: unknown): boolean {
  const inspected = new Set<unknown>();
  let current: unknown = error;
  while (current && !inspected.has(current)) {
    inspected.add(current);
    if (
      typeof current === "object" &&
      "code" in current &&
      current.code === "42P01"
    ) {
      return true;
    }
    current = typeof current === "object" && "cause" in current
      ? current.cause
      : null;
  }
  return false;
}

export function startBulkTagJobWorker(): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextDelay = INITIAL_POLL_DELAY_MS;
  let missingTableWarningSent = false;
  let nextCleanupAt = 0;
  const tick = async () => {
    try {
      await processNextBulkTagJob();
      nextDelay = INITIAL_POLL_DELAY_MS;
      missingTableWarningSent = false;
    } catch (error) {
      if (isMissingJobsTable(error)) {
        if (!missingTableWarningSent) {
          logger.warn(
            { err: error },
            "Bulk tag job worker is waiting for the jobs table to be added",
          );
          missingTableWarningSent = true;
        }
        nextDelay = MAX_POLL_DELAY_MS;
      } else {
        logger.error({ err: error }, "Bulk tag job worker poll failed");
        nextDelay = Math.min(nextDelay * 2, MAX_POLL_DELAY_MS);
      }
    }
    if (Date.now() >= nextCleanupAt) {
      nextCleanupAt = Date.now() + BULK_TAG_CLEANUP_INTERVAL_MS;
      try {
        const removedCount = await cleanupExpiredBulkTagJobs();
        if (removedCount > 0) {
          logger.info({ removedCount }, "Expired bulk tag job results removed");
        }
      } catch (error) {
        // Cleanup failures must not prevent active jobs from progressing.
        if (!isMissingJobsTable(error)) {
          logger.error({ err: error }, "Bulk tag job retention cleanup failed");
        }
      }
    }
    if (!stopped) {
      timer = setTimeout(() => void tick(), nextDelay);
      timer.unref();
    }
  };
  void tick();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
