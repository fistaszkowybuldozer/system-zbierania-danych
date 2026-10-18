import { createHash, randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import multer from "multer";
import { and, desc, eq, lt } from "drizzle-orm";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  ocrJobsTable,
  recordSourceAttachmentsTable,
} from "@workspace/db/schema";
import { requireAuth, requireRole } from "../middlewares/auth";
import { logger } from "../lib/logger";
import {
  deletePrivateSourceImage,
  persistSourceImage,
  streamPrivateSourceImage,
} from "../lib/sourceAttachmentStorage";
import { OCR_MAX_ATTEMPTS, pumpOcrQueue } from "../lib/ocrJobWorker";

const router: IRouter = Router();
const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
const uuidSchema = z.string().uuid();

function scheduleOcrQueuePump() {
  void pumpOcrQueue().catch((error) => {
    logger.error({ err: error }, "OCR queue pump failed after request");
  });
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(Object.assign(new Error("Unsupported file type"), { code: "UNSUPPORTED_TYPE" }));
    }
  },
});

type PublicJob = {
  id: string;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  attachmentId: string;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function publicJob(job: typeof ocrJobsTable.$inferSelect): PublicJob {
  return {
    id: job.id,
    status: job.status,
    attemptCount: job.attemptCount,
    maxAttempts: OCR_MAX_ATTEMPTS,
    attachmentId: job.attachmentId,
    errorMessage: job.errorMessage,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

function handleUploadError(err: unknown, res: import("express").Response): boolean {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({
        error: `Plik jest za duży. Maksymalny rozmiar to ${MAX_FILE_SIZE_BYTES / 1024 / 1024} MB.`,
      });
    } else {
      res.status(400).json({ error: `Błąd przesyłania pliku: ${err.message}` });
    }
    return true;
  }
  if ((err as { code?: string } | null)?.code === "UNSUPPORTED_TYPE") {
    res.status(415).json({ error: "Nieobsługiwany format pliku. Dozwolone: JPEG, PNG, WebP." });
    return true;
  }
  return false;
}

async function findByIdempotencyKey(ownerId: string, key: string) {
  const [job] = await db
    .select()
    .from(ocrJobsTable)
    .where(
      and(
        eq(ocrJobsTable.ownerId, ownerId),
        eq(ocrJobsTable.idempotencyKey, key),
      ),
    )
    .limit(1);
  return job;
}

// Upload returns immediately with a durable job; the worker performs the
// potentially slow provider request after the response has been sent.
router.post(
  "/ocr",
  requireAuth,
  requireRole(["administrator", "operator"]),
  (req, res, next) => {
    upload.single("image")(req, res, (err) => {
      if (!err) return next();
      if (!handleUploadError(err, res)) next(err);
    });
  },
  async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: "Pole 'image' jest wymagane." });
      return;
    }
    const idempotencyKey =
      (typeof req.body?.idempotencyKey === "string" && req.body.idempotencyKey) ||
      req.get("Idempotency-Key") ||
      "";
    if (!uuidSchema.safeParse(idempotencyKey).success) {
      res.status(400).json({ error: "Wymagany jest poprawny nagłówek Idempotency-Key." });
      return;
    }

    const ownerId = req.userId!;
    const imageSha256 = createHash("sha256").update(req.file.buffer).digest("hex");
    try {
      const existing = await findByIdempotencyKey(ownerId, idempotencyKey);
      if (existing) {
        if (existing.imageSha256 !== imageSha256) {
          res.status(409).json({ error: "Klucz żądania został już użyty dla innego zdjęcia." });
          return;
        }
        res.status(202).json(publicJob(existing));
        return;
      }

      const attachment = await persistSourceImage({
        buffer: req.file.buffer,
        contentType: req.file.mimetype,
        fileName: req.file.originalname,
        ownerId,
      });
      const jobId = randomUUID();
      try {
        const job = await db.transaction(async (tx) => {
          await tx.insert(recordSourceAttachmentsTable).values(attachment);
          const [created] = await tx
            .insert(ocrJobsTable)
            .values({
              id: jobId,
              ownerId,
              attachmentId: attachment.id,
              idempotencyKey,
              imageSha256,
              status: "pending",
              attemptCount: 0,
            })
            .returning();
          return created;
        });
        res.status(202).json(publicJob(job));
        scheduleOcrQueuePump();
      } catch (error) {
        await deletePrivateSourceImage(attachment.objectPath).catch((cleanupError) => {
          logger.error({ err: cleanupError, attachmentId: attachment.id }, "OCR upload cleanup failed");
        });
        const raced = await findByIdempotencyKey(ownerId, idempotencyKey);
        if (raced) {
          if (raced.imageSha256 !== imageSha256) {
            res.status(409).json({ error: "Klucz żądania został już użyty dla innego zdjęcia." });
          } else {
            res.status(202).json(publicJob(raced));
          }
          return;
        }
        throw error;
      }
    } catch (error) {
      logger.error({ err: error, ownerId }, "OCR job could not be created");
      if (!res.headersSent) {
        res.status(503).json({ error: "Nie udało się zachować zdjęcia i utworzyć zadania OCR. Spróbuj ponownie." });
      }
    }
  },
);

