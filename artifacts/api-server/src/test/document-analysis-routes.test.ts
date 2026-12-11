import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express, { type Request } from "express";
import { and, eq, inArray } from "drizzle-orm";
import test from "node:test";
import {
  db,
  pool,
  runInWorkspace,
  workspaceContext,
  casesTable,
  caseLinksTable,
  documentAnalysisJobsTable,
  documentVersionsTable,
  discussionCommentsTable,
  recordHistoryTable,
  recordsTable,
  rolesTable,
  usersTable,
  workspaceAccessRulesTable,
  workspaceMembersTable,
  workspacesTable,
} from "@workspace/db";
import apiRouter from "../routes";
import { createRequireAuth } from "../middlewares/auth";
import { assertCurrentSourceAccess, createDocumentAnalysisQueuePump } from "../lib/documentAnalysisWorker";

test("document analysis routes pin sources, preserve append-only saves, and hide revoked sources", async () => {
  const suffix = randomUUID();
  const roles = await db.select().from(rolesTable);
  const userSpecs = [
    { id: `da-admin-${suffix}`, email: `da-admin-${suffix}@example.test`, role: "administrator" },
    { id: `da-operator-${suffix}`, email: `da-operator-${suffix}@example.test`, role: "operator" },
    { id: `da-viewer-${suffix}`, email: `da-viewer-${suffix}@example.test`, role: "viewer" },
  ] as const;
  const users = await db.insert(usersTable).values(userSpecs.map((user) => ({
    id: user.id,
    email: user.email,
    firstName: "Document",
    lastName: "Analysis",
    roleId: roles.find((role) => role.name === user.role)!.id,
  }))).returning();
  const admin = users[0]!;
  const operator = users[1]!;
  const viewer = users[2]!;
  const [workspace] = await db.insert(workspacesTable).values({ name: `DA ${suffix}` }).returning();
  const workspaceId = workspace!.id;
  await db.insert(workspaceMembersTable).values([
    { workspaceId, userId: admin.id, role: "administrator" },
    { workspaceId, userId: operator.id, role: "operator" },
    { workspaceId, userId: viewer.id, role: "viewer" },
  ]);

  const testUsers = new Map(users.map((user) => [user.id, { userId: user.id, email: user.email }]));
  const app = express();
  app.use(express.json());
  app.use(createRequireAuth({
    readAuth: ((req: Request) => {
      const identity = testUsers.get(req.get("x-document-analysis-user") ?? "");
      return identity ? {
        userId: identity.userId,
        sessionClaims: { email: identity.email },
      } : null;
    }) as never,
  }));
  app.use("/api", apiRouter);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ error: (error as Error).message });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const request = async (
    path: string,
    method: "GET" | "POST" = "GET",
    body?: unknown,
    user = operator,
  ) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
      method,
      headers: {
        "x-document-analysis-user": user.id,
        "X-Workspace-Id": String(workspaceId),
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() as any };
  };

  let caseId = 0;
  let recordIds: number[] = [];
  const createdRecordIds: number[] = [];
  let jobIds: string[] = [];
  let accessRuleId: number | null = null;
  try {
    const setup = await runInWorkspace({ userId: admin.id, workspaceId }, async () => {
      const insertedRecords = await db.insert(recordsTable).values([
        { title: "Umowa podstawowa", content: "Kwota: 1200 PLN.\nTermin: 14 dni.", source: "api", createdBy: admin.id },
        { title: "Aneks", content: "Kwota: 1400 PLN.\nBrak waluty.", source: "api", createdBy: admin.id },
        { title: "Dostęp ograniczony", content: "Treść prywatna.", source: "api", createdBy: admin.id },
      ]).returning();
      const insertedCase = await db.insert(casesTable).values({
        subject: "Przegląd umowy",
        description: "Porównanie dokumentów",
        notes: "Istniejąca notatka",
      }).returning();
      await db.insert(caseLinksTable).values([
        { caseId: insertedCase[0]!.id, recordId: insertedRecords[0]!.id, kind: "document" },
        { caseId: insertedCase[0]!.id, recordId: insertedRecords[1]!.id, kind: "document" },
      ]);
      await db.insert(documentVersionsTable).values([
        {
          id: randomUUID(), ownerId: admin.id, recordId: insertedRecords[0]!.id,
          attachmentId: randomUUID(), version: 1, retryKey: randomUUID(),
          fileName: "umowa.pdf", contentType: "application/pdf", size: 1024,
          sha256: "a".repeat(64), status: "ready", expiresAt: new Date(Date.now() + 60_000),
        },
        {
          id: randomUUID(), ownerId: admin.id, recordId: insertedRecords[1]!.id,
          attachmentId: randomUUID(), version: 1, retryKey: randomUUID(),
          fileName: "aneks.pdf", contentType: "application/pdf", size: 1024,
          sha256: "b".repeat(64), status: "ready", expiresAt: new Date(Date.now() + 60_000),
        },
      ]);
      return {
        caseId: insertedCase[0]!.id,
        recordIds: insertedRecords.map((record) => record.id),
      };
    });
    caseId = setup.caseId;
    recordIds = setup.recordIds;
    const [rule] = await db.insert(workspaceAccessRulesTable).values({
      workspaceId,
      name: `Viewer-only source ${suffix}`,
      targetType: "record",
      targetId: recordIds[2]!,
      recordIds: [],
      grants: [{ kind: "user", id: viewer.id, write: false }],
    }).returning();
    accessRuleId = rule!.id;

    const oneSourceCompare = await request("/document-analyses", "POST", {
      idempotencyKey: randomUUID(),
      analysisType: "compare",
      sourceRecordIds: [recordIds[0]],
    });
    assert.equal(oneSourceCompare.status, 400);

    const missingQuestion = await request("/document-analyses", "POST", {
      idempotencyKey: randomUUID(),
      analysisType: "question",
      sourceRecordIds: [recordIds[0]],
    });
    assert.equal(missingQuestion.status, 400);

    const inaccessible = await request("/document-analyses", "POST", {
      idempotencyKey: randomUUID(),
      analysisType: "summary",
      sourceRecordIds: [recordIds[2]],
    });
    assert.equal(inaccessible.status, 404, JSON.stringify(inaccessible.data));

    const idempotencyKey = randomUUID();
    const created = await request("/document-analyses", "POST", {
      idempotencyKey,
      analysisType: "synthesis",
      sourceRecordIds: [recordIds[0]],
      caseId,
    });
    assert.equal(created.status, 202, JSON.stringify(created.data));
    assert.equal(created.data.sources[0].recordVersion, 1);
    assert.equal(created.data.sources[0].documentVersion, 1);
    assert.equal(created.data.sources[0].fileName, "umowa.pdf");
    const jobId = created.data.id as string;
    jobIds.push(jobId);
    const pinnedJob = await runInWorkspace({ userId: operator.id, workspaceId }, async () => {
      const [job] = await db.select().from(documentAnalysisJobsTable).where(eq(documentAnalysisJobsTable.id, jobId));
      return job!;
    });
    await runInWorkspace({ userId: operator.id, workspaceId }, () => assertCurrentSourceAccess(pinnedJob));

    const parallelAttempts = await Promise.all([
      request("/document-analyses", "POST", {
        idempotencyKey: randomUUID(),
        analysisType: "summary",
        sourceRecordIds: [recordIds[0]],
      }),
      request("/document-analyses", "POST", {
        idempotencyKey: randomUUID(),
        analysisType: "summary",
        sourceRecordIds: [recordIds[1]],
      }),
    ]);
    assert.deepEqual(parallelAttempts.map((attempt) => attempt.status).sort(), [202, 429]);
    const parallelJob = parallelAttempts.find((attempt) => attempt.status === 202)!.data;
    jobIds.push(parallelJob.id);
    await runInWorkspace({ userId: operator.id, workspaceId }, async () => {
      await db.update(documentAnalysisJobsTable).set({
        status: "completed",
        result: { answer: "", facts: [], discrepancies: [], missingData: [] },
      }).where(eq(documentAnalysisJobsTable.id, parallelJob.id));
    });

    const replay = await request("/document-analyses", "POST", {
      idempotencyKey,
      analysisType: "synthesis",
      sourceRecordIds: [recordIds[0]],
      caseId,
    });
    assert.equal(replay.status, 202);
    assert.equal(replay.data.id, jobId);

    const idempotencyConflict = await request("/document-analyses", "POST", {
      idempotencyKey,
      analysisType: "summary",
      sourceRecordIds: [recordIds[0]],
      caseId,
    });
    assert.equal(idempotencyConflict.status, 409);

    const history = await request(`/document-analyses?caseId=${caseId}`);
    assert.equal(history.status, 200);
    assert.ok(history.data.some((entry: { id: string }) => entry.id === jobId));

    const result = {
      answer: "W dokumentach podano różne kwoty.",
      facts: [{
        text: "Umowa podaje kwotę 1200 PLN.",
        citations: [{ sourceRecordId: recordIds[0]!, quote: "Kwota: 1200 PLN." }],
      }],
      discrepancies: [],
      missingData: ["Nie podano terminu płatności w drugim dokumencie."],
    };
    await runInWorkspace({ userId: operator.id, workspaceId }, async () => {
      await db.update(documentAnalysisJobsTable).set({
        status: "completed",
        result,
        updatedAt: new Date(),
      }).where(eq(documentAnalysisJobsTable.id, jobId));
    });
    const savedNote = await request(`/document-analyses/${jobId}/save`, "POST", {
      kind: "case_note",
      title: "",
    });
    assert.equal(savedNote.status, 200, JSON.stringify(savedNote.data));
    assert.equal(savedNote.data.kind, "case_note");
    assert.ok(savedNote.data.commentId);
    const duplicateNote = await request(`/document-analyses/${jobId}/save`, "POST", {
      kind: "case_note",
      title: "",
    });
    assert.equal(duplicateNote.data.commentId, savedNote.data.commentId);

    const savedRecordJob = await request("/document-analyses", "POST", {
      idempotencyKey: randomUUID(),
      analysisType: "summary",
      sourceRecordIds: [recordIds[1]],
    });
    assert.equal(savedRecordJob.status, 202);
    jobIds.push(savedRecordJob.data.id);
    await runInWorkspace({ userId: operator.id, workspaceId }, async () => {
      await db.update(documentAnalysisJobsTable).set({
        status: "completed",
        result: {
          answer: "Kwota 1400 PLN.",
          facts: [{
            text: "Aneks podaje kwotę 1400 PLN.",
            citations: [{ sourceRecordId: recordIds[1]!, quote: "Kwota: 1400 PLN." }],
          }],
          discrepancies: [],
          missingData: [],
        },
        updatedAt: new Date(),
      }).where(eq(documentAnalysisJobsTable.id, savedRecordJob.data.id));
    });
    const savedRecord = await request(`/document-analyses/${savedRecordJob.data.id}/save`, "POST", {
      kind: "record",
      title: "Nowy rekord z analizy",
    });
    assert.equal(savedRecord.status, 200);
    assert.equal(savedRecord.data.kind, "record");
    assert.ok(savedRecord.data.recordId);
    createdRecordIds.push(savedRecord.data.recordId);
    assert.equal(savedRecord.data.commentId, null);
    const sourceAfterSave = await runInWorkspace({ userId: operator.id, workspaceId }, () =>
      db.select({ title: recordsTable.title, content: recordsTable.content })
        .from(recordsTable).where(eq(recordsTable.id, recordIds[1]!)).limit(1),
    );
    assert.equal(sourceAfterSave[0]?.title, "Aneks");
    assert.match(sourceAfterSave[0]?.content ?? "", /Kwota: 1400 PLN/);

    await runInWorkspace({ userId: admin.id, workspaceId }, async () => {
      await db.update(recordsTable).set({
        content: "Treść zmieniona po analizie.",
        version: 2,
        updatedAt: new Date(),
      }).where(eq(recordsTable.id, recordIds[0]!));
    });
    const stale = await request(`/document-analyses/${jobId}`);
    assert.equal(stale.status, 200);
    assert.equal(stale.data.stale, true);
    assert.equal(stale.data.sources[0].stale, true);
    assert.ok(stale.data.result);
    await runInWorkspace({ userId: admin.id, workspaceId }, async () => {
      await db.delete(documentVersionsTable).where(eq(documentVersionsTable.recordId, recordIds[0]!));
    });
    const missingVersion = await request(`/document-analyses/${jobId}`);
    assert.equal(missingVersion.status, 200);
    assert.equal(missingVersion.data.sourceUnavailable, true);
    assert.equal(missingVersion.data.result, null);

    const retryJob = await request("/document-analyses", "POST", {
      idempotencyKey: randomUUID(),
      analysisType: "summary",
      sourceRecordIds: [recordIds[1]],
    });
    assert.equal(retryJob.status, 202);
    jobIds.push(retryJob.data.id);
    await runInWorkspace({ userId: operator.id, workspaceId }, async () => {
      await db.update(documentAnalysisJobsTable).set({
        status: "retry_needed",
        attemptCount: 1,
        errorMessage: "Analiza została przerwana.",
      }).where(eq(documentAnalysisJobsTable.id, retryJob.data.id));
    });
    const retried = await request(`/document-analyses/${retryJob.data.id}/retry`, "POST");
    assert.equal(retried.status, 202);
    assert.equal(retried.data.status, "pending");
    await runInWorkspace({ userId: operator.id, workspaceId }, async () => {
      await db.update(documentAnalysisJobsTable).set({ status: "completed" })
        .where(eq(documentAnalysisJobsTable.id, retryJob.data.id));
    });

    const viewerJob = await request("/document-analyses", "POST", {
      idempotencyKey: randomUUID(),
      analysisType: "summary",
      sourceRecordIds: [recordIds[2]],
    }, viewer);
    assert.equal(viewerJob.status, 202, JSON.stringify(viewerJob.data));
    jobIds.push(viewerJob.data.id);
    const viewerJobSnapshot = await runInWorkspace({ userId: viewer.id, workspaceId }, async () => {
      const [job] = await db.select().from(documentAnalysisJobsTable).where(eq(documentAnalysisJobsTable.id, viewerJob.data.id));
      return job!;
    });
    await db.update(workspaceAccessRulesTable).set({
      grants: [{ kind: "user", id: operator.id, write: false }],
    }).where(eq(workspaceAccessRulesTable.id, accessRuleId!));
    await assert.rejects(
      runInWorkspace({ userId: viewer.id, workspaceId }, () => assertCurrentSourceAccess(viewerJobSnapshot)),
      /no longer accessible/,
    );
    const revoked = await request(`/document-analyses/${viewerJob.data.id}`, "GET", undefined, viewer);
    assert.equal(revoked.status, 404, JSON.stringify(revoked.data));
    await createDocumentAnalysisQueuePump({ ownerId: viewer.id, workspaceId })();
    let revokedJobWasParked = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const status = await workspaceContext.exit(async () => {
        const [job] = await db.select({ status: documentAnalysisJobsTable.status })
          .from(documentAnalysisJobsTable)
          .where(eq(documentAnalysisJobsTable.id, viewerJob.data.id))
          .limit(1);
        return job?.status;
      });
      if (status === "retry_needed") {
        revokedJobWasParked = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(revokedJobWasParked, "revoked-source jobs must leave the pending queue without exposing their result");
  } catch (error) {
    console.error("Document analysis route test failed:", error);
    throw error;
  } finally {
    server.close();
    await once(server, "close");
    if (jobIds.length) {
      const deletedJobs = await workspaceContext.exit(async () =>
        db.delete(documentAnalysisJobsTable)
          .where(inArray(documentAnalysisJobsTable.id, jobIds))
          .returning({ id: documentAnalysisJobsTable.id }),
      );
      assert.equal(deletedJobs.length, jobIds.length, "test analysis jobs must be removed");
    }
    await runInWorkspace({ userId: admin.id, workspaceId }, async () => {
      const workspaceRecordIds = (await db.select({ id: recordsTable.id })
        .from(recordsTable).where(eq(recordsTable.workspaceId, workspaceId))).map((record) => record.id);
      const cleanupRecordIds = [...new Set([...recordIds, ...createdRecordIds, ...workspaceRecordIds])];
      const workspaceCaseIds = (await db.select({ id: casesTable.id })
        .from(casesTable).where(eq(casesTable.workspaceId, workspaceId))).map((item) => item.id);
      if (cleanupRecordIds.length || workspaceCaseIds.length) {
        await db.delete(discussionCommentsTable).where(and(
          eq(discussionCommentsTable.entityType, "case"),
          eq(discussionCommentsTable.entityId, caseId),
        ));
        if (cleanupRecordIds.length) {
          await db.delete(recordHistoryTable).where(inArray(recordHistoryTable.recordId, cleanupRecordIds));
          await db.delete(documentVersionsTable).where(inArray(documentVersionsTable.recordId, cleanupRecordIds));
        }
        if (workspaceCaseIds.length) await db.delete(caseLinksTable).where(inArray(caseLinksTable.caseId, workspaceCaseIds));
        const deletedRecords = cleanupRecordIds.length
          ? await db.delete(recordsTable)
            .where(inArray(recordsTable.id, cleanupRecordIds))
            .returning({ id: recordsTable.id })
          : [];
        assert.equal(deletedRecords.length, cleanupRecordIds.length, "test records must be removed");
        if (workspaceCaseIds.length) await db.delete(casesTable).where(inArray(casesTable.id, workspaceCaseIds));
      }
    });
    if (accessRuleId !== null) await db.delete(workspaceAccessRulesTable).where(eq(workspaceAccessRulesTable.id, accessRuleId));
    await db.delete(workspaceMembersTable).where(eq(workspaceMembersTable.workspaceId, workspaceId));
    await db.delete(workspacesTable).where(eq(workspacesTable.id, workspaceId));
    await db.delete(usersTable).where(inArray(usersTable.id, users.map((user) => user.id)));
    await pool.end();
  }
});
