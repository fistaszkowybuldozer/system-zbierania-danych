import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  db,
  runInWorkspace,
  workspaceContext,
  casesTable,
  recordsTable,
  workspaceMembersTable,
  workRemindersTable,
  pushDevicesTable,
  usersTable,
  type WorkReminderRuleKey,
} from "@workspace/db";
import { logger } from "./logger";
import {
  formatDeadlineInTimezone,
  isWorkItemClosed,
} from "./work-management";

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const REMINDER_WORKER_LOCK_KEY = 1_417_202_126;
const REMINDER_POLL_INTERVAL_MS = 60_000;

export type WorkReminderRunResult = {
  scannedCases: number;
  scannedRecords: number;
  createdReminders: number;
  dispatchedPushes: number;
};

async function getPushTokensForUser(userId: string): Promise<string[]> {
  return workspaceContext.exit(async () => {
    const [devices, [user]] = await Promise.all([
      db
        .select({ token: pushDevicesTable.token })
        .from(pushDevicesTable)
        .where(eq(pushDevicesTable.userId, userId)),
      db
        .select({ legacyToken: usersTable.expoPushToken })
        .from(usersTable)
        .where(eq(usersTable.id, userId))
        .limit(1),
    ]);
    const tokens = new Set(devices.map((d) => d.token));
    if (user?.legacyToken) tokens.add(user.legacyToken);
    return [...tokens];
  });
}

export async function sendWorkReminderPush(reminder: {
  id: number;
  entityType: "record" | "case";
  entityId: number;
  entityTitle: string;
  recipientUserId: string;
  ruleKey: WorkReminderRuleKey;
  message: string;
}): Promise<boolean> {
  const tokens = await getPushTokensForUser(reminder.recipientUserId);
  if (tokens.length === 0) return false;

  const title =
    reminder.ruleKey === "overdue"
      ? "Przekroczony termin"
      : reminder.ruleKey === "due_soon"
        ? "Zbliża się termin"
        : "Nowe przypisanie";

  const batch = tokens.map((token) => ({
    to: token,
    title,
    body: reminder.message,
    sound: "default",
    data: {
      screen: "activity",
      entityType: reminder.entityType,
      entityId: reminder.entityId,
    },
  }));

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
        { status: response.status, reminderId: reminder.id },
        "Expo push service rejected work reminder",
      );
      return false;
    }
    const result = (await response.json()) as {
      data?: { status?: string; details?: { error?: string } }[];
    };
    const unregisteredTokens = batch.flatMap((msg, idx) =>
      result.data?.[idx]?.details?.error === "DeviceNotRegistered" ? [msg.to] : [],
    );
    if (unregisteredTokens.length > 0) {
      await workspaceContext.exit(async () => {
        await db
          .delete(pushDevicesTable)
          .where(inArray(pushDevicesTable.token, unregisteredTokens));
        await db
          .update(usersTable)
          .set({ expoPushToken: null })
          .where(inArray(usersTable.expoPushToken, unregisteredTokens));
      });
    }
    return true;
  } catch (error) {
    logger.warn(
      { err: error, reminderId: reminder.id },
      "Could not deliver work reminder push",
    );
    return false;
  }
}

export function dispatchWorkReminderPush(reminder: {
  id: number;
  entityType: "record" | "case";
  entityId: number;
  entityTitle: string;
  recipientUserId: string;
  ruleKey: WorkReminderRuleKey;
  message: string;
}) {
  void sendWorkReminderPush(reminder)
    .then(async (sent) => {
      if (sent) {
        await workspaceContext.exit(() =>
          db
            .update(workRemindersTable)
            .set({ pushDispatchedAt: new Date() })
            .where(eq(workRemindersTable.id, reminder.id)),
        );
      }
    })
    .catch((error) => {
      logger.warn({ err: error, reminderId: reminder.id }, "Work reminder push failed");
    });
}

