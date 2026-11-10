import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { recordSourceAttachmentsTable } from "./recordSourceAttachments";
import { usersTable } from "./users";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

export type OcrJobStatus = "pending" | "processing" | "completed" | "retry_needed";
export type OcrJobResult = {
  title: string;
  content: string;
  suggestedTags: string[];
};

export const ocrJobsTable = pgTable(
  "ocr_jobs",
  {
    workspaceId: workspaceColumn(),
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    attachmentId: uuid("attachment_id")
      .notNull()
      .unique()
      .references(() => recordSourceAttachmentsTable.id, { onDelete: "cascade" }),
    idempotencyKey: uuid("idempotency_key").notNull(),
    imageSha256: text("image_sha256").notNull(),
    status: text("status").$type<OcrJobStatus>().notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    result: jsonb("result").$type<OcrJobResult | null>(),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    ...tenantPolicies("ocr_jobs", "owner"),
    uniqueIndex("ocr_jobs_owner_idempotency_key_unique").on(
      table.workspaceId,
      table.ownerId,
      table.idempotencyKey,
    ),
    index("ocr_jobs_status_updated_at_idx").on(table.status, table.updatedAt),
    check(
      "ocr_jobs_status_check",
      sql`${table.status} in ('pending', 'processing', 'completed', 'retry_needed')`,
    ),
    check("ocr_jobs_attempt_count_check", sql`${table.attemptCount} between 0 and 3`),
  ],
);

export type OcrJob = typeof ocrJobsTable.$inferSelect;
