import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { randomUUID } from "node:crypto";
import { and, eq, desc, sql } from "drizzle-orm";
import {
  db,
  runInWorkspace,
  recordPermissionSql,
  documentVersionsTable as versions,
  recordsTable,
  recordSourceAttachmentsTable as sources,
  recordHistoryTable,
  workspaceMembersTable,
} from "@workspace/db";
import {
  RequestDocumentUploadBody,
  RequestDocumentUploadParams,
  CompleteDocumentUploadParams,
  ListDocumentVersionsResponse,
  ListPreviewFormatsResponse,
  GetDocumentPreviewParams,
  GetDocumentPreviewResponse,
  GetDocumentPreviewPageParams,
} from "@workspace/api-zod";
import { requireAuth, requireRole } from "../middlewares/auth";
import { requireWorkspace } from "../middlewares/workspace";
import { isUserRole } from "../lib/role-management";
import {
  documentUploadUrl,
  verifyAndFreezeDocument,
  InvalidDocumentError,
  safeDocumentName,
  streamDocument,
  readDocumentBytes,
} from "../lib/document-files";
import { readPrivateSourceImage, streamPrivateSourceImage } from "../lib/sourceAttachmentStorage";
import { recordActivityWriteLock } from "../lib/record-activity-lock";
import {
  buildDocumentPreview,
  getFormatMatrix,
  renderPdfPagePng,
  renderTiffPagePng,
  verifyMediaStreamToken,
} from "../lib/document-preview";
import { findFormatByMime } from "../lib/preview-registry";
import { PreviewCorruptedError, PreviewEncryptedError } from "../lib/zip-office-parser";

const router: IRouter = Router();
export const documentPreviewStreamRouter: IRouter = Router();
const writers = requireRole(["administrator", "operator"]);
const view = (r: typeof versions.$inferSelect) => ({
  id:r.id, attachmentId:r.attachmentId, version:r.version, fileName:r.fileName,
  contentType:r.contentType, size:r.size, sha256:r.sha256, createdAt:r.createdAt.toISOString(), legacy:false,
});
async function audit(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], record: typeof recordsTable.$inferSelect, userId: string, message: string) {
  await tx.insert(recordHistoryTable).values({recordId:record.id, recordTitle:record.title, action:"updated", userId, changes:{content:{from:"",to:message}},createdAt:sql`clock_timestamp()`});
}

router.get("/records/:id/attachments", async (req,res): Promise<void> => {
  const params = RequestDocumentUploadParams.safeParse(req.params);
  if (!params.success) {res.status(400).json({error:"Invalid record"}); return;}
  const id = params.data.id;
  const [record] = await db.select().from(recordsTable).where(eq(recordsTable.id,id));
  if (!record) {res.sendStatus(404); return;}
  const rows = await db.select().from(versions).where(and(eq(versions.recordId,id),eq(versions.status,"ready"))).orderBy(desc(versions.createdAt));
  const legacy = await db.select().from(sources).where(eq(sources.recordId,id));
  res.json(ListDocumentVersionsResponse.parse([
    ...rows.map(view), ...legacy.map(r=>({id:r.id,attachmentId:r.id,version:1,fileName:r.fileName,contentType:r.contentType,size:r.size,sha256:null,createdAt:r.createdAt.toISOString(),legacy:true})),
  ]));
});

