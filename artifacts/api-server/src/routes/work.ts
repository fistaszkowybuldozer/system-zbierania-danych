import { Router, type IRouter } from "express";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, casesTable, recordsTable, type WorkPriority } from "@workspace/db";
import { requireAuth, requireRole } from "../middlewares/auth";
import {
  computeDeadlineStatus,
  getActiveWorkspaceId,
  isWorkItemClosed,
  listAssignableMembers,
  PRIORITY_WEIGHT,
  resolveAssigneeLookup,
  type DeadlineStatus,
} from "../lib/work-management";

const router: IRouter = Router();

const prioritySchema = z.enum(["low", "normal", "high", "urgent"]);
const entityTypeSchema = z.enum(["all", "record", "case"]).default("all");

const myTasksQuerySchema = z.object({
  entityType: entityTypeSchema.optional(),
  deadlineStatus: z
    .enum(["all", "overdue", "due_soon", "upcoming", "none", "closed"])
    .optional(),
  priority: prioritySchema.optional(),
  includeClosed: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => v === true || v === "true")
    .optional(),
});

const workloadQuerySchema = z.object({
  entityType: entityTypeSchema.optional(),
  priority: prioritySchema.optional(),
  includeClosed: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => v === true || v === "true")
    .optional(),
});

const membersQuerySchema = z.object({
  recordId: z.coerce.number().int().positive().max(2_147_483_647).optional(),
});

type UnifiedWorkItem = {
  entityType: "record" | "case";
  entityId: number;
  title: string;
  subtitle: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  assigneeEmail: string | null;
  assigneeActive: boolean;
  dueAt: string | null;
  dueTimezone: string | null;
  priority: WorkPriority | null;
  deadlineStatus: DeadlineStatus;
  closed: boolean;
  archived: boolean;
  workflowStatusKey: string | null;
  workflowStatusLabel: string | null;
  workflowStatusColor: string | null;
  updatedAt: string | null;
};

const DEADLINE_SORT_ORDER: Record<DeadlineStatus, number> = {
  overdue: 0,
  due_soon: 1,
  upcoming: 2,
  none: 3,
  closed: 4,
};

function sortWorkItems(a: UnifiedWorkItem, b: UnifiedWorkItem): number {
  const statusDiff = DEADLINE_SORT_ORDER[a.deadlineStatus] - DEADLINE_SORT_ORDER[b.deadlineStatus];
  if (statusDiff !== 0) return statusDiff;

  if (a.dueAt && b.dueAt) {
    const dueDiff = new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime();
    if (dueDiff !== 0) return dueDiff;
  } else if (a.dueAt) {
    return -1;
  } else if (b.dueAt) {
    return 1;
  }

  const prioA = a.priority ? PRIORITY_WEIGHT[a.priority] : 0;
  const prioB = b.priority ? PRIORITY_WEIGHT[b.priority] : 0;
  if (prioA !== prioB) return prioB - prioA;

  return b.entityId - a.entityId;
}

