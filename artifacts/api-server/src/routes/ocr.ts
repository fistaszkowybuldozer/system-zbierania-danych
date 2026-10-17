import { Router, type IRouter } from "express";
import multer from "multer";
import OpenAI from "openai";
import { requireAuth, requireRole } from "../middlewares/auth";
import { z } from "zod";
import { logger } from "../lib/logger";
import { db } from "@workspace/db";
import { recordSourceAttachmentsTable } from "@workspace/db/schema";
import {
  deletePrivateSourceImage,
  persistSourceImage,
} from "../lib/sourceAttachmentStorage";

const router: IRouter = Router();

const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(
        Object.assign(new Error("Unsupported file type"), { code: "UNSUPPORTED_TYPE" }),
      );
    }
  },
});

const ocrModelResponseSchema = z.object({
  title: z.string(),
  content: z.string(),
  suggestedTags: z.array(z.string()),
});

const ocrResponseSchema = ocrModelResponseSchema.extend({
  attachmentId: z.string().uuid(),
});

export type OcrResult = z.infer<typeof ocrResponseSchema>;

const SYSTEM_PROMPT = `Jesteś asystentem OCR i klasyfikacji dokumentów. Przeanalizuj obraz i zwróć:
- title: krótki proponowany tytuł dokumentu (max 100 znaków)
- content: pełna rozpoznana treść tekstowa z obrazu
- suggestedTags: lista 1-5 słów kluczowych sugerujących kategorie (np. "Faktura", "Zamówienie", "Raport", "Projekt", "Klient")

Odpowiedz WYŁĄCZNIE poprawnym JSON-em bez żadnego dodatkowego tekstu.`;

/**
 * Build an OpenAI client from environment variables.
 * Throws a descriptive error at request time if env vars are missing,
 * so the server can still start without them configured.
 */
function getOpenAIClient(): OpenAI {
  const baseURL = process.env["AI_INTEGRATIONS_OPENAI_BASE_URL"];
  const apiKey = process.env["AI_INTEGRATIONS_OPENAI_API_KEY"];
  if (!baseURL || !apiKey) {
    throw new Error(
      "AI integration env vars not set: AI_INTEGRATIONS_OPENAI_BASE_URL and AI_INTEGRATIONS_OPENAI_API_KEY are required for OCR.",
    );
  }
  return new OpenAI({ apiKey, baseURL });
}

// POST /ocr — upload image and extract text via GPT-4o Vision
router.post(
  "/ocr",
  requireAuth,
  requireRole(["administrator", "operator"]),
  (req, res, next) => {
    upload.single("image")(req, res, (err) => {
      if (!err) return next();

      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return void res.status(413).json({
            error: `Plik jest za duży. Maksymalny rozmiar to ${MAX_FILE_SIZE_BYTES / 1024 / 1024} MB.`,
          });
        }
        return void res.status(400).json({ error: `Błąd przesyłania pliku: ${err.message}` });
      }

      const anyErr = err as { code?: string; message?: string };
      if (anyErr?.code === "UNSUPPORTED_TYPE") {
        return void res.status(415).json({
          error: "Nieobsługiwany format pliku. Dozwolone: JPEG, PNG, WebP.",
        });
      }

      next(err);
    });
  },
  async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: "Pole 'image' jest wymagane." });
      return;
    }

    // Build client lazily so missing env vars return 503, not crash the server
    let openai: OpenAI;
    try {
      openai = getOpenAIClient();
    } catch (err) {
      logger.error({ err }, "OCR: AI integration not configured");
      res.status(503).json({
        error: "Integracja AI nie jest skonfigurowana. Skontaktuj się z administratorem.",
      });
      return;
    }

    const base64Image = req.file.buffer.toString("base64");
    const mimeType = req.file.mimetype as "image/jpeg" | "image/png" | "image/webp";

    let raw: string;
    try {
      const response = await openai.chat.completions.create({
        model: "gpt-4o",
        max_tokens: 2048,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image_url",
                image_url: {
                  url: `data:${mimeType};base64,${base64Image}`,
                  detail: "high",
                },
              },
              {
                type: "text",
                text: SYSTEM_PROMPT,
              },
            ],
          },
        ],
      });

      raw = response.choices[0]?.message?.content ?? "";
    } catch (err) {
      const apiErr = err as { status?: number; message?: string };
      logger.error({ err }, "OCR: AI API error");
      if (apiErr?.status === 429) {
        res.status(503).json({ error: "Przekroczono limit zapytań AI. Spróbuj ponownie za chwilę." });
        return;
      }
      res.status(502).json({ error: "Błąd komunikacji z API AI." });
      return;
    }

    // Strip possible markdown code fences
    const jsonText = raw.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      res.status(502).json({
        error: "Model zwrócił nieprawidłową odpowiedź. Spróbuj ponownie.",
      });
      return;
    }

    const validated = ocrModelResponseSchema.safeParse(parsed);
    if (!validated.success) {
      res.status(502).json({
        error: "Odpowiedź modelu ma nieprawidłową strukturę.",
        details: validated.error.flatten(),
      });
      return;
    }

    try {
      const attachment = await persistSourceImage({
        buffer: req.file.buffer,
        contentType: mimeType,
        fileName: req.file.originalname,
        ownerId: req.userId!,
      });
      try {
        await db.insert(recordSourceAttachmentsTable).values(attachment);
      } catch (err) {
        await deletePrivateSourceImage(attachment.objectPath).catch((cleanupError) => {
          logger.error(
            { err: cleanupError, attachmentId: attachment.id },
            "OCR: failed to clean unregistered source image",
          );
        });
        throw err;
      }
      res.json({ ...validated.data, attachmentId: attachment.id });
    } catch (err) {
      logger.error({ err }, "OCR: could not preserve source image");
      res.status(503).json({
        error: "Nie udało się bezpiecznie zachować oryginalnego zdjęcia. Spróbuj ponownie.",
      });
    }
  },
);

export default router;
