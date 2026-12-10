import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { and, eq, sql, lt } from "drizzle-orm";
import { z } from "zod";
import { db, recordPermissionSql } from "@workspace/db";
import {
  aiFieldExtractionJobsTable,
  documentVersionsTable,
  objectTypesTable,
  objectTypeVersionsTable,
  recordSourceAttachmentsTable,
  recordsTable,
} from "@workspace/db/schema";
import {
  CreateRecordFieldExtractionBody as FieldExtractionBody,
  CreateRecordFieldExtractionParams,
  GetFieldExtractionJobParams,
  GetFieldExtractionJobResponse,
  RetryFieldExtractionJobParams,
  RetryFieldExtractionJobResponse,
} from "@workspace/api-zod";
import { validateDefinition, type FormDefinition } from "@workspace/api-client-react/forms";
import { requireRole } from "../middlewares/auth";
import {
  FIELD_EXTRACTION_MAX_ATTEMPTS,
  FIELD_EXTRACTION_MAX_BYTES,
  pumpFieldExtractionQueue,
} from "../lib/fieldExtractionWorker";
import { logger } from "../lib/logger";

const router: IRouter = Router();
const writers = requireRole(["administrator", "operator"]);
const uuid = z.string().uuid();
const supportedTypes = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

function view(job: typeof aiFieldExtractionJobsTable.$inferSelect) {
  return {
    id: job.id,
    status: job.status,
    attemptCount: job.attemptCount,
    maxAttempts: FIELD_EXTRACTION_MAX_ATTEMPTS,
    recordId: job.recordId,
    recordVersion: job.recordVersion,
    sourceVersionId: job.sourceVersionId,
    objectTypeId: job.objectTypeId,
    schemaVersion: job.schemaVersion,
    errorMessage: job.errorMessage,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

function schedulePump() {
  void pumpFieldExtractionQueue().catch((error) => {
    logger.error({ err: error }, "AI field extraction queue pump failed after request");
  });
}

router.post(
  "/records/:id/attachments/:versionId/field-extractions",
  writers,
  async (req, res): Promise<void> => {
    const params = CreateRecordFieldExtractionParams.safeParse(req.params);
    const body = FieldExtractionBody.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({ error: "Nieprawidłowy rekord, wersja dokumentu lub formularz." });
      return;
    }
    const headerKey = req.get("Idempotency-Key");
    const key = z.string().uuid().safeParse(headerKey);
    if (!key.success || key.data !== body.data.idempotencyKey) {
      res.status(400).json({ error: "Wymagany jest zgodny, poprawny klucz ponowienia." });
      return;
    }

    const [existing] = await db.select().from(aiFieldExtractionJobsTable).where(and(
      eq(aiFieldExtractionJobsTable.ownerId, req.userId!),
      eq(aiFieldExtractionJobsTable.idempotencyKey, key.data),
    )).limit(1);
    if (existing) {
      if (
        existing.recordId !== params.data.id ||
        existing.sourceVersionId !== params.data.versionId ||
        existing.objectTypeId !== body.data.objectTypeId ||
        existing.schemaVersion !== body.data.schemaVersion
      ) {
        res.status(409).json({ error: "Klucz ponowienia został już użyty dla innego dokumentu lub formularza." });
        return;
      }
      res.status(202).json(RetryFieldExtractionJobResponse.parse(view(existing)));
      return;
    }

    const [record] = await db.select().from(recordsTable).where(and(
      eq(recordsTable.id, params.data.id),
      sql.raw(recordPermissionSql('"records".id', true)),
    )).limit(1);
    if (!record) {
      res.status(404).json({ error: "Nie znaleziono dokumentu lub brak do niego dostępu." });
      return;
    }

    const [version] = await db.select().from(documentVersionsTable).where(and(
      eq(documentVersionsTable.id, params.data.versionId),
      eq(documentVersionsTable.recordId, record.id),
      eq(documentVersionsTable.status, "ready"),
    )).limit(1);
    const [legacy] = version ? [] : await db.select().from(recordSourceAttachmentsTable).where(and(
      eq(recordSourceAttachmentsTable.id, params.data.versionId),
      eq(recordSourceAttachmentsTable.recordId, record.id),
    )).limit(1);
    const source = version ?? legacy;
    if (!source) {
      res.status(404).json({ error: "Wybrana wersja dokumentu nie jest dostępna." });
      return;
    }
    if (!supportedTypes.has(source.contentType)) {
      res.status(415).json({ error: "AI obsługuje pliki PDF, JPEG, PNG i WebP." });
      return;
    }
    if (source.size < 1 || source.size > FIELD_EXTRACTION_MAX_BYTES) {
      res.status(413).json({ error: `Dokument przekracza limit ${FIELD_EXTRACTION_MAX_BYTES / 1024 / 1024} MB.` });
      return;
    }
    if (source.contentType === "application/pdf" && params.data.versionId === legacy?.id) {
      res.status(415).json({ error: "Historyczne załączniki OCR muszą być obrazami." });
      return;
    }

    const [type] = await db.select().from(objectTypesTable).where(eq(objectTypesTable.id, body.data.objectTypeId)).limit(1);
    const [formVersion] = await db.select().from(objectTypeVersionsTable).where(and(
      eq(objectTypeVersionsTable.typeId, body.data.objectTypeId),
      eq(objectTypeVersionsTable.version, body.data.schemaVersion),
      eq(objectTypeVersionsTable.status, "published"),
    )).limit(1);
    const preservesPinnedSchema =
      record.typedObject?.typeId === body.data.objectTypeId &&
      record.typedObject?.schemaVersion === body.data.schemaVersion;
    if (!type || (type.retired && !preservesPinnedSchema) || !formVersion) {
      res.status(400).json({ error: "Wybierz aktywny typ i opublikowaną wersję formularza." });
      return;
    }
    const definition = formVersion.definition as FormDefinition;
    try {
      validateDefinition(definition);
    } catch {
      res.status(400).json({ error: "Opublikowany formularz ma nieprawidłową definicję." });
      return;
    }
    if (definition.fields.length > 30) {
      res.status(400).json({ error: "Analiza obsługuje formularze zawierające maksymalnie 30 pól." });
      return;
    }

    const jobId = randomUUID();
    try {
      const [job] = await db.insert(aiFieldExtractionJobsTable).values({
        id: jobId,
        ownerId: req.userId!,
        recordId: record.id,
        recordVersion: record.version,
        sourceVersionId: params.data.versionId,
        sourceIsLegacy: legacy ? 1 : 0,
        sourceSha256: version?.sha256 ?? null,
        objectTypeId: type.id,
        schemaVersion: formVersion.version,
        definitionSnapshot: definition,
        idempotencyKey: key.data,
        status: "pending",
        attemptCount: 0,
      }).returning();
      res.status(202).json(RetryFieldExtractionJobResponse.parse(view(job)));
      schedulePump();
    } catch (error) {
      const [raced] = await db.select().from(aiFieldExtractionJobsTable).where(and(
        eq(aiFieldExtractionJobsTable.ownerId, req.userId!),
        eq(aiFieldExtractionJobsTable.idempotencyKey, key.data),
      )).limit(1);
      if (raced) {
        if (
          raced.recordId !== params.data.id ||
          raced.sourceVersionId !== params.data.versionId ||
          raced.objectTypeId !== body.data.objectTypeId ||
          raced.schemaVersion !== body.data.schemaVersion
        ) {
          res.status(409).json({ error: "Klucz ponowienia został już użyty dla innego dokumentu lub formularza." });
          return;
        }
        res.status(202).json(RetryFieldExtractionJobResponse.parse(view(raced)));
        return;
      }
      throw error;
    }
  },
);

router.get(
  "/field-extractions/:jobId",
  async (req, res): Promise<void> => {
    const params = GetFieldExtractionJobParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: "Nieprawidłowy identyfikator analizy." });
      return;
    }
    const [job] = await db.select().from(aiFieldExtractionJobsTable).where(and(
      eq(aiFieldExtractionJobsTable.id, params.data.jobId),
      eq(aiFieldExtractionJobsTable.ownerId, req.userId!),
    )).limit(1);
    if (!job) {
      res.status(404).json({ error: "Nie znaleziono analizy lub brak dostępu do dokumentu." });
      return;
    }
    res.json(GetFieldExtractionJobResponse.parse({
      ...view(job),
      result: job.result,
    }));
  },
);

