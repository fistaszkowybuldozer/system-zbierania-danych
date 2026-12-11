import { execFile } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  DEFAULT_CONVERSION_TIMEOUT_MS,
  FORMAT_MATRIX,
  MAX_PDF_PREVIEW_PAGES,
  MAX_TEXT_PREVIEW_CHARS,
  MAX_TEXT_PREVIEW_LINES,
  MAX_TIFF_PREVIEW_PAGES,
  detectCodeLanguage,
  findFormatByMime,
  verifyMagicSignature,
  type FormatLimits,
  type PreviewRendererKind,
  type PreviewSupportMode,
} from "./preview-registry";
import {
  PreviewCorruptedError,
  PreviewEncryptedError,
  parseDelimitedSheet,
  parseDocx,
  parseOdp,
  parseOds,
  parseOdt,
  parsePptx,
  parseRtf,
  parseXlsx,
  sanitizeHtmlForIsolatedPreview,
  sanitizeSvg,
  type PreviewDocumentBlock,
  type PreviewSheet,
  type PreviewSlide,
} from "./zip-office-parser";

const execFileAsync = promisify(execFile);

export type PreviewStatus =
  | "ready"
  | "too_large"
  | "encrypted"
  | "corrupted"
  | "unsupported";

export interface DocumentPreviewPayload {
  status: PreviewStatus;
  renderer: PreviewRendererKind;
  support: PreviewSupportMode;
  verifiedContentType: string;
  fileName: string;
  size: number;
  limits: FormatLimits;
  warnings: string[];
  truncated: boolean;
  errorMessage?: string;
  text?: string;
  language?: string;
  sanitizedHtml?: string;
  sanitizedSvg?: string;
  sheets?: PreviewSheet[];
  blocks?: PreviewDocumentBlock[];
  slides?: PreviewSlide[];
  pageCount?: number;
  totalPages?: number;
  pageUrlTemplate?: string;
  streamUrl?: string;
}

// ============================================================================
// Short-lived HMAC token for Range media & rendered preview pages
// ============================================================================

const FALLBACK_EPHEMERAL_SECRET = randomBytes(32).toString("hex");
const STREAM_TOKEN_TTL_MS = 5 * 60 * 1000;

function tokenSecret(): string {
  return process.env.SESSION_SECRET || FALLBACK_EPHEMERAL_SECRET;
}

export interface MediaStreamTokenPayload {
  userId: string;
  workspaceId: number;
  recordId: number;
  versionId: string;
  kind: "media" | "page";
  exp: number;
}