async function loadVisibleWorkItems(options: {
  workspaceId: number;
  assigneeFilter?: string;
  entityType: "all" | "record" | "case";
}): Promise<UnifiedWorkItem[]> {
  const now = new Date();
  // Queries run under active workspaceContext (workspace_runtime + RLS), so
  // record access rules and tenant isolation are enforced directly by PostgreSQL.
  const [cases, records] = await Promise.all([
    options.entityType === "record"
      ? Promise.resolve([])
      : db
          .select()
          .from(casesTable)
          .where(
            options.assigneeFilter
              ? eq(casesTable.assigneeId, options.assigneeFilter)
              : undefined,
          ),
    options.entityType === "case"
      ? Promise.resolve([])
      : db
          .select()
          .from(recordsTable)
          .where(
            options.assigneeFilter
              ? eq(recordsTable.assigneeId, options.assigneeFilter)
              : undefined,
          ),
  ]);

  const assigneeMap = await resolveAssigneeLookup(db, options.workspaceId, [
    ...cases.map((c) => c.assigneeId),
    ...records.map((r) => r.assigneeId),
  ]);

  const items: UnifiedWorkItem[] = [];

  for (const c of cases) {
    const closed = isWorkItemClosed(c);
    const meta = c.assigneeId ? assigneeMap.get(c.assigneeId) : undefined;
    items.push({
      entityType: "case",
      entityId: c.id,
      title: c.subject,
      subtitle: c.description ? c.description.slice(0, 140) : null,
      assigneeId: c.assigneeId,
      assigneeName: meta?.displayName ?? null,
      assigneeEmail: meta?.email ?? null,
      assigneeActive: c.assigneeId ? (meta?.active ?? false) : true,
      dueAt: c.dueAt ? c.dueAt.toISOString() : null,
      dueTimezone: c.dueTimezone ?? null,
      priority: c.priority ?? null,
      deadlineStatus: computeDeadlineStatus(c.dueAt, closed, now),
      closed,
      archived: c.archived,
      workflowStatusKey: c.workflowState?.statusKey ?? null,
      workflowStatusLabel: c.workflowState?.statusLabel ?? null,
      workflowStatusColor: c.workflowState?.statusColor ?? null,
      updatedAt: c.workflowState?.updatedAt ?? null,
    });
  }

  for (const r of records) {
    const closed = isWorkItemClosed(r);
    const meta = r.assigneeId ? assigneeMap.get(r.assigneeId) : undefined;
    items.push({
      entityType: "record",
      entityId: r.id,
      title: r.title,
      subtitle: r.content ? r.content.slice(0, 140) : null,
      assigneeId: r.assigneeId,
      assigneeName: meta?.displayName ?? null,
      assigneeEmail: meta?.email ?? null,
      assigneeActive: r.assigneeId ? (meta?.active ?? false) : true,
      dueAt: r.dueAt ? r.dueAt.toISOString() : null,
      dueTimezone: r.dueTimezone ?? null,
      priority: r.priority ?? null,
      deadlineStatus: computeDeadlineStatus(r.dueAt, closed, now),
      closed,
      archived: false,
      workflowStatusKey: r.workflowState?.statusKey ?? null,
      workflowStatusLabel: r.workflowState?.statusLabel ?? null,
      workflowStatusColor: r.workflowState?.statusColor ?? null,
      updatedAt: r.updatedAt.toISOString(),
    });
  }

  return items;
}

// GET /work/members — active workspace members eligible for assignment
router.get("/work/members", requireAuth, async (req, res) => {
  const parsed = membersQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const workspaceId = getActiveWorkspaceId();
  const members = await listAssignableMembers(workspaceId, parsed.data.recordId);
  res.json(members);
});

// GET /work/my-tasks — assigned cases and records for the current user
router.get("/work/my-tasks", requireAuth, async (req, res) => {
  const parsed = myTasksQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const entityType = parsed.data.entityType ?? "all";
  const includeClosed = parsed.data.includeClosed ?? false;
  const workspaceId = getActiveWorkspaceId();

  const allAssigned = await loadVisibleWorkItems({
    workspaceId,
    assigneeFilter: req.userId!,
    entityType,
  });

  const summary = {
    total: 0,
    overdue: 0,
    dueSoon: 0,
    upcoming: 0,
    noDueDate: 0,
    closed: 0,
  };
  for (const item of allAssigned) {
    if (item.closed) {
      summary.closed += 1;
      continue;
    }
    summary.total += 1;
    if (item.deadlineStatus === "overdue") summary.overdue += 1;
    else if (item.deadlineStatus === "due_soon") summary.dueSoon += 1;
    else if (item.deadlineStatus === "upcoming") summary.upcoming += 1;
    else summary.noDueDate += 1;
  }

  const filtered = allAssigned
    .filter((item) => (includeClosed ? true : !item.closed))
    .filter((item) =>
      parsed.data.priority ? item.priority === parsed.data.priority : true,
    )
    .filter((item) =>
      parsed.data.deadlineStatus && parsed.data.deadlineStatus !== "all"
        ? item.deadlineStatus === parsed.data.deadlineStatus
        : true,
    )
    .sort(sortWorkItems);

  res.json({ summary, items: filtered });
});