router.post("/records/:id/attachments", writers, async(req,res): Promise<void> => {
  const params = RequestDocumentUploadParams.safeParse(req.params);
  const input = RequestDocumentUploadBody.safeParse(req.body);
  if (!params.success || !input.success) {res.status(400).json({error:"Nieprawidłowe metadane pliku."});return;}
  const body=input.data;
  const result = await db.transaction(async tx => {
    const [record] = await tx.select().from(recordsTable).where(and(eq(recordsTable.id,params.data.id),sql.raw(recordPermissionSql('"records".id',true)))).for("update");
    if (!record) return null;
    const [previous] = await tx.select().from(versions).where(and(eq(versions.ownerId,req.userId!),eq(versions.retryKey,body.retryKey)));
    if (previous) {
      if (previous.recordId !== record.id || previous.fileName !== safeDocumentName(body.fileName) || previous.contentType !== body.contentType || previous.sha256 !== body.sha256 || previous.size !== body.size || (body.attachmentId && previous.attachmentId !== body.attachmentId)) return "conflict" as const;
      return previous;
    }
    let number=1;
    if (body.attachmentId) {
      const [last] = await tx.select().from(versions).where(and(eq(versions.recordId,record.id),eq(versions.attachmentId,body.attachmentId))).orderBy(desc(versions.version)).limit(1);
      const [legacy] = await tx.select().from(sources).where(and(eq(sources.recordId,record.id),eq(sources.id,body.attachmentId)));
      if (!last && !legacy) return null;
      number=(last?.version ?? 1)+1;
    }
    const id=randomUUID();
    const [row]=await tx.insert(versions).values({id,recordId:record.id,ownerId:req.userId!,attachmentId:body.attachmentId ?? id,version:number,retryKey:body.retryKey,fileName:safeDocumentName(body.fileName),contentType:body.contentType,size:body.size,sha256:body.sha256,expiresAt:new Date(Date.now()+24*60*60_000)}).returning();
    return row;
  });
  if (!result) {res.sendStatus(404);return;}
  if (result === "conflict" || !["pending","ready"].includes(result.status) || (result.status==="pending" && result.expiresAt.getTime()<Date.now()+15*60_000)) {res.status(409).json({error:"Transfer wygasł lub klucz ponowienia dotyczy innego pliku."});return;}
  res.json({versionId:result.id,ready:result.status==="ready",uploadUrl:result.status==="ready"?null:await documentUploadUrl(result.id)});
});

router.post("/records/:id/attachments/:versionId/complete",writers,async(req,res): Promise<void> => {
  const p=CompleteDocumentUploadParams.safeParse(req.params);
  if(!p.success){res.sendStatus(400);return;}
  try {
    // Validate state in a short read before streaming up to 512 MiB from object
    // storage, so no DB connection, row lock or global advisory lock is held.
    const [initialRecord]=await db.select({id:recordsTable.id}).from(recordsTable).where(and(eq(recordsTable.id,p.data.id),sql.raw(recordPermissionSql('"records".id',true))));
    if(!initialRecord){res.sendStatus(404);return;}
    const [initialRow]=await db.select().from(versions).where(and(eq(versions.id,p.data.versionId),eq(versions.recordId,initialRecord.id),eq(versions.ownerId,req.userId!)));
    if(!initialRow){res.sendStatus(404);return;}
    if(initialRow.status==="ready"){res.json(view(initialRow));return;}
    if(initialRow.status!=="pending" || initialRow.expiresAt.getTime()<Date.now()){res.sendStatus(409);return;}

    await verifyAndFreezeDocument(initialRow);

    const result=await db.transaction(async tx=>{
      await tx.execute(recordActivityWriteLock);
      const [record]=await tx.select().from(recordsTable).where(and(eq(recordsTable.id,p.data.id),sql.raw(recordPermissionSql('"records".id',true)))).for("update");
      if(!record)return null;
      const [row]=await tx.select().from(versions).where(and(eq(versions.id,p.data.versionId),eq(versions.recordId,record.id),eq(versions.ownerId,req.userId!))).for("update");
      if(!row)return null;
      if(row.status==="ready")return row;
      if(row.status!=="pending" || row.expiresAt.getTime()<Date.now())return "expired" as const;
      const [ready]=await tx.update(versions).set({status:"ready"}).where(eq(versions.id,row.id)).returning();
      await audit(tx,record,req.userId!,`Dodano plik: ${row.fileName}, wersja ${row.version}`);
      return ready;
    });
    if(!result){res.sendStatus(404);return;}
    if(result==="expired"){res.sendStatus(409);return;}
    res.json(view(result));
  } catch(error) {
    if(error instanceof InvalidDocumentError){res.status(400).json({error:error.message});return;}
    throw error;
  }
});
router.get("/records/:id/attachments/:versionId",async(req,res): Promise<void>=>{
  const p=CompleteDocumentUploadParams.safeParse(req.params);
  if(!p.success){res.sendStatus(400);return;}
  const [record]=await db.select().from(recordsTable).where(eq(recordsTable.id,p.data.id));
  if(!record){res.sendStatus(404);return;}
  const [row]=await db.select().from(versions).where(and(eq(versions.recordId,record.id),eq(versions.id,p.data.versionId),eq(versions.status,"ready")));
  if(row){await streamDocument(row,req.get("Range"),res);return;}
  const [legacy]=await db.select().from(sources).where(and(eq(sources.recordId,record.id),eq(sources.id,p.data.versionId)));
  if(!legacy){res.sendStatus(404);return;}
  if(!await streamPrivateSourceImage(legacy.objectPath,legacy.fileName,res))res.sendStatus(404);
});
router.delete("/records/:id/attachments/:versionId",writers,async(req,res): Promise<void>=>{
  const p=CompleteDocumentUploadParams.safeParse(req.params);
  if(!p.success){res.sendStatus(400);return;}
  const result=await db.transaction(async tx=>{
    await tx.execute(recordActivityWriteLock);
    const [record]=await tx.select().from(recordsTable).where(and(eq(recordsTable.id,p.data.id),sql.raw(recordPermissionSql('"records".id',true)))).for("update");
    if(!record)return false;
    const [row]=await tx.select().from(versions).where(and(eq(versions.recordId,record.id),eq(versions.id,p.data.versionId))).for("update");
    if(!row)return false;
    if(row.status!=="deleting" && row.status!=="deleted"){
      await tx.update(versions).set({status:"deleting"}).where(eq(versions.id,row.id));
      await audit(tx,record,req.userId!,`Usunięto plik: ${row.fileName}, wersja ${row.version}`);
    }
    return true;
  });
  if(!result){res.sendStatus(404);return;}
  res.json({success:true});
});