export function signMediaStreamToken(input: Omit<MediaStreamTokenPayload, "exp">, ttlMs = STREAM_TOKEN_TTL_MS): string {
  const payload: MediaStreamTokenPayload = {
    ...input,
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", tokenSecret()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyMediaStreamToken(token: string): MediaStreamTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expected = createHmac("sha256", tokenSecret()).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as MediaStreamTokenPayload;
    if (
      typeof parsed.userId !== "string" ||
      typeof parsed.workspaceId !== "number" ||
      typeof parsed.recordId !== "number" ||
      typeof parsed.versionId !== "string" ||
      (parsed.kind !== "media" && parsed.kind !== "page") ||
      typeof parsed.exp !== "number" ||
      parsed.exp < Date.now()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

// ============================================================================
// Controlled external tool converters (PDF via poppler, TIFF via ImageMagick)
// ============================================================================

async function withTempFile<T>(buffer: Buffer, ext: string, fn: (dir: string, filePath: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "doc-preview-"));
  const filePath = path.join(dir, `input${ext}`);
  try {
    await writeFile(filePath, buffer);
    return await fn(dir, filePath);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function inspectPdfPages(buffer: Buffer, timeoutMs = DEFAULT_CONVERSION_TIMEOUT_MS): Promise<{ totalPages: number }> {
  return withTempFile(buffer, ".pdf", async (_dir, filePath) => {
    try {
      const { stdout } = await execFileAsync("pdfinfo", [filePath], {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
      });
      const encryptedMatch = /^Encrypted:\s*yes/im.exec(stdout);
      const pagesMatch = /^Pages:\s*(\d+)/im.exec(stdout);
      if (!pagesMatch) {
        if (encryptedMatch) {
          throw new PreviewEncryptedError("Dokument PDF jest zabezpieczony hasłem.");
        }
        throw new PreviewCorruptedError("Nie udało się odczytać liczby stron dokumentu PDF.");
      }
      const totalPages = Number.parseInt(pagesMatch[1]!, 10);
      if (!Number.isFinite(totalPages) || totalPages < 1) {
        throw new PreviewCorruptedError("Dokument PDF nie zawiera poprawnych stron.");
      }
      return { totalPages };
    } catch (err) {
      if (err instanceof PreviewEncryptedError || err instanceof PreviewCorruptedError) throw err;
      const stderr = String((err as { stderr?: unknown })?.stderr ?? "");
      const msg = String((err as { message?: unknown })?.message ?? "");
      if (/incorrect password|encrypted/i.test(stderr + msg)) {
        throw new PreviewEncryptedError("Dokument PDF jest zaszyfrowany hasłem i wymaga pobrania oraz podania hasła.");
      }
      throw new PreviewCorruptedError("Plik PDF jest uszkodzony lub nieczytelny.");
    }
  });
}

export async function extractPdfText(
  buffer: Buffer,
  maxPages = 4,
  timeoutMs = DEFAULT_CONVERSION_TIMEOUT_MS,
): Promise<{ text: string; totalPages: number; truncated: boolean }> {
  return withTempFile(buffer, ".pdf", async (_dir, filePath) => {
    const { totalPages } = await inspectPdfPages(buffer, timeoutMs);
    const pageCount = Math.min(totalPages, maxPages);
    try {
      const { stdout } = await execFileAsync(
        "pdftotext",
        ["-layout", "-enc", "UTF-8", "-f", "1", "-l", String(pageCount), filePath, "-"],
        { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      );
      return {
        text: stdout.replace(/\u0000/g, "").slice(0, 48_000),
        totalPages,
        truncated: totalPages > pageCount || stdout.length > 48_000,
      };
    } catch (error) {
      const stderr = String((error as { stderr?: unknown })?.stderr ?? "");
      if (/incorrect password|encrypted/i.test(stderr)) {
        throw new PreviewEncryptedError("Dokument PDF jest zabezpieczony hasłem.");
      }
      throw new PreviewCorruptedError("Nie udało się odczytać tekstu z dokumentu PDF.");
    }
  });
}

export async function renderPdfPagePng(
  buffer: Buffer,
  pageNumber: number,
  timeoutMs = DEFAULT_CONVERSION_TIMEOUT_MS,
): Promise<Buffer> {
  if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > MAX_PDF_PREVIEW_PAGES) {
    throw new PreviewCorruptedError("Numer strony wykracza poza dozwolony zakres podglądu.");
  }
  return withTempFile(buffer, ".pdf", async (dir, filePath) => {
    const prefix = path.join(dir, "page");
    try {
      await execFileAsync(
        "pdftoppm",
        ["-png", "-r", "130", "-f", String(pageNumber), "-l", String(pageNumber), "-singlefile", filePath, prefix],
        { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      );
      return await readFile(`${prefix}.png`);
    } catch (err) {
      const stderr = String((err as { stderr?: unknown })?.stderr ?? "");
      if (/incorrect password|encrypted/i.test(stderr)) {
        throw new PreviewEncryptedError("Dokument PDF jest zaszyfrowany hasłem.");
      }
      throw new PreviewCorruptedError("Nie udało się wyrenderować strony dokumentu PDF.");
    }
  });
}

export async function inspectTiffPages(buffer: Buffer, timeoutMs = DEFAULT_CONVERSION_TIMEOUT_MS): Promise<{ totalPages: number }> {
  return withTempFile(buffer, ".tif", async (_dir, filePath) => {
    try {
      const { stdout } = await execFileAsync(
        "magick",
        [
          "identify",
          "-limit", "memory", "128MiB",
          "-limit", "map", "256MiB",
          "-limit", "time", String(Math.ceil(timeoutMs / 1000)),
          "-format", "%p\n",
          filePath,
        ],
        { timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      );
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      const totalPages = Math.max(1, lines.length);
      return { totalPages };
    } catch {
      throw new PreviewCorruptedError("Plik TIFF jest uszkodzony lub używa nieobsługiwanej kompresji.");
    }
  });
}

export async function renderTiffPagePng(
  buffer: Buffer,
  pageNumber: number,
  timeoutMs = DEFAULT_CONVERSION_TIMEOUT_MS,
): Promise<Buffer> {
  if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > MAX_TIFF_PREVIEW_PAGES) {
    throw new PreviewCorruptedError("Numer strony TIFF wykracza poza dozwolony zakres podglądu.");
  }
  return withTempFile(buffer, ".tif", async (dir, filePath) => {
    const outPath = path.join(dir, "out.png");
    try {
      await execFileAsync(
        "magick",
        [
          "-limit", "memory", "128MiB",
          "-limit", "map", "256MiB",
          "-limit", "time", String(Math.ceil(timeoutMs / 1000)),
          `${filePath}[${pageNumber - 1}]`,
          "-auto-orient",
          "-resize", "2400x2400>",
          outPath,
        ],
        { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      );
      return await readFile(outPath);
    } catch {
      throw new PreviewCorruptedError("Nie udało się przekonwertować strony TIFF do podglądu PNG.");
    }
  });
}

// ============================================================================
// Main preview builder
// ============================================================================

function truncateText(text: string): { text: string; truncated: boolean; warnings: string[] } {
  let truncated = false;
  let out = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (out.length > MAX_TEXT_PREVIEW_CHARS) {
    out = out.slice(0, MAX_TEXT_PREVIEW_CHARS);
    truncated = true;
  }
  const lines = out.split(/\r?\n/);
  if (lines.length > MAX_TEXT_PREVIEW_LINES) {
    out = lines.slice(0, MAX_TEXT_PREVIEW_LINES).join("\n");
    truncated = true;
  }
  const warnings = truncated
    ? [`Podgląd skrócono do ${MAX_TEXT_PREVIEW_LINES} linii / ${MAX_TEXT_PREVIEW_CHARS} znaków. Pobierz oryginał, aby zobaczyć całość.`]
    : [];
  return { text: out, truncated, warnings };
}

export async function buildDocumentPreview(input: {
  recordId: number;
  versionId: string;
  fileName: string;
  contentType: string;
  size: number;
  userId: string;
  workspaceId: number;
  readBytes: (maxBytes: number) => Promise<Buffer>;
}): Promise<DocumentPreviewPayload> {
  const format = findFormatByMime(input.contentType);
  if (!format) {
    return {
      status: "unsupported",
      renderer: "unsupported",
      support: "download_only",
      verifiedContentType: input.contentType,
      fileName: input.fileName,
      size: input.size,
      limits: { maxUploadBytes: 512 * 1024 * 1024, maxPreviewBytes: 0 },
      warnings: [],
      truncated: false,
      errorMessage: `Format ${input.contentType} nie ma wbudowanej przeglądarki. Możesz bezpiecznie pobrać oryginał.`,
    };
  }

  if (format.support === "download_only" || format.renderer === "unsupported") {
    return {
      status: "unsupported",
      renderer: "unsupported",
      support: "download_only",
      verifiedContentType: input.contentType,
      fileName: input.fileName,
      size: input.size,
      limits: format.limits,
      warnings: [],
      truncated: false,
      errorMessage:
        "Starszy binarny format Office (DOC/XLS/PPT) nie ma bezpiecznego konwertera w tym środowisku. Pobierz oryginał lub zapisz dokument w nowszym formacie (DOCX/XLSX/PPTX).",
    };
  }

  // Audio & video stream via authorized Range endpoint without reading full bytes into memory
  if (format.renderer === "audio" || format.renderer === "video") {
    const header = await input.readBytes(4096);
    if (!verifyMagicSignature(header, input.contentType)) {
      return {
        status: "corrupted",
        renderer: format.renderer,
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings: [],
        truncated: false,
        errorMessage: "Sygnatura pliku multimedialnego nie zgadza się z deklarowanym typem lub plik jest uszkodzony.",
      };
    }
    const token = signMediaStreamToken({
      userId: input.userId,
      workspaceId: input.workspaceId,
      recordId: input.recordId,
      versionId: input.versionId,
      kind: "media",
    });
    return {
      status: "ready",
      renderer: format.renderer,
      support: format.support,
      verifiedContentType: input.contentType,
      fileName: input.fileName,
      size: input.size,
      limits: format.limits,
      warnings: [],
      truncated: false,
      streamUrl: `/api/records/${input.recordId}/attachments/${input.versionId}/stream?token=${encodeURIComponent(token)}`,
    };
  }

  // Enforce per-format preview size limit before buffering
  if (input.size > format.limits.maxPreviewBytes) {
    const maxMiB = Math.round(format.limits.maxPreviewBytes / (1024 * 1024));
    return {
      status: "too_large",
      renderer: format.renderer,
      support: format.support,
      verifiedContentType: input.contentType,
      fileName: input.fileName,
      size: input.size,
      limits: format.limits,
      warnings: [],
      truncated: false,
      errorMessage: `Plik przekracza limit podglądu (${maxMiB} MiB dla tego formatu). Pobierz oryginał, aby otworzyć go lokalnie.`,
    };
  }

  // Raster images stream directly via authorized streamUrl after magic verification
  if (format.renderer === "image") {
    const header = await input.readBytes(4096);
    if (!verifyMagicSignature(header, input.contentType)) {
      return {
        status: "corrupted",
        renderer: "image",
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings: [],
        truncated: false,
        errorMessage: "Plik obrazu ma nieprawidłową sygnaturę lub jest uszkodzony.",
      };
    }
    const token = signMediaStreamToken({
      userId: input.userId,
      workspaceId: input.workspaceId,
      recordId: input.recordId,
      versionId: input.versionId,
      kind: "media",
    });
    return {
      status: "ready",
      renderer: "image",
      support: format.support,
      verifiedContentType: input.contentType,
      fileName: input.fileName,
      size: input.size,
      limits: format.limits,
      warnings: [],
      truncated: false,
      streamUrl: `/api/records/${input.recordId}/attachments/${input.versionId}/stream?token=${encodeURIComponent(token)}`,
    };
  }

  const buffer = await input.readBytes(format.limits.maxPreviewBytes);
  if (!verifyMagicSignature(buffer, input.contentType)) {
    return {
      status: "corrupted",
      renderer: format.renderer,
      support: format.support,
      verifiedContentType: input.contentType,
      fileName: input.fileName,
      size: input.size,
      limits: format.limits,
      warnings: [],
      truncated: false,
      errorMessage: "Zawartość pliku nie odpowiada jego zweryfikowanemu typowi lub plik jest uszkodzony.",
    };
  }

  try {
    if (format.renderer === "pdf") {
      const { totalPages } = await inspectPdfPages(buffer, format.limits.timeoutMs);
      const maxPages = format.limits.maxPages ?? MAX_PDF_PREVIEW_PAGES;
      const pageCount = Math.min(totalPages, maxPages);
      const truncated = totalPages > maxPages;
      const warnings = truncated
        ? [`Wyświetlono pierwsze ${maxPages} z ${totalPages} stron PDF. Pobierz oryginał, aby zobaczyć pozostałe strony.`]
        : [];
      const token = signMediaStreamToken({
        userId: input.userId,
        workspaceId: input.workspaceId,
        recordId: input.recordId,
        versionId: input.versionId,
        kind: "page",
      });
      return {
        status: "ready",
        renderer: "pdf",
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings,
        truncated,
        pageCount,
        totalPages,
        pageUrlTemplate: `/api/records/${input.recordId}/attachments/${input.versionId}/preview/page/{page}?token=${encodeURIComponent(token)}`,
      };
    }

    if (format.renderer === "tiff") {
      const { totalPages } = await inspectTiffPages(buffer, format.limits.timeoutMs);
      const maxPages = format.limits.maxPages ?? MAX_TIFF_PREVIEW_PAGES;
      const pageCount = Math.min(totalPages, maxPages);
      const truncated = totalPages > maxPages;
      const warnings = truncated
        ? [`Wyświetlono pierwsze ${maxPages} z ${totalPages} stron TIFF.`]
        : [];
      const token = signMediaStreamToken({
        userId: input.userId,
        workspaceId: input.workspaceId,
        recordId: input.recordId,
        versionId: input.versionId,
        kind: "page",
      });
      return {
        status: "ready",
        renderer: "tiff",
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings,
        truncated,
        pageCount,
        totalPages,
        pageUrlTemplate: `/api/records/${input.recordId}/attachments/${input.versionId}/preview/page/{page}?token=${encodeURIComponent(token)}`,
      };
    }

    if (format.renderer === "text" || format.renderer === "markdown" || format.renderer === "code") {
      const raw = buffer.toString("utf8");
      const { text, truncated, warnings } = truncateText(raw);
      const language = detectCodeLanguage(input.contentType, input.fileName);
      if (language === "json") {
        try {
          JSON.parse(raw);
        } catch {
          warnings.push("Plik JSON zawiera błąd składni — wyświetlono surowy tekst.");
        }
      }
      return {
        status: "ready",
        renderer: format.renderer,
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings,
        truncated,
        text,
        language,
      };
    }

    if (format.renderer === "html") {
      const raw = buffer.toString("utf8");
      const { text, truncated, warnings } = truncateText(raw);
      const { sanitized, removedActiveContent } = sanitizeHtmlForIsolatedPreview(text);
      if (removedActiveContent) {
        warnings.push("Z podglądu HTML usunięto aktywną zawartość (skrypty, zdarzenia, formularze lub odwołania zewnętrzne).");
      }
      return {
        status: "ready",
        renderer: "html",
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings,
        truncated,
        text,
        language: "html",
        sanitizedHtml: sanitized,
      };
    }

    if (format.renderer === "svg") {
      const raw = buffer.toString("utf8");
      const { text, truncated, warnings } = truncateText(raw);
      const { sanitized, removedActiveContent } = sanitizeSvg(raw);
      if (removedActiveContent) {
        warnings.push("Z grafiki SVG usunięto aktywną zawartość (skrypty, zdarzenia lub zewnętrzne odwołania).");
      }
      return {
        status: "ready",
        renderer: "svg",
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings,
        truncated,
        text,
        language: "xml",
        sanitizedSvg: sanitized,
      };
    }

    if (format.renderer === "spreadsheet") {
      const parsed =
        input.contentType === "text/csv"
          ? parseDelimitedSheet(buffer.toString("utf8"), ",", input.fileName)
          : input.contentType === "text/tab-separated-values"
            ? parseDelimitedSheet(buffer.toString("utf8"), "\t", input.fileName)
            : input.contentType === "application/vnd.oasis.opendocument.spreadsheet"
              ? parseOds(buffer)
              : parseXlsx(buffer);
      return {
        status: "ready",
        renderer: "spreadsheet",
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings: parsed.warnings,
        truncated: parsed.truncated,
        sheets: parsed.sheets,
      };
    }

    if (format.renderer === "document") {
      const parsed =
        input.contentType === "application/rtf" || input.contentType === "text/rtf"
          ? parseRtf(buffer)
          : input.contentType === "application/vnd.oasis.opendocument.text"
            ? parseOdt(buffer)
            : parseDocx(buffer);
      return {
        status: "ready",
        renderer: "document",
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings: parsed.warnings,
        truncated: parsed.truncated,
        blocks: parsed.blocks,
      };
    }

    if (format.renderer === "slides") {
      const parsed =
        input.contentType === "application/vnd.oasis.opendocument.presentation"
          ? parseOdp(buffer)
          : parsePptx(buffer);
      return {
        status: "ready",
        renderer: "slides",
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings: parsed.warnings,
        truncated: parsed.truncated,
        slides: parsed.slides,
      };
    }

    return {
      status: "unsupported",
      renderer: "unsupported",
      support: "download_only",
      verifiedContentType: input.contentType,
      fileName: input.fileName,
      size: input.size,
      limits: format.limits,
      warnings: [],
      truncated: false,
      errorMessage: "Ten format nie ma wbudowanej przeglądarki. Pobierz oryginał.",
    };
  } catch (err) {
    if (err instanceof PreviewEncryptedError) {
      return {
        status: "encrypted",
        renderer: format.renderer,
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings: [],
        truncated: false,
        errorMessage: err.message,
      };
    }
    if (err instanceof PreviewCorruptedError) {
      return {
        status: "corrupted",
        renderer: format.renderer,
        support: format.support,
        verifiedContentType: input.contentType,
        fileName: input.fileName,
        size: input.size,
        limits: format.limits,
        warnings: [],
        truncated: false,
        errorMessage: err.message,
      };
    }
    return {
      status: "corrupted",
      renderer: format.renderer,
      support: format.support,
      verifiedContentType: input.contentType,
      fileName: input.fileName,
      size: input.size,
      limits: format.limits,
      warnings: [],
      truncated: false,
      errorMessage: "Nie udało się wygenerować podglądu — plik może być uszkodzony lub nieobsługiwany.",
    };
  }
}

export function getFormatMatrix() {
  return FORMAT_MATRIX.map((entry) => ({
    ...entry,
    extensions: [...entry.extensions],
    mimeTypes: [...entry.mimeTypes],
    limits: { ...entry.limits },
  }));
}
