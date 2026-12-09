import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  recordHistoryTable,
  pushDevicesTable,
  rolesTable,
  tagsTable,
  usersTable,
  workspaceMembersTable,
} from "@workspace/db/schema";
import notificationsRouter, {
  advanceNotificationsReadCursor,
  captureNotificationCutoff,
  getNotificationFeed,
  getNotificationPreferences,
  getNotificationPushSettings,
  notificationReadCursorSchema,
  notificationPreferencesUpdateSchema,
  notificationPushTokenUpdateSchema,
  notificationPushSettingsQuerySchema,
  readNotificationFeedAtCutoff,
  updateNotificationPreferences,
  updateNotificationPushToken,
} from "../routes/notifications";
import recordsRouter from "../routes/records";
import { getPushRecipientsForActivity } from "../lib/record-push-notifications";
import { requireAuth } from "../middlewares/auth";
import {
  recordActivityWriteLock,
  RECORD_ACTIVITY_ADVISORY_LOCK_KEY,
} from "../lib/record-activity-lock";

async function insertNotificationUsers(input: typeof usersTable.$inferInsert | (typeof usersTable.$inferInsert)[]) {
  const rows = Array.isArray(input) ? input : [input];
  const created = await db.insert(usersTable).values(rows).returning();
  await db.insert(workspaceMembersTable).values(created.map((user) => ({
    workspaceId: 1, userId: user.id, role: "viewer" as const,
    notificationsReadAt: user.notificationsReadAt,
    notificationsOnCreated: user.notificationsOnCreated,
    notificationsOnUpdated: user.notificationsOnUpdated,
    notificationsOnDeleted: user.notificationsOnDeleted,
    notificationsTagIds: user.notificationsTagIds,
  })));
}

type RouteLayer = {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack?: { handle: unknown }[];
  };
};

function assertAuthenticationOnlyGetRoute(
  router: unknown,
  routePath: string,
): void {
  const layers = (router as { stack: RouteLayer[] }).stack;
  const route = layers.find(
    (layer) =>
      layer.route?.path === routePath && layer.route.methods?.get === true,
  )?.route;
  assert.ok(route, `GET ${routePath} route should be registered`);
  assert.equal(route.stack?.length, 2);
  assert.equal(
    route.stack?.[0].handle,
    requireAuth,
    `GET ${routePath} should authenticate without imposing a role restriction`,
  );
}

test("history and notification reads are authentication-only for all signed-in roles", () => {
  assertAuthenticationOnlyGetRoute(recordsRouter, "/records/:id/history");
  assertAuthenticationOnlyGetRoute(notificationsRouter, "/notifications");
  assertAuthenticationOnlyGetRoute(
    notificationsRouter,
    "/notifications/preferences",
  );
  assertAuthenticationOnlyGetRoute(
    notificationsRouter,
    "/notifications/push-settings",
  );
});