router.get("/attachments/formats", (_req, res): void => {
  res.json(ListPreviewFormatsResponse.parse(getFormatMatrix()));
});

router.get("/records/:id/attachments/:versionId/preview", async (req, res): Promise<void> => {
  const p = GetDocumentPreviewParams.safeParse(req.params);
  if (!p.success) { res.sendStatus(400); return; }
  const [record] = await db.select().from(recordsTable).where(eq(recordsTable.id, p.data.id));
  if (!record) { res.sendStatus(404); return; }

  const [row] = await db
    .select()
    .from(versions)
    .where(and(eq(versions.recordId, record.id), eq(versions.id, p.data.versionId), eq(versions.status, "ready")));

  if (row) {
    const payload = await buildDocumentPreview({
      recordId: record.id,
      versionId: row.id,
      fileName: row.fileName,
      contentType: row.contentType,
      size: row.size,
      userId: req.userId!,
      workspaceId: req.workspaceId!,
      readBytes: (maxBytes) => readDocumentBytes(row.id, maxBytes),
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(GetDocumentPreviewResponse.parse(payload));
    return;
  }

  const [legacy] = await db
    .select()
    .from(sources)
    .where(and(eq(sources.recordId, record.id), eq(sources.id, p.data.versionId)));
  if (!legacy) { res.sendStatus(404); return; }

  const payload = await buildDocumentPreview({
    recordId: record.id,
    versionId: legacy.id,
    fileName: legacy.fileName,
    contentType: legacy.contentType,
    size: legacy.size,
    userId: req.userId!,
    workspaceId: req.workspaceId!,
    readBytes: async (maxBytes) => {
      const buf = await readPrivateSourceImage(legacy.objectPath);
      return buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf;
    },
  });
  res.setHeader("Cache-Control", "private, no-store");
  res.json(GetDocumentPreviewResponse.parse(payload));
});

function authorizeMediaOrPage(expectedKind: "media" | "page") {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const rawToken = typeof req.query.token === "string" ? req.query.token : undefined;
    if (!rawToken) {
      requireAuth(req, res, (authErr?: unknown) => {
        if (authErr) { next(authErr); return; }
        void requireWorkspace(req, res, next);
      });
      return;
    }

    const token = verifyMediaStreamToken(rawToken);
    if (!token) {
      res.status(401).json({ error: "Token podglądu wygasł lub jest nieprawidłowy." });
      return;
    }
    const recordId = Number(req.params.id);
    const versionId = String(req.params.versionId ?? "");
    if (token.kind !== expectedKind || token.recordId !== recordId || token.versionId !== versionId) {
      res.status(403).json({ error: "Token podglądu nie pasuje do żądanego zasobu." });
      return;
    }
    const [member] = await db
      .select({ role: workspaceMembersTable.role })
      .from(workspaceMembersTable)
      .where(and(eq(workspaceMembersTable.userId, token.userId), eq(workspaceMembersTable.workspaceId, token.workspaceId)));
    if (!member || !isUserRole(member.role)) {
      res.status(403).json({ error: "Brak dostępu do przestrzeni roboczej." });
      return;
    }
    req.userId = token.userId;
    req.workspaceId = token.workspaceId;
    req.userRole = member.role;
    runInWorkspace({ userId: token.userId, workspaceId: token.workspaceId }, next);
  };
}

documentPreviewStreamRouter.get(
  "/records/:id/attachments/:versionId/stream",
  authorizeMediaOrPage("media"),
  async (req, res): Promise<void> => {
    const p = CompleteDocumentUploadParams.safeParse(req.params);
    if (!p.success) { res.sendStatus(400); return; }
    const [record] = await db.select().from(recordsTable).where(eq(recordsTable.id, p.data.id));
    if (!record) { res.sendStatus(404); return; }
    const [row] = await db
      .select()
      .from(versions)
      .where(and(eq(versions.recordId, record.id), eq(versions.id, p.data.versionId), eq(versions.status, "ready")));
    if (row) {
      await streamDocument(row, req.get("Range"), res, "inline");
      return;
    }
    const [legacy] = await db
      .select()
      .from(sources)
      .where(and(eq(sources.recordId, record.id), eq(sources.id, p.data.versionId)));
    if (!legacy) { res.sendStatus(404); return; }
    if (!(await streamPrivateSourceImage(legacy.objectPath, legacy.fileName, res))) res.sendStatus(404);
  },
);

documentPreviewStreamRouter.get(
  "/records/:id/attachments/:versionId/preview/page/:page",
  authorizeMediaOrPage("page"),
  async (req, res): Promise<void> => {
    const p = GetDocumentPreviewPageParams.safeParse(req.params);
    if (!p.success) { res.sendStatus(400); return; }
    const [record] = await db.select().from(recordsTable).where(eq(recordsTable.id, p.data.id));
    if (!record) { res.sendStatus(404); return; }
    const [row] = await db
      .select()
      .from(versions)
      .where(and(eq(versions.recordId, record.id), eq(versions.id, p.data.versionId), eq(versions.status, "ready")));
    if (!row) { res.sendStatus(404); return; }
    const format = findFormatByMime(row.contentType);
    if (!format || (format.renderer !== "pdf" && format.renderer !== "tiff")) {
      res.status(400).json({ error: "Ten format nie obsługuje podglądu stronicowanego." });
      return;
    }
    if (row.size > format.limits.maxPreviewBytes) {
      res.status(413).json({ error: "Plik przekracza limit podglądu." });
      return;
    }
    try {
      const buffer = await readDocumentBytes(row.id, format.limits.maxPreviewBytes);
      const png =
        format.renderer === "pdf"
          ? await renderPdfPagePng(buffer, p.data.page, format.limits.timeoutMs)
          : await renderTiffPagePng(buffer, p.data.page, format.limits.timeoutMs);
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Content-Length", String(png.length));
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.send(png);
    } catch (err) {
      if (err instanceof PreviewEncryptedError) {
        res.status(422).json({ error: err.message });
        return;
      }
      if (err instanceof PreviewCorruptedError) {
        res.status(422).json({ error: err.message });
        return;
      }
      throw err;
    }
  },
);

export default router;
