import { db, documentVersionsTable as versions } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { documentFile } from "./document-files";
import { deletePrivateSourceImage } from "./sourceAttachmentStorage";
import { logger } from "./logger";

// Runs outside request scope, like OCR source retention. Durable receipts remain
// even after parent deletion. Only terminal/expired/orphan transfers are touched.
export async function cleanupDocumentTransfers() {
  const rows = await db.select({id:versions.id}).from(versions).where(sql`
    ${versions.nextCleanupAt}<=now() AND (
    ${versions.status}='deleting'
    OR (${versions.status}='pending' AND ${versions.expiresAt}<now())
    OR (${versions.status}='ready' AND ${versions.stagingCleanedAt} IS NULL AND ${versions.expiresAt}<now())
    OR (${versions.status}<>'deleted' AND NOT EXISTS
      (SELECT 1 FROM records r WHERE r.id=${versions.recordId} AND r.workspace_id=${versions.workspaceId})))
  `).limit(100);
  for (const {id} of rows) {
    try {
      await db.transaction(async tx=>{
        const [row]=await tx.select().from(versions).where(eq(versions.id,id)).for("update");
        if(!row || row.status==="deleted")return;
        const parent=await tx.execute(sql`SELECT 1 FROM records WHERE id=${row.recordId} AND workspace_id=${row.workspaceId}`);
        const expired=row.expiresAt.getTime()<Date.now();
        const remove=row.status==="deleting" || !parent.rows.length || (row.status==="pending" && expired);
        if(remove) {
          // Don't erase receipts until the last issued upload URL has expired.
          // A browser holding that URL could otherwise recreate an orphan.
          if(row.storageKind==="source")await deletePrivateSourceImage(`/objects/record-sources/${row.id}`);
          else await documentFile(row.id).delete({ignoreNotFound:true});
          if(expired)await documentFile(row.id,true).delete({ignoreNotFound:true});
          await tx.update(versions).set({status:expired?"deleted":"deleting",nextCleanupAt:expired?new Date():row.expiresAt}).where(eq(versions.id,id));
        } else if(expired && row.status==="ready") {
          await documentFile(row.id,true).delete({ignoreNotFound:true});
          // Permanent versions have no TTL. Stop rediscovering cleaned staging.
          await tx.update(versions).set({stagingCleanedAt:new Date()}).where(and(eq(versions.id,id),eq(versions.status,"ready")));
        }
      });
    } catch(err) {
      logger.error({err,versionId:id},"Document storage cleanup will retry");
      await db.update(versions).set({nextCleanupAt:new Date(Date.now()+5*60_000)}).where(eq(versions.id,id));
    }
  }
}
export function startDocumentCleanup() {
  let running=false;
  const run=async()=>{
    if(running)return;
    running=true;
    try {await cleanupDocumentTransfers();}
    catch(err){logger.error({err},"Document cleanup failed");}
    finally{running=false;}
  };
  void run();
  const timer=setInterval(()=>void run(),60_000);
  timer.unref();
}
