import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  approvalWorkflowsTable,
  approvalWorkflowVersionsTable,
  workflowTransitionsHistoryTable,
  casesTable,
  caseLinksTable,
  recordsTable,
  recordHistoryTable,
  recordTagsTable,
  recordSourceAttachmentsTable,
  documentVersionsTable,
  organizationHistoryTable,
  objectTypesTable,
  objectTypeVersionsTable,
  usersTable,
  workspaceContext,
  recordPermissionSql,
  type db,
  type WorkflowDefinition,
  type WorkflowRole,
  type WorkflowState,
  type WorkflowTransitionDef,
  type WorkflowStatusDef,
} from "@workspace/db";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type UnmetCondition = {
  code: "reason_required" | "attachment_required" | "field_required";
  field?: string;
  message: string;
};

export class WorkflowError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra?: {
      code?: string;
      unmetConditions?: UnmetCondition[];
      currentVersion?: number;
    },
  ) {
    super(message);
  }
}

const SLUG_RE = /^[a-z][a-z0-9_]{0,63}$/;
const VALID_ROLES = new Set<WorkflowRole>(["administrator", "operator"]);
const VALID_KINDS = new Set(["standard", "approve", "reject"]);

const BUILTIN_RECORD_FIELD_LABELS: Record<string, string> = {
  title: "Tytuł",
  content: "Treść",
  location: "Lokalizacja dokumentu",
};

const BUILTIN_CASE_FIELD_LABELS: Record<string, string> = {
  subject: "Temat sprawy",
  description: "Opis sprawy",
  notes: "Notatki sprawy",
};

export function validateWorkflowDefinition(def: WorkflowDefinition): WorkflowDefinition {
  if (!def || !Array.isArray(def.statuses) || def.statuses.length === 0) {
    throw new WorkflowError(400, "Proces musi zawierać co najmniej jeden status.");
  }
  if (def.statuses.length > 50) {
    throw new WorkflowError(400, "Proces może zawierać maksymalnie 50 statusów.");
  }
  const statusKeys = new Set<string>();
  let initialCount = 0;
  const cleanedStatuses: WorkflowStatusDef[] = def.statuses.map((s) => {
    const key = (s.key ?? "").trim();
    const label = (s.label ?? "").trim();
    if (!SLUG_RE.test(key)) {
      throw new WorkflowError(400, `Nieprawidłowy identyfikator statusu: „${key}”.`);
    }
    if (!label || label.length > 120) {
      throw new WorkflowError(400, `Podaj nazwę statusu „${key}”.`);
    }
    if (statusKeys.has(key)) {
      throw new WorkflowError(400, `Zduplikowany identyfikator statusu: „${key}”.`);
    }
    statusKeys.add(key);
    if (s.isInitial) initialCount++;
    return {
      key,
      label,
      ...(s.color?.trim() ? { color: s.color.trim().slice(0, 32) } : {}),
      ...(s.isInitial ? { isInitial: true } : {}),
      ...(s.isFinal ? { isFinal: true } : {}),
    };
  });
  if (initialCount !== 1) {
    throw new WorkflowError(400, "Proces musi mieć dokładnie jeden status startowy.");
  }

  if (!Array.isArray(def.transitions)) {
    throw new WorkflowError(400, "Lista przejść jest nieprawidłowa.");
  }
  if (def.transitions.length > 200) {
    throw new WorkflowError(400, "Proces może zawierać maksymalnie 200 przejść.");
  }
  const transitionKeys = new Set<string>();
  const cleanedTransitions: WorkflowTransitionDef[] = def.transitions.map((t) => {
    const key = (t.key ?? "").trim();
    const label = (t.label ?? "").trim();
    if (!SLUG_RE.test(key)) {
      throw new WorkflowError(400, `Nieprawidłowy identyfikator przejścia: „${key}”.`);
    }
    if (!label || label.length > 120) {
      throw new WorkflowError(400, `Podaj nazwę przejścia „${key}”.`);
    }
    if (transitionKeys.has(key)) {
      throw new WorkflowError(400, `Zduplikowany identyfikator przejścia: „${key}”.`);
    }
    transitionKeys.add(key);
    if (!statusKeys.has(t.fromStatus) || !statusKeys.has(t.toStatus)) {
      throw new WorkflowError(400, `Przejście „${label}” wskazuje nieistniejący status.`);
    }
    if (t.fromStatus === t.toStatus) {
      throw new WorkflowError(400, `Przejście „${label}” nie może prowadzić do tego samego statusu.`);
    }
    const roles = [...new Set(t.allowedRoles ?? [])].filter((r): r is WorkflowRole =>
      VALID_ROLES.has(r as WorkflowRole),
    );
    if (roles.length === 0) {
      throw new WorkflowError(400, `Przejście „${label}” musi wskazywać co najmniej jedną rolę.`);
    }
    if (!VALID_KINDS.has(t.kind)) {
      throw new WorkflowError(400, `Nieprawidłowy rodzaj przejścia „${label}”.`);
    }
    const requiredFields = [...new Set((t.requiredFields ?? []).map((f) => f.trim()).filter(Boolean))];
    return {
      key,
      label,
      fromStatus: t.fromStatus,
      toStatus: t.toStatus,
      allowedRoles: roles,
      kind: t.kind,
      ...(t.requireReason ? { requireReason: true } : {}),
      ...(t.requireAttachment ? { requireAttachment: true } : {}),
      ...(requiredFields.length > 0 ? { requiredFields } : {}),
    };
  });

  return { statuses: cleanedStatuses, transitions: cleanedTransitions };
}