test("push registration is device-scoped, transfers ownership, and follows account event preferences", async () => {
  const suffix = randomUUID();
  const ids = {
    actor: `notification-push-actor-${suffix}`,
    recipient: `notification-push-recipient-${suffix}`,
    createdOnly: `notification-push-created-${suffix}`,
    updatedOnly: `notification-push-updated-${suffix}`,
    disabled: `notification-push-disabled-${suffix}`,
    withoutToken: `notification-push-no-token-${suffix}`,
    oldOwner: `notification-push-old-owner-${suffix}`,
    legacyRecipient: `notification-push-legacy-${suffix}`,
  };
  const tokens = {
    actor: `ExpoPushToken[actor-${suffix}]`,
    recipientPhone: `ExpoPushToken[phone-${suffix}]`,
    recipientTablet: `ExpoPushToken[tablet-${suffix}]`,
    createdOnly: `ExpoPushToken[created-${suffix}]`,
    updatedOnly: `ExpoPushToken[updated-${suffix}]`,
    disabled: `ExpoPushToken[disabled-${suffix}]`,
    transferred: `ExpoPushToken[${suffix}]`,
    legacy: `ExponentPushToken[legacy-${suffix}]`,
  };
  try {
    const [role] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, "viewer"))
      .limit(1);
    assert.ok(role);
    await insertNotificationUsers([
      { id: ids.actor, email: `${ids.actor}@example.test`, roleId: role.id },
      {
        id: ids.recipient,
        email: `${ids.recipient}@example.test`,
        roleId: role.id,
      },
      {
        id: ids.createdOnly,
        email: `${ids.createdOnly}@example.test`,
        roleId: role.id,
        notificationsOnUpdated: false,
        notificationsOnDeleted: false,
      },
      {
        id: ids.updatedOnly,
        email: `${ids.updatedOnly}@example.test`,
        roleId: role.id,
        notificationsOnCreated: false,
        notificationsOnDeleted: false,
      },
      {
        id: ids.disabled,
        email: `${ids.disabled}@example.test`,
        roleId: role.id,
        notificationsOnCreated: false,
        notificationsOnUpdated: false,
        notificationsOnDeleted: false,
      },
      {
        id: ids.withoutToken,
        email: `${ids.withoutToken}@example.test`,
        roleId: role.id,
      },
      {
        id: ids.oldOwner,
        email: `${ids.oldOwner}@example.test`,
        roleId: role.id,
        expoPushToken: tokens.transferred,
      },
      {
        id: ids.legacyRecipient,
        email: `${ids.legacyRecipient}@example.test`,
        roleId: role.id,
        expoPushToken: tokens.legacy,
      },
    ]);

    assert.equal(
      notificationPushTokenUpdateSchema.safeParse({
        token: tokens.transferred,
        enabled: true,
      }).success,
      true,
    );
    assert.equal(
      notificationPushTokenUpdateSchema.safeParse({
        token: tokens.transferred,
        enabled: false,
      }).success,
      true,
    );
    assert.equal(
      notificationPushTokenUpdateSchema.safeParse({
        token: "not-a-push-token",
        enabled: true,
      }).success,
      false,
    );
    assert.equal(
      notificationPushSettingsQuerySchema.safeParse({
        token: tokens.recipientPhone,
      }).success,
      true,
    );
    assert.equal(
      notificationPushTokenUpdateSchema.safeParse({
        token: tokens.transferred,
      }).success,
      true,
      "older clients enable a device by sending only its token",
    );
    assert.equal(
      notificationPushTokenUpdateSchema.safeParse({ token: null }).success,
      true,
      "older clients clear registrations with a null token",
    );
    assert.equal(
      notificationPushSettingsQuerySchema.safeParse({}).success,
      true,
      "older clients read account-level status without a token query",
    );

    await updateNotificationPushToken(ids.oldOwner, tokens.transferred, true);
    assert.deepEqual(
      await updateNotificationPushToken(
        ids.recipient,
        tokens.transferred,
        true,
      ),
      { enabled: true },
    );
    assert.deepEqual(await getNotificationPushSettings(ids.recipient), {
      enabled: true,
    });
    assert.deepEqual(
      await updateNotificationPushToken(
        ids.recipient,
        tokens.recipientPhone,
        true,
      ),
      { enabled: true },
    );
    assert.deepEqual(
      await updateNotificationPushToken(
        ids.recipient,
        tokens.recipientTablet,
        true,
      ),
      { enabled: true },
    );
    await updateNotificationPushToken(ids.actor, tokens.actor, true);
    await updateNotificationPushToken(
      ids.createdOnly,
      tokens.createdOnly,
      true,
    );
    await updateNotificationPushToken(
      ids.updatedOnly,
      tokens.updatedOnly,
      true,
    );
    await updateNotificationPushToken(ids.disabled, tokens.disabled, true);

    assert.deepEqual(
      await getNotificationPushSettings(ids.recipient, tokens.recipientPhone),
      {
        enabled: true,
      },
    );
    assert.deepEqual(
      await getNotificationPushSettings(ids.oldOwner, tokens.transferred),
      {
        enabled: false,
      },
    );

    const updatedRecipients = await getPushRecipientsForActivity(
      ["updated"],
      ids.actor,
    );
    assert.deepEqual(
      [
        ...new Set(updatedRecipients.map((recipient) => recipient.userId)),
      ].sort(),
      [ids.legacyRecipient, ids.recipient, ids.updatedOnly].sort(),
    );
    assert.ok(
      updatedRecipients.some((recipient) => recipient.token === tokens.legacy),
      "legacy registrations remain active until their app migrates",
    );
    assert.equal(
      updatedRecipients.filter(
        (recipient) => recipient.userId === ids.recipient,
      ).length,
      3,
      "every enabled device receives an alert with the account's event preferences",
    );
    const createdRecipients = await getPushRecipientsForActivity(
      ["created"],
      ids.actor,
    );
    assert.deepEqual(
      [
        ...new Set(createdRecipients.map((recipient) => recipient.userId)),
      ].sort(),
      [ids.createdOnly, ids.legacyRecipient, ids.recipient].sort(),
    );
    assert.equal(
      updatedRecipients.some((recipient) => recipient.userId === ids.actor),
      false,
      "the actor must never receive an alert for their own change",
    );
    assert.equal(
      updatedRecipients.some(
        (recipient) => recipient.userId === ids.withoutToken,
      ),
      false,
      "users without a registered device remain eligible for the in-app feed only",
    );
    assert.equal(
      updatedRecipients.some((recipient) => recipient.userId === ids.disabled),
      false,
      "disabled event types must not receive push alerts",
    );

    await updateNotificationPushToken(
      ids.recipient,
      tokens.recipientPhone,
      false,
    );
    assert.deepEqual(
      await getNotificationPushSettings(ids.recipient, tokens.recipientPhone),
      { enabled: false },
    );
    assert.deepEqual(
      await getNotificationPushSettings(ids.recipient, tokens.recipientTablet),
      { enabled: true },
    );
    const afterOneDeviceDisabled = await getPushRecipientsForActivity(
      ["updated"],
      ids.actor,
    );
    assert.equal(
      afterOneDeviceDisabled.filter(
        (recipient) => recipient.userId === ids.recipient,
      ).length,
      2,
      "disabling one device must not disable other devices on the account",
    );

    // An old app signs out with { token: null }, which cannot identify one
    // device. Preserve account-wide cleanup to prevent stale push delivery.
    assert.deepEqual(
      await updateNotificationPushToken(ids.recipient, null, false),
      { enabled: false },
    );
    assert.deepEqual(await getNotificationPushSettings(ids.recipient), {
      enabled: false,
    });
    assert.deepEqual(
      await getNotificationPushSettings(ids.recipient, tokens.recipientTablet),
      { enabled: false },
    );

    // The next account registers the installation using the old { token }
    // request shape. The previous account must not retain access to it.
    assert.deepEqual(
      await updateNotificationPushToken(ids.oldOwner, tokens.recipientPhone),
      { enabled: true },
    );
    assert.deepEqual(
      await getNotificationPushSettings(ids.oldOwner, tokens.recipientPhone),
      { enabled: true },
    );
    assert.deepEqual(
      await getNotificationPushSettings(ids.recipient, tokens.recipientPhone),
      { enabled: false },
    );
    const afterLegacyAccountSwitch = await getPushRecipientsForActivity(
      ["updated"],
      ids.actor,
    );
    assert.equal(
      afterLegacyAccountSwitch.some(
        (recipient) => recipient.userId === ids.recipient,
      ),
      false,
      "the signed-out account must not retain push access after account switch",
    );
    assert.ok(
      afterLegacyAccountSwitch.some(
        (recipient) =>
          recipient.userId === ids.oldOwner &&
          recipient.token === tokens.recipientPhone,
      ),
    );
  } finally {
    await db
      .delete(pushDevicesTable)
      .where(inArray(pushDevicesTable.token, Object.values(tokens)));
    await db
      .delete(usersTable)
      .where(inArray(usersTable.id, Object.values(ids)));
  }
});

