export type PreviewSupportMode = "native" | "conversion" | "download_only";

export type PreviewRendererKind =
  | "pdf"
  | "text"
  | "markdown"
  | "code"
  | "html"
  | "image"
  | "svg"
  | "tiff"
  | "spreadsheet"
  | "document"
  | "slides"
  | "audio"
  | "video"
  | "unsupported";

export interface FormatLimits {
  maxUploadBytes: number;
  maxPreviewBytes: number;
  maxPages?: number;
  maxRows?: number;
  maxCols?: number;
  maxSheets?: number;
  maxSlides?: number;
  maxChars?: number;
  timeoutMs?: number;
}

export interface FormatMatrixEntry {
  id: string;
  category: string;
  label: string;
  extensions: string[];
  mimeTypes: string[];
  support: PreviewSupportMode;
  renderer: PreviewRendererKind;
  limits: FormatLimits;
  notes: string;
}

export const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
export const DEFAULT_CONVERSION_TIMEOUT_MS = 15_000;
export const MAX_TEXT_PREVIEW_BYTES = 5 * 1024 * 1024;
export const MAX_TEXT_PREVIEW_CHARS = 200_000;
export const MAX_TEXT_PREVIEW_LINES = 5_000;
export const MAX_IMAGE_PREVIEW_BYTES = 25 * 1024 * 1024;
export const MAX_PDF_PREVIEW_BYTES = 30 * 1024 * 1024;
export const MAX_PDF_PREVIEW_PAGES = 50;
export const MAX_TIFF_PREVIEW_BYTES = 30 * 1024 * 1024;
export const MAX_TIFF_PREVIEW_PAGES = 20;
export const MAX_SPREADSHEET_PREVIEW_BYTES = 20 * 1024 * 1024;
export const MAX_SPREADSHEET_SHEETS = 20;
export const MAX_SPREADSHEET_ROWS = 500;
export const MAX_SPREADSHEET_COLS = 50;
export const MAX_OFFICE_DOC_PREVIEW_BYTES = 25 * 1024 * 1024;
export const MAX_SLIDES_PREVIEW_BYTES = 30 * 1024 * 1024;
export const MAX_SLIDES_COUNT = 60;