router.post(
  "/field-extractions/:jobId/retry",
  writers,
  async (req, res): Promise<void> => {
    const params = RetryFieldExtractionJobParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: "Nieprawidłowy identyfikator analizy." });
      return;
    }
    const [retried] = await db.update(aiFieldExtractionJobsTable).set({
      status: "pending",
      result: null,
      errorMessage: null,
      updatedAt: new Date(),
    }).where(and(
      eq(aiFieldExtractionJobsTable.id, params.data.jobId),
      eq(aiFieldExtractionJobsTable.ownerId, req.userId!),
      eq(aiFieldExtractionJobsTable.status, "retry_needed"),
      lt(aiFieldExtractionJobsTable.attemptCount, FIELD_EXTRACTION_MAX_ATTEMPTS),
    )).returning();
    if (retried) {
      res.status(202).json(RetryFieldExtractionJobResponse.parse(view(retried)));
      schedulePump();
      return;
    }
    const [current] = await db.select().from(aiFieldExtractionJobsTable).where(and(
      eq(aiFieldExtractionJobsTable.id, params.data.jobId),
      eq(aiFieldExtractionJobsTable.ownerId, req.userId!),
    )).limit(1);
    if (!current) {
      res.status(404).json({ error: "Nie znaleziono analizy lub brak dostępu do dokumentu." });
      return;
    }
    if (current.status === "retry_needed" && current.attemptCount >= FIELD_EXTRACTION_MAX_ATTEMPTS) {
      res.status(409).json({ error: "Wykorzystano limit prób analizy.", ...view(current) });
      return;
    }
    res.status(200).json(RetryFieldExtractionJobResponse.parse(view(current)));
  },
);

export default router;