// GET /work/workload — coordinator overview grouped by assignee and status,
// strictly respecting workspace RLS and record access rules.
router.get(
  "/work/workload",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const parsed = workloadQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }
    const entityType = parsed.data.entityType ?? "all";
    const includeClosed = parsed.data.includeClosed ?? false;
    const workspaceId = getActiveWorkspaceId();

    const [allItems, members] = await Promise.all([
      loadVisibleWorkItems({ workspaceId, entityType }),
      listAssignableMembers(workspaceId),
    ]);

    const filteredByPriority = parsed.data.priority
      ? allItems.filter((item) => item.priority === parsed.data.priority)
      : allItems;

    const summary = {
      totalOpen: 0,
      unassigned: 0,
      overdue: 0,
      dueSoon: 0,
      closed: 0,
    };

    type StatusBucket = { statusKey: string; statusLabel: string; count: number; overdue: number };
    type AssigneeBucket = {
      assigneeId: string | null;
      assigneeName: string;
      assigneeEmail: string | null;
      active: boolean;
      totalOpen: number;
      overdue: number;
      dueSoon: number;
      upcoming: number;
      noDueDate: number;
      closed: number;
      byStatusMap: Map<string, StatusBucket>;
      byPriority: { urgent: number; high: number; normal: number; low: number; none: number };
    };

    const assigneeBuckets = new Map<string, AssigneeBucket>();
    const globalStatusMap = new Map<string, StatusBucket>();

    const getOrCreateAssignee = (
      assigneeId: string | null,
      assigneeName: string,
      assigneeEmail: string | null,
      active: boolean,
    ): AssigneeBucket => {
      const key = assigneeId ?? "__unassigned__";
      let bucket = assigneeBuckets.get(key);
      if (!bucket) {
        bucket = {
          assigneeId,
          assigneeName,
          assigneeEmail,
          active,
          totalOpen: 0,
          overdue: 0,
          dueSoon: 0,
          upcoming: 0,
          noDueDate: 0,
          closed: 0,
          byStatusMap: new Map(),
          byPriority: { urgent: 0, high: 0, normal: 0, low: 0, none: 0 },
        };
        assigneeBuckets.set(key, bucket);
      }
      return bucket;
    };

    // Pre-seed active assignable members so coordinators see idle team members too.
    for (const member of members) {
      getOrCreateAssignee(member.userId, member.displayName, member.email, true);
    }

    for (const item of filteredByPriority) {
      if (item.closed) {
        summary.closed += 1;
      } else {
        summary.totalOpen += 1;
        if (!item.assigneeId) summary.unassigned += 1;
        if (item.deadlineStatus === "overdue") summary.overdue += 1;
        else if (item.deadlineStatus === "due_soon") summary.dueSoon += 1;
      }

      if (!includeClosed && item.closed) continue;

      const bucket = getOrCreateAssignee(
        item.assigneeId,
        item.assigneeId ? (item.assigneeName ?? item.assigneeId) : "Nieprzypisane",
        item.assigneeEmail,
        item.assigneeId ? item.assigneeActive : true,
      );

      if (item.closed) {
        bucket.closed += 1;
      } else {
        bucket.totalOpen += 1;
        if (item.deadlineStatus === "overdue") bucket.overdue += 1;
        else if (item.deadlineStatus === "due_soon") bucket.dueSoon += 1;
        else if (item.deadlineStatus === "upcoming") bucket.upcoming += 1;
        else bucket.noDueDate += 1;

        const prioKey = item.priority ?? "none";
        bucket.byPriority[prioKey] += 1;
      }

      const statusKey = item.archived
        ? "__archived__"
        : (item.workflowStatusKey ?? "__no_workflow__");
      const statusLabel = item.archived
        ? "Zarchiwizowane"
        : (item.workflowStatusLabel ?? "Bez obiegu");

      const incStatus = (map: Map<string, StatusBucket>) => {
        let entry = map.get(statusKey);
        if (!entry) {
          entry = { statusKey, statusLabel, count: 0, overdue: 0 };
          map.set(statusKey, entry);
        }
        entry.count += 1;
        if (item.deadlineStatus === "overdue") entry.overdue += 1;
      };
      incStatus(bucket.byStatusMap);
      incStatus(globalStatusMap);
    }

    const byAssignee = [...assigneeBuckets.values()]
      .map(({ byStatusMap, ...rest }) => ({
        ...rest,
        byStatus: [...byStatusMap.values()].sort((a, b) => b.count - a.count),
      }))
      .sort((a, b) => {
        if (a.assigneeId === null && b.assigneeId !== null) return 1;
        if (a.assigneeId !== null && b.assigneeId === null) return -1;
        if (b.overdue !== a.overdue) return b.overdue - a.overdue;
        if (b.totalOpen !== a.totalOpen) return b.totalOpen - a.totalOpen;
        return a.assigneeName.localeCompare(b.assigneeName, "pl");
      });

    const byStatus = [...globalStatusMap.values()].sort((a, b) => b.count - a.count);

    res.json({ summary, byAssignee, byStatus });
  },
);

export default router;
