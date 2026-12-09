import { Router, type IRouter } from "express";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  db,
  approvalWorkflowsTable,
  approvalWorkflowVersionsTable,
  type WorkflowDefinition,
} from "@workspace/db";
import {
  CreateApprovalWorkflowBody,
  UpdateApprovalWorkflowBody,
  SaveApprovalWorkflowVersionBody,
  SetApprovalWorkflowVersionStatusBody,
  ListApprovalWorkflowsResponse,
  UpdateApprovalWorkflowResponse,
  SetApprovalWorkflowVersionStatusResponse,
  GetEntityWorkflowResponse,
  AssignEntityWorkflowBody,
  ExecuteEntityWorkflowTransitionBody,
  MigrateEntityWorkflowVersionBody,
} from "@workspace/api-zod";
import { requireRole } from "../middlewares/auth";
import {
  WorkflowError,
  validateWorkflowDefinition,
  assertValidWorkflowTarget,
  getEntityWorkflowDetail,
  assignWorkflowToEntity,
  executeWorkflowTransition,
  migrateEntityWorkflowVersion,
} from "../lib/workflows";

const router: IRouter = Router();
const admin = requireRole(["administrator"]);
const idSchema = z.coerce.number().int().positive().max(2147483647);
const entityParamsSchema = z.object({
  entityType: z.enum(["case", "record"]),
  entityId: idSchema,
});

async function formatWorkflow(wf: typeof approvalWorkflowsTable.$inferSelect) {
  const versions = await db
    .select()
    .from(approvalWorkflowVersionsTable)
    .where(eq(approvalWorkflowVersionsTable.workflowId, wf.id))
    .orderBy(desc(approvalWorkflowVersionsTable.version));
  return {
    id: wf.id,
    name: wf.name,
    targetKind: wf.targetKind,
    objectTypeId: wf.objectTypeId,
    active: wf.active,
    versions,
  };
}

router.get("/workflows", async (_req, res): Promise<void> => {
  const workflows = await db
    .select()
    .from(approvalWorkflowsTable)
    .orderBy(asc(approvalWorkflowsTable.id));
  res.json(ListApprovalWorkflowsResponse.parse(await Promise.all(workflows.map(formatWorkflow))));
});

router.post("/workflows", admin, async (req, res): Promise<void> => {
  const parsed = CreateApprovalWorkflowBody.safeParse(req.body);
  if (!parsed.success || !parsed.data.name.trim()) {
    res.status(400).json({ error: "Sprawdź nazwę i zakres procesu." });
    return;
  }
  const objectTypeId = parsed.data.objectTypeId ?? null;
  const row = await db.transaction(async (tx) => {
    await assertValidWorkflowTarget(tx, parsed.data.targetKind, objectTypeId);
    const [created] = await tx
      .insert(approvalWorkflowsTable)
      .values({
        name: parsed.data.name.trim(),
        targetKind: parsed.data.targetKind,
        objectTypeId,
        active: parsed.data.active,
      })
      .returning();
    return created;
  });
  res.status(201).json(UpdateApprovalWorkflowResponse.parse(await formatWorkflow(row)));
});

router.put("/workflows/:id", admin, async (req, res): Promise<void> => {
  const idParsed = idSchema.safeParse(req.params.id);
  const parsed = UpdateApprovalWorkflowBody.safeParse(req.body);
  if (!idParsed.success || !parsed.success || !parsed.data.name.trim()) {
    res.status(400).json({ error: "Nieprawidłowe dane procesu." });
    return;
  }
  const objectTypeId = parsed.data.objectTypeId ?? null;
  const row = await db.transaction(async (tx) => {
    await assertValidWorkflowTarget(tx, parsed.data.targetKind, objectTypeId);
    const [updated] = await tx
      .update(approvalWorkflowsTable)
      .set({
        name: parsed.data.name.trim(),
        targetKind: parsed.data.targetKind,
        objectTypeId,
        active: parsed.data.active,
        updatedAt: new Date(),
      })
      .where(eq(approvalWorkflowsTable.id, idParsed.data))
      .returning();
    return updated ?? null;
  });
  if (!row) {
    res.status(404).json({ error: "Nie znaleziono procesu." });
    return;
  }
  res.json(UpdateApprovalWorkflowResponse.parse(await formatWorkflow(row)));
});

