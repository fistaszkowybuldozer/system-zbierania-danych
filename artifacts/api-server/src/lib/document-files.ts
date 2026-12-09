import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import type { Response } from "express";
import { objectStorageClient } from "./sourceAttachmentStorage";

export const MAX_DOCUMENT_BYTES = 512 * 1024 * 1024;
export function safeDocumentName(name: string) {
  return name.normalize("NFKC").replace(/[\u0000-\u001f\u007f-\u009f/\\<>:"|?*\u202a-\u202e\u2066-\u2069]/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 180) || "dokument";
}

export function hasDocumentSignature(b: Buffer, mime: string): boolean {
  const ascii = (start: number, end: number) => b.toString("ascii", start, end);
  switch (mime) {
    case "image/jpeg": return b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255;
    case "image/png": return b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    case "image/webp": return ascii(0,4) === "RIFF" && ascii(8,12) === "WEBP";
    case "application/pdf": return ascii(0,5) === "%PDF-";
    case "audio/wav": return ascii(0,4) === "RIFF" && ascii(8,12) === "WAVE";
    case "audio/ogg": return ascii(0,4) === "OggS";
    case "audio/mpeg": return ascii(0,3) === "ID3" || (b.length >= 2 && b[0] === 255 && (b[1]! & 0xe0) === 0xe0 && (b[1]! & 0x18) !== 8);
    case "video/mp4": return b.length >= 12 && ascii(4,8) === "ftyp" && /^(isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash)$/.test(ascii(8,12));
    case "video/webm": return b.subarray(0,4).equals(Buffer.from([26,69,223,163])) && b.includes(Buffer.from("webm"));
    default: return false;
  }
}

export function documentFile(id: string, staging = false) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error("Invalid object id");
  const parts = process.env.PRIVATE_OBJECT_DIR?.replace(/^\/+|\/+$/g, "").split("/");
  if (!parts?.[0]) throw new Error("Private storage not configured");
  return objectStorageClient.bucket(parts[0]).file([...parts.slice(1), staging ? "document-transfers" : "document-versions", id].join("/"));
}

export async function documentUploadUrl(id: string) {
  const file = documentFile(id, true);
  const response = await fetch("http://127.0.0.1:1106/object-storage/signed-object-url", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({bucket_name: file.bucket.name, object_name: file.name, method: "PUT", expires_at: new Date(Date.now()+15*60_000).toISOString()}),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error("Unable to authorize private upload");
  const result = await response.json() as { signed_url: string };
  return result.signed_url;
}

// Copy a specific staging generation before checking it. A still-valid PUT URL
// can overwrite staging but can never overwrite an accepted permanent version.
export async function verifyAndFreezeDocument(row: {id: string; size: number; sha256: string; contentType: string}) {
  const target = documentFile(row.id);
  const source = documentFile(row.id, true);
  if (!(await target.exists())[0]) {
    const [metadata] = await source.getMetadata();
    if (Number(metadata.size) !== row.size) throw new InvalidDocumentError("Rozmiar pliku nie zgadza się z deklaracją.");
    const generation = metadata.generation;
    if (!generation) throw new Error("Missing upload generation");
    try {
      await source.bucket.file(source.name, { generation }).copy(target, {preconditionOpts: {ifGenerationMatch: 0}});
    } catch (err) {
      if ((err as { code?: number })?.code !== 412) throw err;
    }
  }
  const hash = createHash("sha256");
  let size = 0;
  let header = Buffer.alloc(0);
  for await (const chunk of target.createReadStream()) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > row.size || size > MAX_DOCUMENT_BYTES) {
      await target.delete({ignoreNotFound:true});
      throw new InvalidDocumentError("Plik jest za duży.");
    }
    if (header.length < 4096) header = Buffer.concat([header, bytes.subarray(0,4096-header.length)]);
    hash.update(bytes);
  }
  if (size !== row.size || hash.digest("hex") !== row.sha256 || !hasDocumentSignature(header, row.contentType)) {
    await target.delete({ignoreNotFound:true});
    throw new InvalidDocumentError("Nieprawidłowy typ, rozmiar lub suma kontrolna pliku.");
  }
  await target.setMetadata({contentType: row.contentType, cacheControl: "private, no-store"});
}
export class InvalidDocumentError extends Error {}

export function parseDocumentRange(range: string | undefined, size: number) {
  if (!range) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) throw new InvalidDocumentError("Invalid range");
  const start = match[1] ? Number(match[1]) : Math.max(0, size-Number(match[2]));
  const end = match[1] ? (match[2] ? Math.min(size-1, Number(match[2])) : size-1) : size-1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end || end < 0) throw new InvalidDocumentError("Invalid range");
  return {start,end};
}
export async function streamDocument(row: {id: string; fileName: string; contentType: string; size: number}, range: string | undefined, res: Response) {
  let bounds;
  try { bounds = parseDocumentRange(range, row.size); }
  catch { res.setHeader("Content-Range", `bytes */${row.size}`); res.sendStatus(416); return; }
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Type", row.contentType);
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(safeDocumentName(row.fileName))}`);
  res.setHeader("Content-Length", bounds ? bounds.end-bounds.start+1 : row.size);
  if (bounds) { res.status(206); res.setHeader("Content-Range", `bytes ${bounds.start}-${bounds.end}/${row.size}`); }
  await pipeline(documentFile(row.id).createReadStream(bounds ?? {}), res);
}
