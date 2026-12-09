import { pgTable, uuid, integer, text, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

// Deliberately no cascading FK: cleanup receipts must survive record/account
// deletion and storage outages. Record existence is checked under RLS by API.
export const documentVersionsTable = pgTable("document_versions", {
  workspaceId: workspaceColumn(),
  id: uuid("id").primaryKey(),
  recordId: integer("record_id").notNull(),
  ownerId: text("owner_id").notNull(),
  attachmentId: uuid("attachment_id").notNull(),
  version: integer("version").notNull(),
  retryKey: uuid("retry_key").notNull(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  size: integer("size").notNull(),
  sha256: text("sha256").notNull(),
  status: text("status").notNull().default("pending"),
  storageKind: text("storage_kind").notNull().default("document"),
  stagingCleanedAt: timestamp("staging_cleaned_at", { withTimezone: true }),
  nextCleanupAt: timestamp("next_cleanup_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (t) => [
  ...tenantPolicies("document_versions", "attachment"),
  uniqueIndex("document_versions_retry_unique").on(t.workspaceId, t.ownerId, t.retryKey),
  uniqueIndex("document_versions_number_unique").on(t.workspaceId, t.recordId, t.attachmentId, t.version),
  index("document_versions_record_idx").on(t.workspaceId, t.recordId),
]).enableRLS();

export const insertDocumentVersionSchema = createInsertSchema(documentVersionsTable);
export type DocumentVersionRow = typeof documentVersionsTable.$inferSelect;