router.post("/workflows/:id/versions", admin, async (req, res): Promise<void> => {
  const idParsed = idSchema.safeParse(req.params.id);
  const parsed = SaveApprovalWorkflowVersionBody.safeParse(req.body);
  if (!idParsed.success || !parsed.success) {
    res.status(400).json({ error: "Nieprawidłowa definicja procesu." });
    return;
  }
  const cleaned = validateWorkflowDefinition(parsed.data.definition as WorkflowDefinition);
  const row = await db.transaction(async (tx) => {
    const [wf] = await tx
      .select()
      .from(approvalWorkflowsTable)
      .where(eq(approvalWorkflowsTable.id, idParsed.data))
      .for("update");
    if (!wf) return null;
    const [latest] = await tx
      .select()
      .from(approvalWorkflowVersionsTable)
      .where(eq(approvalWorkflowVersionsTable.workflowId, wf.id))
      .orderBy(desc(approvalWorkflowVersionsTable.version))
      .limit(1);
    const [version] = await tx
      .insert(approvalWorkflowVersionsTable)
      .values({
        workflowId: wf.id,
        version: (latest?.version ?? 0) + 1,
        status: "draft",
        definition: cleaned,
      })
      .returning();
    return version;
  });
  if (!row) {
    res.status(404).json({ error: "Nie znaleziono procesu." });
    return;
  }
  res.status(201).json(SetApprovalWorkflowVersionStatusResponse.parse(row));
});

router.put("/workflows/:id/versions/:version/status", admin, async (req, res): Promise<void> => {
  const idParsed = idSchema.safeParse(req.params.id);
  const verParsed = idSchema.safeParse(req.params.version);
  const parsed = SetApprovalWorkflowVersionStatusBody.safeParse(req.body);
  if (!idParsed.success || !verParsed.success || !parsed.success) {
    res.status(400).json({ error: "Nieprawidłowa wersja procesu." });
    return;
  }
  // Publishing a new version intentionally does NOT migrate existing cases/records.
  const [row] = await db
    .update(approvalWorkflowVersionsTable)
    .set({ status: parsed.data.status })
    .where(
      and(
        eq(approvalWorkflowVersionsTable.workflowId, idParsed.data),
        eq(approvalWorkflowVersionsTable.version, verParsed.data),
      ),
    )
    .returning();
  if (!row) {
    res.status(404).json({ error: "Nie znaleziono wersji procesu." });
    return;
  }
  res.json(SetApprovalWorkflowVersionStatusResponse.parse(row));
});

router.get("/workflows/entity/:entityType/:entityId", async (req, res): Promise<void> => {
  const { entityType, entityId } = entityParamsSchema.parse(req.params);
  const detail = await db.transaction((tx) =>
    getEntityWorkflowDetail(tx, entityType, entityId, req.userRole),
  );
  res.json(GetEntityWorkflowResponse.parse(detail));
});

router.post("/workflows/entity/:entityType/:entityId/assign", async (req, res): Promise<void> => {
  const { entityType, entityId } = entityParamsSchema.parse(req.params);
  const body = AssignEntityWorkflowBody.parse(req.body);
  idSchema.parse(body.expectedVersion);
  const detail = await db.transaction((tx) =>
    assignWorkflowToEntity(tx, entityType, entityId, body.expectedVersion, req.userId, req.userRole),
  );
  res.json(GetEntityWorkflowResponse.parse(detail));
});

router.post("/workflows/entity/:entityType/:entityId/transition", async (req, res): Promise<void> => {
  const { entityType, entityId } = entityParamsSchema.parse(req.params);
  const body = ExecuteEntityWorkflowTransitionBody.parse(req.body);
  idSchema.parse(body.expectedVersion);
  const detail = await db.transaction((tx) =>
    executeWorkflowTransition(tx, entityType, entityId, body, req.userId, req.userRole),
  );
  res.json(GetEntityWorkflowResponse.parse(detail));
});

router.post("/workflows/entity/:entityType/:entityId/migrate", admin, async (req, res): Promise<void> => {
  const { entityType, entityId } = entityParamsSchema.parse(req.params);
  const body = MigrateEntityWorkflowVersionBody.parse(req.body);
  idSchema.parse(body.expectedVersion);
  idSchema.parse(body.targetVersion);
  const detail = await db.transaction((tx) =>
    migrateEntityWorkflowVersion(tx, entityType, entityId, body, req.userId, req.userRole),
  );
  res.json(GetEntityWorkflowResponse.parse(detail));
});

router.use(
  (
    error: unknown,
    _req: import("express").Request,
    res: import("express").Response,
    next: import("express").NextFunction,
  ) => {
    if (error instanceof WorkflowError) {
      res.status(error.status).json({
        error: error.message,
        ...(error.extra?.code ? { code: error.extra.code } : {}),
        ...(error.extra?.unmetConditions ? { unmetConditions: error.extra.unmetConditions } : {}),
        ...(error.extra?.currentVersion !== undefined ? { currentVersion: error.extra.currentVersion } : {}),
      });
      return;
    }
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: "Nieprawidłowe dane." });
      return;
    }
    next(error);
  },
);

export default router;
