import { and, eq, sql } from "drizzle-orm";
import { db, workspaceContext, foldersTable, casesTable, caseLinksTable, recordsTable, organizationHistoryTable } from "@workspace/db";
import { validateTypedObject } from "./object-forms";
import { initializeWorkflowForNewEntity } from "./workflows";
import {
  computeDeadlineStatus,
  getActiveWorkspaceId,
  isWorkItemClosed,
  normalizeWorkFields,
  recordAssignmentReminder,
  resolveAssigneeLookup,
  validateAssigneeEligibility,
  WorkValidationError,
} from "./work-management";
import { dispatchWorkReminderPush } from "./work-reminders";
import type { z } from "zod";
import type { CreateCaseBody, UpdateCaseBody, CreateFolderBody, UpdateFolderBody } from "@workspace/api-zod";
type CaseInput = z.infer<typeof CreateCaseBody>;
type CaseUpdate = z.infer<typeof UpdateCaseBody>;
type FolderInput = z.infer<typeof CreateFolderBody>;
type FolderUpdate = z.infer<typeof UpdateFolderBody>;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export class OrganizationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const fail = (status: number, message: string): never => { throw new OrganizationError(status, message); };
export const organizationTransaction = <T>(fn: (tx: Tx) => Promise<T>) => db.transaction(async (tx) => {
  const scope = workspaceContext.getStore();
  if (!scope) throw new Error("Workspace context required");
  // All hierarchy mutations share a workspace lock, including simultaneous moves.
  await tx.execute(sql`select pg_advisory_xact_lock(122003, ${scope.workspaceId})`);
  return fn(tx);
});
export async function folder(tx: Tx, id: number) {
  const [row] = await tx.select().from(foldersTable).where(eq(foldersTable.id, id));
  return row ?? fail(404, "Folder jest niedostępny.");
}
export async function caseRow(tx: Tx, id: number) {
  const [row] = await tx.select().from(casesTable).where(eq(casesTable.id, id));
  return row ?? fail(404, "Sprawa jest niedostępna.");
}
async function destination(tx: Tx, id: number | null, self?: number) {
  const visited = new Set<number>(self === undefined ? [] : [self]);
  let next = id;
  while (next !== null) {
    if (visited.has(next)) fail(400, "Przeniesienie utworzyłoby cykl folderów.");
    visited.add(next);
    const parent = await folder(tx, next);
    if (parent.archived) fail(400, "Folder docelowy lub jego przodek jest zarchiwizowany.");
    next = parent.parentId;
  }
}
export async function audit(tx: Tx, entityType: string, entityId: number, action: string, changes: { [key: string]: unknown }) {
  await tx.insert(organizationHistoryTable).values({
    entityType, entityId, action, changes, userId: workspaceContext.getStore()!.userId,
  });
}
function version(actual: number, expected: number) {
  if (actual !== expected) fail(409, "Dane zmieniły się. Odśwież widok przed ponownym zapisem.");
}
export async function saveFolder(tx: Tx, input: FolderInput | FolderUpdate, id?: number) {
  const old = id === undefined ? undefined : await folder(tx, id);
  if (old) version(old.version, (input as FolderUpdate).expectedVersion);
  if (!input.name.trim()) fail(400, "Podaj nazwę folderu.");
  // An unchanged destination is allowed for metadata edits and archiving.
  if (!old || old.parentId !== input.parentId || (old.archived && !(input as FolderUpdate).archived))
    await destination(tx, input.parentId, id);
  const values = { name: input.name.trim(), parentId: input.parentId,
    ...(old ? { archived: (input as FolderUpdate).archived, version: old.version + 1 } : {}) };
  const [row] = old
    ? await tx.update(foldersTable).set(values).where(eq(foldersTable.id, id!)).returning()
    : await tx.insert(foldersTable).values(values).returning();
  await audit(tx, "folder", row.id, old ? "updated" : "created", { before: old ?? null, after: row });
  return row;
}
export async function enrichCases<T extends typeof casesTable.$inferSelect>(
  executor: Pick<typeof db, "select">,
  rows: T[],
) {
  const workspaceId = getActiveWorkspaceId();
  const lookup = await resolveAssigneeLookup(
    executor,
    workspaceId,
    rows.map((r) => r.assigneeId),
  );
  const now = new Date();
  return rows.map((row) => {
    const meta = row.assigneeId ? lookup.get(row.assigneeId) : undefined;
    const closed = isWorkItemClosed(row);
    return {
      ...row,
      assigneeName: meta?.displayName ?? null,
      assigneeEmail: meta?.email ?? null,
      assigneeActive: row.assigneeId ? (meta?.active ?? false) : true,
      dueAt: row.dueAt ? row.dueAt.toISOString() : null,
      dueTimezone: row.dueTimezone ?? null,
      priority: row.priority ?? null,
      deadlineStatus: computeDeadlineStatus(row.dueAt, closed, now),
    };
  });
}