test("notification preferences default on, stay account-scoped, filter activity, and preserve the read cursor", async () => {
  const suffix = randomUUID();
  const userId = `notification-preference-reader-${suffix}`;
  const actorId = `notification-preference-actor-${suffix}`;
  let historyIds: number[] = [];

  try {
    const [role] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, "viewer"))
      .limit(1);
    assert.ok(role);
    const initialReadAt = new Date(Date.now() - 120_000);
    await insertNotificationUsers([
      {
        id: userId,
        email: `${userId}@example.test`,
        roleId: role.id,
        notificationsReadAt: initialReadAt,
      },
      { id: actorId, email: `${actorId}@example.test`, roleId: role.id },
    ]);

    const defaultPreferences = await getNotificationPreferences(userId);
    assert.deepEqual(defaultPreferences, {
      created: true,
      updated: true,
      deleted: true,
      assigned: true,
      dueSoon: true,
      overdue: true,
      reminderLeadHours: 24,
      tagIds: [],
    });
    assert.deepEqual(
      notificationPreferencesUpdateSchema.safeParse({}).success,
      false,
      "preference updates must change at least one setting",
    );

    const eventTime = Date.now() - 60_000;
    const inserted = await db
      .insert(recordHistoryTable)
      .values([
        {
          recordId: 1_510_000_000,
          recordTitle: `notification-preference-created-${suffix}`,
          action: "created",
          userId: actorId,
          createdAt: new Date(eventTime),
        },
        {
          recordId: 1_510_000_001,
          recordTitle: `notification-preference-updated-${suffix}`,
          action: "updated",
          userId: actorId,
          createdAt: new Date(eventTime + 1),
        },
        {
          recordId: 1_510_000_002,
          recordTitle: `notification-preference-deleted-${suffix}`,
          action: "deleted",
          userId: actorId,
          createdAt: new Date(eventTime + 2),
        },
        {
          recordId: 1_510_000_003,
          recordTitle: `notification-preference-own-${suffix}`,
          action: "updated",
          userId,
          createdAt: new Date(eventTime + 3),
        },
      ])
      .returning({ id: recordHistoryTable.id });
    historyIds = inserted.map((row) => row.id);

    const allTypesFeed = await getNotificationFeed(userId);
    assert.equal(allTypesFeed.entries.length, 3);
    assert.equal(allTypesFeed.unreadCount, 3);
    assert.ok(allTypesFeed.entries.every((entry) => entry.userId !== userId));
    assert.equal(
      allTypesFeed.entries.some((entry) =>
        entry.recordTitle.startsWith("notification-preference-own-"),
      ),
      false,
    );

    const disabledUpdated = await updateNotificationPreferences(userId, {
      updated: false,
    });
    assert.deepEqual(disabledUpdated, {
      created: true,
      updated: false,
      deleted: true,
      assigned: true,
      dueSoon: true,
      overdue: true,
      reminderLeadHours: 24,
      tagIds: [],
    });
    assert.deepEqual(
      await getNotificationPreferences(actorId),
      {
        created: true,
        updated: true,
        deleted: true,
        assigned: true,
        dueSoon: true,
        overdue: true,
        reminderLeadHours: 24,
        tagIds: [],
      },
      "updating one account must not change another account's preferences",
    );

    const filteredFeed = await getNotificationFeed(userId);
    assert.deepEqual(filteredFeed.entries.map((entry) => entry.action).sort(), [
      "created",
      "deleted",
    ]);
    assert.equal(filteredFeed.unreadCount, 2);
    assert.equal(
      await advanceNotificationsReadCursor(userId, filteredFeed.readThrough),
      true,
    );
    const readFeed = await getNotificationFeed(userId);
    assert.equal(readFeed.unreadCount, 0);

    const [newUpdate] = await db
      .insert(recordHistoryTable)
      .values({
        recordId: 1_510_000_004,
        recordTitle: `notification-preference-after-read-${suffix}`,
        action: "updated",
        userId: actorId,
        createdAt: sql`clock_timestamp()`,
      })
      .returning({ id: recordHistoryTable.id });
    historyIds.push(newUpdate.id);

    const hiddenNewUpdate = await getNotificationFeed(userId);
    assert.equal(hiddenNewUpdate.unreadCount, 0);
    assert.ok(
      !hiddenNewUpdate.entries.some((entry) => entry.id === newUpdate.id),
    );

    await updateNotificationPreferences(userId, { updated: true });
    const visibleNewUpdate = await getNotificationFeed(userId);
    assert.equal(visibleNewUpdate.unreadCount, 1);
    assert.ok(
      visibleNewUpdate.entries.some((entry) => entry.id === newUpdate.id),
    );

    await updateNotificationPreferences(userId, {
      created: false,
      updated: false,
      deleted: false,
    });
    const allDisabledFeed = await getNotificationFeed(userId);
    assert.equal(allDisabledFeed.entries.length, 0);
    assert.equal(allDisabledFeed.unreadCount, 0);
  } finally {
    if (historyIds.length > 0) {
      await db
        .delete(recordHistoryTable)
        .where(inArray(recordHistoryTable.id, historyIds));
    }
    await db
      .delete(usersTable)
      .where(inArray(usersTable.id, [userId, actorId]));
  }
});

