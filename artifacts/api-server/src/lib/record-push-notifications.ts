import { db, workspaceContext, runInWorkspace } from "@workspace/db";
import { pushDevicesTable, usersTable, workspaceMembersTable as members, recordHistoryTable } from "@workspace/db/schema";
import { and, eq, inArray, isNotNull, ne, or } from "drizzle-orm";
import { logger } from "./logger";

export type RecordActivityAction = "created" | "updated" | "deleted";

export type RecordActivityPush = {
  action: RecordActivityAction;
  recordId?: number;
};

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const EXPO_PUSH_BATCH_SIZE = 100;

const actionPreference = {
  created: usersTable.notificationsOnCreated,
  updated: usersTable.notificationsOnUpdated,
  deleted: usersTable.notificationsOnDeleted,
};

export async function getPushRecipientsForActivity(
  actions: readonly RecordActivityAction[],
  actorUserId?: string,
) {
  const uniqueActions = [...new Set(actions)];
  if (uniqueActions.length === 0) return [];
  const workspaceId = workspaceContext.getStore()?.workspaceId ?? 1;

  return workspaceContext.exit(async () => {
  const [deviceRecipients, registeredTokens] = await Promise.all([
    db
      .select({
        userId: usersTable.id,
        token: pushDevicesTable.token,
        created: members.notificationsOnCreated,
        updated: members.notificationsOnUpdated,
        deleted: members.notificationsOnDeleted,
      })
      .from(usersTable)
      .innerJoin(pushDevicesTable, eq(pushDevicesTable.userId, usersTable.id))
      .innerJoin(members, and(eq(members.userId, usersTable.id), eq(members.workspaceId, workspaceId)))
      .where(
        and(
          actorUserId ? ne(usersTable.id, actorUserId) : undefined,
        ),
      ),
    db.select({ token: pushDevicesTable.token }).from(pushDevicesTable),
  ]);
  const registeredTokenSet = new Set(
    registeredTokens.map((entry) => entry.token),
  );
  const legacyRecipients = await db
    .select({
      userId: usersTable.id,
      token: usersTable.expoPushToken,
      created: members.notificationsOnCreated,
      updated: members.notificationsOnUpdated,
      deleted: members.notificationsOnDeleted,
    })
    .from(usersTable)
    .innerJoin(members, and(eq(members.userId, usersTable.id), eq(members.workspaceId, workspaceId)))
    .where(
      and(
        isNotNull(usersTable.expoPushToken),
        actorUserId ? ne(usersTable.id, actorUserId) : undefined,
      ),
    );
  return [
    ...deviceRecipients,
    ...legacyRecipients.filter(
      (recipient) =>
        recipient.token !== null && !registeredTokenSet.has(recipient.token),
    ),
  ].filter((recipient) => recipient.token !== null && uniqueActions.some((action) => recipient[action]));
  });
}

function buildPushMessage(
  recipient: Awaited<ReturnType<typeof getPushRecipientsForActivity>>[number],
  activities: readonly RecordActivityPush[],
) {
  const counts = { created: 0, updated: 0, deleted: 0 };
  for (const activity of activities) {
    if (recipient[activity.action]) counts[activity.action] += 1;
  }

  const active = (Object.keys(counts) as RecordActivityAction[]).filter(
    (action) => counts[action] > 0,
  );
  const total = active.reduce((sum, action) => sum + counts[action], 0);
  if (total === 0) return null;

  const title =
    active.length === 1
      ? {
          created: "Nowy rekord",
          updated: "Zmieniono rekord",
          deleted: "Usunięto rekord",
        }[active[0]]
      : "Zmiany w rekordach";
  const summary = active
    .map((action) => {
      const label = {
        created: "dodano",
        updated: "zmieniono",
        deleted: "usunięto",
      }[action];
      return `${label}: ${counts[action]}`;
    })
    .join(", ");

  return {
    to: recipient.token!,
    title,
    body:
      active.length === 1 && total === 1
        ? "Otwórz aplikację, aby zobaczyć szczegóły."
        : `${summary}. Otwórz aplikację, aby zobaczyć aktywność.`,
    sound: "default",
    data: { screen: "activity" },
  };
}

export async function sendRecordActivityPush(
  activities: readonly RecordActivityPush[],
  actorUserId?: string,
) {
  if (activities.length === 0) return;

  const recipients = await getPushRecipientsForActivity(
    activities.map(({ action }) => action),
    actorUserId,
  );
  const workspaceId = workspaceContext.getStore()?.workspaceId ?? 1;
  const messages = (await Promise.all(recipients
    .map(async (recipient) => {
      // Count only activity the recipient may currently read, including deleted
      // records' retained restrictions. No global counts leak through alerts.
      const ids = activities.flatMap((a) => a.recordId ? [a.recordId] : []);
      if (!ids.length) return null;
      const visible = await runInWorkspace({ userId: recipient.userId, workspaceId }, () =>
        db.select({ recordId: recordHistoryTable.recordId }).from(recordHistoryTable)
          .where(inArray(recordHistoryTable.recordId, ids)));
      const allowed = new Set(visible.map((row) => row.recordId));
      return buildPushMessage(recipient, activities.filter((a) => a.recordId && allowed.has(a.recordId)));
    })))
    .filter(
      (message): message is NonNullable<typeof message> => message !== null,
    );

  for (let start = 0; start < messages.length; start += EXPO_PUSH_BATCH_SIZE) {
    const batch = messages.slice(start, start + EXPO_PUSH_BATCH_SIZE);
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Accept-Encoding": "gzip, deflate",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        logger.warn(
          { status: response.status, messageCount: batch.length },
          "Expo push service rejected a record-activity batch",
        );
        continue;
      }

      const result = (await response.json()) as {
        data?: { status?: string; details?: { error?: string } }[];
      };
      const unregisteredTokens = batch.flatMap((message, index) =>
        result.data?.[index]?.details?.error === "DeviceNotRegistered"
          ? [message.to]
          : [],
      );
      if (unregisteredTokens.length > 0) {
        await workspaceContext.exit(() => db
          .delete(pushDevicesTable)
          .where(inArray(pushDevicesTable.token, unregisteredTokens)));
        await workspaceContext.exit(() => db
          .update(usersTable)
          .set({ expoPushToken: null })
          .where(inArray(usersTable.expoPushToken, unregisteredTokens)));
      }
    } catch (error) {
      logger.warn(
        { err: error, messageCount: batch.length },
        "Could not deliver record-activity push alerts",
      );
    }
  }
}

export function dispatchRecordActivityPush(
  activities: readonly RecordActivityPush[],
  actorUserId?: string,
) {
  void sendRecordActivityPush(activities, actorUserId).catch((error) => {
    logger.warn(
      { err: error },
      "Could not prepare record-activity push alerts",
    );
  });
}
