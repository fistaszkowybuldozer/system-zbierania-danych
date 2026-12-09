import { Router, type IRouter } from "express";
import { z } from "zod";
import { eq, asc } from "drizzle-orm";
import { db, foldersTable, casesTable, recordsTable, caseLinksTable } from "@workspace/db";
import {
  CreateFolderBody, UpdateFolderBody, CreateCaseBody, UpdateCaseBody, SaveCaseLinkBody,
  ListFoldersResponse, ListCasesResponse, GetCaseResponse, UpdateFolderResponse,
  UpdateCaseResponse, GetFolderImpactResponse, ListRecordCasesResponse,
} from "@workspace/api-zod";
import { requireRole } from "../middlewares/auth";
import {
  organizationTransaction, saveFolder, saveCase, caseRow, visibleLinks, impact,
  deleteOrganization, changeLink, OrganizationError, enrichCases,
} from "../lib/organization";

const router: IRouter = Router();
const writer = requireRole(["administrator", "operator"]);
// Generated numeric schemas do not enforce integer/int32 boundaries.
const idSchema = z.coerce.number().int().positive().max(2147483647);
const params = z.object({ id: idSchema });
const folderBody = z.object({
  name: z.string().trim().min(1).max(200), parentId: idSchema.nullable(),
});
const caseBody = z.object({
  subject: z.string().trim().min(1).max(500), folderId: idSchema.nullable(),
});
const listCasesQuerySchema = z.object({
  assigneeId: z.string().optional(),
  priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
  deadlineStatus: z.enum(["none", "upcoming", "due_soon", "overdue", "closed"]).optional(),
  includeArchived: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => v === true || v === "true")
    .optional(),
});
router.get("/folders", async (_req, res): Promise<void> => {
  res.json(ListFoldersResponse.parse(await db.select().from(foldersTable).orderBy(asc(foldersTable.name))));
});
router.get("/cases", async (req, res): Promise<void> => {
  const query = listCasesQuerySchema.parse(req.query);
  const rows = await db.select().from(casesTable).orderBy(asc(casesTable.subject));
  let enriched = await enrichCases(db, rows);
  if (query.includeArchived === false) {
    enriched = enriched.filter((c) => !c.archived);
  }
  if (query.assigneeId) {
    if (query.assigneeId === "me") {
      enriched = enriched.filter((c) => c.assigneeId === req.userId);
    } else if (query.assigneeId === "unassigned") {
      enriched = enriched.filter((c) => c.assigneeId === null);
    } else {
      enriched = enriched.filter((c) => c.assigneeId === query.assigneeId);
    }
  }
  if (query.priority) {
    enriched = enriched.filter((c) => c.priority === query.priority);
  }
  if (query.deadlineStatus) {
    enriched = enriched.filter((c) => c.deadlineStatus === query.deadlineStatus);
  }
  res.json(ListCasesResponse.parse(enriched));
});
router.post("/folders", writer, async (req, res): Promise<void> => {
  const input = CreateFolderBody.parse(req.body);
  folderBody.parse(input);
  res.status(201).json(UpdateFolderResponse.parse(await organizationTransaction((tx) => saveFolder(tx, input))));
});
router.put("/folders/:id", writer, async (req, res): Promise<void> => {
  const { id } = params.parse(req.params);
  const input = UpdateFolderBody.parse(req.body);
  folderBody.parse(input); idSchema.parse(input.expectedVersion);
  res.json(UpdateFolderResponse.parse(await organizationTransaction((tx) => saveFolder(tx, input, id))));
});
router.post("/cases", writer, async (req, res): Promise<void> => {
  const input = CreateCaseBody.parse(req.body);
  caseBody.parse(input);
  res.status(201).json(UpdateCaseResponse.parse(await organizationTransaction((tx) => saveCase(tx, input))));
});
router.put("/cases/:id", writer, async (req, res): Promise<void> => {
  const { id } = params.parse(req.params);
  const input = UpdateCaseBody.parse(req.body);
  caseBody.parse(input); idSchema.parse(input.expectedVersion);
  res.json(UpdateCaseResponse.parse(await organizationTransaction((tx) => saveCase(tx, input, id))));
});
router.get("/cases/:id", async (req, res): Promise<void> => {
  const { id } = params.parse(req.params);
  res.json(GetCaseResponse.parse(await db.transaction(async (tx) => {
    const raw = await caseRow(tx, id);
    const [enriched] = await enrichCases(tx, [raw]);
    return {
      case: enriched,
      links: await visibleLinks(tx, id),
    };
  })));
});
for (const kind of ["folder", "case"] as const) {
  const path = kind === "folder" ? "/folders/:id" : "/cases/:id";
  router.get(`${path}/impact`, async (req, res): Promise<void> => {
    const { id } = params.parse(req.params);
    res.json(GetFolderImpactResponse.parse(await db.transaction((tx) => impact(tx, kind, id))));
  });
  router.delete(path, writer, async (req, res): Promise<void> => {
    const { id } = params.parse(req.params);
    const expectedVersion = idSchema.parse(req.query.expectedVersion);
    res.json(await organizationTransaction((tx) => deleteOrganization(tx, kind, id, expectedVersion)));
  });
}
for (const method of ["put", "delete"] as const) {
  router[method]("/cases/:id/links", writer, async (req, res): Promise<void> => {
    const { id } = params.parse(req.params);
    const input = SaveCaseLinkBody.parse(req.body);
    idSchema.parse(input.recordId);
    res.json(await organizationTransaction((tx) => changeLink(tx, id, input, method === "delete")));
  });
}
router.get("/records/:id/cases", async (req, res): Promise<void> => {
  const { id } = params.parse(req.params);
  await db.transaction(async (tx) => {
    const [record] = await tx.select({ id: recordsTable.id }).from(recordsTable).where(eq(recordsTable.id, id));
    if (!record) throw new OrganizationError(404, "Dokument jest niedostępny.");
    const links = await tx.selectDistinct({ case: casesTable }).from(caseLinksTable)
      .innerJoin(casesTable, eq(casesTable.id, caseLinksTable.caseId)).where(eq(caseLinksTable.recordId, id));
    res.json(ListRecordCasesResponse.parse(await enrichCases(tx, links.map((r) => r.case))));
  });
});
// Keep validation errors local: other routes use their existing error handling.
router.use((error: unknown, _req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) => {
  if (error instanceof OrganizationError) { res.status(error.status).json({ error: error.message }); return; }
  if (error instanceof z.ZodError) { res.status(400).json({ error: "Nieprawidłowe dane." }); return; }
  next(error);
});
export default router;