test("notification tag preferences filter entries and unread counts without moving the read cursor", async () => {
  const suffix = randomUUID();
  const userId = `notification-tag-reader-${suffix}`;
  const actorId = `notification-tag-actor-${suffix}`;
  let historyIds: number[] = [];
  let tagIds: number[] = [];

  try {
    const [role] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, "viewer"))
      .limit(1);
    assert.ok(role);
    const initialReadAt = new Date(Date.now() - 120_000);
    await insertNotificationUsers([
      {
        id: userId,
        email: `${userId}@example.test`,
        roleId: role.id,
        notificationsReadAt: initialReadAt,
      },
      { id: actorId, email: `${actorId}@example.test`, roleId: role.id },
    ]);
    const baselineFeed = await getNotificationFeed(userId);
    const insertedTags = await db
      .insert(tagsTable)
      .values([
        { name: `notification-tag-a-${suffix}` },
        { name: `notification-tag-b-${suffix}` },
      ])
      .returning({ id: tagsTable.id });
    tagIds = insertedTags.map((tag) => tag.id);
    const [tagA, tagB] = tagIds;

    const eventTime = Date.now() - 60_000;
    const insertedHistory = await db
      .insert(recordHistoryTable)
      .values([
        {
          recordId: 1_520_000_000,
          recordTitle: `notification-tag-a-event-${suffix}`,
          action: "created",
          userId: actorId,
          tagIds: [tagA],
          createdAt: new Date(eventTime),
        },
        {
          recordId: 1_520_000_001,
          recordTitle: `notification-tag-b-event-${suffix}`,
          action: "created",
          userId: actorId,
          tagIds: [tagB],
          createdAt: new Date(eventTime + 1),
        },
        {
          recordId: 1_520_000_002,
          recordTitle: `notification-tag-both-event-${suffix}`,
          action: "updated",
          userId: actorId,
          tagIds: [tagA, tagB],
          createdAt: new Date(eventTime + 2),
        },
      ])
      .returning({ id: recordHistoryTable.id });
    historyIds = insertedHistory.map((entry) => entry.id);

    const cursorQuery = () =>
      db
        .select({
          cursor: sql<string>`to_char(
            ${workspaceMembersTable.notificationsReadAt} AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
          )`,
        })
        .from(workspaceMembersTable)
        .where(eq(workspaceMembersTable.userId, userId));
    const [cursorBefore] = await cursorQuery();
    const tagFilteredPreferences = await updateNotificationPreferences(userId, {
      tagIds: [tagA],
    });
    assert.deepEqual(tagFilteredPreferences, {
      created: true,
      updated: true,
      deleted: true,
      assigned: true,
      dueSoon: true,
      overdue: true,
      reminderLeadHours: 24,
      tagIds: [tagA],
    });
    const [cursorAfter] = await cursorQuery();
    assert.equal(cursorAfter.cursor, cursorBefore.cursor);

    const filteredFeed = await getNotificationFeed(userId);
    assert.deepEqual(
      filteredFeed.entries
        .filter((entry) => entry.recordTitle.startsWith("notification-tag-"))
        .map((entry) => entry.recordTitle)
        .sort(),
      [
        `notification-tag-a-event-${suffix}`,
        `notification-tag-both-event-${suffix}`,
      ].sort(),
    );
    assert.equal(filteredFeed.unreadCount, 2);

    const clearedPreferences = await updateNotificationPreferences(userId, {
      tagIds: [],
    });
    assert.ok(clearedPreferences);
    assert.deepEqual(clearedPreferences.tagIds, []);
    const unfilteredFeed = await getNotificationFeed(userId);
    assert.equal(unfilteredFeed.unreadCount, baselineFeed.unreadCount + 3);
    assert.deepEqual(
      unfilteredFeed.entries
        .filter((entry) => entry.recordTitle.startsWith("notification-tag-"))
        .map((entry) => entry.recordTitle)
        .sort(),
      [
        `notification-tag-a-event-${suffix}`,
        `notification-tag-b-event-${suffix}`,
        `notification-tag-both-event-${suffix}`,
      ].sort(),
    );
    const [cursorAfterClear] = await cursorQuery();
    assert.equal(cursorAfterClear.cursor, cursorBefore.cursor);
  } finally {
    if (historyIds.length > 0) {
      await db
        .delete(recordHistoryTable)
        .where(inArray(recordHistoryTable.id, historyIds));
    }
    await db
      .delete(usersTable)
      .where(inArray(usersTable.id, [userId, actorId]));
    if (tagIds.length > 0) {
      await db.delete(tagsTable).where(inArray(tagsTable.id, tagIds));
    }
  }
});