async function resolveActorName(tx: Tx, userId: string | undefined): Promise<string> {
  if (!userId) return "Użytkownik";
  const [user] = await tx
    .select({
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
      email: usersTable.email,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  return (
    [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() ||
    user?.email ||
    "Użytkownik"
  );
}

/**
 * Find the active workflow with a published version matching the target.
 * Plain SELECT only (never FOR SHARE) so operators can read admin-managed definitions under RLS.
 */
export async function findActivePublishedWorkflow(
  tx: Tx,
  entityType: "case" | "record",
  objectTypeId: number | null,
): Promise<{
  workflow: typeof approvalWorkflowsTable.$inferSelect;
  version: typeof approvalWorkflowVersionsTable.$inferSelect;
  initialStatus: WorkflowStatusDef;
} | null> {
  const candidates =
    entityType === "record"
      ? objectTypeId == null
        ? []
        : await tx
            .select()
            .from(approvalWorkflowsTable)
            .where(
              and(
                eq(approvalWorkflowsTable.active, true),
                eq(approvalWorkflowsTable.targetKind, "object_type"),
                eq(approvalWorkflowsTable.objectTypeId, objectTypeId),
              ),
            )
            .orderBy(desc(approvalWorkflowsTable.id))
      : await tx
          .select()
          .from(approvalWorkflowsTable)
          .where(
            and(
              eq(approvalWorkflowsTable.active, true),
              eq(approvalWorkflowsTable.targetKind, "case"),
            ),
          )
          .orderBy(desc(approvalWorkflowsTable.id));

  // For cases, prefer a workflow matching the case's objectTypeId if present, else fallback to default (objectTypeId IS NULL).
  const ordered =
    entityType === "case"
      ? [
          ...(objectTypeId != null
            ? candidates.filter((w) => w.objectTypeId === objectTypeId)
            : []),
          ...candidates.filter((w) => w.objectTypeId === null),
        ]
      : candidates;

  for (const wf of ordered) {
    const [latestPublished] = await tx
      .select()
      .from(approvalWorkflowVersionsTable)
      .where(
        and(
          eq(approvalWorkflowVersionsTable.workflowId, wf.id),
          eq(approvalWorkflowVersionsTable.status, "published"),
        ),
      )
      .orderBy(desc(approvalWorkflowVersionsTable.version))
      .limit(1);
    if (!latestPublished) continue;
    const initialStatus = latestPublished.definition.statuses.find((s) => s.isInitial);
    if (!initialStatus) continue;
    return { workflow: wf, version: latestPublished, initialStatus };
  }
  return null;
}

export async function initializeWorkflowForNewEntity(
  tx: Tx,
  entityType: "case" | "record",
  entityId: number,
  objectTypeId: number | null,
  actorId: string | undefined,
  contentVersion: number,
): Promise<WorkflowState | null> {
  const match = await findActivePublishedWorkflow(tx, entityType, objectTypeId);
  if (!match) return null;
  const actorName = await resolveActorName(tx, actorId);
  const nowIso = new Date().toISOString();
  const state: WorkflowState = {
    workflowId: match.workflow.id,
    workflowVersion: match.version.version,
    statusKey: match.initialStatus.key,
    statusLabel: match.initialStatus.label,
    statusColor: match.initialStatus.color ?? null,
    isFinal: !!match.initialStatus.isFinal,
    updatedAt: nowIso,
    updatedBy: actorId ?? null,
    updatedByName: actorName,
    lastReason: null,
    lastTransitionKind: "assigned",
    approval: null,
  };
  await tx.insert(workflowTransitionsHistoryTable).values({
    entityType,
    entityId,
    workflowId: match.workflow.id,
    workflowVersion: match.version.version,
    transitionKey: "assign",
    transitionLabel: "Rozpoczęto proces",
    transitionKind: "assigned",
    fromStatus: null,
    fromStatusLabel: null,
    toStatus: match.initialStatus.key,
    toStatusLabel: match.initialStatus.label,
    reason: null,
    actorId: actorId ?? null,
    actorName,
    contentVersion,
  });
  return state;
}

async function loadTypedFieldLabels(
  tx: Tx,
  typedObject: { typeId: number; schemaVersion: number } | null | undefined,
): Promise<Record<string, string>> {
  if (!typedObject) return {};
  const [ver] = await tx
    .select({ definition: objectTypeVersionsTable.definition })
    .from(objectTypeVersionsTable)
    .where(
      and(
        eq(objectTypeVersionsTable.typeId, typedObject.typeId),
        eq(objectTypeVersionsTable.version, typedObject.schemaVersion),
      ),
    )
    .limit(1);
  if (!ver || !Array.isArray(ver.definition?.fields)) return {};
  const map: Record<string, string> = {};
  for (const field of ver.definition.fields as Array<{ key?: string; label?: string }>) {
    if (field.key && field.label) map[field.key] = field.label;
  }
  return map;
}

function isFieldFilled(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "number") return Number.isFinite(value);
  return true;
}

async function entityHasAttachment(
  tx: Tx,
  entityType: "case" | "record",
  entityId: number,
): Promise<boolean> {
  if (entityType === "record") {
    const [doc] = await tx
      .select({ id: documentVersionsTable.id })
      .from(documentVersionsTable)
      .where(
        and(
          eq(documentVersionsTable.recordId, entityId),
          eq(documentVersionsTable.status, "ready"),
        ),
      )
      .limit(1);
    if (doc) return true;
    const [src] = await tx
      .select({ id: recordSourceAttachmentsTable.id })
      .from(recordSourceAttachmentsTable)
      .where(eq(recordSourceAttachmentsTable.recordId, entityId))
      .limit(1);
    return !!src;
  }
  // For a case: check whether any linked accessible record has a committed attachment or source document.
  const links = await tx
    .select({ recordId: caseLinksTable.recordId })
    .from(caseLinksTable)
    .innerJoin(recordsTable, eq(recordsTable.id, caseLinksTable.recordId))
    .where(eq(caseLinksTable.caseId, entityId));
  const recordIds = [...new Set(links.map((l) => l.recordId))];
  if (recordIds.length === 0) return false;
  const [doc] = await tx
    .select({ id: documentVersionsTable.id })
    .from(documentVersionsTable)
    .where(
      and(
        inArray(documentVersionsTable.recordId, recordIds),
        eq(documentVersionsTable.status, "ready"),
      ),
    )
    .limit(1);
  if (doc) return true;
  const [src] = await tx
    .select({ id: recordSourceAttachmentsTable.id })
    .from(recordSourceAttachmentsTable)
    .where(inArray(recordSourceAttachmentsTable.recordId, recordIds))
    .limit(1);
  return !!src;
}

function evaluateTransitionConditions(
  entityType: "case" | "record",
  entity: {
    title?: string;
    content?: string;
    location?: string | null;
    subject?: string;
    description?: string;
    notes?: string;
    typedObject?: { typeId: number; schemaVersion: number; values: Record<string, unknown> } | null;
  },
  transition: WorkflowTransitionDef,
  hasAttachment: boolean,
  typedFieldLabels: Record<string, string>,
  options: { checkReason: boolean; reason?: string },
): UnmetCondition[] {
  const unmet: UnmetCondition[] = [];

  if (options.checkReason && transition.requireReason && !(options.reason ?? "").trim()) {
    unmet.push({
      code: "reason_required",
      message: "To przejście wymaga podania uzasadnienia.",
    });
  }

  if (transition.requireAttachment && !hasAttachment) {
    unmet.push({
      code: "attachment_required",
      message:
        entityType === "case"
          ? "To przejście wymaga powiązanego dokumentu z załącznikiem."
          : "To przejście wymaga co najmniej jednego załącznika w rekordzie.",
    });
  }

  const builtinLabels =
    entityType === "record" ? BUILTIN_RECORD_FIELD_LABELS : BUILTIN_CASE_FIELD_LABELS;

  for (const fieldKey of transition.requiredFields ?? []) {
    let value: unknown;
    if (entityType === "record" && fieldKey in BUILTIN_RECORD_FIELD_LABELS) {
      value = entity[fieldKey as "title" | "content" | "location"];
    } else if (entityType === "case" && fieldKey in BUILTIN_CASE_FIELD_LABELS) {
      value = entity[fieldKey as "subject" | "description" | "notes"];
    } else {
      value = entity.typedObject?.values?.[fieldKey];
    }
    if (!isFieldFilled(value)) {
      const label = builtinLabels[fieldKey] ?? typedFieldLabels[fieldKey] ?? fieldKey;
      unmet.push({
        code: "field_required",
        field: fieldKey,
        message: `Wymagane pole jest puste: ${label}.`,
      });
    }
  }

  return unmet;
}

async function loadEntity(
  tx: Tx,
  entityType: "case" | "record",
  entityId: number,
  forWrite: boolean,
) {
  if (entityType === "case") {
    const query = tx.select().from(casesTable).where(eq(casesTable.id, entityId));
    const [row] = forWrite ? await query.for("update").limit(1) : await query.limit(1);
    if (!row) throw new WorkflowError(404, "Sprawa jest niedostępna.");
    return { entityType: "case" as const, row };
  }
  const where = and(
    eq(recordsTable.id, entityId),
    workspaceContext.getStore()
      ? sql.raw(recordPermissionSql('"records".id', forWrite))
      : undefined,
  );
  const query = tx.select().from(recordsTable).where(where);
  const [row] = forWrite ? await query.for("update").limit(1) : await query.limit(1);
  if (!row) throw new WorkflowError(404, "Rekord jest niedostępny.");
  return { entityType: "record" as const, row };
}

export async function getEntityWorkflowDetail(
  tx: Tx,
  entityType: "case" | "record",
  entityId: number,
  userRole: string | undefined,
) {
  const loaded = await loadEntity(tx, entityType, entityId, false);
  const entity = loaded.row;
  const state = entity.workflowState ?? null;

  let workflowName: string | null = null;
  let availableTransitions: Array<{
    key: string;
    label: string;
    fromStatus: string;
    toStatus: string;
    toStatusLabel: string;
    kind: "standard" | "approve" | "reject";
    requireReason: boolean;
    requireAttachment: boolean;
    requiredFields: string[];
    unmetConditions: UnmetCondition[];
  }> = [];
  let availableWorkflowToAssign: {
    workflowId: number;
    workflowName: string;
    version: number;
    initialStatusLabel: string;
  } | null = null;
  let newerPublishedVersion: {
    version: number;
    statuses: WorkflowStatusDef[];
  } | null = null;

  if (state) {
    const [wf] = await tx
      .select()
      .from(approvalWorkflowsTable)
      .where(eq(approvalWorkflowsTable.id, state.workflowId))
      .limit(1);
    workflowName = wf?.name ?? null;

    const [pinnedVersion] = await tx
      .select()
      .from(approvalWorkflowVersionsTable)
      .where(
        and(
          eq(approvalWorkflowVersionsTable.workflowId, state.workflowId),
          eq(approvalWorkflowVersionsTable.version, state.workflowVersion),
        ),
      )
      .limit(1);

    const isArchivedCase = loaded.entityType === "case" && loaded.row.archived;

    if (pinnedVersion && !isArchivedCase && (userRole === "administrator" || userRole === "operator")) {
      const def = pinnedVersion.definition;
      const statusMap = new Map(def.statuses.map((s) => [s.key, s]));
      const matchingTransitions = def.transitions.filter(
        (t) =>
          t.fromStatus === state.statusKey &&
          t.allowedRoles.includes(userRole as WorkflowRole),
      );
      if (matchingTransitions.length > 0) {
        const needsAttachmentCheck = matchingTransitions.some((t) => t.requireAttachment);
        const hasAttachment = needsAttachmentCheck
          ? await entityHasAttachment(tx, entityType, entityId)
          : false;
        const typedFieldLabels = await loadTypedFieldLabels(tx, entity.typedObject);
        availableTransitions = matchingTransitions.map((t) => ({
          key: t.key,
          label: t.label,
          fromStatus: t.fromStatus,
          toStatus: t.toStatus,
          toStatusLabel: statusMap.get(t.toStatus)?.label ?? t.toStatus,
          kind: t.kind,
          requireReason: !!t.requireReason,
          requireAttachment: !!t.requireAttachment,
          requiredFields: t.requiredFields ?? [],
          unmetConditions: evaluateTransitionConditions(
            entityType,
            entity,
            t,
            hasAttachment,
            typedFieldLabels,
            { checkReason: false },
          ),
        }));
      }
    }

    if (userRole === "administrator") {
      const [latestPub] = await tx
        .select()
        .from(approvalWorkflowVersionsTable)
        .where(
          and(
            eq(approvalWorkflowVersionsTable.workflowId, state.workflowId),
            eq(approvalWorkflowVersionsTable.status, "published"),
          ),
        )
        .orderBy(desc(approvalWorkflowVersionsTable.version))
        .limit(1);
      if (latestPub && latestPub.version !== state.workflowVersion) {
        newerPublishedVersion = {
          version: latestPub.version,
          statuses: latestPub.definition.statuses,
        };
      }
    }
  } else if (userRole === "administrator" || userRole === "operator") {
    const isArchivedCase = loaded.entityType === "case" && loaded.row.archived;
    if (!isArchivedCase) {
      const match = await findActivePublishedWorkflow(
        tx,
        entityType,
        entity.typedObject?.typeId ?? null,
      );
      if (match) {
        availableWorkflowToAssign = {
          workflowId: match.workflow.id,
          workflowName: match.workflow.name,
          version: match.version.version,
          initialStatusLabel: match.initialStatus.label,
        };
      }
    }
  }

  const history = await tx
    .select()
    .from(workflowTransitionsHistoryTable)
    .where(
      and(
        eq(workflowTransitionsHistoryTable.entityType, entityType),
        eq(workflowTransitionsHistoryTable.entityId, entityId),
      ),
    )
    .orderBy(
      desc(workflowTransitionsHistoryTable.createdAt),
      desc(workflowTransitionsHistoryTable.id),
    );

  return {
    entityType,
    entityId,
    entityVersion: entity.version,
    state,
    workflowName,
    availableTransitions,
    availableWorkflowToAssign,
    newerPublishedVersion,
    history: history.map((h) => ({
      id: h.id,
      entityType: h.entityType,
      entityId: h.entityId,
      workflowId: h.workflowId,
      workflowVersion: h.workflowVersion,
      transitionKey: h.transitionKey,
      transitionLabel: h.transitionLabel,
      transitionKind: h.transitionKind,
      fromStatus: h.fromStatus,
      fromStatusLabel: h.fromStatusLabel,
      toStatus: h.toStatus,
      toStatusLabel: h.toStatusLabel,
      reason: h.reason,
      actorId: h.actorId,
      actorName: h.actorName,
      contentVersion: h.contentVersion,
      createdAt: h.createdAt.toISOString(),
    })),
  };
}

export async function assignWorkflowToEntity(
  tx: Tx,
  entityType: "case" | "record",
  entityId: number,
  expectedVersion: number,
  actorId: string | undefined,
  userRole: string | undefined,
) {
  if (userRole !== "administrator" && userRole !== "operator") {
    throw new WorkflowError(403, "Brak uprawnień do uruchomienia procesu.");
  }
  const loaded = await loadEntity(tx, entityType, entityId, true);
  const entity = loaded.row;
  if (loaded.entityType === "case" && loaded.row.archived) {
    throw new WorkflowError(409, "Przywróć sprawę przed uruchomieniem procesu.");
  }
  if (entity.version !== expectedVersion) {
    throw new WorkflowError(409, "Dane zmieniły się w międzyczasie. Odśwież widok.", {
      code: "version_conflict",
      currentVersion: entity.version,
    });
  }
  if (entity.workflowState) {
    throw new WorkflowError(409, "Proces zatwierdzania jest już przypisany.");
  }

  const nextVersion = entity.version + 1;
  const state = await initializeWorkflowForNewEntity(
    tx,
    entityType,
    entityId,
    entity.typedObject?.typeId ?? null,
    actorId,
    nextVersion,
  );
  if (!state) {
    throw new WorkflowError(400, "Brak opublikowanego procesu zatwierdzania dla tego obiektu.");
  }

  if (loaded.entityType === "case") {
    await tx
      .update(casesTable)
      .set({ workflowState: state, version: nextVersion })
      .where(eq(casesTable.id, entityId));
    await tx.insert(organizationHistoryTable).values({
      entityType: "case",
      entityId,
      action: "workflow_assigned",
      userId: actorId ?? "",
      changes: { workflowId: state.workflowId, workflowVersion: state.workflowVersion, status: state.statusLabel },
    });
  } else {
    await tx
      .update(recordsTable)
      .set({ workflowState: state, version: nextVersion, updatedAt: new Date() })
      .where(eq(recordsTable.id, entityId));
    const tags = await tx
      .select({ tagId: recordTagsTable.tagId })
      .from(recordTagsTable)
      .where(eq(recordTagsTable.recordId, entityId));
    await tx.insert(recordHistoryTable).values({
      recordId: entityId,
      recordTitle: loaded.row.title,
      action: "updated",
      changes: {
        workflowTransition: {
          fromStatus: null,
          toStatus: state.statusLabel,
          transitionLabel: "Rozpoczęto proces",
          kind: "assigned",
          reason: null,
          contentVersion: nextVersion,
        },
      },
      tagIds: tags.map((t) => t.tagId),
      userId: actorId ?? null,
      createdAt: sql`clock_timestamp()`,
    });
  }

  return getEntityWorkflowDetail(tx, entityType, entityId, userRole);
}

export async function executeWorkflowTransition(
  tx: Tx,
  entityType: "case" | "record",
  entityId: number,
  input: { transitionKey: string; expectedVersion: number; reason?: string },
  actorId: string | undefined,
  userRole: string | undefined,
) {
  if (userRole !== "administrator" && userRole !== "operator") {
    throw new WorkflowError(403, "Twoja rola nie pozwala na wykonanie tego przejścia.");
  }
  const loaded = await loadEntity(tx, entityType, entityId, true);
  const entity = loaded.row;
  if (loaded.entityType === "case" && loaded.row.archived) {
    throw new WorkflowError(409, "Przywróć sprawę przed zmianą statusu.");
  }
  if (entity.version !== input.expectedVersion) {
    throw new WorkflowError(
      409,
      "Dane zostały zmienione przez inną osobę. Odśwież widok przed zmianą statusu.",
      { code: "version_conflict", currentVersion: entity.version },
    );
  }
  const currentState = entity.workflowState;
  if (!currentState) {
    throw new WorkflowError(400, "Ten obiekt nie ma przypisanego procesu zatwierdzania.");
  }

  const [pinnedVersion] = await tx
    .select()
    .from(approvalWorkflowVersionsTable)
    .where(
      and(
        eq(approvalWorkflowVersionsTable.workflowId, currentState.workflowId),
        eq(approvalWorkflowVersionsTable.version, currentState.workflowVersion),
      ),
    )
    .limit(1);
  if (!pinnedVersion) {
    throw new WorkflowError(400, "Nie znaleziono przypiętej wersji procesu.");
  }

  const def = pinnedVersion.definition;
  const transition = def.transitions.find((t) => t.key === input.transitionKey);
  if (!transition) {
    throw new WorkflowError(400, "Nieznane przejście w przypiętej wersji procesu.");
  }
  if (transition.fromStatus !== currentState.statusKey) {
    throw new WorkflowError(400, "To przejście nie jest dozwolone z aktualnego statusu.");
  }
  if (!transition.allowedRoles.includes(userRole as WorkflowRole)) {
    throw new WorkflowError(403, "Twoja rola nie ma uprawnień do wykonania tego przejścia.");
  }

  const toStatusDef = def.statuses.find((s) => s.key === transition.toStatus);
  if (!toStatusDef) {
    throw new WorkflowError(400, "Status docelowy nie istnieje w definicji procesu.");
  }

  const hasAttachment = transition.requireAttachment
    ? await entityHasAttachment(tx, entityType, entityId)
    : false;
  const typedFieldLabels = await loadTypedFieldLabels(tx, entity.typedObject);
  const trimmedReason = input.reason?.trim() || null;

  const unmetConditions = evaluateTransitionConditions(
    entityType,
    entity,
    transition,
    hasAttachment,
    typedFieldLabels,
    { checkReason: true, reason: trimmedReason ?? "" },
  );
  if (unmetConditions.length > 0) {
    throw new WorkflowError(422, unmetConditions.map((u) => u.message).join(" "), {
      code: "transition_conditions_unmet",
      unmetConditions,
    });
  }

  const actorName = await resolveActorName(tx, actorId);
  const nowIso = new Date().toISOString();
  const nextVersion = entity.version + 1;

  const nextState: WorkflowState = {
    workflowId: currentState.workflowId,
    workflowVersion: currentState.workflowVersion,
    statusKey: toStatusDef.key,
    statusLabel: toStatusDef.label,
    statusColor: toStatusDef.color ?? null,
    isFinal: !!toStatusDef.isFinal,
    updatedAt: nowIso,
    updatedBy: actorId ?? null,
    updatedByName: actorName,
    lastReason: trimmedReason,
    lastTransitionKind: transition.kind,
    approval:
      transition.kind === "approve"
        ? {
            approvedBy: actorId ?? "",
            approvedByName: actorName,
            approvedAt: nowIso,
            approvedVersion: nextVersion,
            transitionKey: transition.key,
            transitionLabel: transition.label,
            statusKey: toStatusDef.key,
            statusLabel: toStatusDef.label,
          }
        : currentState.approval ?? null,
  };

  if (loaded.entityType === "case") {
    await tx
      .update(casesTable)
      .set({ workflowState: nextState, version: nextVersion })
      .where(eq(casesTable.id, entityId));
    await tx.insert(organizationHistoryTable).values({
      entityType: "case",
      entityId,
      action: "workflow_transition",
      userId: actorId ?? "",
      changes: {
        fromStatus: currentState.statusLabel,
        toStatus: toStatusDef.label,
        transitionLabel: transition.label,
        kind: transition.kind,
        reason: trimmedReason,
        contentVersion: nextVersion,
      },
    });
  } else {
    await tx
      .update(recordsTable)
      .set({ workflowState: nextState, version: nextVersion, updatedAt: new Date() })
      .where(eq(recordsTable.id, entityId));
    const tags = await tx
      .select({ tagId: recordTagsTable.tagId })
      .from(recordTagsTable)
      .where(eq(recordTagsTable.recordId, entityId));
    await tx.insert(recordHistoryTable).values({
      recordId: entityId,
      recordTitle: loaded.row.title,
      action: "updated",
      changes: {
        workflowTransition: {
          fromStatus: currentState.statusLabel,
          toStatus: toStatusDef.label,
          transitionLabel: transition.label,
          kind: transition.kind,
          reason: trimmedReason,
          contentVersion: nextVersion,
        },
      },
      tagIds: tags.map((t) => t.tagId),
      userId: actorId ?? null,
      createdAt: sql`clock_timestamp()`,
    });
  }

  await tx.insert(workflowTransitionsHistoryTable).values({
    entityType,
    entityId,
    workflowId: currentState.workflowId,
    workflowVersion: currentState.workflowVersion,
    transitionKey: transition.key,
    transitionLabel: transition.label,
    transitionKind: transition.kind,
    fromStatus: currentState.statusKey,
    fromStatusLabel: currentState.statusLabel,
    toStatus: toStatusDef.key,
    toStatusLabel: toStatusDef.label,
    reason: trimmedReason,
    actorId: actorId ?? null,
    actorName,
    contentVersion: nextVersion,
  });

  return getEntityWorkflowDetail(tx, entityType, entityId, userRole);
}

export async function migrateEntityWorkflowVersion(
  tx: Tx,
  entityType: "case" | "record",
  entityId: number,
  input: { targetVersion: number; targetStatusKey: string; expectedVersion: number; reason?: string },
  actorId: string | undefined,
  userRole: string | undefined,
) {
  if (userRole !== "administrator") {
    throw new WorkflowError(403, "Tylko administrator może przenieść obiekt na inną wersję procesu.");
  }
  const loaded = await loadEntity(tx, entityType, entityId, true);
  const entity = loaded.row;
  if (loaded.entityType === "case" && loaded.row.archived) {
    throw new WorkflowError(409, "Przywróć sprawę przed zmianą wersji procesu.");
  }
  if (entity.version !== input.expectedVersion) {
    throw new WorkflowError(409, "Dane zmieniły się w międzyczasie. Odśwież widok.", {
      code: "version_conflict",
      currentVersion: entity.version,
    });
  }
  const currentState = entity.workflowState;
  if (!currentState) {
    throw new WorkflowError(400, "Obiekt nie ma przypisanego procesu.");
  }

  const [targetVer] = await tx
    .select()
    .from(approvalWorkflowVersionsTable)
    .where(
      and(
        eq(approvalWorkflowVersionsTable.workflowId, currentState.workflowId),
        eq(approvalWorkflowVersionsTable.version, input.targetVersion),
        eq(approvalWorkflowVersionsTable.status, "published"),
      ),
    )
    .limit(1);
  if (!targetVer) {
    throw new WorkflowError(400, "Docelowa wersja procesu nie jest opublikowana.");
  }
  const targetStatus = targetVer.definition.statuses.find((s) => s.key === input.targetStatusKey);
  if (!targetStatus) {
    throw new WorkflowError(400, "Wybrany status nie istnieje w docelowej wersji procesu.");
  }

  const actorName = await resolveActorName(tx, actorId);
  const nowIso = new Date().toISOString();
  const nextVersion = entity.version + 1;
  const trimmedReason = input.reason?.trim() || null;

  const nextState: WorkflowState = {
    ...currentState,
    workflowVersion: targetVer.version,
    statusKey: targetStatus.key,
    statusLabel: targetStatus.label,
    statusColor: targetStatus.color ?? null,
    isFinal: !!targetStatus.isFinal,
    updatedAt: nowIso,
    updatedBy: actorId ?? null,
    updatedByName: actorName,
    lastReason: trimmedReason,
    lastTransitionKind: "migrated",
  };

  if (loaded.entityType === "case") {
    await tx
      .update(casesTable)
      .set({ workflowState: nextState, version: nextVersion })
      .where(eq(casesTable.id, entityId));
    await tx.insert(organizationHistoryTable).values({
      entityType: "case",
      entityId,
      action: "workflow_migrated",
      userId: actorId ?? "",
      changes: {
        fromVersion: currentState.workflowVersion,
        toVersion: targetVer.version,
        fromStatus: currentState.statusLabel,
        toStatus: targetStatus.label,
        reason: trimmedReason,
      },
    });
  } else {
    await tx
      .update(recordsTable)
      .set({ workflowState: nextState, version: nextVersion, updatedAt: new Date() })
      .where(eq(recordsTable.id, entityId));
    const tags = await tx
      .select({ tagId: recordTagsTable.tagId })
      .from(recordTagsTable)
      .where(eq(recordTagsTable.recordId, entityId));
    await tx.insert(recordHistoryTable).values({
      recordId: entityId,
      recordTitle: loaded.row.title,
      action: "updated",
      changes: {
        workflowTransition: {
          fromStatus: `${currentState.statusLabel} (v${currentState.workflowVersion})`,
          toStatus: `${targetStatus.label} (v${targetVer.version})`,
          transitionLabel: `Przeniesiono proces do v${targetVer.version}`,
          kind: "migrated",
          reason: trimmedReason,
          contentVersion: nextVersion,
        },
      },
      tagIds: tags.map((t) => t.tagId),
      userId: actorId ?? null,
      createdAt: sql`clock_timestamp()`,
    });
  }

  await tx.insert(workflowTransitionsHistoryTable).values({
    entityType,
    entityId,
    workflowId: currentState.workflowId,
    workflowVersion: targetVer.version,
    transitionKey: "migrate",
    transitionLabel: `Przeniesiono proces z v${currentState.workflowVersion} do v${targetVer.version}`,
    transitionKind: "migrated",
    fromStatus: currentState.statusKey,
    fromStatusLabel: currentState.statusLabel,
    toStatus: targetStatus.key,
    toStatusLabel: targetStatus.label,
    reason: trimmedReason,
    actorId: actorId ?? null,
    actorName,
    contentVersion: nextVersion,
  });

  return getEntityWorkflowDetail(tx, entityType, entityId, userRole);
}

export async function assertValidWorkflowTarget(
  tx: Tx,
  targetKind: "case" | "object_type",
  objectTypeId: number | null,
) {
  if (targetKind === "object_type") {
    if (objectTypeId == null) {
      throw new WorkflowError(400, "Dla procesu typu obiektu wybierz typ obiektu.");
    }
    const [type] = await tx
      .select({ id: objectTypesTable.id })
      .from(objectTypesTable)
      .where(eq(objectTypesTable.id, objectTypeId))
      .limit(1);
    if (!type) {
      throw new WorkflowError(400, "Wybrany typ obiektu nie istnieje w tej przestrzeni.");
    }
  } else if (objectTypeId != null) {
    const [type] = await tx
      .select({ id: objectTypesTable.id })
      .from(objectTypesTable)
      .where(eq(objectTypesTable.id, objectTypeId))
      .limit(1);
    if (!type) {
      throw new WorkflowError(400, "Wybrany typ obiektu nie istnieje w tej przestrzeni.");
    }
  }
}

export async function ensureUnconflictingNull() {
  // Keep isNull imported only if needed
  return isNull;
}