export const FORMAT_MATRIX: readonly FormatMatrixEntry[] = [
  {
    id: "pdf",
    category: "Dokumenty",
    label: "PDF",
    extensions: [".pdf"],
    mimeTypes: ["application/pdf"],
    support: "conversion",
    renderer: "pdf",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_PDF_PREVIEW_BYTES,
      maxPages: MAX_PDF_PREVIEW_PAGES,
      timeoutMs: DEFAULT_CONVERSION_TIMEOUT_MS,
    },
    notes: "Renderowanie stron po stronie serwera bez skryptów PDF i zewnętrznych odwołań.",
  },
  {
    id: "text",
    category: "Tekst",
    label: "TXT / LOG",
    extensions: [".txt", ".log", ".ini", ".conf"],
    mimeTypes: ["text/plain"],
    support: "native",
    renderer: "text",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_TEXT_PREVIEW_BYTES,
      maxChars: MAX_TEXT_PREVIEW_CHARS,
    },
    notes: "Podgląd tekstu z numeracją linii i limitem długości.",
  },
  {
    id: "markdown",
    category: "Tekst",
    label: "Markdown",
    extensions: [".md", ".markdown"],
    mimeTypes: ["text/markdown"],
    support: "native",
    renderer: "markdown",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_TEXT_PREVIEW_BYTES,
      maxChars: MAX_TEXT_PREVIEW_CHARS,
    },
    notes: "Bezpieczne formatowanie bez wykonywania HTML i bez ładowania zewnętrznych obrazów.",
  },
  {
    id: "structured",
    category: "Dane i kod",
    label: "JSON / XML / YAML",
    extensions: [".json", ".xml", ".yaml", ".yml"],
    mimeTypes: ["application/json", "application/xml", "text/xml", "application/yaml", "text/yaml"],
    support: "native",
    renderer: "code",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_TEXT_PREVIEW_BYTES,
      maxChars: MAX_TEXT_PREVIEW_CHARS,
    },
    notes: "Podświetlanie składni, numeracja linii oraz formatowanie JSON.",
  },
  {
    id: "code",
    category: "Dane i kod",
    label: "Kod źródłowy",
    extensions: [".js", ".mjs", ".ts", ".tsx", ".jsx", ".py", ".sql", ".css", ".sh", ".go", ".rs", ".java", ".c", ".cpp", ".h"],
    mimeTypes: [
      "text/javascript",
      "text/typescript",
      "text/css",
      "text/x-python",
      "text/x-sql",
      "text/x-shellscript",
      "text/x-java-source",
      "text/x-c",
      "text/x-go",
      "text/x-rust",
    ],
    support: "native",
    renderer: "code",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_TEXT_PREVIEW_BYTES,
      maxChars: MAX_TEXT_PREVIEW_CHARS,
    },
    notes: "Podświetlanie składni bez uruchamiania kodu.",
  },
  {
    id: "html",
    category: "Dane i kod",
    label: "HTML (izolowany)",
    extensions: [".html", ".htm"],
    mimeTypes: ["text/html"],
    support: "native",
    renderer: "html",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_TEXT_PREVIEW_BYTES,
      maxChars: MAX_TEXT_PREVIEW_CHARS,
    },
    notes: "Izolowany podgląd pozbawiony skryptów, formularzy i zewnętrznych zasobów oraz podgląd źródła.",
  },
  {
    id: "raster-images",
    category: "Obrazy",
    label: "PNG / JPEG / GIF / WebP / BMP",
    extensions: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"],
    mimeTypes: ["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"],
    support: "native",
    renderer: "image",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_IMAGE_PREVIEW_BYTES,
    },
    notes: "Natywny podgląd obrazu z powiększaniem.",
  },
  {
    id: "svg",
    category: "Obrazy",
    label: "SVG",
    extensions: [".svg"],
    mimeTypes: ["image/svg+xml"],
    support: "conversion",
    renderer: "svg",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_TEXT_PREVIEW_BYTES,
    },
    notes: "Sanityzacja SVG (usunięcie skryptów, zdarzeń i odwołań zewnętrznych) oraz zoom.",
  },
  {
    id: "tiff",
    category: "Obrazy",
    label: "TIFF",
    extensions: [".tif", ".tiff"],
    mimeTypes: ["image/tiff"],
    support: "conversion",
    renderer: "tiff",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_TIFF_PREVIEW_BYTES,
      maxPages: MAX_TIFF_PREVIEW_PAGES,
      timeoutMs: DEFAULT_CONVERSION_TIMEOUT_MS,
    },
    notes: "Kontrolowana konwersja stron TIFF do PNG na serwerze.",
  },
  {
    id: "csv-tsv",
    category: "Arkusze",
    label: "CSV / TSV",
    extensions: [".csv", ".tsv"],
    mimeTypes: ["text/csv", "text/tab-separated-values"],
    support: "native",
    renderer: "spreadsheet",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_SPREADSHEET_PREVIEW_BYTES,
      maxSheets: 1,
      maxRows: MAX_SPREADSHEET_ROWS,
      maxCols: MAX_SPREADSHEET_COLS,
    },
    notes: "Podgląd tabelaryczny z limitem wierszy i kolumn; formuły nie są wykonywane.",
  },
  {
    id: "xlsx-ods",
    category: "Arkusze",
    label: "XLSX / ODS",
    extensions: [".xlsx", ".ods"],
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.oasis.opendocument.spreadsheet",
    ],
    support: "conversion",
    renderer: "spreadsheet",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_SPREADSHEET_PREVIEW_BYTES,
      maxSheets: MAX_SPREADSHEET_SHEETS,
      maxRows: MAX_SPREADSHEET_ROWS,
      maxCols: MAX_SPREADSHEET_COLS,
      timeoutMs: DEFAULT_CONVERSION_TIMEOUT_MS,
    },
    notes: "Podgląd tabelaryczny z wyborem arkusza i limitem wierszy; formuły i makra nie są wykonywane.",
  },
  {
    id: "office-docs",
    category: "Dokumenty biurowe",
    label: "DOCX / ODT / RTF",
    extensions: [".docx", ".odt", ".rtf"],
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.oasis.opendocument.text",
      "application/rtf",
      "text/rtf",
    ],
    support: "conversion",
    renderer: "document",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_OFFICE_DOC_PREVIEW_BYTES,
      maxChars: MAX_TEXT_PREVIEW_CHARS,
      timeoutMs: DEFAULT_CONVERSION_TIMEOUT_MS,
    },
    notes: "Prywatna ekstrakcja struktury dokumentu (nagłówki, akapity, listy, tabele).",
  },
  {
    id: "office-slides",
    category: "Prezentacje",
    label: "PPTX / ODP",
    extensions: [".pptx", ".odp"],
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/vnd.oasis.opendocument.presentation",
    ],
    support: "conversion",
    renderer: "slides",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_SLIDES_PREVIEW_BYTES,
      maxSlides: MAX_SLIDES_COUNT,
      timeoutMs: DEFAULT_CONVERSION_TIMEOUT_MS,
    },
    notes: "Prywatna ekstrakcja slajdów i ich treści w kolejności prezentacji.",
  },
  {
    id: "legacy-office",
    category: "Starsze Office",
    label: "DOC / XLS / PPT",
    extensions: [".doc", ".xls", ".ppt"],
    mimeTypes: [
      "application/msword",
      "application/vnd.ms-excel",
      "application/vnd.ms-powerpoint",
    ],
    support: "download_only",
    renderer: "unsupported",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: 0,
    },
    notes: "Starszy binarny format Office — brak lokalnego konwertera; dostępne bezpieczne pobranie oryginału.",
  },
  {
    id: "audio",
    category: "Media",
    label: "Audio (MP3 / WAV / OGG / M4A)",
    extensions: [".mp3", ".wav", ".ogg", ".oga", ".m4a"],
    mimeTypes: ["audio/mpeg", "audio/wav", "audio/ogg", "audio/mp4"],
    support: "native",
    renderer: "audio",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_UPLOAD_BYTES,
    },
    notes: "Odtwarzacz z autoryzowanym dostępem zakresowym (HTTP Range).",
  },
  {
    id: "video",
    category: "Media",
    label: "Wideo (MP4 / WebM / MOV)",
    extensions: [".mp4", ".webm", ".mov"],
    mimeTypes: ["video/mp4", "video/webm", "video/quicktime"],
    support: "native",
    renderer: "video",
    limits: {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxPreviewBytes: MAX_UPLOAD_BYTES,
    },
    notes: "Odtwarzacz z autoryzowanym dostępem zakresowym (HTTP Range); nieobsługiwany kodek daje pobranie oryginału.",
  },
];