test("the cutoff barrier releases writers before history reads; later activity remains unread", async () => {
  const suffix = randomUUID();
  const userId = `notification-barrier-reader-${suffix}`;
  const actorId = `notification-barrier-actor-${suffix}`;
  const historyIds: number[] = [];
  try {
    const [role] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, "viewer"))
      .limit(1);
    assert.ok(role);
    await insertNotificationUsers([
      { id: userId, email: `${userId}@example.test`, roleId: role.id },
      { id: actorId, email: `${actorId}@example.test`, roleId: role.id },
    ]);
    const baseline = await getNotificationFeed(userId);
    await db.transaction(async (tx) => {
      await tx.execute(recordActivityWriteLock);
      const [entry] = await tx
        .insert(recordHistoryTable)
        .values({
          recordId: 1_700_000_000,
          recordTitle: `before-${suffix}`,
          action: "created",
          userId: actorId,
          createdAt: sql`clock_timestamp()`,
        })
        .returning({ id: recordHistoryTable.id });
      historyIds.push(entry.id);
    });
    const cutoff = await captureNotificationCutoff(userId);
    // A real writer commits while the history-read phase has not even begun.
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
      await tx.execute(recordActivityWriteLock);
      const [entry] = await tx
        .insert(recordHistoryTable)
        .values({
          recordId: 1_700_000_001,
          recordTitle: `after-${suffix}`,
          action: "created",
          userId: actorId,
          createdAt: sql`clock_timestamp()`,
        })
        .returning({ id: recordHistoryTable.id });
      historyIds.push(entry.id);
    });
    const feed = await readNotificationFeedAtCutoff(userId, cutoff);
    assert.equal(feed.readThrough, cutoff.readThrough);
    assert.equal(feed.unreadCount, baseline.unreadCount + 1);
    assert.ok(feed.entries.some((entry) => entry.id === historyIds[0]));
    assert.ok(!feed.entries.some((entry) => entry.id === historyIds[1]));
    assert.equal(
      await advanceNotificationsReadCursor(userId, feed.readThrough),
      true,
    );
    const nextFeed = await getNotificationFeed(userId);
    assert.equal(nextFeed.unreadCount, 1);
    assert.ok(nextFeed.entries.some((entry) => entry.id === historyIds[1]));
  } finally {
    if (historyIds.length)
      await db
        .delete(recordHistoryTable)
        .where(inArray(recordHistoryTable.id, historyIds));
    await db
      .delete(usersTable)
      .where(inArray(usersTable.id, [userId, actorId]));
  }
});

