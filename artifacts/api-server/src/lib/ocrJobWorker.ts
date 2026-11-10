import OpenAI from "openai";
import { and, eq, lt, lte, sql } from "drizzle-orm";
import { db, runInWorkspace, workspaceContext, workspaceMembersTable } from "@workspace/db";
import {
  ocrJobsTable,
  recordSourceAttachmentsTable,
  type OcrJobResult,
} from "@workspace/db/schema";
import { logger } from "./logger";
import { readPrivateSourceImage } from "./sourceAttachmentStorage";
import { z } from "zod";

export const OCR_MAX_ATTEMPTS = 3;
export const OCR_CONCURRENCY = 2;
const STALE_JOB_AFTER_MS = 10 * 60 * 1000;
const OCR_CLAIM_LOCK_NAMESPACE = 0x4f4352;
const OCR_CLAIM_LOCK_KEY = 1;
const OCR_SYSTEM_PROMPT = `Jesteś asystentem OCR i klasyfikacji dokumentów. Przeanalizuj obraz i zwróć:
- title: krótki proponowany tytuł dokumentu (max 100 znaków)
- content: pełna rozpoznana treść tekstowa z obrazu
- suggestedTags: lista 1-5 słów kluczowych sugerujących kategorie (np. "Faktura", "Zamówienie", "Raport", "Projekt", "Klient")

Odpowiedz WYŁĄCZNIE poprawnym JSON-em bez żadnego dodatkowego tekstu.`;

const ocrResultSchema = z.object({
  title: z.string(),
  content: z.string(),
  suggestedTags: z.array(z.string()),
});

function getOpenAIClient(): OpenAI {
  const baseURL = process.env["AI_INTEGRATIONS_OPENAI_BASE_URL"];
  const apiKey = process.env["AI_INTEGRATIONS_OPENAI_API_KEY"];
  if (!baseURL || !apiKey) {
    throw new Error("OCR AI integration is not configured");
  }
  return new OpenAI({ apiKey, baseURL, timeout: 60_000, maxRetries: 0 });
}

function getRetryMessage(error: unknown): string {
  const status = (error as { status?: number } | null)?.status;
  if (status === 429) return "Limit zapytań AI został przekroczony. Możesz ponowić analizę.";
  return "Analiza nie powiodła się. Oryginalne zdjęcie jest zachowane — ponów próbę albo popraw dane ręcznie.";
}

async function processClaimedJob(job: typeof ocrJobsTable.$inferSelect) {
  try {
    const [member] = await db.select().from(workspaceMembersTable)
      .where(and(eq(workspaceMembersTable.userId, job.ownerId), eq(workspaceMembersTable.workspaceId, job.workspaceId)));
    if (!member || !["administrator", "operator"].includes(member.role)) throw new Error("Workspace access revoked");
    const [attachment] = await db
      .select()
      .from(recordSourceAttachmentsTable)
      .where(
        and(
          eq(recordSourceAttachmentsTable.id, job.attachmentId),
          eq(recordSourceAttachmentsTable.ownerId, job.ownerId),
        ),
      )
      .limit(1);
    if (!attachment) throw new Error("OCR source image is missing");

    const image = await readPrivateSourceImage(attachment.objectPath);
    const response = await getOpenAIClient().chat.completions.create({
      model: "gpt-4o",
      max_tokens: 2048,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: {
                url: `data:${attachment.contentType};base64,${image.toString("base64")}`,
                detail: "high",
              },
            },
            { type: "text", text: OCR_SYSTEM_PROMPT },
          ],
        },
      ],
    });

    const raw = response.choices[0]?.message?.content ?? "";
    const jsonText = raw.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();
    const result: OcrJobResult = ocrResultSchema.parse(JSON.parse(jsonText));
    await db
      .update(ocrJobsTable)
      .set({
        status: "completed",
        result,
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(ocrJobsTable.id, job.id),
          eq(ocrJobsTable.status, "processing"),
        ),
      );
  } catch (error) {
    logger.error({ err: error, jobId: job.id }, "OCR job processing failed");
    await db
      .update(ocrJobsTable)
      .set({
        status: "retry_needed",
        errorMessage: getRetryMessage(error),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(ocrJobsTable.id, job.id),
          eq(ocrJobsTable.status, "processing"),
        ),
      );
  }
}

export function createOcrQueuePump(): () => Promise<void> {
  let pumping = false;
  const activeJobs = new Set<string>();

  return async function pump(): Promise<void> {
    if (pumping || activeJobs.size >= OCR_CONCURRENCY) return;
    pumping = true;
    try {
      const claimedJobs = await db.transaction(async (tx) => {
        // Serialize claims across API instances. The transaction lock is
        // released only after the selected rows have changed to processing.
        await tx.execute(
          sql`select pg_advisory_xact_lock(${OCR_CLAIM_LOCK_NAMESPACE}, ${OCR_CLAIM_LOCK_KEY})`,
        );

        const [processing] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(ocrJobsTable)
          .where(eq(ocrJobsTable.status, "processing"));
        const availableSlots = Math.min(
          OCR_CONCURRENCY - activeJobs.size,
          OCR_CONCURRENCY - processing.count,
        );
        if (availableSlots <= 0) return [];

        const pending = await tx
          .select({ id: ocrJobsTable.id })
          .from(ocrJobsTable)
          .where(eq(ocrJobsTable.status, "pending"))
          .orderBy(ocrJobsTable.createdAt)
          .limit(availableSlots);
        const claimed = [];

        for (const { id } of pending) {
          const [job] = await tx
            .update(ocrJobsTable)
            .set({
              status: "processing",
              attemptCount: sql`${ocrJobsTable.attemptCount} + 1`,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(ocrJobsTable.id, id),
                eq(ocrJobsTable.status, "pending"),
                lt(ocrJobsTable.attemptCount, OCR_MAX_ATTEMPTS),
              ),
            )
            .returning();
          if (job) claimed.push(job);
        }
        return claimed;
      });

      for (const job of claimedJobs) {
        activeJobs.add(job.id);
        void runInWorkspace({ userId: job.ownerId, workspaceId: job.workspaceId }, () => processClaimedJob(job))
          .catch((error) => {
            logger.error(
              { err: error, jobId: job.id },
              "OCR job state could not be updated",
            );
          })
          .finally(() => {
            activeJobs.delete(job.id);
            void pump().catch((error) => {
              logger.error(
                { err: error, jobId: job.id },
                "OCR queue pump failed after job completion",
              );
            });
          });
      }
    } finally {
      pumping = false;
    }
  };
}

const systemOcrPump = createOcrQueuePump();
export const pumpOcrQueue = () => workspaceContext.exit(systemOcrPump);

async function recoverStaleJobs() {
  const cutoff = new Date(Date.now() - STALE_JOB_AFTER_MS);
  const recovered = await db
    .update(ocrJobsTable)
    .set({
      status: "retry_needed",
      errorMessage:
        "Analiza została przerwana. Oryginalne zdjęcie jest zachowane — ponów próbę albo popraw dane ręcznie.",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(ocrJobsTable.status, "processing"),
        lte(ocrJobsTable.updatedAt, cutoff),
      ),
    )
    .returning({ id: ocrJobsTable.id });
  if (recovered.length > 0) {
    logger.warn({ count: recovered.length }, "Recovered stale OCR jobs");
  }
}

export function startOcrJobWorker(): () => void {
  const tick = async () => {
    try {
      await recoverStaleJobs();
      await pumpOcrQueue();
    } catch (error) {
      logger.error({ err: error }, "OCR job worker poll failed");
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), 5_000);
  timer.unref();
  return () => clearInterval(timer);
}
