import type { DocumentUploadInputContentType, DocumentVersion } from "@workspace/api-client-react";

export const MAX_ATTACHMENT_BYTES = 536870912;

export const ACCEPTED_TYPES: Record<DocumentUploadInputContentType, readonly string[]> = {
  "application/pdf": [".pdf"],
  "text/plain": [".txt", ".log", ".ini", ".conf"],
  "text/markdown": [".md", ".markdown"],
  "application/json": [".json"],
  "application/xml": [".xml"],
  "text/xml": [".xml"],
  "application/yaml": [".yaml", ".yml"],
  "text/yaml": [".yaml", ".yml"],
  "text/html": [".html", ".htm"],
  "text/csv": [".csv"],
  "text/tab-separated-values": [".tsv"],
  "text/javascript": [".js", ".mjs", ".jsx"],
  "text/typescript": [".ts", ".tsx"],
  "text/css": [".css"],
  "text/x-python": [".py"],
  "text/x-sql": [".sql"],
  "text/x-shellscript": [".sh"],
  "text/x-java-source": [".java"],
  "text/x-c": [".c", ".cpp", ".h"],
  "text/x-go": [".go"],
  "text/x-rust": [".rs"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/gif": [".gif"],
  "image/webp": [".webp"],
  "image/bmp": [".bmp"],
  "image/tiff": [".tif", ".tiff"],
  "image/svg+xml": [".svg"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
  "application/vnd.oasis.opendocument.spreadsheet": [".ods"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "application/vnd.oasis.opendocument.text": [".odt"],
  "application/rtf": [".rtf"],
  "text/rtf": [".rtf"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
  "application/vnd.oasis.opendocument.presentation": [".odp"],
  "application/msword": [".doc"],
  "application/vnd.ms-excel": [".xls"],
  "application/vnd.ms-powerpoint": [".ppt"],
  "audio/mpeg": [".mp3"],
  "audio/wav": [".wav"],
  "audio/ogg": [".ogg", ".oga"],
  "audio/mp4": [".m4a"],
  "video/mp4": [".mp4"],
  "video/webm": [".webm"],
  "video/quicktime": [".mov"],
};

export type AcceptedType = DocumentUploadInputContentType;

export const ACCEPT_ATTR = [
  ...Object.keys(ACCEPTED_TYPES),
  ...new Set(Object.values(ACCEPTED_TYPES).flat()),
].join(",");

const ALIASES: Record<string, AcceptedType> = {
  "image/jpg": "image/jpeg",
  "image/x-ms-bmp": "image/bmp",
  "audio/mp3": "audio/mpeg",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/x-m4a": "audio/mp4",
  "application/javascript": "text/javascript",
  "application/x-javascript": "text/javascript",
  "application/typescript": "text/typescript",
  "application/x-yaml": "application/yaml",
  "text/x-yaml": "text/yaml",
  "text/x-markdown": "text/markdown",
  "application/x-sh": "text/x-shellscript",
  "text/x-sh": "text/x-shellscript",
  "application/sql": "text/x-sql",
  "text/x-log": "text/plain",
};

const EXT_PRIORITY: ReadonlyArray<[string, AcceptedType]> = [
  [".pdf", "application/pdf"],
  [".txt", "text/plain"],
  [".log", "text/plain"],
  [".ini", "text/plain"],
  [".conf", "text/plain"],
  [".md", "text/markdown"],
  [".markdown", "text/markdown"],
  [".json", "application/json"],
  [".xml", "application/xml"],
  [".yaml", "application/yaml"],
  [".yml", "application/yaml"],
  [".html", "text/html"],
  [".htm", "text/html"],
  [".csv", "text/csv"],
  [".tsv", "text/tab-separated-values"],
  [".js", "text/javascript"],
  [".mjs", "text/javascript"],
  [".jsx", "text/javascript"],
  [".ts", "text/typescript"],
  [".tsx", "text/typescript"],
  [".css", "text/css"],
  [".py", "text/x-python"],
  [".sql", "text/x-sql"],
  [".sh", "text/x-shellscript"],
  [".java", "text/x-java-source"],
  [".c", "text/x-c"],
  [".cpp", "text/x-c"],
  [".h", "text/x-c"],
  [".go", "text/x-go"],
  [".rs", "text/x-rust"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".bmp", "image/bmp"],
  [".tif", "image/tiff"],
  [".tiff", "image/tiff"],
  [".svg", "image/svg+xml"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [".ods", "application/vnd.oasis.opendocument.spreadsheet"],
  [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [".odt", "application/vnd.oasis.opendocument.text"],
  [".rtf", "application/rtf"],
  [".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  [".odp", "application/vnd.oasis.opendocument.presentation"],
  [".doc", "application/msword"],
  [".xls", "application/vnd.ms-excel"],
  [".ppt", "application/vnd.ms-powerpoint"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
  [".oga", "audio/ogg"],
  [".m4a", "audio/mp4"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".mov", "video/quicktime"],
];

export function resolveContentType(name: string, type: string): AcceptedType | null {
  const ext = name.toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
  const t = (type || "").split(";", 1)[0].trim().toLowerCase();
  // Prefer specific extension when browser sends generic text/plain or empty MIME for code/csv/md/yaml
  if (ext && (!t || t === "text/plain" || t === "application/octet-stream")) {
    const matched = EXT_PRIORITY.find(([e]) => e === ext);
    if (matched) return matched[1];
  }
  if (t in ACCEPTED_TYPES) return t as AcceptedType;
  if (ALIASES[t]) return ALIASES[t];
  if (ext) {
    const matched = EXT_PRIORITY.find(([e]) => e === ext);
    if (matched) return matched[1];
  }
  return null;
}

export function validateAttachment(name: string, type: string, size: number): string | null {
  if (!resolveContentType(name, type)) {
    return "Nieobsługiwany format. Sprawdź macierz obsługiwanych formatów (PDF, obrazy, tekst/kod, arkusze, dokumenty biurowe, audio/wideo).";
  }
  if (size <= 0) return "Plik jest pusty.";
  if (size > MAX_ATTACHMENT_BYTES) return "Plik przekracza limit 512 MiB.";
  if (!name.trim() || name.length > 255) return "Nazwa pliku musi mieć od 1 do 255 znaków.";
  return null;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KiB", "MiB", "GiB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 ? 0 : 1).replace(".", ",")} ${units[i]}`;
}

export interface AttachmentGroup {
  attachmentId: string;
  latest: DocumentVersion;
  versions: DocumentVersion[]; // newest first
}

export function groupVersions(rows: DocumentVersion[]): AttachmentGroup[] {
  const map = new Map<string, DocumentVersion[]>();
  for (const r of rows) {
    const list = map.get(r.attachmentId) ?? [];
    list.push(r);
    map.set(r.attachmentId, list);
  }
  return [...map.entries()]
    .map(([attachmentId, versions]) => {
      versions.sort((a, b) => b.version - a.version);
      return { attachmentId, latest: versions[0], versions };
    })
    .sort((a, b) => b.latest.createdAt.localeCompare(a.latest.createdAt));
}

export type UploadStage = "hashing" | "requesting" | "uploading" | "completing" | "done" | "failed";

/**
 * Upload job state. retryKey is created once per file+action and reused on
 * every retry, including after an uncertain completion.
 */
export interface UploadJob {
  localId: string;
  file: File;
  contentType: AcceptedType;
  attachmentId?: string;
  retryKey: string;
  sha256?: string;
  versionId?: string;
  bytesSent?: boolean;
  stage: UploadStage;
  progress: number;
  error?: string;
  uncertain?: boolean;
  expired?: boolean;
  recovered?: boolean;
}