test("a blocked production feed history query does not retain the advisory barrier", async () => {
  const suffix = randomUUID();
  const userId = `notification-slow-reader-${suffix}`;
  const blocker = await pool.connect();
  const observer = await pool.connect();
  let pendingFeed: ReturnType<typeof getNotificationFeed> | undefined;
  try {
    const [role] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, "viewer"))
      .limit(1);
    assert.ok(role);
    await insertNotificationUsers({
      id: userId,
      email: `${userId}@example.test`,
      roleId: role.id,
    });
    await blocker.query("BEGIN");
    await blocker.query("SET LOCAL lock_timeout = '2s'");
    await blocker.query("LOCK TABLE record_history IN ACCESS EXCLUSIVE MODE");
    pendingFeed = getNotificationFeed(userId);
    // Observe an actual blocked SELECT, not an arbitrary sleep or test hook.
    let blocked = false;
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const result = await observer.query<{ blocked: boolean }>(`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND query LIKE 'select %record_history%'
        ) AS blocked
      `);
      if (result.rows[0].blocked) {
        blocked = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(blocked, "the real feed should be waiting on the history table");
    await observer.query("BEGIN");
    const lock = await observer.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_xact_lock_shared($1) AS acquired",
      [RECORD_ACTIVITY_ADVISORY_LOCK_KEY],
    );
    assert.equal(
      lock.rows[0].acquired,
      true,
      "even a stalled history read must not block activity writers",
    );
    await observer.query("ROLLBACK");
    await blocker.query("ROLLBACK");
    const feed = await pendingFeed;
    assert.ok(feed.readThrough);
  } finally {
    await observer.query("ROLLBACK");
    await blocker.query("ROLLBACK");
    await pendingFeed?.catch(() => {});
    blocker.release();
    observer.release();
    await db.delete(usersTable).where(eq(usersTable.id, userId));
  }
});