export const ALL_SUPPORTED_MIME_TYPES = new Set<string>(
  FORMAT_MATRIX.flatMap((entry) => entry.mimeTypes),
);

export function findFormatByMime(mime: string): FormatMatrixEntry | undefined {
  const normalized = mime.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return FORMAT_MATRIX.find((entry) => entry.mimeTypes.includes(normalized));
}

export function detectCodeLanguage(mime: string, fileName: string): string {
  const ext = fileName.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? "";
  switch (ext) {
    case ".json": return "json";
    case ".xml": return "xml";
    case ".yaml":
    case ".yml": return "yaml";
    case ".html":
    case ".htm": return "html";
    case ".svg": return "xml";
    case ".js":
    case ".mjs":
    case ".jsx": return "javascript";
    case ".ts":
    case ".tsx": return "typescript";
    case ".py": return "python";
    case ".sql": return "sql";
    case ".css": return "css";
    case ".sh": return "bash";
    case ".go": return "go";
    case ".rs": return "rust";
    case ".java": return "java";
    case ".c":
    case ".cpp":
    case ".h": return "c";
    default:
      break;
  }
  switch (mime.toLowerCase()) {
    case "application/json": return "json";
    case "application/xml":
    case "text/xml":
    case "image/svg+xml": return "xml";
    case "application/yaml":
    case "text/yaml": return "yaml";
    case "text/html": return "html";
    case "text/javascript": return "javascript";
    case "text/typescript": return "typescript";
    case "text/css": return "css";
    case "text/x-python": return "python";
    case "text/x-sql": return "sql";
    case "text/x-shellscript": return "bash";
    case "text/x-java-source": return "java";
    case "text/x-c": return "c";
    case "text/x-go": return "go";
    case "text/x-rust": return "rust";
    default: return "text";
  }
}

