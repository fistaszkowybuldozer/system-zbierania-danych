import type { DocumentVersion } from "@workspace/api-client-react";

export const MAX_ATTACHMENT_BYTES = 536870912;

export const ACCEPTED_TYPES = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
  "application/pdf": [".pdf"],
  "audio/mpeg": [".mp3"],
  "audio/wav": [".wav"],
  "audio/ogg": [".ogg", ".oga"],
  "video/mp4": [".mp4"],
  "video/webm": [".webm"],
} as const;

export type AcceptedType = keyof typeof ACCEPTED_TYPES;

export const ACCEPT_ATTR = [
  ...Object.keys(ACCEPTED_TYPES),
  ...Object.values(ACCEPTED_TYPES).flat(),
].join(",");

const ALIASES: Record<string, AcceptedType> = {
  "image/jpg": "image/jpeg",
  "audio/mp3": "audio/mpeg",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav",
};

export function resolveContentType(name: string, type: string): AcceptedType | null {
  const t = (type || "").toLowerCase();
  if (t in ACCEPTED_TYPES) return t as AcceptedType;
  if (ALIASES[t]) return ALIASES[t];
  const ext = name.toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
  if (!ext) return null;
  for (const [ct, exts] of Object.entries(ACCEPTED_TYPES)) {
    if ((exts as readonly string[]).includes(ext)) return ct as AcceptedType;
  }
  return null;
}

export function validateAttachment(name: string, type: string, size: number): string | null {
  if (!resolveContentType(name, type)) return "Nieobsługiwany format. Dozwolone: JPEG, PNG, WebP, PDF, MP3, WAV, OGG, MP4, WebM.";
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