test("notification feed excludes own actions, counts globally, and advances only through its cutoff", async () => {
  const suffix = randomUUID();
  const userId = `notification-reader-${suffix}`;
  const actorId = `notification-actor-${suffix}`;
  let historyIds: number[] = [];

  try {
    const [role] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, "viewer"))
      .limit(1);
    assert.ok(role, "viewer role must be seeded for database tests");
    const now = Date.now();
    await insertNotificationUsers([
      {
        id: userId,
        email: `${userId}@example.test`,
        roleId: role.id,
        notificationsReadAt: new Date(now - 12 * 60_000),
      },
      { id: actorId, email: `${actorId}@example.test`, roleId: role.id },
    ]);

    const baseline = await getNotificationFeed(userId);
    const historyRows: (typeof recordHistoryTable.$inferInsert)[] = Array.from(
      { length: 35 },
      (_, index) => ({
        recordId: 1_500_000_000 + index,
        recordTitle: `notification-${suffix}-${index}`,
        action: "updated" as const,
        userId: actorId,
        createdAt: new Date(now - 10 * 60_000 + index * 1_000),
      }),
    );
    historyRows.push(
      {
        recordId: 1_500_000_035,
        recordTitle: `notification-own-${suffix}`,
        action: "updated",
        userId,
        createdAt: new Date(now - 9 * 60_000),
      },
      {
        recordId: 1_500_000_036,
        recordTitle: `notification-anonymous-${suffix}`,
        action: "created",
        userId: null,
        createdAt: new Date(now - 8 * 60_000),
      },
      {
        recordId: 1_500_000_037,
        recordTitle: `notification-tie-a-${suffix}`,
        action: "updated",
        userId: actorId,
        createdAt: new Date(now - 60_000),
      },
      {
        recordId: 1_500_000_038,
        recordTitle: `notification-tie-b-${suffix}`,
        action: "updated",
        userId: actorId,
        createdAt: new Date(now - 60_000),
      },
      {
        recordId: 1_500_000_039,
        recordTitle: `notification-after-cutoff-${suffix}`,
        action: "created",
        userId: actorId,
        createdAt: new Date(now + 5 * 60_000),
      },
    );
    const insertedHistory = await db
      .insert(recordHistoryTable)
      .values(historyRows)
      .returning({
        id: recordHistoryTable.id,
        recordTitle: recordHistoryTable.recordTitle,
      });
    historyIds = insertedHistory.map((entry) => entry.id);

    const feed = await getNotificationFeed(userId);
    assert.match(
      feed.readThrough,
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/,
      "read-through cursor must preserve PostgreSQL microseconds in ISO form",
    );
    assert.equal(feed.entries.length, 30);
    assert.equal(
      feed.unreadCount,
      baseline.unreadCount + 38,
      "unread count must include every matching entry, not just the 30-entry feed page",
    );
    assert.ok(feed.entries.every((entry) => entry.userId !== userId));
    assert.equal(
      feed.entries.some((entry) =>
        entry.recordTitle.startsWith("notification-after-cutoff-"),
      ),
      false,
      "events later than the returned cutoff must not appear in the feed",
    );
    const tiedEntryIds = feed.entries
      .filter((entry) => entry.recordTitle.startsWith("notification-tie-"))
      .map((entry) => entry.id);
    const expectedTieIds = insertedHistory
      .filter((entry) => entry.recordTitle.startsWith("notification-tie-"))
      .map((entry) => entry.id)
      .sort((a, b) => b - a);
    assert.deepEqual(tiedEntryIds, expectedTieIds);

    assert.equal(notificationReadCursorSchema.safeParse({}).success, false);
    assert.equal(
      notificationReadCursorSchema.safeParse({
        readThrough: "2025-01-02T03:04:05",
      }).success,
      false,
      "mark-read requires an explicit timezone offset",
    );
    assert.equal(
      notificationReadCursorSchema.safeParse({
        readThrough: "2025-01-02T03:04:05.123456+00:00",
      }).success,
      true,
    );

    assert.equal(
      await advanceNotificationsReadCursor(userId, feed.readThrough),
      true,
    );
    const readCursorQuery = () =>
      db
        .select({
          cursor: sql<string>`to_char(
            ${workspaceMembersTable.notificationsReadAt} AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
          )`,
        })
      .from(workspaceMembersTable)
      .where(eq(workspaceMembersTable.userId, userId));
    const [cursorAfterRead] = await readCursorQuery();
    assert.equal(cursorAfterRead.cursor, feed.readThrough);

    assert.equal(
      await advanceNotificationsReadCursor(
        userId,
        "2000-01-01T00:00:00.000000Z",
      ),
      true,
      "older cursors are valid but cannot move the stored cursor backwards",
    );
    const [cursorAfterOlderValue] = await readCursorQuery();
    assert.equal(cursorAfterOlderValue.cursor, feed.readThrough);

    assert.equal(
      await advanceNotificationsReadCursor(
        userId,
        new Date(Date.now() + 60 * 60_000).toISOString(),
      ),
      false,
      "the database must reject a cursor later than its current timestamp",
    );
    const [cursorAfterFutureValue] = await readCursorQuery();
    assert.equal(cursorAfterFutureValue.cursor, feed.readThrough);

    const afterAcknowledgement = await getNotificationFeed(userId);
    assert.equal(afterAcknowledgement.unreadCount, 0);
  } finally {
    if (historyIds.length > 0) {
      await db
        .delete(recordHistoryTable)
        .where(inArray(recordHistoryTable.id, historyIds));
    }
    await db
      .delete(usersTable)
      .where(inArray(usersTable.id, [userId, actorId]));
  }
});

