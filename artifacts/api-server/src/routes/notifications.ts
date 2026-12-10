import { Router, type IRouter } from "express";
import { db, workspaceContext } from "@workspace/db";
import {
  recordHistoryTable,
  recordTagsTable,
  pushDevicesTable,
  tagsTable,
  usersTable,
  workspaceMembersTable,
  workRemindersTable,
  discussionMentionsTable,
  discussionCommentsTable,
  casesTable,
  recordsTable,
} from "@workspace/db/schema";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { requireAuth } from "../middlewares/auth";
import { recordActivityReadLock } from "../lib/record-activity-lock";
import { z } from "zod";
import {
  GetNotificationPreferencesResponse,
  UpdateNotificationPreferencesBody,
} from "@workspace/api-zod";

const router: IRouter = Router();
const membershipScope = (userId: string) => and(
  eq(workspaceMembersTable.userId, userId),
  eq(workspaceMembersTable.workspaceId, workspaceContext.getStore()?.workspaceId ?? 1),
);

const EPOCH = "1970-01-01T00:00:00.000000Z";
const FEED_LIMIT = 30;
export const notificationReadCursorSchema = z.object({
  readThrough: z.string().datetime({ offset: true }),
});

export const notificationPreferencesUpdateSchema =
  UpdateNotificationPreferencesBody.refine(
    (preferences) => Object.keys(preferences).length > 0,
    { message: "At least one preference must be provided" },
  );

const expoPushTokenSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^(Expo|Exponent)PushToken\[[^\]]+\]$/);

export const notificationPushTokenUpdateSchema = z.union([
  z
    .object({
      token: expoPushTokenSchema,
      enabled: z.boolean().optional(),
    })
    .strict(),
  z.object({ token: z.null() }).strict(),
]);

export const notificationPushSettingsQuerySchema = z
  .object({
    token: expoPushTokenSchema.optional(),
  })
  .strict();

