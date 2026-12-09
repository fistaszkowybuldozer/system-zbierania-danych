import AsyncStorage from "@react-native-async-storage/async-storage";
import type { DocumentVersion, DocumentUploadInputContentType } from "@workspace/api-client-react";
import { randomUUID } from "expo-crypto";
import { File as FsFile } from "expo-file-system";
import * as LegacyFs from "expo-file-system/legacy";
import { Platform } from "react-native";

import { Sha256 } from "@/lib/sha256";

export const MAX_ATTACHMENT_BYTES = 536870912;
const HASH_CHUNK = 2 * 1024 * 1024;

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

export const PICKER_TYPES = ["*/*"];

const ALIASES: Record<string, DocumentUploadInputContentType> = {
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

export function resolveContentType(name: string, type: string | null | undefined): DocumentUploadInputContentType | null {
  const t = (type ?? "").split(";", 1)[0].trim().toLowerCase();
  const ext = name.toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
  if (ext && (!t || t === "text/plain" || t === "application/octet-stream")) {
    for (const [ct, exts] of Object.entries(ACCEPTED_TYPES)) {
      if (exts.includes(ext)) return ct as DocumentUploadInputContentType;
    }
  }
  if (t in ACCEPTED_TYPES) return t as DocumentUploadInputContentType;
  if (ALIASES[t]) return ALIASES[t];
  if (!ext) return null;
  for (const [ct, exts] of Object.entries(ACCEPTED_TYPES)) if (exts.includes(ext)) return ct as DocumentUploadInputContentType;
  return null;
}

export function validateAttachment(name: string, type: string | null | undefined, size: number): string | null {
  if (!resolveContentType(name, type)) return "Nieobsługiwany format. Sprawdź macierz obsługiwanych formatów.";
  if (!(size > 0)) return "Plik jest pusty lub nie można odczytać jego rozmiaru.";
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

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export interface AttachmentGroup { attachmentId: string; latest: DocumentVersion; versions: DocumentVersion[] }

export function groupVersions(rows: DocumentVersion[]): AttachmentGroup[] {
  const map = new Map<string, DocumentVersion[]>();
  for (const r of rows) map.set(r.attachmentId, [...(map.get(r.attachmentId) ?? []), r]);
  return [...map.entries()]
    .map(([attachmentId, versions]) => {
      versions.sort((a, b) => b.version - a.version);
      return { attachmentId, latest: versions[0], versions };
    })
    .sort((a, b) => b.latest.createdAt.localeCompare(a.latest.createdAt));
}

/** A picked file. On web `blob` is set; on native only `uri` is used (never read whole into memory). */
export interface PickedFile { uri: string; name: string; mimeType: string | null; size: number; blob?: Blob }

/** Streaming SHA-256: native reads through a FileHandle in chunks, web slices the Blob. */
export async function sha256Of(file: PickedFile, onProgress?: (f: number) => void): Promise<string> {
  const hash = new Sha256();
  if (file.blob) {
    const b = file.blob;
    for (let off = 0; off < b.size; off += HASH_CHUNK) {
      const chunk = new Uint8Array(await b.slice(off, off + HASH_CHUNK).arrayBuffer());
      hash.update(chunk);
      onProgress?.(Math.min(1, (off + chunk.length) / b.size));
      await new Promise((r) => setTimeout(r, 0));
    }
    return hash.digestHex();
  }
  const handle = new FsFile(file.uri).open();
  try {
    let read = 0;
    for (;;) {
      const chunk = handle.readBytes(HASH_CHUNK);
      if (!chunk.length) break;
      hash.update(chunk);
      read += chunk.length;
      onProgress?.(Math.min(1, read / file.size));
      await new Promise((r) => setTimeout(r, 0));
      if (read >= file.size) break;
    }
  } finally {
    handle.close();
  }
  return hash.digestHex();
}

export class UploadError extends Error {
  constructor(message: string, public uncertain: boolean) { super(message); }
}

/** PUT bytes directly to the signed storage URL. The URL is never persisted. */
export async function putToSignedUrl(url: string, file: PickedFile, contentType: string, onProgress?: (f: number) => void): Promise<void> {
  if (file.blob) {
    let res: Response;
    try {
      res = await fetch(url, { method: "PUT", headers: { "Content-Type": contentType }, body: file.blob });
    } catch {
      throw new UploadError("Połączenie przerwane podczas wysyłania. Wynik nieznany.", true);
    }
    if (!res.ok) throw new UploadError(`Magazyn odrzucił plik (${res.status}).`, false);
    onProgress?.(1);
    return;
  }
  const task = LegacyFs.createUploadTask(url, file.uri, {
    httpMethod: "PUT",
    uploadType: LegacyFs.FileSystemUploadType.BINARY_CONTENT,
    headers: { "Content-Type": contentType },
  }, (p) => { if (p.totalBytesExpectedToSend > 0) onProgress?.(p.totalBytesSent / p.totalBytesExpectedToSend); });
  let result: LegacyFs.FileSystemUploadResult | null | undefined;
  try {
    result = await task.uploadAsync();
  } catch {
    throw new UploadError("Połączenie przerwane podczas wysyłania. Wynik nieznany.", true);
  }
  if (!result) throw new UploadError("Wysyłanie przerwane.", true);
  if (result.status < 200 || result.status >= 300) throw new UploadError(`Magazyn odrzucił plik (${result.status}).`, false);
}

/** Authorized native download into cache. Returns local file URI. */
export async function downloadToCache(url: string, headers: Record<string, string>, version: DocumentVersion): Promise<string> {
  const safe = version.fileName.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(-120) || "plik";
  const dir = `${LegacyFs.cacheDirectory}attachments/${version.id}/`;
  await LegacyFs.makeDirectoryAsync(dir, { intermediates: true }).catch(() => undefined);
  const res = await LegacyFs.downloadAsync(url, dir + safe, { headers });
  if (res.status < 200 || res.status >= 300) {
    await LegacyFs.deleteAsync(res.uri, { idempotent: true }).catch(() => undefined);
    throw new Error(res.status === 404 ? "Plik nie jest już dostępny." : `Pobieranie nie powiodło się (${res.status}).`);
  }
  return res.uri;
}

export function saveBlobInBrowser(blob: Blob, fileName: string) {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30_000);
}

/* Retry keys: non-secret metadata only (no tokens, no signed URLs). */
const PREFIX = "attachment-retry:v1:";

export function retryStorageKey(account: string, workspaceId: number | null, recordId: number, attachmentId: string | undefined, sha256: string, size: number) {
  return `${PREFIX}${account}:${workspaceId ?? 0}:${recordId}:${attachmentId ?? "new"}:${sha256}:${size}`;
}

export async function obtainRetryKey(storageKey: string): Promise<string> {
  try {
    const raw = await AsyncStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as { retryKey?: string };
      if (parsed.retryKey && /^[0-9a-f-]{36}$/i.test(parsed.retryKey)) return parsed.retryKey;
    }
  } catch { /* fall through */ }
  const retryKey = randomUUID();
  await AsyncStorage.setItem(storageKey, JSON.stringify({ retryKey, savedAt: new Date().toISOString() })).catch(() => undefined);
  return retryKey;
}

export async function clearRetryKey(storageKey: string) {
  await AsyncStorage.removeItem(storageKey).catch(() => undefined);
}

export function newLocalId() { return randomUUID(); }