test("notification feed waits for in-flight activity writers before capturing its cutoff", async () => {
  const suffix = randomUUID();
  const userId = `notification-lock-reader-${suffix}`;
  const actorId = `notification-lock-actor-${suffix}`;
  let historyId: number | undefined;
  let releaseWriter = () => {};
  let writerTransaction: Promise<void> | undefined;

  try {
    const [role] = await db
      .select({ id: rolesTable.id })
      .from(rolesTable)
      .where(eq(rolesTable.name, "viewer"))
      .limit(1);
    assert.ok(role, "viewer role must be seeded for database tests");
    await insertNotificationUsers([
      {
        id: userId,
        email: `${userId}@example.test`,
        roleId: role.id,
        notificationsReadAt: new Date(Date.now() - 5 * 60_000),
      },
      { id: actorId, email: `${actorId}@example.test`, roleId: role.id },
    ]);
    const baseline = await getNotificationFeed(userId);

    let notifyInserted = () => {};
    const inserted = new Promise<void>((resolve) => {
      notifyInserted = resolve;
    });
    const holdWriter = new Promise<void>((resolve) => {
      releaseWriter = resolve;
    });
    writerTransaction = db.transaction(async (tx) => {
      await tx.execute(recordActivityWriteLock);
      const [entry] = await tx
        .insert(recordHistoryTable)
        .values({
          recordId: 1_600_000_000,
          recordTitle: `notification-inflight-${suffix}`,
          action: "created",
          userId: actorId,
          createdAt: sql`clock_timestamp()`,
        })
        .returning({ id: recordHistoryTable.id });
      historyId = entry.id;
      notifyInserted();
      await holdWriter;
    });
    await inserted;

    let feedSettled = false;
    const pendingFeed = getNotificationFeed(userId).then(
      (feed) => {
        feedSettled = true;
        return { feed };
      },
      (error: unknown) => {
        feedSettled = true;
        return { error };
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      feedSettled,
      false,
      "the exclusive feed lock should wait while the writer's shared lock is held",
    );

    releaseWriter();
    await writerTransaction;
    const result = await pendingFeed;
    if (!("feed" in result)) throw result.error;
    assert.ok(
      result.feed.entries.some((entry) => entry.id === historyId),
      "the feed must see the previously uncommitted old-timestamp history row",
    );
    assert.equal(result.feed.unreadCount, baseline.unreadCount + 1);
  } finally {
    releaseWriter();
    await writerTransaction?.catch(() => {});
    if (historyId !== undefined) {
      await db
        .delete(recordHistoryTable)
        .where(eq(recordHistoryTable.id, historyId));
    }
    await db
      .delete(usersTable)
      .where(inArray(usersTable.id, [userId, actorId]));
  }
});
