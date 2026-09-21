import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { recordHistoryTable, usersTable } from "@workspace/db/schema";
import { and, desc, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import { requireAuth } from "../middlewares/auth";

const router: IRouter = Router();

const EPOCH = new Date(0);
const FEED_LIMIT = 30;

// GET /notifications — recent record activity from other users, plus unread count.
// A user's own actions are excluded: notifications are about what changed
// without you, not a mirror of your own edits.
router.get("/notifications", requireAuth, async (req, res) => {
  const userId = req.userId!;

  const [me] = await db
    .select({ notificationsReadAt: usersTable.notificationsReadAt })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  const readAt = me?.notificationsReadAt ?? EPOCH;

  const fromOthers = or(
    isNull(recordHistoryTable.userId),
    ne(recordHistoryTable.userId, userId),
  );

  const [entries, [unreadRow]] = await Promise.all([
    db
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
      .where(fromOthers)
      .orderBy(desc(recordHistoryTable.createdAt))
      .limit(FEED_LIMIT),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(recordHistoryTable)
      .where(and(fromOthers, gt(recordHistoryTable.createdAt, readAt))),
  ]);

  res.json({ entries, unreadCount: unreadRow?.count ?? 0 });
});

// POST /notifications/mark-read — advance the current user's read cursor to now
router.post("/notifications/mark-read", requireAuth, async (req, res) => {
  await db
    .update(usersTable)
    .set({ notificationsReadAt: new Date() })
    .where(eq(usersTable.id, req.userId!));
  res.json({ success: true });
});

export default router;