export async function processWorkReminders(options?: {
  now?: Date;
  dispatchPush?: boolean;
  workspaceId?: number;
}): Promise<WorkReminderRunResult> {
  const now = options?.now ?? new Date();
  const shouldDispatchPush = options?.dispatchPush ?? true;
  const targetWorkspaceId = options?.workspaceId;

  return workspaceContext.exit(() => db.transaction(async (tx) => {
    const [lockRow] = (
      await tx.execute(sql`SELECT pg_try_advisory_xact_lock(${REMINDER_WORKER_LOCK_KEY}) AS locked`)
    ).rows as { locked?: boolean }[];
    if (!lockRow?.locked) {
      return { scannedCases: 0, scannedRecords: 0, createdReminders: 0, dispatchedPushes: 0 };
    }

    const caseRows = await tx
      .select({
        id: casesTable.id,
        workspaceId: casesTable.workspaceId,
        title: casesTable.subject,
        archived: casesTable.archived,
        assigneeId: casesTable.assigneeId,
        dueAt: casesTable.dueAt,
        dueTimezone: casesTable.dueTimezone,
        priority: casesTable.priority,
        workflowState: casesTable.workflowState,
        notificationsOnDueSoon: workspaceMembersTable.notificationsOnDueSoon,
        notificationsOnOverdue: workspaceMembersTable.notificationsOnOverdue,
        reminderLeadHours: workspaceMembersTable.reminderLeadHours,
      })
      .from(casesTable)
      .innerJoin(
        workspaceMembersTable,
        and(
          eq(workspaceMembersTable.workspaceId, casesTable.workspaceId),
          eq(workspaceMembersTable.userId, casesTable.assigneeId),
        ),
      )
      .where(
        and(
          isNotNull(casesTable.assigneeId),
          isNotNull(casesTable.dueAt),
          eq(casesTable.archived, false),
          targetWorkspaceId !== undefined
            ? eq(casesTable.workspaceId, targetWorkspaceId)
            : undefined,
        ),
      );
    const recordRows = await tx
      .select({
        id: recordsTable.id,
        workspaceId: recordsTable.workspaceId,
        title: recordsTable.title,
        assigneeId: recordsTable.assigneeId,
        dueAt: recordsTable.dueAt,
        dueTimezone: recordsTable.dueTimezone,
        priority: recordsTable.priority,
        workflowState: recordsTable.workflowState,
        notificationsOnDueSoon: workspaceMembersTable.notificationsOnDueSoon,
        notificationsOnOverdue: workspaceMembersTable.notificationsOnOverdue,
        reminderLeadHours: workspaceMembersTable.reminderLeadHours,
      })
      .from(recordsTable)
      .innerJoin(
        workspaceMembersTable,
        and(
          eq(workspaceMembersTable.workspaceId, recordsTable.workspaceId),
          eq(workspaceMembersTable.userId, recordsTable.assigneeId),
        ),
      )
      .where(
        and(
          isNotNull(recordsTable.assigneeId),
          isNotNull(recordsTable.dueAt),
          targetWorkspaceId !== undefined
            ? eq(recordsTable.workspaceId, targetWorkspaceId)
            : undefined,
        ),
      );

      let createdReminders = 0;
      const insertedForPush: {
        id: number;
        entityType: "record" | "case";
        entityId: number;
        entityTitle: string;
        recipientUserId: string;
        ruleKey: WorkReminderRuleKey;
        message: string;
      }[] = [];

      const evaluateCandidate = async (candidate: {
        entityType: "record" | "case";
        id: number;
        workspaceId: number;
        title: string;
        archived?: boolean;
        assigneeId: string | null;
        dueAt: Date | null;
        dueTimezone: string | null;
        priority: "low" | "normal" | "high" | "urgent" | null;
        workflowState: typeof casesTable.$inferSelect.workflowState;
        notificationsOnDueSoon: boolean;
        notificationsOnOverdue: boolean;
        reminderLeadHours: number;
      }) => {
        if (!candidate.assigneeId || !candidate.dueAt) return;
        if (isWorkItemClosed(candidate)) return;

        const diffMs = candidate.dueAt.getTime() - now.getTime();
        const leadMs = Math.max(1, candidate.reminderLeadHours) * 60 * 60 * 1000;

        let ruleKey: "due_soon" | "overdue" | null = null;
        if (diffMs < 0) {
          if (!candidate.notificationsOnOverdue) return;
          ruleKey = "overdue";
        } else if (diffMs <= leadMs) {
          if (!candidate.notificationsOnDueSoon) return;
          ruleKey = "due_soon";
        } else {
          return;
        }

        // For records, verify the assignee still has read access under workspace RLS/access rules.
        if (candidate.entityType === "record") {
          const visible = await runInWorkspace(
            { userId: candidate.assigneeId, workspaceId: candidate.workspaceId },
            () =>
              db
                .select({ id: recordsTable.id })
                .from(recordsTable)
                .where(eq(recordsTable.id, candidate.id))
                .limit(1),
          );
          if (visible.length === 0) return;
        }

        const dedupeKey = `${ruleKey}:${candidate.dueAt.toISOString()}`;
        const kindLabel = candidate.entityType === "case" ? "Sprawa" : "Rekord";
        const formattedDue = formatDeadlineInTimezone(candidate.dueAt, candidate.dueTimezone);
        const statusSuffix = candidate.workflowState?.statusLabel
          ? ` · stan: ${candidate.workflowState.statusLabel}`
          : "";
        const message =
          ruleKey === "overdue"
            ? `${kindLabel} „${candidate.title}” ma przekroczony termin (${formattedDue})${statusSuffix}.`
            : `${kindLabel} „${candidate.title}” zbliża się do terminu (${formattedDue})${statusSuffix}.`;

        const [inserted] = await tx
          .insert(workRemindersTable)
          .values({
            workspaceId: candidate.workspaceId,
            entityType: candidate.entityType,
            entityId: candidate.id,
            entityTitle: candidate.title,
            recipientUserId: candidate.assigneeId,
            ruleKey,
            dedupeKey,
            dueAt: candidate.dueAt,
            dueTimezone: candidate.dueTimezone,
            priority: candidate.priority,
            workflowStatusLabel: candidate.workflowState?.statusLabel ?? null,
            message,
            createdAt: sql`clock_timestamp()`,
          })
          .onConflictDoNothing({
            target: [
              workRemindersTable.workspaceId,
              workRemindersTable.entityType,
              workRemindersTable.entityId,
              workRemindersTable.recipientUserId,
              workRemindersTable.ruleKey,
              workRemindersTable.dedupeKey,
            ],
          })
          .returning({
            id: workRemindersTable.id,
            entityType: workRemindersTable.entityType,
            entityId: workRemindersTable.entityId,
            entityTitle: workRemindersTable.entityTitle,
            recipientUserId: workRemindersTable.recipientUserId,
            ruleKey: workRemindersTable.ruleKey,
            message: workRemindersTable.message,
          });

        if (inserted) {
          createdReminders += 1;
          insertedForPush.push(inserted);
        }
      };

      for (const c of caseRows) {
        await evaluateCandidate({ ...c, entityType: "case" });
      }
      for (const r of recordRows) {
        await evaluateCandidate({ ...r, entityType: "record", archived: false });
      }

      let dispatchedPushes = 0;
      if (shouldDispatchPush) {
        for (const reminder of insertedForPush) {
          const sent = await sendWorkReminderPush(reminder);
          if (sent) {
            dispatchedPushes += 1;
            await tx
              .update(workRemindersTable)
              .set({ pushDispatchedAt: now })
              .where(
                and(
                  eq(workRemindersTable.id, reminder.id),
                  isNull(workRemindersTable.pushDispatchedAt),
                ),
              );
          }
        }
      }

    return {
      scannedCases: caseRows.length,
      scannedRecords: recordRows.length,
      createdReminders,
      dispatchedPushes,
    };
  }));
}

let reminderInterval: NodeJS.Timeout | null = null;

export function startWorkReminderWorker() {
  if (reminderInterval) return;
  const runTick = () => {
    void processWorkReminders().catch((error) => {
      logger.warn({ err: error }, "Work reminder worker tick failed");
    });
  };
  const initialTimer = setTimeout(runTick, 5_000);
  initialTimer.unref();
  reminderInterval = setInterval(runTick, REMINDER_POLL_INTERVAL_MS);
  reminderInterval.unref();
}
