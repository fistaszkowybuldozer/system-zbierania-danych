import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { Readable } from "node:stream";
import test from "node:test";
import express, { type Request } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db, pool, recordsTable, documentVersionsTable as versions, rolesTable, usersTable, workspacesTable, workspaceMembersTable, workspaceAccessRulesTable, recordSourceAttachmentsTable as sources, recordHistoryTable, casesTable, organizationHistoryTable } from "@workspace/db";
import router from "../routes";
import { createRequireAuth } from "../middlewares/auth";
import { objectStorageClient } from "../lib/sourceAttachmentStorage";
import { hasDocumentSignature, safeDocumentName, parseDocumentRange, documentFile } from "../lib/document-files";
import { cleanupDocumentTransfers } from "../lib/document-cleanup";
import { verifyWorkspaceSecurity } from "../lib/workspace-security";

test("file boundaries reject unsafe metadata, signatures and ranges",()=>{
  assert.equal(safeDocumentName("../a\r\n/x.pdf"),"_a___x.pdf");
  assert.equal(hasDocumentSignature(Buffer.from("%PDF-1.7\n"),"application/pdf"),true);
  assert.equal(hasDocumentSignature(Buffer.from("<html>"),"application/pdf"),false);
  assert.equal(hasDocumentSignature(Buffer.from("%PDF-1.7\n"),"video/mp4"),false);
  assert.equal(hasDocumentSignature(Buffer.from([137,80,78,71,13,10,26,10]),"image/png"),true);
  assert.deepEqual(parseDocumentRange("bytes=2-5",10),{start:2,end:5});
  assert.deepEqual(parseDocumentRange("bytes=-3",10),{start:7,end:9});
  assert.deepEqual(parseDocumentRange("bytes=8-",10),{start:8,end:9});
  for(const range of ["bytes=10-","bytes=-0","bytes=5-2","bytes=0-1,3-4","bytes=-","bytes=9007199254740992-"])assert.throws(()=>parseDocumentRange(range,10));
});

