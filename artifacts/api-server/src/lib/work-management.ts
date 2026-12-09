import { and, eq, inArray, or, sql } from "drizzle-orm";
import {
  db,
  workspaceContext,
  usersTable,
  workspaceMembersTable,
  workspaceGroupsTable,
  workspaceAccessRulesTable,
  workRemindersTable,
  type WorkPriority,
} from "@workspace/db";
import type { WorkflowState } from "@workspace/db/schema";

export type DeadlineStatus = "none" | "upcoming" | "due_soon" | "overdue" | "closed";

export const DUE_SOON_WINDOW_MS = 48 * 60 * 60 * 1000;

export const PRIORITY_WEIGHT: Record<WorkPriority, number> = {
  urgent: 4,
  high: 3,
  normal: 2,
  low: 1,
};

export const PRIORITY_LABELS: Record<WorkPriority, string> = {
  low: "Niski",
  normal: "Normalny",
  high: "Wysoki",
  urgent: "Pilny",
};

export class WorkValidationError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function isValidIanaTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 100) return false;
  try {
    Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function normalizeWorkFields(input: {
  assigneeId?: string | null;
  dueAt?: string | Date | null;
  dueTimezone?: string | null;
  priority?: WorkPriority | null;
}): {
  assigneeId?: string | null;
  dueAt?: Date | null;
  dueTimezone?: string | null;
  priority?: WorkPriority | null;
} {
  const result: {
    assigneeId?: string | null;
    dueAt?: Date | null;
    dueTimezone?: string | null;
    priority?: WorkPriority | null;
  } = {};

  if (input.assigneeId !== undefined) {
    result.assigneeId = input.assigneeId && input.assigneeId.trim() ? input.assigneeId.trim() : null;
  }

  if (input.dueAt !== undefined) {
    if (input.dueAt === null || input.dueAt === "") {
      result.dueAt = null;
      result.dueTimezone = null;
    } else {
      const parsed = input.dueAt instanceof Date ? input.dueAt : new Date(input.dueAt);
      if (Number.isNaN(parsed.getTime())) {
        throw new WorkValidationError(400, "Nieprawidłowy format terminu.");
      }
      result.dueAt = parsed;
      const tz = input.dueTimezone?.trim() || "UTC";
      if (!isValidIanaTimeZone(tz)) {
        throw new WorkValidationError(400, "Nieprawidłowa strefa czasowa terminu.");
      }
      result.dueTimezone = tz;
    }
  } else if (input.dueTimezone !== undefined) {
    if (input.dueTimezone === null || input.dueTimezone === "") {
      result.dueTimezone = null;
    } else {
      const tz = input.dueTimezone.trim();
      if (!isValidIanaTimeZone(tz)) {
        throw new WorkValidationError(400, "Nieprawidłowa strefa czasowa terminu.");
      }
      result.dueTimezone = tz;
    }
  }

  if (input.priority !== undefined) {
    result.priority = input.priority ?? null;
  }

  return result;
}

export function isWorkItemClosed(item: {
  archived?: boolean | null;
  workflowState?: Pick<WorkflowState, "isFinal"> | null;
}): boolean {
  return Boolean(item.archived) || Boolean(item.workflowState?.isFinal);
}

export function computeDeadlineStatus(
  dueAt: Date | string | null | undefined,
  closed: boolean,
  now: Date = new Date(),
  dueSoonWindowMs: number = DUE_SOON_WINDOW_MS,
): DeadlineStatus {
  if (!dueAt) return closed ? "closed" : "none";
  if (closed) return "closed";
  const dueDate = dueAt instanceof Date ? dueAt : new Date(dueAt);
  if (Number.isNaN(dueDate.getTime())) return "none";
  const diff = dueDate.getTime() - now.getTime();
  if (diff < 0) return "overdue";
  if (diff <= dueSoonWindowMs) return "due_soon";
  return "upcoming";
}

export function formatUserDisplayName(user: {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  id?: string;
}): string {
  const full = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  if (full) return full;
  if (user.email) return user.email;
  return user.id ?? "Nieznany użytkownik";
}

export function formatDeadlineInTimezone(
  dueAt: Date | string,
  timeZone?: string | null,
): string {
  const date = dueAt instanceof Date ? dueAt : new Date(dueAt);
  if (Number.isNaN(date.getTime())) return "";
  const tz = timeZone && isValidIanaTimeZone(timeZone) ? timeZone : "UTC";
  const formatted = new Intl.DateTimeFormat("pl-PL", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
  return `${formatted} (${tz})`;
}

type QueryExecutor = Pick<typeof db, "select">;

async function userCanReadRecordInWorkspace(
  executor: QueryExecutor,
  workspaceId: number,
  userId: string,
  role: "administrator" | "operator" | "viewer",
  recordId: number,
): Promise<boolean> {
  if (role === "administrator") return true;
  const rules = await executor
    .select()
    .from(workspaceAccessRulesTable)
    .where(eq(workspaceAccessRulesTable.workspaceId, workspaceId));

  const applicableRules = rules.filter(
    (rule) =>
      (rule.targetType === "record" && rule.targetId === recordId) ||
      (rule.targetType === "collection" && rule.recordIds.includes(recordId)),
  );
  if (applicableRules.length === 0) return true;

  const groups = await executor
    .select({ id: workspaceGroupsTable.id, userIds: workspaceGroupsTable.userIds })
    .from(workspaceGroupsTable)
    .where(eq(workspaceGroupsTable.workspaceId, workspaceId));
  const userGroupIds = new Set(
    groups.filter((g) => g.userIds.includes(userId)).map((g) => String(g.id)),
  );

  return applicableRules.every((rule) =>
    rule.grants.some(
      (grant) =>
        (grant.kind === "user" && grant.id === userId) ||
        (grant.kind === "group" && userGroupIds.has(grant.id)),
    ),
  );
}

export async function validateAssigneeEligibility(
  executor: QueryExecutor,
  workspaceId: number,
  assigneeId: string | null | undefined,
  options?: { recordId?: number; previousAssigneeId?: string | null },
): Promise<{
  userId: string;
  displayName: string;
  email: string;
  role: "administrator" | "operator";
} | null> {
  if (!assigneeId) return null;

  // Keep an unchanged existing assignee when editing other fields (e.g. if a former
  // member was removed from the workspace, history & existing ownership remain intact
  // until someone explicitly reassigns or clears it).
  if (options?.previousAssigneeId && options.previousAssigneeId === assigneeId) {
    const [existingUser] = await executor
      .select({
        id: usersTable.id,
        email: usersTable.email,
        firstName: usersTable.firstName,
        lastName: usersTable.lastName,
      })
      .from(usersTable)
      .where(eq(usersTable.id, assigneeId))
      .limit(1);
    return existingUser
      ? {
          userId: existingUser.id,
          displayName: formatUserDisplayName(existingUser),
          email: existingUser.email,
          role: "operator",
        }
      : null;
  }

  const [member] = await executor
    .select({
      userId: workspaceMembersTable.userId,
      role: workspaceMembersTable.role,
      email: usersTable.email,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
    })
    .from(workspaceMembersTable)
    .innerJoin(usersTable, eq(workspaceMembersTable.userId, usersTable.id))
    .where(
      and(
        eq(workspaceMembersTable.workspaceId, workspaceId),
        eq(workspaceMembersTable.userId, assigneeId),
      ),
    )
    .limit(1);

  if (!member) {
    throw new WorkValidationError(
      400,
      "Wybrana osoba nie należy do aktywnej przestrzeni roboczej.",
    );
  }
  if (member.role !== "administrator" && member.role !== "operator") {
    throw new WorkValidationError(
      400,
      "Odpowiedzialność można przypisać wyłącznie administratorowi lub operatorowi przestrzeni.",
    );
  }

  if (options?.recordId !== undefined) {
    const allowed = await userCanReadRecordInWorkspace(
      executor,
      workspaceId,
      member.userId,
      member.role,
      options.recordId,
    );
    if (!allowed) {
      throw new WorkValidationError(
        400,
        "Wybrany członek przestrzeni nie ma dostępu do tego rekordu.",
      );
    }
  }

  return {
    userId: member.userId,
    displayName: formatUserDisplayName(member),
    email: member.email,
    role: member.role,
  };
}

export async function listAssignableMembers(
  workspaceId: number,
  recordId?: number,
) {
  const rows = await db
    .select({
      userId: workspaceMembersTable.userId,
      role: workspaceMembersTable.role,
      email: usersTable.email,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
    })
    .from(workspaceMembersTable)
    .innerJoin(usersTable, eq(workspaceMembersTable.userId, usersTable.id))
    .where(
      and(
        eq(workspaceMembersTable.workspaceId, workspaceId),
        or(
          eq(workspaceMembersTable.role, "administrator"),
          eq(workspaceMembersTable.role, "operator"),
        ),
      ),
    )
    .orderBy(usersTable.email);

  const eligible = [];
  for (const row of rows) {
    if (recordId !== undefined) {
      const canRead = await userCanReadRecordInWorkspace(
        db,
        workspaceId,
        row.userId,
        row.role,
        recordId,
      );
      if (!canRead) continue;
    }
    eligible.push({
      userId: row.userId,
      email: row.email,
      firstName: row.firstName,
      lastName: row.lastName,
      displayName: formatUserDisplayName(row),
      role: row.role as "administrator" | "operator",
    });
  }
  return eligible;
}

export async function resolveAssigneeLookup(
  executor: QueryExecutor,
  workspaceId: number,
  assigneeIds: (string | null | undefined)[],
): Promise<
  Map<string, { displayName: string; email: string; active: boolean }>
> {
  const uniqueIds = [...new Set(assigneeIds.filter((id): id is string => Boolean(id)))];
  const map = new Map<string, { displayName: string; email: string; active: boolean }>();
  if (uniqueIds.length === 0) return map;

  const [users, activeMembers] = await Promise.all([
    executor
      .select({
        id: usersTable.id,
        email: usersTable.email,
        firstName: usersTable.firstName,
        lastName: usersTable.lastName,
      })
      .from(usersTable)
      .where(inArray(usersTable.id, uniqueIds)),
    executor
      .select({ userId: workspaceMembersTable.userId })
      .from(workspaceMembersTable)
      .where(
        and(
          eq(workspaceMembersTable.workspaceId, workspaceId),
          inArray(workspaceMembersTable.userId, uniqueIds),
        ),
      ),
  ]);

  const activeSet = new Set(activeMembers.map((m) => m.userId));
  for (const user of users) {
    map.set(user.id, {
      displayName: formatUserDisplayName(user),
      email: user.email,
      active: activeSet.has(user.id),
    });
  }
  return map;
}

export async function recordAssignmentReminder(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  params: {
    workspaceId: number;
    entityType: "record" | "case";
    entityId: number;
    entityTitle: string;
    entityVersion: number;
    recipientUserId: string;
    actorUserId?: string;
    dueAt: Date | null;
    dueTimezone: string | null;
    priority: WorkPriority | null;
    workflowStatusLabel: string | null;
  },
): Promise<{ id: number; recipientUserId: string; message: string } | null> {
  if (!params.recipientUserId || params.recipientUserId === params.actorUserId) {
    return null;
  }

  const [member] = await tx
    .select({
      notificationsOnAssigned: workspaceMembersTable.notificationsOnAssigned,
    })
    .from(workspaceMembersTable)
    .where(
      and(
        eq(workspaceMembersTable.workspaceId, params.workspaceId),
        eq(workspaceMembersTable.userId, params.recipientUserId),
      ),
    )
    .limit(1);

  if (!member || !member.notificationsOnAssigned) return null;

  const kindLabel = params.entityType === "case" ? "sprawę" : "rekord";
  const dueSuffix = params.dueAt
    ? ` · termin: ${formatDeadlineInTimezone(params.dueAt, params.dueTimezone)}`
    : "";
  const message = `Przypisano Ci ${kindLabel} „${params.entityTitle}”${dueSuffix}.`;
  const dedupeKey = `assigned:${params.entityVersion}:${params.recipientUserId}`;

  // Reminder rows are readable only by their recipient. Switch the transaction's
  // RLS identity for this narrowly scoped insert so RETURNING remains protected.
  const [scope] = (await tx.execute(sql`
    SELECT current_setting('app.user_id', true) AS actor_id
  `)).rows as { actor_id: string | null }[];
  if (!scope?.actor_id) throw new Error("A workspace actor is required to create an assignment reminder.");
  await tx.execute(sql`SELECT set_config('app.user_id', ${params.recipientUserId}, true)`);
  let inserted: { id: number; recipientUserId: string; message: string } | undefined;
  try {
    [inserted] = await tx
      .insert(workRemindersTable)
      .values({
        workspaceId: params.workspaceId,
        entityType: params.entityType,
        entityId: params.entityId,
        entityTitle: params.entityTitle,
        recipientUserId: params.recipientUserId,
        ruleKey: "assigned",
        dedupeKey,
        dueAt: params.dueAt,
        dueTimezone: params.dueTimezone,
        priority: params.priority,
        workflowStatusLabel: params.workflowStatusLabel,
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
        recipientUserId: workRemindersTable.recipientUserId,
        message: workRemindersTable.message,
      });
  } finally {
    await tx.execute(sql`SELECT set_config('app.user_id', ${scope.actor_id}, true)`);
  }

  return inserted ?? null;
}

export function getActiveWorkspaceId(): number {
  return workspaceContext.getStore()?.workspaceId ?? 1;
}