export function isProbablyTextBuffer(b: Buffer): boolean {
  if (b.length === 0) return false;
  // UTF-16 BOMs are allowed as text
  if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) {
    return true;
  }
  const sample = b.subarray(0, Math.min(b.length, 4096));
  let controlCount = 0;
  for (let i = 0; i < sample.length; i++) {
    const byte = sample[i]!;
    if (byte === 0) return false;
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20 && byte !== 0x1b)) {
      controlCount++;
    }
  }
  return controlCount / sample.length < 0.1;
}

export function isOle2Buffer(b: Buffer): boolean {
  return (
    b.length >= 8 &&
    b[0] === 0xd0 &&
    b[1] === 0xcf &&
    b[2] === 0x11 &&
    b[3] === 0xe0 &&
    b[4] === 0xa1 &&
    b[5] === 0xb1 &&
    b[6] === 0x1a &&
    b[7] === 0xe1
  );
}

export function isZipBuffer(b: Buffer): boolean {
  return (
    b.length >= 4 &&
    b[0] === 0x50 &&
    b[1] === 0x4b &&
    (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07) &&
    (b[3] === 0x04 || b[3] === 0x06 || b[3] === 0x08)
  );
}

export function verifyMagicSignature(b: Buffer, mime: string): boolean {
  const ascii = (start: number, end: number) => b.toString("ascii", start, end);
  switch (mime) {
    case "image/jpeg":
      return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case "image/png":
      return b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case "image/gif":
      return b.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a");
    case "image/webp":
      return b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
    case "image/bmp":
      return b.length >= 2 && ascii(0, 2) === "BM";
    case "image/tiff":
      return (
        b.length >= 4 &&
        ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) ||
          (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a))
      );
    case "image/svg+xml": {
      if (!isProbablyTextBuffer(b)) return false;
      const head = b.toString("utf8", 0, Math.min(b.length, 4096)).toLowerCase();
      return head.includes("<svg");
    }
    case "application/pdf":
      return b.length >= 5 && ascii(0, 5) === "%PDF-";
    case "audio/wav":
      return b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE";
    case "audio/ogg":
      return b.length >= 4 && ascii(0, 4) === "OggS";
    case "audio/mpeg":
      return (
        (b.length >= 3 && ascii(0, 3) === "ID3") ||
        (b.length >= 2 && b[0] === 0xff && (b[1]! & 0xe0) === 0xe0 && (b[1]! & 0x18) !== 0x08)
      );
    case "audio/mp4":
      return b.length >= 12 && ascii(4, 8) === "ftyp" && /^(M4A |M4B |mp42|isom|iso2|dash)$/.test(ascii(8, 12));
    case "video/mp4":
      return b.length >= 12 && ascii(4, 8) === "ftyp" && /^(isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash)$/.test(ascii(8, 12));
    case "video/quicktime":
      return b.length >= 12 && ascii(4, 8) === "ftyp" && /^(qt  |isom|mp42|M4V )$/.test(ascii(8, 12));
    case "video/webm":
      return b.length >= 4 && b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) && b.includes(Buffer.from("webm"));
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      // Password-protected OOXML files use an OLE2 container (EncryptedPackage); allow them so preview can explicitly report encrypted status
      return isZipBuffer(b) || isOle2Buffer(b);
    case "application/vnd.oasis.opendocument.text":
    case "application/vnd.oasis.opendocument.spreadsheet":
    case "application/vnd.oasis.opendocument.presentation":
      return isZipBuffer(b);
    case "application/rtf":
    case "text/rtf":
      return b.length >= 5 && ascii(0, 5) === "{\\rtf";
    case "application/msword":
    case "application/vnd.ms-excel":
    case "application/vnd.ms-powerpoint":
      return isOle2Buffer(b);
    case "text/plain":
    case "text/markdown":
    case "application/json":
    case "application/xml":
    case "text/xml":
    case "application/yaml":
    case "text/yaml":
    case "text/html":
    case "text/csv":
    case "text/tab-separated-values":
    case "text/javascript":
    case "text/typescript":
    case "text/css":
    case "text/x-python":
    case "text/x-sql":
    case "text/x-shellscript":
    case "text/x-java-source":
    case "text/x-c":
    case "text/x-go":
    case "text/x-rust":
      return isProbablyTextBuffer(b);
    default:
      return false;
  }
}
