import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { recordHistoryTable, usersTable } from "@workspace/db/schema";
import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { requireAuth } from "../middlewares/auth";
import { recordActivityReadLock } from "../lib/record-activity-lock";
import { z } from "zod";

const router: IRouter = Router();

const EPOCH = "1970-01-01T00:00:00.000000Z";
const FEED_LIMIT = 30;
export const notificationReadCursorSchema = z.object({
  readThrough: z.string().datetime({ offset: true }),
});

// This phase must stay independent of history size. The lock drains older
// writers before sampling the cutoff, and COMMIT releases it immediately.
export async function captureNotificationCutoff(userId: string) {
  return db.transaction(
    async (tx) => {
      // Take the exclusive activity lock before the cutoff query. READ
      // COMMITTED is intentional: after waiting for an in-flight writer, the
      // next statement must get a fresh snapshot that includes its commit.
      await tx.execute(recordActivityReadLock);

      // Use PostgreSQL's clock directly so the cursor keeps all six fractional
      // digits instead of round-tripping through JavaScript Date milliseconds.
      const [clock] = await tx
        .select({
          readThrough: sql<string>`to_char(
            clock_timestamp() AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
          )`,
          readAt: sql<string | null>`CASE
            WHEN ${usersTable.notificationsReadAt} IS NULL THEN NULL
            ELSE to_char(
              ${usersTable.notificationsReadAt} AT TIME ZONE 'UTC',
              'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
            )
          END`,
        })
        .from(usersTable)
        .where(eq(usersTable.id, userId))
        .limit(1);
      const readThrough = clock.readThrough;
      const readAt = clock.readAt ?? EPOCH;

      return { readThrough, readAt };
    },
    { isolationLevel: "read committed", accessMode: "read only" },
  );
}

export async function readNotificationFeedAtCutoff(
  userId: string,
  { readThrough, readAt }: Awaited<ReturnType<typeof captureNotificationCutoff>>,
) {
  // History is append-only: writers that start after the barrier stamp their
  // events after readThrough. The cutoff therefore remains complete without
  // retaining the advisory lock while scanning/counting history. Both queries
  // share an MVCC snapshot, including their user-profile joins.
  return db.transaction(
    async (tx) => {
      const fromOthers = or(
        isNull(recordHistoryTable.userId),
        ne(recordHistoryTable.userId, userId),
      );
      const atOrBeforeCutoff = sql`${recordHistoryTable.createdAt} <= ${readThrough}::timestamptz`;
      const unreadSinceCursor = sql`${recordHistoryTable.createdAt} > ${readAt}::timestamptz`;

      const [entries, [unreadRow]] = await Promise.all([
        tx
          .select({
            id: recordHistoryTable.id,
            recordId: recordHistoryTable.recordId,
            recordTitle: recordHistoryTable.recordTitle,
            action: recordHistoryTable.action,
            changes: recordHistoryTable.changes,
            createdAt: recordHistoryTable.createdAt,
            userId: recordHistoryTable.userId,
            userEmail: usersTable.email,
            userFirstName: usersTable.firstName,
            userLastName: usersTable.lastName,
          })
          .from(recordHistoryTable)
          .leftJoin(usersTable, eq(recordHistoryTable.userId, usersTable.id))
          .where(and(fromOthers, atOrBeforeCutoff))
          .orderBy(desc(recordHistoryTable.createdAt), desc(recordHistoryTable.id))
          .limit(FEED_LIMIT),
        tx
          .select({ count: sql<number>`count(*)::int` })
          .from(recordHistoryTable)
          .where(and(fromOthers, unreadSinceCursor, atOrBeforeCutoff)),
      ]);

      return {
        entries,
        unreadCount: unreadRow?.count ?? 0,
        readThrough,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export async function getNotificationFeed(userId: string) {
  const cutoff = await captureNotificationCutoff(userId);
  return readNotificationFeedAtCutoff(userId, cutoff);
}

export async function advanceNotificationsReadCursor(
  userId: string,
  readThrough: string,
): Promise<boolean> {
  const updated = await db
    .update(usersTable)
    .set({
      notificationsReadAt: sql`GREATEST(
        COALESCE(${usersTable.notificationsReadAt}, 'epoch'::timestamptz),
        ${readThrough}::timestamptz
      )`,
    })
    .where(
      and(
        eq(usersTable.id, userId),
        sql`${readThrough}::timestamptz <= CURRENT_TIMESTAMP`,
      ),
    )
    .returning({ id: usersTable.id });
  return updated.length > 0;
}

// GET /notifications — recent record activity from other users, plus unread count.
// A user's own actions are excluded: notifications are about what changed
// without you, not a mirror of your own edits.
router.get("/notifications", requireAuth, async (req, res) => {
  const feed = await getNotificationFeed(req.userId!);
  res.json(feed);
});

// POST /notifications/mark-read — advance the user's read cursor to the
// timestamp previously returned by GET /notifications.
router.post("/notifications/mark-read", requireAuth, async (req, res) => {
  const parsed = notificationReadCursorSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const advanced = await advanceNotificationsReadCursor(
    req.userId!,
    parsed.data.readThrough,
  );
  if (!advanced) {
    res.status(400).json({ error: "readThrough cannot be in the future" });
    return;
  }
  res.json({ success: true });
});

export default router;