test("private versions preserve originals, share case links, retry safely and isolate access",async(t)=>{
  await verifyWorkspaceSecurity();
  const objects=new Map<string,Buffer>();
  let failDelete=false;
  const bucket={name:"private-test",file:(name:string,_options?:unknown):any=>({
    name,bucket,
    exists:async()=>[objects.has(name)],
    getMetadata:async()=>{
      if(!objects.has(name))throw new Error("Missing object");
      return [{size:String(objects.get(name)!.length),generation:"1",contentType:"application/pdf"}];
    },
    copy:async(target:{name:string})=>{objects.set(target.name,Buffer.from(objects.get(name)!));},
    setMetadata:async()=>{},
    delete:async()=>{if(failDelete)throw new Error("Storage unavailable");objects.delete(name);},
    createReadStream:(range?:{start?:number;end?:number})=>Readable.from([objects.get(name)!.subarray(range?.start??0,range?.end===undefined?undefined:range.end+1)]),
  })};
  t.mock.method(objectStorageClient,"bucket",()=>bucket as never);
  const realFetch=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(async(input:any,init?:RequestInit)=>{
    if(String(input).startsWith("http://127.0.0.1:1106/")){
      const request=JSON.parse(String(init?.body));
      return new Response(JSON.stringify({signed_url:`https://storage.test/${request.object_name}`}),{headers:{"Content-Type":"application/json"}});
    }
    return realFetch(input,init);
  }) as typeof fetch);
  const suffix=randomUUID();
  const roles=await db.select().from(rolesTable);
  const users=await db.insert(usersTable).values(["administrator","operator","viewer","operator"].map((role,i)=>({
    id:`files-${i}-${suffix}`,email:`files-${i}-${suffix}@example.test`,roleId:roles.find(r=>r.name===role)!.id,
  }))).returning();
  const spaces=await db.insert(workspacesTable).values([{name:`Files A ${suffix}`},{name:`Files B ${suffix}`}]).returning();
  await db.insert(workspaceMembersTable).values(users.flatMap((u,i)=>spaces.map(s=>({userId:u.id,workspaceId:s.id,role:(["administrator","operator","viewer","operator"] as const)[i]}))));
  const app=express();
  app.use(express.json());
  app.use(createRequireAuth({readAuth:((req:Request)=>{
    const u=users.find(u=>u.id===req.get("x-test-user"));
    return u?{userId:u.id,sessionClaims:{email:u.email}}:null;
  }) as never}));
  app.use("/api",router);
  app.use((err:Error,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(500).json({error:err.message}));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address && typeof address!=="string");
  const request=(path:string,method="GET",body?:unknown,user=1,workspace=spaces[0].id,extra={})=>fetch(`http://127.0.0.1:${address.port}/api${path}`,{
    method,headers:{"Content-Type":"application/json","x-test-user":users[user].id,"X-Workspace-Id":String(workspace),...extra},...(body===undefined?{}:{body:JSON.stringify(body)}),
  });
  const json=async(response:globalThis.Response):Promise<any>=>response.json();
  const pdf=Buffer.from("%PDF-1.7\nprivate original test\n%%EOF");
  const metadata=(extra={})=>({retryKey:randomUUID(),fileName:"../oryginal.pdf",contentType:"application/pdf",size:pdf.length,sha256:createHash("sha256").update(pdf).digest("hex"),...extra});
  const body=metadata();
  let recordId=0;
  try {
    const created=await request("/records","POST",{title:"Shared files",content:"OCR compatible",tagIds:[],source:"api"});
    assert.equal(created.status,201);recordId=(await json(created)).id;
    const base=`/records/${recordId}/attachments`;
    assert.equal((await request(base,"POST",metadata({size:536870913}))).status,400);
    assert.equal((await request(base,"POST",metadata({sha256:"invalid"}))).status,400);
    assert.equal((await request(base,"POST",metadata({contentType:"application/x-msdownload"}))).status,400);
    assert.equal((await request(base,"POST",body,2)).status,403);
    const firstResponse=await request(base,"POST",body);
    assert.equal(firstResponse.status,200);
    const first=await json(firstResponse);
    const replay=await json(await request(base,"POST",body));
    assert.equal(first.versionId,replay.versionId);
    assert.equal((await request(base,"POST",{...body,size:1})).status,409);
    assert.equal((await request(base,"POST",body,1,spaces[1].id)).status,404);
    objects.set(documentFile(first.versionId,true).name,pdf);
    const completed=await request(`${base}/${first.versionId}/complete`,"POST");
    assert.equal(completed.status,200,await completed.clone().text());
    assert.equal((await json(completed)).version,1);
    // An old PUT URL only changes staging, never the committed original.
    objects.set(documentFile(first.versionId,true).name,Buffer.from("tampered"));
    assert.equal((await request(`${base}/${first.versionId}/complete`,"POST")).status,200);
    assert.equal((await json(await request(base,"POST",body))).ready,true);
    assert.deepEqual(Buffer.from(await (await request(`${base}/${first.versionId}`)).arrayBuffer()),pdf);
    const range=await request(`${base}/${first.versionId}`,"GET",undefined,1,spaces[0].id,{Range:"bytes=2-5"});
    assert.equal(range.status,206);assert.equal(range.headers.get("content-range"),`bytes 2-5/${pdf.length}`);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()),pdf.subarray(2,6));
    assert.equal((await request(`${base}/${first.versionId}`,"GET",undefined,1,spaces[0].id,{Range:"bytes=9000-"})).status,416);
    const second=await json(await request(base,"POST",metadata({attachmentId:first.versionId})));
    objects.set(documentFile(second.versionId,true).name,pdf);
    assert.equal((await request(`${base}/${second.versionId}/complete`,"POST")).status,200);
    assert.equal((await json(await request(base))).length,2);
    const concurrentBody=metadata();
    const concurrent=await Promise.all([request(base,"POST",concurrentBody),request(base,"POST",concurrentBody)]);
    const concurrentResults=await Promise.all(concurrent.map(r=>json(r)));
    assert.equal(concurrentResults[0].versionId,concurrentResults[1].versionId);
    const invalid=await json(await request(base,"POST",metadata()));
    objects.set(documentFile(invalid.versionId,true).name,Buffer.alloc(pdf.length,65));
    assert.equal((await request(`${base}/${invalid.versionId}/complete`,"POST")).status,400);
    assert.equal(objects.has(documentFile(invalid.versionId).name),false);
    // Corrected interrupted transfer uses the original reservation.
    objects.set(documentFile(invalid.versionId,true).name,pdf);
    assert.equal((await request(`${base}/${invalid.versionId}/complete`,"POST")).status,200);
    const wrongType=await json(await request(base,"POST",metadata({contentType:"image/png"})));
    objects.set(documentFile(wrongType.versionId,true).name,pdf);
    assert.equal((await request(`${base}/${wrongType.versionId}/complete`,"POST")).status,400);
    await db.insert(workspaceAccessRulesTable).values({workspaceId:spaces[0].id,name:`Rule ${suffix}`,targetType:"record",targetId:recordId,recordIds:[],grants:[{kind:"user",id:users[1].id,write:true},{kind:"user",id:users[2].id,write:false}]});
    assert.equal((await request(base,"GET",undefined,3)).status,404);
    assert.equal((await request(`${base}/${first.versionId}`,"GET",undefined,3)).status,404);
    assert.equal((await request(`${base}/${first.versionId}`,"DELETE",undefined,3)).status,404);
    assert.equal((await request(`${base}/${first.versionId}/complete`,"POST",undefined,3)).status,404);
    assert.equal((await request(`${base}/${first.versionId}`,"GET",undefined,1,spaces[1].id)).status,404);
    assert.equal((await request(`${base}/${first.versionId}`,"GET",undefined,2)).status,200);
    assert.equal((await request(`${base}/${first.versionId}`,"DELETE",undefined,2)).status,403);
    const caseIds:number[]=[];
    for(const subject of ["One","Two"]){
      const c=await json(await request("/cases","POST",{subject,description:"",notes:"",folderId:null}));
      caseIds.push(c.id);
      assert.equal((await request(`/cases/${c.id}/links`,"PUT",{kind:"document",recordId})).status,200);
    }
    assert.equal((await request(`/cases/${caseIds[0]}/links`,"DELETE",{kind:"document",recordId})).status,200);
    assert.deepEqual(Buffer.from(await (await request(`${base}/${first.versionId}`)).arrayBuffer()),pdf);
    const legacyId=randomUUID();
    await db.insert(sources).values({workspaceId:spaces[0].id,id:legacyId,ownerId:users[1].id,recordId,objectPath:`/objects/record-sources/${legacyId}`,fileName:"scan.png",contentType:"image/png",size:8,expiresAt:new Date(0)});
    objects.set(documentFile(legacyId).name.replace("document-versions","record-sources"),Buffer.from([137,80,78,71,13,10,26,10]));
    assert.equal((await request(`/records/${recordId}/source`)).status,200);
    assert.equal((await json(await request(base))).filter((r:any)=>r.legacy).length,1);
    // Permanent ready originals survive expired transfer retention.
    await db.update(versions).set({expiresAt:new Date(0)}).where(eq(versions.recordId,recordId));
    await cleanupDocumentTransfers();
    assert.equal(objects.has(documentFile(first.versionId).name),true);
    assert.equal(objects.has(documentFile(first.versionId,true).name),false);
    assert.equal((await request(`${base}/${second.versionId}`,"DELETE")).status,200);
    assert.equal((await request(`${base}/${second.versionId}`)).status,404);
    failDelete=true;
    await cleanupDocumentTransfers();
    const [receipt]=await db.select().from(versions).where(eq(versions.id,second.versionId));
    assert.equal(receipt.status,"deleting");
    failDelete=false;
    await db.update(versions).set({nextCleanupAt:new Date(0)}).where(eq(versions.recordId,recordId));
    await cleanupDocumentTransfers();
    assert.equal(objects.has(documentFile(second.versionId).name),false);
    assert.equal((await request(`${base}/${second.versionId}`,"DELETE")).status,200);
    assert.equal((await request(`/records/${recordId}`,"DELETE",undefined,0)).status,200);
    await cleanupDocumentTransfers();
    assert.equal(objects.has(documentFile(first.versionId).name),false);
    assert.equal(objects.has(documentFile(legacyId).name.replace("document-versions","record-sources")),false);
    assert.equal((await request(`${base}/${first.versionId}`)).status,404);
  } finally {
    failDelete=false;
    server.close();await once(server,"close");
    const spaceIds=spaces.map(s=>s.id);
    await db.delete(recordHistoryTable).where(eq(recordHistoryTable.recordId,recordId));
    await db.delete(organizationHistoryTable).where(inArray(organizationHistoryTable.workspaceId,spaceIds));
    await db.delete(casesTable).where(inArray(casesTable.workspaceId,spaceIds));
    await db.delete(versions).where(inArray(versions.workspaceId,spaceIds));
    await db.delete(recordsTable).where(eq(recordsTable.id,recordId));
    await db.delete(workspaceAccessRulesTable).where(inArray(workspaceAccessRulesTable.workspaceId,spaceIds));
    await db.delete(workspaceMembersTable).where(inArray(workspaceMembersTable.workspaceId,spaceIds));
    await db.delete(workspacesTable).where(inArray(workspacesTable.id,spaceIds));
    await db.delete(usersTable).where(inArray(usersTable.id,users.map(u=>u.id)));
    await pool.end();
  }
});