export async function saveCase(tx: Tx, input: CaseInput | CaseUpdate, id?: number) {
  const old = id === undefined ? undefined : await caseRow(tx, id);
  if (old) version(old.version, (input as CaseUpdate).expectedVersion);
  if (!input.subject.trim()) fail(400, "Podaj temat sprawy.");
  if (!old || old.folderId !== input.folderId || (old.archived && !(input as CaseUpdate).archived))
    await destination(tx, input.folderId);
  if (input.typedObject) await validateTypedObject(tx, input.typedObject, old?.typedObject);

  let normalizedWork;
  try {
    normalizedWork = normalizeWorkFields({
      assigneeId: input.assigneeId,
      dueAt: input.dueAt,
      dueTimezone: input.dueTimezone,
      priority: input.priority,
    });
  } catch (err) {
    if (err instanceof WorkValidationError) fail(err.status, err.message);
    throw err;
  }

  const workspaceId = getActiveWorkspaceId();
  const nextAssigneeId =
    normalizedWork.assigneeId !== undefined
      ? normalizedWork.assigneeId
      : (old?.assigneeId ?? null);
  try {
    await validateAssigneeEligibility(tx, workspaceId, nextAssigneeId, {
      previousAssigneeId: old?.assigneeId ?? null,
    });
  } catch (err) {
    if (err instanceof WorkValidationError) fail(err.status, err.message);
    throw err;
  }

  const nextDueAt =
    normalizedWork.dueAt !== undefined ? normalizedWork.dueAt : (old?.dueAt ?? null);
  const nextDueTimezone =
    nextDueAt === null
      ? null
      : normalizedWork.dueTimezone !== undefined
        ? normalizedWork.dueTimezone
        : (old?.dueTimezone ?? "UTC");
  const nextPriority =
    normalizedWork.priority !== undefined ? normalizedWork.priority : (old?.priority ?? null);

  const values = {
    subject: input.subject.trim(),
    description: input.description,
    notes: input.notes,
    folderId: input.folderId,
    typedObject: input.typedObject ?? old?.typedObject ?? null,
    assigneeId: nextAssigneeId,
    dueAt: nextDueAt,
    dueTimezone: nextDueTimezone,
    priority: nextPriority,
    ...(old ? { archived: (input as CaseUpdate).archived, version: old.version + 1 } : {}),
  };
  const [insertedOrUpdated] = old
    ? await tx.update(casesTable).set(values).where(eq(casesTable.id, id!)).returning()
    : await tx.insert(casesTable).values(values).returning();
  let row = insertedOrUpdated;
  if (!old) {
    const initialWorkflow = await initializeWorkflowForNewEntity(
      tx,
      "case",
      row.id,
      row.typedObject?.typeId ?? null,
      workspaceContext.getStore()?.userId,
      row.version,
    );
    if (initialWorkflow) {
      const [withWorkflow] = await tx
        .update(casesTable)
        .set({ workflowState: initialWorkflow })
        .where(eq(casesTable.id, row.id))
        .returning();
      row = withWorkflow;
    }
  }
  await audit(tx, "case", row.id, old ? "updated" : "created", { before: old ?? null, after: row });

  if (row.assigneeId && row.assigneeId !== old?.assigneeId && !isWorkItemClosed(row)) {
    const reminder = await recordAssignmentReminder(tx, {
      workspaceId,
      entityType: "case",
      entityId: row.id,
      entityTitle: row.subject,
      entityVersion: row.version,
      recipientUserId: row.assigneeId,
      actorUserId: workspaceContext.getStore()?.userId,
      dueAt: row.dueAt,
      dueTimezone: row.dueTimezone,
      priority: row.priority,
      workflowStatusLabel: row.workflowState?.statusLabel ?? null,
    });
    if (reminder) {
      dispatchWorkReminderPush({
        ...reminder,
        entityType: "case",
        entityId: row.id,
        entityTitle: row.subject,
        ruleKey: "assigned",
      });
    }
  }

  const [enriched] = await enrichCases(tx, [row]);
  return enriched;
}
export async function visibleLinks(tx: Tx, id: number) {
  const rows = await tx.select({ recordId: recordsTable.id, title: recordsTable.title,
    kind: caseLinksTable.kind, typedObject: recordsTable.typedObject })
    .from(caseLinksTable).innerJoin(recordsTable, eq(recordsTable.id, caseLinksTable.recordId))
    .where(eq(caseLinksTable.caseId, id));
  return rows.map(({ typedObject, ...row }) => ({ ...row, typeId: typedObject?.typeId ?? null }));
}
export async function impact(tx: Tx, kind: "folder" | "case", id: number) {
  if (kind === "folder") {
    const row = await folder(tx, id);
    const children = await tx.select({ id: foldersTable.id }).from(foldersTable).where(eq(foldersTable.parentId, id));
    const cases = await tx.select({ id: casesTable.id }).from(casesTable).where(eq(casesTable.folderId, id));
    return { version: row.version, childFolders: children.length, cases: cases.length, visibleLinks: 0,
      message: "Archiwizacja dotyczy tylko tego folderu, nie jego zawartości. Dokumenty i pliki pozostają bez zmian. Usunięcie jest możliwe dopiero po przeniesieniu wszystkich podfolderów i spraw." };
  }
  const row = await caseRow(tx, id);
  return { version: row.version, childFolders: 0, cases: 0, visibleLinks: (await visibleLinks(tx, id)).length,
    message: "Archiwizacja zachowuje wszystkie powiązania. Usunięcie usuwa wyłącznie sprawę i jej powiązania, także te niewidoczne dla Ciebie. Żaden dokument, obiekt ani plik nie zostanie usunięty." };
}
export async function deleteOrganization(tx: Tx, kind: "folder" | "case", id: number, expected: number) {
  const result = await impact(tx, kind, id);
  version(result.version, expected);
  if (result.childFolders || result.cases) fail(409, "Najpierw przenieś podfoldery i sprawy.");
  const table = kind === "folder" ? foldersTable : casesTable;
  const [row] = await tx.delete(table).where(eq(table.id, id)).returning();
  await audit(tx, kind, id, "deleted", { before: row });
  return { success: true };
}
export async function changeLink(tx: Tx, id: number, input: { recordId: number; kind: "document" | "object" }, remove: boolean) {
  const c = await caseRow(tx, id);
  if (c.archived) fail(409, "Przywróć sprawę przed zmianą powiązań.");
  const [r] = await tx.select().from(recordsTable).where(eq(recordsTable.id, input.recordId));
  if (!r) fail(404, "Dokument jest niedostępny.");
  if (!remove && input.kind === "object" && !r.typedObject) fail(400, "Relacja z obiektem wymaga dokumentu typowanego.");
  const changed = remove
    ? await tx.delete(caseLinksTable).where(and(eq(caseLinksTable.caseId, id),
      eq(caseLinksTable.recordId, input.recordId), eq(caseLinksTable.kind, input.kind))).returning()
    : await tx.insert(caseLinksTable).values({ caseId: id, ...input }).onConflictDoNothing().returning();
  if (changed.length) {
    await tx.update(casesTable).set({ version: c.version + 1 }).where(eq(casesTable.id, id));
    await audit(tx, "case", id, remove ? "unlinked" : "linked", { recordId: input.recordId, kind: input.kind });
  }
  return { success: true };
}