function serializePreferences(preferences: {
  notificationsOnCreated: boolean;
  notificationsOnUpdated: boolean;
  notificationsOnDeleted: boolean;
  notificationsOnAssigned: boolean;
  notificationsOnDueSoon: boolean;
  notificationsOnOverdue: boolean;
  reminderLeadHours: number;
  notificationsTagIds: number[];
}) {
  return GetNotificationPreferencesResponse.parse({
    created: preferences.notificationsOnCreated,
    updated: preferences.notificationsOnUpdated,
    deleted: preferences.notificationsOnDeleted,
    assigned: preferences.notificationsOnAssigned,
    dueSoon: preferences.notificationsOnDueSoon,
    overdue: preferences.notificationsOnOverdue,
    reminderLeadHours: preferences.reminderLeadHours,
    tagIds: preferences.notificationsTagIds,
  });
}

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
            WHEN ${workspaceMembersTable.notificationsReadAt} IS NULL THEN NULL
            ELSE to_char(
              ${workspaceMembersTable.notificationsReadAt} AT TIME ZONE 'UTC',
              'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
            )
          END`,
          notificationsOnCreated: workspaceMembersTable.notificationsOnCreated,
          notificationsOnUpdated: workspaceMembersTable.notificationsOnUpdated,
          notificationsOnDeleted: workspaceMembersTable.notificationsOnDeleted,
          notificationsOnAssigned: workspaceMembersTable.notificationsOnAssigned,
          notificationsOnDueSoon: workspaceMembersTable.notificationsOnDueSoon,
          notificationsOnOverdue: workspaceMembersTable.notificationsOnOverdue,
          reminderLeadHours: workspaceMembersTable.reminderLeadHours,
          notificationsTagIds: workspaceMembersTable.notificationsTagIds,
        })
        .from(workspaceMembersTable)
        .where(membershipScope(userId))
        .limit(1);
      const readThrough = clock.readThrough;
      const readAt = clock.readAt ?? EPOCH;

      return {
        readThrough,
        readAt,
        preferences: serializePreferences(clock),
      };
    },
    { isolationLevel: "read committed", accessMode: "read only" },
  );
}

export async function readNotificationFeedAtCutoff(
  userId: string,
  {
    readThrough,
    readAt,
    preferences,
  }: Awaited<ReturnType<typeof captureNotificationCutoff>>,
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
      const enabledActions = (
        ["created", "updated", "deleted"] as const
      ).filter((action) => preferences[action]);
      const allowedActions =
        enabledActions.length > 0
          ? inArray(recordHistoryTable.action, enabledActions)
          : sql`false`;
      const atOrBeforeCutoff = sql`${recordHistoryTable.createdAt} <= ${readThrough}::timestamptz`;
      const unreadSinceCursor = sql`${recordHistoryTable.createdAt} > ${readAt}::timestamptz`;
      const matchingTags =
        preferences.tagIds.length > 0
          ? (() => {
              const selectedTagIds = sql`ARRAY[${sql.join(
                preferences.tagIds.map((tagId) => sql`${tagId}`),
                sql`, `,
              )}]::integer[]`;
              return sql`(
              ${recordHistoryTable.tagIds} && ${selectedTagIds}
              OR (
                ${recordHistoryTable.tagIds} IS NULL
                AND EXISTS (
                  SELECT 1 FROM ${recordTagsTable}
                  WHERE ${recordTagsTable.recordId} = ${recordHistoryTable.recordId}
                    AND ${recordTagsTable.tagId} = ANY(${selectedTagIds})
                )
              )
            )`;
            })()
          : sql`true`;

      const enabledReminderRules = (
        [
          preferences.assigned ? "assigned" : null,
          preferences.dueSoon ? "due_soon" : null,
          preferences.overdue ? "overdue" : null,
        ] as const
      ).filter((rule): rule is "assigned" | "due_soon" | "overdue" => rule !== null);
      const allowedReminderRules =
        enabledReminderRules.length > 0
          ? inArray(workRemindersTable.ruleKey, enabledReminderRules)
          : sql`false`;
      const reminderAtOrBeforeCutoff = sql`${workRemindersTable.createdAt} <= ${readThrough}::timestamptz`;
      const reminderUnreadSinceCursor = sql`${workRemindersTable.createdAt} > ${readAt}::timestamptz`;
      const reminderForUser = eq(workRemindersTable.recipientUserId, userId);

      const mentionForUser = eq(discussionMentionsTable.recipientId, userId);
      const mentionAtOrBeforeCutoff = sql`${discussionMentionsTable.createdAt} <= ${readThrough}::timestamptz`;
      const mentionUnreadSinceCursor = sql`${discussionMentionsTable.createdAt} > ${readAt}::timestamptz`;
      // A Drizzle transaction owns one PostgreSQL client. Keep these statements
      // sequential rather than queuing concurrent client.query() calls.
      const entries = await tx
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
        .where(and(fromOthers, allowedActions, matchingTags, atOrBeforeCutoff))
        .orderBy(desc(recordHistoryTable.createdAt), desc(recordHistoryTable.id))
        .limit(FEED_LIMIT);
      const [unreadRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(recordHistoryTable)
        .where(and(fromOthers, allowedActions, matchingTags, unreadSinceCursor, atOrBeforeCutoff));
      const reminders = await tx
        .select({
          id: workRemindersTable.id,
          entityType: workRemindersTable.entityType,
          entityId: workRemindersTable.entityId,
          entityTitle: workRemindersTable.entityTitle,
          ruleKey: workRemindersTable.ruleKey,
          dueAt: workRemindersTable.dueAt,
          dueTimezone: workRemindersTable.dueTimezone,
          priority: workRemindersTable.priority,
          workflowStatusLabel: workRemindersTable.workflowStatusLabel,
          message: workRemindersTable.message,
          createdAt: workRemindersTable.createdAt,
        })
        .from(workRemindersTable)
        .where(and(reminderForUser, allowedReminderRules, reminderAtOrBeforeCutoff))
        .orderBy(desc(workRemindersTable.createdAt), desc(workRemindersTable.id))
        .limit(FEED_LIMIT);
      const [unreadReminderRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(workRemindersTable)
        .where(and(reminderForUser, allowedReminderRules, reminderUnreadSinceCursor, reminderAtOrBeforeCutoff));
      const mentions = await tx
        .select({
          id: discussionMentionsTable.id,
          entityType: discussionCommentsTable.entityType,
          entityId: discussionCommentsTable.entityId,
          entityTitle: sql<string>`coalesce(${casesTable.subject}, ${recordsTable.title}, 'Kontekst')`,
          commentId: discussionCommentsTable.id,
          actorId: discussionCommentsTable.authorId,
          actorFirstName: usersTable.firstName,
          actorLastName: usersTable.lastName,
          actorEmail: usersTable.email,
          createdAt: discussionMentionsTable.createdAt,
        })
        .from(discussionMentionsTable)
        .innerJoin(discussionCommentsTable, eq(discussionCommentsTable.id, discussionMentionsTable.commentId))
        .leftJoin(casesTable, and(
          eq(discussionCommentsTable.entityType, "case"),
          eq(casesTable.id, discussionCommentsTable.entityId),
        ))
        .leftJoin(recordsTable, and(
          eq(discussionCommentsTable.entityType, "record"),
          eq(recordsTable.id, discussionCommentsTable.entityId),
        ))
        .leftJoin(usersTable, eq(usersTable.id, discussionCommentsTable.authorId))
        .where(and(mentionForUser, mentionAtOrBeforeCutoff))
        .orderBy(desc(discussionMentionsTable.createdAt), desc(discussionMentionsTable.id))
        .limit(FEED_LIMIT);
      const [unreadMentionRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(discussionMentionsTable)
        .where(and(mentionForUser, mentionUnreadSinceCursor, mentionAtOrBeforeCutoff));

      return {
        entries,
        reminders: reminders.map((r) => ({
          ...r,
          dueAt: r.dueAt ? r.dueAt.toISOString() : null,
          createdAt: r.createdAt.toISOString(),
        })),
        mentions: mentions.map((mention) => ({
          id: mention.id,
          entityType: mention.entityType,
          entityId: mention.entityId,
          entityTitle: mention.entityTitle,
          commentId: mention.commentId,
          actorName: [mention.actorFirstName, mention.actorLastName].filter(Boolean).join(" ").trim() || mention.actorEmail || "Użytkownik",
          createdAt: mention.createdAt.toISOString(),
        })),
        unreadCount: (unreadRow?.count ?? 0) + (unreadReminderRow?.count ?? 0) + (unreadMentionRow?.count ?? 0),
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

export async function getNotificationPreferences(userId: string) {
  const [user] = await db
    .select({
      notificationsOnCreated: workspaceMembersTable.notificationsOnCreated,
      notificationsOnUpdated: workspaceMembersTable.notificationsOnUpdated,
      notificationsOnDeleted: workspaceMembersTable.notificationsOnDeleted,
      notificationsOnAssigned: workspaceMembersTable.notificationsOnAssigned,
      notificationsOnDueSoon: workspaceMembersTable.notificationsOnDueSoon,
      notificationsOnOverdue: workspaceMembersTable.notificationsOnOverdue,
      reminderLeadHours: workspaceMembersTable.reminderLeadHours,
      notificationsTagIds: workspaceMembersTable.notificationsTagIds,
    })
    .from(workspaceMembersTable)
    .where(membershipScope(userId))
    .limit(1);
  if (!user) return null;
  return serializePreferences(user);
}

export async function updateNotificationPreferences(
  userId: string,
  update: z.infer<typeof notificationPreferencesUpdateSchema>,
) {
  const changes = {
    ...(update.created === undefined
      ? {}
      : { notificationsOnCreated: update.created }),
    ...(update.updated === undefined
      ? {}
      : { notificationsOnUpdated: update.updated }),
    ...(update.deleted === undefined
      ? {}
      : { notificationsOnDeleted: update.deleted }),
    ...(update.assigned === undefined
      ? {}
      : { notificationsOnAssigned: update.assigned }),
    ...(update.dueSoon === undefined
      ? {}
      : { notificationsOnDueSoon: update.dueSoon }),
    ...(update.overdue === undefined
      ? {}
      : { notificationsOnOverdue: update.overdue }),
    ...(update.reminderLeadHours === undefined
      ? {}
      : { reminderLeadHours: update.reminderLeadHours }),
    ...(update.tagIds === undefined
      ? {}
      : { notificationsTagIds: update.tagIds }),
  };
  const [user] = await db
    .update(workspaceMembersTable)
    .set(changes)
    .where(membershipScope(userId))
    .returning({
      notificationsOnCreated: workspaceMembersTable.notificationsOnCreated,
      notificationsOnUpdated: workspaceMembersTable.notificationsOnUpdated,
      notificationsOnDeleted: workspaceMembersTable.notificationsOnDeleted,
      notificationsOnAssigned: workspaceMembersTable.notificationsOnAssigned,
      notificationsOnDueSoon: workspaceMembersTable.notificationsOnDueSoon,
      notificationsOnOverdue: workspaceMembersTable.notificationsOnOverdue,
      reminderLeadHours: workspaceMembersTable.reminderLeadHours,
      notificationsTagIds: workspaceMembersTable.notificationsTagIds,
    });
  if (!user) return null;
  return serializePreferences(user);
}

export async function getNotificationPushSettings(
  userId: string,
  token?: string,
) {
  const [user] = await db
    .select({ legacyToken: usersTable.expoPushToken })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (!user) return null;

  if (token === undefined) {
    const [device] = await db
      .select({ token: pushDevicesTable.token })
      .from(pushDevicesTable)
      .where(eq(pushDevicesTable.userId, userId))
      .limit(1);
    return { enabled: !!device || user.legacyToken !== null };
  }

  const [device] = await db
    .select({ token: pushDevicesTable.token })
    .from(pushDevicesTable)
    .where(
      and(
        eq(pushDevicesTable.userId, userId),
        eq(pushDevicesTable.token, token),
      ),
    )
    .limit(1);
  if (device) return { enabled: true };
  // Continue to recognize registrations written by older app versions.
  return { enabled: user.legacyToken === token };
}

export async function updateNotificationPushToken(
  userId: string,
  token: string | null,
  enabled = true,
) {
  return db.transaction(async (tx) => {
    if (token === null) {
      // Older app versions sent an account-wide null token at sign-out. Clear
      // all registrations for that account to prevent stale-device delivery.
      await tx
        .delete(pushDevicesTable)
        .where(eq(pushDevicesTable.userId, userId));
      await tx
        .update(usersTable)
        .set({ expoPushToken: null })
        .where(eq(usersTable.id, userId));
    } else if (enabled) {
      // A push token identifies one installation. Updating its owner transfers
      // this device to the account currently signed in on it.
      await tx
        .update(usersTable)
        .set({ expoPushToken: null })
        .where(eq(usersTable.expoPushToken, token));

      await tx
        .insert(pushDevicesTable)
        .values({ token, userId })
        .onConflictDoUpdate({
          target: pushDevicesTable.token,
          set: { userId, createdAt: sql`now()` },
        });
    } else {
      await tx
        .delete(pushDevicesTable)
        .where(
          and(
            eq(pushDevicesTable.token, token),
            eq(pushDevicesTable.userId, userId),
          ),
        );
      await tx
        .update(usersTable)
        .set({ expoPushToken: null })
        .where(
          and(eq(usersTable.id, userId), eq(usersTable.expoPushToken, token)),
        );
    }

    const [user] = await tx
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    return user ? { enabled } : null;
  });
}

export async function advanceNotificationsReadCursor(
  userId: string,
  readThrough: string,
): Promise<boolean> {
  const updated = await db
    .update(workspaceMembersTable)
    .set({
      notificationsReadAt: sql`GREATEST(
        COALESCE(${workspaceMembersTable.notificationsReadAt}, 'epoch'::timestamptz),
        ${readThrough}::timestamptz
      )`,
    })
    .where(
      and(
        membershipScope(userId),
        sql`${readThrough}::timestamptz <= CURRENT_TIMESTAMP`,
      ),
    )
    .returning({ id: workspaceMembersTable.userId });
  return updated.length > 0;
}

// GET /notifications — recent record activity from other users, plus unread count.
// A user's own actions are excluded: notifications are about what changed
// without you, not a mirror of your own edits.
router.get("/notifications", requireAuth, async (req, res) => {
  const feed = await getNotificationFeed(req.userId!);
  res.json(feed);
});

router.get("/notifications/preferences", requireAuth, async (req, res) => {
  const preferences = await getNotificationPreferences(req.userId!);
  if (!preferences) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json(preferences);
});

router.patch("/notifications/preferences", requireAuth, async (req, res) => {
  const parsed = notificationPreferencesUpdateSchema.safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
    res.status(400).json({ error: "At least one preference must be provided" });
    return;
  }
  if (parsed.data.tagIds && parsed.data.tagIds.length > 0) {
    const validTags = await db
      .select({ id: tagsTable.id })
      .from(tagsTable)
      .where(inArray(tagsTable.id, parsed.data.tagIds));
    if (validTags.length !== parsed.data.tagIds.length) {
      res.status(400).json({ error: "One or more selected tags do not exist" });
      return;
    }
  }
  const preferences = await updateNotificationPreferences(
    req.userId!,
    parsed.data,
  );
  if (!preferences) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json(preferences);
});

router.get("/notifications/push-settings", requireAuth, async (req, res) => {
  const parsed = notificationPushSettingsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const settings = await getNotificationPushSettings(
    req.userId!,
    parsed.data.token,
  );
  if (!settings) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json(settings);
});

router.put("/notifications/push-token", requireAuth, async (req, res) => {
  const parsed = notificationPushTokenUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const settings = await updateNotificationPushToken(
    req.userId!,
    parsed.data.token,
    parsed.data.token === null ? false : (parsed.data.enabled ?? true),
  );
  if (!settings) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json(settings);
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
