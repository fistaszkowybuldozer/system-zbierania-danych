import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { and, arrayContains, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { db, recordPermissionSql } from "@workspace/db";
import {
  casesTable,
  caseLinksTable,
  documentAnalysisJobsTable,
  documentVersionsTable,
  discussionCommentsTable,
  recordHistoryTable,
  recordsTable,
  type DocumentAnalysisJob,
  type DocumentAnalysisSourceSnapshot,
} from "@workspace/db/schema";
import {
  CreateDocumentAnalysisBody,
  GetDocumentAnalysisParams,
  GetDocumentAnalysisResponse,
  ListDocumentAnalysesQueryParams,
  ListDocumentAnalysesResponse,
  RetryDocumentAnalysisParams,
  SaveDocumentAnalysisBody,
  SaveDocumentAnalysisParams,
  SaveDocumentAnalysisResponse,
} from "@workspace/api-zod";
import { requireRole } from "../middlewares/auth";
import {
  DOCUMENT_ANALYSIS_DAILY_LIMIT,
  DOCUMENT_ANALYSIS_MAX_ATTEMPTS,
  DOCUMENT_ANALYSIS_MAX_CONTEXT_CHARS,
  DOCUMENT_ANALYSIS_MAX_SOURCE_CHARS,
  DOCUMENT_ANALYSIS_MAX_SOURCES,
  pumpDocumentAnalysisQueue,
} from "../lib/documentAnalysisWorker";
import { formatDocumentAnalysisResult } from "../lib/document-analysis";
import { recordActivityWriteLock } from "../lib/record-activity-lock";
import { logger } from "../lib/logger";

const router: IRouter = Router();
const ANALYSIS_LIMIT_LOCK_NAMESPACE = 0x44414e;
const ANALYSIS_LIMIT_LOCK_KEY = 2;
const writers = requireRole(["administrator", "operator"]);

class DocumentAnalysisError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const fail = (status: number, message: string): never => {
  throw new DocumentAnalysisError(status, message);
};

function schedulePump() {
  void pumpDocumentAnalysisQueue().catch((error) => {
    logger.error({ err: error }, "Document analysis queue pump failed after request");
  });
}

async function currentSourceState(job: DocumentAnalysisJob) {
  const currentRecords = await db.select({
    id: recordsTable.id,
    version: recordsTable.version,
  }).from(recordsTable).where(and(
    inArray(recordsTable.id, job.sourceRecordIds),
    sql.raw(recordPermissionSql('"records".id', false)),
  ));
  const currentById = new Map(currentRecords.map((record) => [record.id, record]));
  const publicSources = [];
  let stale = false;
  let sourceUnavailable = false;
  for (const source of job.sources) {
    const current = currentById.get(source.recordId);
    let sourceStale = !current || current.version !== source.recordVersion;
    if (!current) sourceUnavailable = true;
    if (source.versionId) {
      const [pinned] = await db.select({
        id: documentVersionsTable.id,
      }).from(documentVersionsTable).where(and(
        eq(documentVersionsTable.id, source.versionId),
        eq(documentVersionsTable.recordId, source.recordId),
        eq(documentVersionsTable.status, "ready"),
      )).limit(1);
      const [latest] = await db.select({
        id: documentVersionsTable.id,
      }).from(documentVersionsTable).where(and(
        eq(documentVersionsTable.recordId, source.recordId),
        eq(documentVersionsTable.status, "ready"),
      )).orderBy(desc(documentVersionsTable.version)).limit(1);
      if (!pinned) {
        sourceStale = true;
        sourceUnavailable = true;
      } else if (latest?.id !== source.versionId) {
        sourceStale = true;
      }
    }
    stale ||= sourceStale;
    publicSources.push({
      recordId: source.recordId,
      title: source.title,
      recordVersion: source.recordVersion,
      versionId: source.versionId,
      documentVersion: source.documentVersion,
      fileName: source.fileName,
      stale: sourceStale,
      truncated: source.truncated,
    });
  }
  return { publicSources, stale, sourceUnavailable };
}

async function view(job: DocumentAnalysisJob, includeResult: boolean) {
  const sourceState = await currentSourceState(job);
  return {
    id: job.id,
    analysisType: job.analysisType,
    caseId: job.caseId,
    status: job.status,
    attemptCount: job.attemptCount,
    maxAttempts: DOCUMENT_ANALYSIS_MAX_ATTEMPTS,
    question: job.question,
    sources: sourceState.publicSources,
    stale: sourceState.stale,
    sourceUnavailable: sourceState.sourceUnavailable,
    errorMessage: job.errorMessage,
    savedRecordId: job.savedRecordId,
    savedCommentId: job.savedCommentId,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    ...(includeResult
      ? { result: sourceState.sourceUnavailable ? null : job.result }
      : {}),
  };
}

async function getJob(jobId: string, ownerId: string) {
  const [job] = await db.select().from(documentAnalysisJobsTable).where(and(
    eq(documentAnalysisJobsTable.id, jobId),
    eq(documentAnalysisJobsTable.ownerId, ownerId),
  )).limit(1);
  return job;
}

router.post("/document-analyses", async (req, res): Promise<void> => {
  const parsed = CreateDocumentAnalysisBody.safeParse(req.body);
  if (!parsed.success || new Set(parsed.data?.sourceRecordIds ?? []).size !== parsed.data?.sourceRecordIds.length) {
    res.status(400).json({ error: "Nieprawidłowy typ analizy lub zestaw źródeł." });
    return;
  }
  const input = parsed.data;
  if (
    input.sourceRecordIds.length > DOCUMENT_ANALYSIS_MAX_SOURCES ||
    (input.analysisType === "compare" && input.sourceRecordIds.length < 2) ||
    (input.analysisType === "question" && !input.question?.trim())
  ) {
    res.status(400).json({ error: "Porównanie wymaga co najmniej dwóch źródeł, a odpowiedź — pytania." });
    return;
  }

  const prior = await db.select().from(documentAnalysisJobsTable).where(and(
    eq(documentAnalysisJobsTable.ownerId, req.userId!),
    eq(documentAnalysisJobsTable.idempotencyKey, input.idempotencyKey),
  )).limit(1);
  if (prior[0]) {
    const sameRequest = prior[0].analysisType === input.analysisType &&
      prior[0].caseId === (input.caseId ?? null) &&
      prior[0].sourceRecordIds.length === input.sourceRecordIds.length &&
      prior[0].sourceRecordIds.every((sourceId, index) => sourceId === input.sourceRecordIds[index]) &&
      prior[0].question === (input.question?.trim() || null);
    if (!sameRequest) {
      res.status(409).json({ error: "Klucz ponowienia został użyty dla innego zestawu źródeł." });
      return;
    }
    res.status(202).json(ListDocumentAnalysesResponse.element.parse(await view(prior[0], false)));
    return;
  }

  if (input.caseId != null) {
    const [caseRow] = await db.select({ id: casesTable.id }).from(casesTable)
      .where(eq(casesTable.id, input.caseId)).limit(1);
    const links = caseRow
      ? await db.select({ recordId: caseLinksTable.recordId }).from(caseLinksTable).where(and(
          eq(caseLinksTable.caseId, input.caseId),
          eq(caseLinksTable.kind, "document"),
        ))
      : [];
    if (!caseRow || input.sourceRecordIds.some((sourceId) => !links.some((link) => link.recordId === sourceId))) {
      res.status(404).json({ error: "Sprawa lub wybrane powiązane dokumenty są niedostępne." });
      return;
    }
  }

  const records = await db.select({
    id: recordsTable.id,
    title: recordsTable.title,
    content: recordsTable.content,
    version: recordsTable.version,
  }).from(recordsTable).where(and(
    inArray(recordsTable.id, input.sourceRecordIds),
    sql.raw(recordPermissionSql('"records".id', false)),
  ));
  if (records.length !== input.sourceRecordIds.length) {
    res.status(404).json({ error: "Co najmniej jedno wybrane źródło jest niedostępne." });
    return;
  }
  const byId = new Map(records.map((record) => [record.id, record]));
  let totalChars = 0;
  const sources: DocumentAnalysisSourceSnapshot[] = [];
  for (const sourceRecordId of input.sourceRecordIds) {
    const record = byId.get(sourceRecordId)!;
    const [latest] = await db.select().from(documentVersionsTable).where(and(
      eq(documentVersionsTable.recordId, record.id),
      eq(documentVersionsTable.status, "ready"),
    )).orderBy(desc(documentVersionsTable.version)).limit(1);
    const text = record.content.slice(0, DOCUMENT_ANALYSIS_MAX_SOURCE_CHARS);
    totalChars += text.length;
    sources.push({
      recordId: record.id,
      title: record.title,
      recordVersion: record.version,
      versionId: latest?.id ?? null,
      documentVersion: latest?.version ?? null,
      fileName: latest?.fileName ?? null,
      sha256: latest?.sha256 ?? null,
      text,
      truncated: record.content.length > DOCUMENT_ANALYSIS_MAX_SOURCE_CHARS,
    });
  }
  if (totalChars > DOCUMENT_ANALYSIS_MAX_CONTEXT_CHARS) {
    res.status(413).json({ error: "Wybrane teksty przekraczają łączny limit 40 000 znaków." });
    return;
  }

  const admission = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${ANALYSIS_LIMIT_LOCK_NAMESPACE}, ${ANALYSIS_LIMIT_LOCK_KEY})`);
    const [existing] = await tx.select().from(documentAnalysisJobsTable).where(and(
      eq(documentAnalysisJobsTable.ownerId, req.userId!),
      eq(documentAnalysisJobsTable.idempotencyKey, input.idempotencyKey),
    )).limit(1);
    if (existing) {
      const sameRequest = existing.analysisType === input.analysisType &&
        existing.caseId === (input.caseId ?? null) &&
        existing.sourceRecordIds.length === input.sourceRecordIds.length &&
        existing.sourceRecordIds.every((sourceId, index) => sourceId === input.sourceRecordIds[index]) &&
        existing.question === (input.question?.trim() || null);
      return { kind: sameRequest ? "existing" as const : "conflict" as const, job: existing };
    }
    const now = new Date();
    const [daily] = await tx.select({ count: sql<number>`count(*)::int` })
      .from(documentAnalysisJobsTable)
      .where(and(
        eq(documentAnalysisJobsTable.ownerId, req.userId!),
        gte(documentAnalysisJobsTable.createdAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)),
      ));
    const [active] = await tx.select({ count: sql<number>`count(*)::int` })
      .from(documentAnalysisJobsTable)
      .where(and(
        eq(documentAnalysisJobsTable.ownerId, req.userId!),
        inArray(documentAnalysisJobsTable.status, ["pending", "processing"]),
      ));
    if ((daily?.count ?? 0) >= DOCUMENT_ANALYSIS_DAILY_LIMIT || (active?.count ?? 0) >= 2) {
      return { kind: "limited" as const, job: null };
    }
    const [job] = await tx.insert(documentAnalysisJobsTable).values({
      id: randomUUID(),
      ownerId: req.userId!,
      idempotencyKey: input.idempotencyKey,
      caseId: input.caseId ?? null,
      sourceRecordIds: input.sourceRecordIds,
      sources,
      analysisType: input.analysisType,
      question: input.question?.trim() || null,
      status: "pending",
      attemptCount: 0,
    }).returning();
    return { kind: "created" as const, job };
  });
  if (admission.kind === "conflict") {
    res.status(409).json({ error: "Klucz ponowienia został użyty dla innego zestawu źródeł." });
    return;
  }
  if (admission.kind === "limited" || !admission.job) {
    res.status(429).json({ error: "Osiągnięto limit aktywnych lub dziennych analiz." });
    return;
  }
  res.status(202).json(ListDocumentAnalysesResponse.element.parse(await view(admission.job, false)));
  if (process.env.NODE_ENV !== "test") schedulePump();
});

router.get("/document-analyses", async (req, res): Promise<void> => {
  const query = ListDocumentAnalysesQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: "Nieprawidłowe filtry historii analiz." });
    return;
  }
  const conditions = [eq(documentAnalysisJobsTable.ownerId, req.userId!)];
  if (query.data.caseId) conditions.push(eq(documentAnalysisJobsTable.caseId, query.data.caseId));
  if (query.data.recordId) conditions.push(arrayContains(documentAnalysisJobsTable.sourceRecordIds, [query.data.recordId]));
  const rows = await db.select().from(documentAnalysisJobsTable)
    .where(and(...conditions))
    .orderBy(desc(documentAnalysisJobsTable.createdAt))
    .limit(query.data.limit);
  res.json(ListDocumentAnalysesResponse.parse(
    await Promise.all(rows.map((job) => view(job, false))),
  ));
});

router.get("/document-analyses/:jobId", async (req, res): Promise<void> => {
  const params = GetDocumentAnalysisParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Nieprawidłowy identyfikator analizy." });
    return;
  }
  const job = await getJob(params.data.jobId, req.userId!);
  if (!job) {
    res.status(404).json({ error: "Analiza jest niedostępna lub utracono dostęp do jej źródeł." });
    return;
  }
  res.json(GetDocumentAnalysisResponse.parse(await view(job, true)));
});

router.post("/document-analyses/:jobId/retry", async (req, res): Promise<void> => {
  const params = RetryDocumentAnalysisParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Nieprawidłowy identyfikator analizy." });
    return;
  }
  const [retried] = await db.update(documentAnalysisJobsTable).set({
    status: "pending",
    errorMessage: null,
    updatedAt: new Date(),
  }).where(and(
    eq(documentAnalysisJobsTable.id, params.data.jobId),
    eq(documentAnalysisJobsTable.ownerId, req.userId!),
    eq(documentAnalysisJobsTable.status, "retry_needed"),
    lt(documentAnalysisJobsTable.attemptCount, DOCUMENT_ANALYSIS_MAX_ATTEMPTS),
  )).returning();
  if (retried) {
    res.status(202).json(ListDocumentAnalysesResponse.element.parse(await view(retried, false)));
    if (process.env.NODE_ENV !== "test") schedulePump();
    return;
  }
  const current = await getJob(params.data.jobId, req.userId!);
  if (!current) {
    res.status(404).json({ error: "Analiza jest niedostępna lub utracono dostęp do jej źródeł." });
    return;
  }
  if (current.status === "retry_needed" && current.attemptCount >= DOCUMENT_ANALYSIS_MAX_ATTEMPTS) {
    res.status(409).json({ error: "Wykorzystano limit prób analizy." });
    return;
  }
  res.status(202).json(ListDocumentAnalysesResponse.element.parse(await view(current, false)));
});

router.post("/document-analyses/:jobId/save", writers, async (req, res): Promise<void> => {
  const params = SaveDocumentAnalysisParams.safeParse(req.params);
  const body = SaveDocumentAnalysisBody.safeParse(req.body);
  if (!params.success || !body.success) {
    res.status(400).json({ error: "Nieprawidłowe dane zapisu analizy." });
    return;
  }
  const job = await getJob(params.data.jobId, req.userId!);
  if (!job) {
    res.status(404).json({ error: "Analiza jest niedostępna lub utracono dostęp do jej źródeł." });
    return;
  }
  if (job.status !== "completed" || !job.result) {
    res.status(409).json({ error: "Można zapisać wyłącznie zakończoną analizę." });
    return;
  }
  if (body.data.kind === "case_note" && job.caseId === null) {
    res.status(409).json({ error: "Dołączenie notatki wymaga analizy uruchomionej w sprawie." });
    return;
  }
  const sourceState = await currentSourceState(job);
  if (sourceState.sourceUnavailable) {
    res.status(409).json({ error: "Nie można zapisać wyniku, ponieważ źródło lub jego wersja nie są już dostępne." });
    return;
  }
  const content = formatDocumentAnalysisResult(job.result, job.sources, 9_500);

  const saved = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(documentAnalysisJobsTable)
      .where(and(
        eq(documentAnalysisJobsTable.id, job.id),
        eq(documentAnalysisJobsTable.ownerId, req.userId!),
      )).for("update").limit(1);
    if (!locked) return null;
    if (locked.savedKind) {
      if (locked.savedKind !== body.data.kind) fail(409, "Wynik został już zapisany w innym miejscu.");
      return {
        kind: locked.savedKind as "record" | "case_note",
        recordId: locked.savedRecordId,
        commentId: locked.savedCommentId,
      };
    }
    if (locked.status !== "completed" || !locked.result) fail(409, "Analiza nie jest już dostępna.");
    if (body.data.kind === "record") {
      const title = body.data.title.trim() || "Ustalenia z analizy dokumentów";
      if (!title) fail(400, "Podaj tytuł nowego rekordu.");
      await tx.execute(recordActivityWriteLock);
      const [record] = await tx.insert(recordsTable).values({
        title,
        content,
        source: "api",
        createdBy: req.userId!,
      }).returning({ id: recordsTable.id, title: recordsTable.title });
      await tx.insert(recordHistoryTable).values({
        recordId: record.id,
        recordTitle: record.title,
        action: "created",
        changes: { content: { from: "", to: content } },
        tagIds: [],
        userId: req.userId!,
        createdAt: sql`clock_timestamp()`,
      });
      await tx.update(documentAnalysisJobsTable).set({
        savedKind: "record",
        savedRecordId: record.id,
        updatedAt: new Date(),
      }).where(eq(documentAnalysisJobsTable.id, job.id));
      return { kind: "record" as const, recordId: record.id, commentId: null };
    }
    const [comment] = await tx.insert(discussionCommentsTable).values({
      entityType: "case",
      entityId: locked.caseId!,
      parentId: null,
      authorId: req.userId!,
      content,
      clientRequestId: locked.id,
    }).onConflictDoNothing({
      target: [
        discussionCommentsTable.workspaceId,
        discussionCommentsTable.authorId,
        discussionCommentsTable.clientRequestId,
      ],
    }).returning({ id: discussionCommentsTable.id });
    let commentId = comment?.id;
    if (!commentId) {
      const [existing] = await tx.select({ id: discussionCommentsTable.id })
        .from(discussionCommentsTable).where(and(
          eq(discussionCommentsTable.authorId, req.userId!),
          eq(discussionCommentsTable.clientRequestId, locked.id),
        )).limit(1);
      commentId = existing?.id;
    }
    if (!commentId) throw new Error("Saved analysis note could not be recovered");
    await tx.update(documentAnalysisJobsTable).set({
      savedKind: "case_note",
      savedCommentId: commentId,
      updatedAt: new Date(),
    }).where(eq(documentAnalysisJobsTable.id, job.id));
    return { kind: "case_note" as const, recordId: null, commentId };
  });
  if (!saved) {
    res.status(404).json({ error: "Analiza jest niedostępna." });
    return;
  }
  res.json(SaveDocumentAnalysisResponse.parse(saved));
});

router.use((error: unknown, _req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) => {
  if (error instanceof DocumentAnalysisError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({ error: "Nieprawidłowe dane analizy." });
    return;
  }
  next(error);
});

export default router;
