import { Router, type IRouter } from "express";
import { randomUUID } from "node:crypto";
import { and, eq, desc, sql } from "drizzle-orm";
import { db, recordPermissionSql, documentVersionsTable as versions, recordsTable, recordSourceAttachmentsTable as sources, recordHistoryTable } from "@workspace/db";
import { RequestDocumentUploadBody, RequestDocumentUploadParams, CompleteDocumentUploadParams, ListDocumentVersionsResponse } from "@workspace/api-zod";
import { requireRole } from "../middlewares/auth";
import { documentUploadUrl, verifyAndFreezeDocument, InvalidDocumentError, safeDocumentName, streamDocument } from "../lib/document-files";
import { streamPrivateSourceImage } from "../lib/sourceAttachmentStorage";
import { recordActivityWriteLock } from "../lib/record-activity-lock";

const router: IRouter = Router();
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
export default router;
