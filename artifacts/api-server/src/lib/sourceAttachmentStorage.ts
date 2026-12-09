import { randomUUID } from "node:crypto";
import { Storage } from "@google-cloud/storage";
import { and, eq, isNull, lte } from "drizzle-orm";
import { db } from "@workspace/db";
import { recordSourceAttachmentsTable } from "@workspace/db/schema";
import { logger } from "./logger";

const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";
const PRIVATE_OBJECT_DIR = process.env["PRIVATE_OBJECT_DIR"];

export const SOURCE_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export const MAX_SOURCE_IMAGE_BYTES = 10 * 1024 * 1024;
// Staged images must outlive common mobile offline-queue delays before a record
// claims them. Once attached, the image follows the record's lifetime instead.
export const SOURCE_UPLOAD_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const objectStorageClient = new Storage({
  credentials: {
    audience: "replit",
    subject_token_type: "access_token",
    token_url: `${REPLIT_SIDECAR_ENDPOINT}/token`,
    type: "external_account",
    credential_source: {
      url: `${REPLIT_SIDECAR_ENDPOINT}/credential`,
      format: {
        type: "json",
        subject_token_field_name: "access_token",
      },
    },
    universe_domain: "googleapis.com",
  },
  projectId: "",
});

function sourceFile(objectPath: string) {
  if (!PRIVATE_OBJECT_DIR) {
    throw new Error("PRIVATE_OBJECT_DIR is not configured");
  }
  const expectedPrefix = "/objects/record-sources/";
  if (!objectPath.startsWith(expectedPrefix)) {
    throw new Error("Invalid private source attachment path");
  }
  const relativeName = objectPath.slice(expectedPrefix.length);
  if (!/^[0-9a-f-]{36}$/i.test(relativeName)) {
    throw new Error("Invalid private source attachment identifier");
  }

  const pathParts = PRIVATE_OBJECT_DIR.replace(/^\/+|\/+$/g, "").split("/");
  const bucketName = pathParts[0];
  const prefix = pathParts.slice(1).join("/");
  if (!bucketName) throw new Error("PRIVATE_OBJECT_DIR is invalid");
  const objectName = [prefix, "record-sources", relativeName]
    .filter(Boolean)
    .join("/");
  return objectStorageClient.bucket(bucketName).file(objectName);
}

function validateImage(buffer: Buffer, contentType: string): boolean {
  if (contentType === "image/jpeg") {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (contentType === "image/png") {
    return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (contentType === "image/webp") {
    return buffer.length >= 12 &&
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP";
  }
  return false;
}

export async function persistSourceImage(input: {
  buffer: Buffer;
  contentType: string;
  fileName: string;
  ownerId: string;
}) {
  if (
    !SOURCE_IMAGE_MIME_TYPES.includes(
      input.contentType as (typeof SOURCE_IMAGE_MIME_TYPES)[number],
    ) ||
    input.buffer.length === 0 ||
    input.buffer.length > MAX_SOURCE_IMAGE_BYTES ||
    !validateImage(input.buffer, input.contentType)
  ) {
    throw new Error("Invalid or unsupported source image");
  }

  const id = randomUUID();
  const objectPath = `/objects/record-sources/${id}`;
  const file = sourceFile(objectPath);
  try {
    await file.save(input.buffer, {
      resumable: false,
      metadata: {
        contentType: input.contentType,
        cacheControl: "private, no-store",
        metadata: { ownerId: input.ownerId },
      },
    });
  } catch (error) {
    await deletePrivateSourceImage(objectPath).catch((cleanupError) => {
      logger.error({ err: cleanupError, attachmentId: id }, "Failed to clean partial source upload");
    });
    throw error;
  }

  return {
    id,
    ownerId: input.ownerId,
    objectPath,
    fileName: input.fileName.replace(/[\\/\r\n\0]/g, "_").slice(0, 255) || "scan",
    contentType: input.contentType,
    size: input.buffer.length,
    expiresAt: new Date(Date.now() + SOURCE_UPLOAD_RETENTION_MS),
  };
}

export async function deletePrivateSourceImage(objectPath: string) {
  await sourceFile(objectPath).delete({ ignoreNotFound: true });
}

export async function readPrivateSourceImage(objectPath: string): Promise<Buffer> {
  const [buffer] = await sourceFile(objectPath).download();
  return buffer;
}

export async function streamPrivateSourceImage(
  objectPath: string,
  fileName: string,
  response: import("express").Response,
) {
  const file = sourceFile(objectPath);
  const [exists] = await file.exists();
  if (!exists) return false;
  const [metadata] = await file.getMetadata();
  response.setHeader("Content-Type", metadata.contentType ?? "application/octet-stream");
  response.setHeader("Content-Length", String(metadata.size ?? 0));
  response.setHeader("Cache-Control", "private, no-store, max-age=0");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader(
    "Content-Disposition",
    `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
  );

  await new Promise<void>((resolve, reject) => {
    const stream = file.createReadStream();
    stream.on("error", reject);
    response.on("finish", resolve);
    response.on("close", resolve);
    stream.pipe(response);
  });
  return true;
}

export async function cleanupExpiredSourceImages() {
  const expired = await db
    .select({ id: recordSourceAttachmentsTable.id })
    .from(recordSourceAttachmentsTable)
    .where(
      and(
        isNull(recordSourceAttachmentsTable.recordId),
        lte(recordSourceAttachmentsTable.expiresAt, new Date()),
      ),
    )
    .limit(100);

  for (const { id } of expired) {
    try {
      await db.transaction(async (tx) => {
        const [attachment] = await tx
          .select()
          .from(recordSourceAttachmentsTable)
          .where(
            and(
              isNull(recordSourceAttachmentsTable.recordId),
              lte(recordSourceAttachmentsTable.expiresAt, new Date()),
              // IDs are generated UUIDs and uniquely identify a staged upload.
              eq(recordSourceAttachmentsTable.id, id),
            ),
          )
          .for("update")
          .limit(1);
        if (!attachment) return;
        await deletePrivateSourceImage(attachment.objectPath);
        await tx
          .delete(recordSourceAttachmentsTable)
          .where(eq(recordSourceAttachmentsTable.id, id));
      });
    } catch (err) {
      logger.error({ err, attachmentId: id }, "Failed to clean expired source attachment");
    }
  }
}

export function startSourceAttachmentCleanup() {
  const run = () => {
    void cleanupExpiredSourceImages().catch((err) => {
      logger.error({ err }, "Source attachment cleanup failed");
    });
  };
  run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
}