router.get(
  "/ocr/jobs",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const jobs = await db
      .select()
      .from(ocrJobsTable)
      .where(eq(ocrJobsTable.ownerId, req.userId!))
      .orderBy(desc(ocrJobsTable.createdAt))
      .limit(20);
    res.json(jobs.map(publicJob));
  },
);

router.get(
  "/ocr/jobs/:jobId",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const parsedId = uuidSchema.safeParse(req.params.jobId);
    if (!parsedId.success) {
      res.status(400).json({ error: "Nieprawidłowy identyfikator zadania." });
      return;
    }
    const [job] = await db
      .select()
      .from(ocrJobsTable)
      .where(
        and(
          eq(ocrJobsTable.id, parsedId.data),
          eq(ocrJobsTable.ownerId, req.userId!),
        ),
      )
      .limit(1);
    if (!job) {
      res.status(404).json({ error: "Nie znaleziono zadania OCR." });
      return;
    }
    res.json({ ...publicJob(job), result: job.result });
  },
);

router.get(
  "/ocr/jobs/:jobId/image",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const parsedId = uuidSchema.safeParse(req.params.jobId);
    if (!parsedId.success) {
      res.status(400).json({ error: "Nieprawidłowy identyfikator zadania." });
      return;
    }
    const [job] = await db
      .select({
        attachmentId: ocrJobsTable.attachmentId,
      })
      .from(ocrJobsTable)
      .where(
        and(
          eq(ocrJobsTable.id, parsedId.data),
          eq(ocrJobsTable.ownerId, req.userId!),
        ),
      )
      .limit(1);
    if (!job) {
      res.status(404).json({ error: "Nie znaleziono zadania OCR." });
      return;
    }
    const [attachment] = await db
      .select()
      .from(recordSourceAttachmentsTable)
      .where(
        and(
          eq(recordSourceAttachmentsTable.id, job.attachmentId),
          eq(recordSourceAttachmentsTable.ownerId, req.userId!),
        ),
      )
      .limit(1);
    if (!attachment) {
      res.status(404).json({ error: "Oryginalne zdjęcie nie jest już dostępne." });
      return;
    }
    try {
      const found = await streamPrivateSourceImage(
        attachment.objectPath,
        attachment.fileName,
        res,
      );
      if (!found && !res.headersSent) {
        res.status(404).json({ error: "Oryginalne zdjęcie nie jest już dostępne." });
      }
    } catch (error) {
      logger.error({ err: error, jobId: parsedId.data }, "OCR source image could not be read");
      if (!res.headersSent) res.status(503).json({ error: "Nie udało się wczytać oryginalnego zdjęcia." });
    }
  },
);

router.post(
  "/ocr/jobs/:jobId/retry",
  requireAuth,
  requireRole(["administrator", "operator"]),
  async (req, res) => {
    const parsedId = uuidSchema.safeParse(req.params.jobId);
    if (!parsedId.success) {
      res.status(400).json({ error: "Nieprawidłowy identyfikator zadania." });
      return;
    }
    const ownerId = req.userId!;
    const [retried] = await db
      .update(ocrJobsTable)
      .set({
        status: "pending",
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(ocrJobsTable.id, parsedId.data),
          eq(ocrJobsTable.ownerId, ownerId),
          eq(ocrJobsTable.status, "retry_needed"),
          // Retry never increases the budget beyond the fixed total attempts.
          // The worker atomically increments this value when claiming a job.
          lt(ocrJobsTable.attemptCount, OCR_MAX_ATTEMPTS),
        ),
      )
      .returning();
    if (retried) {
      res.status(202).json(publicJob(retried));
      scheduleOcrQueuePump();
      return;
    }

    const [current] = await db
      .select()
      .from(ocrJobsTable)
      .where(
        and(
          eq(ocrJobsTable.id, parsedId.data),
          eq(ocrJobsTable.ownerId, ownerId),
        ),
      )
      .limit(1);
    if (!current) {
      res.status(404).json({ error: "Nie znaleziono zadania OCR." });
      return;
    }
    if (current.status === "retry_needed" && current.attemptCount >= OCR_MAX_ATTEMPTS) {
      res.status(409).json({
        error: "Wykorzystano limit prób. Możesz nadal poprawić dane ręcznie.",
        ...publicJob(current),
      });
      return;
    }
    res.status(200).json(publicJob(current));
  },
);

export default router;
