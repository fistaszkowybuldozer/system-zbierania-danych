import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaceColumn } from "./workspace-column";
import { workspaceRuntimeRole, recordPermissionSql } from "./workspace-policies";
import { recordsTable } from "./records";

export type AiFieldExtractionProposal = {
  key: string;
  value: string | number | string[] | null;
  quote: string | null;
  page: number | null;
  confidence: number | null;
  missingReason: string | null;
};

export type AiFieldExtractionResult = {
  proposals: AiFieldExtractionProposal[];
  processedPages: number[];
  truncated: boolean;
};

export const aiFieldExtractionJobsTable = pgTable(
  "ai_field_extraction_jobs",
  {
    workspaceId: workspaceColumn(),
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    recordId: integer("record_id").notNull().references(() => recordsTable.id, { onDelete: "cascade" }),
    recordVersion: integer("record_version").notNull(),
    sourceVersionId: uuid("source_version_id").notNull(),
    sourceIsLegacy: integer("source_is_legacy").notNull().default(0),
    sourceSha256: text("source_sha256"),
    objectTypeId: integer("object_type_id").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    definitionSnapshot: jsonb("definition_snapshot").notNull(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    status: text("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    result: jsonb("result").$type<AiFieldExtractionResult | null>(),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => {
    const scopedRecordRead = sql`EXISTS (
      SELECT 1 FROM public.records r
      WHERE r.id = ${table.recordId}
        AND r.workspace_id = nullif(current_setting('app.workspace_id', true), '')::integer
        AND ${sql.raw(recordPermissionSql("r.id", false))}
    )`;
    const scopedRecordWrite = sql`EXISTS (
      SELECT 1 FROM public.records r
      WHERE r.id = ${table.recordId}
        AND r.workspace_id = nullif(current_setting('app.workspace_id', true), '')::integer
        AND ${sql.raw(recordPermissionSql("r.id", true))}
    )`;
    const member = sql`(SELECT role FROM public.workspace_members
      WHERE user_id = nullif(current_setting('app.user_id', true), '')
        AND workspace_id = nullif(current_setting('app.workspace_id', true), '')::integer)`;
    return [
      uniqueIndex("ai_field_extraction_owner_idempotency_unique").on(
        table.workspaceId,
        table.ownerId,
        table.idempotencyKey,
      ),
      index("ai_field_extraction_status_updated_at_idx").on(table.status, table.updatedAt),
      check("ai_field_extraction_status_check", sql`${table.status} in ('pending','processing','completed','retry_needed')`),
      check("ai_field_extraction_attempt_count_check", sql`${table.attemptCount} between 0 and 3`),
      check("ai_field_extraction_source_legacy_check", sql`${table.sourceIsLegacy} in (0,1)`),
      pgPolicy("ai_field_extraction_jobs_read", {
        for: "select",
        to: workspaceRuntimeRole,
        using: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${table.ownerId} = nullif(current_setting('app.user_id', true), '')
          AND ${scopedRecordRead}`,
      }),
      pgPolicy("ai_field_extraction_jobs_insert", {
        for: "insert",
        to: workspaceRuntimeRole,
        withCheck: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${member} IN ('administrator','operator')
          AND ${scopedRecordWrite}`,
      }),
      pgPolicy("ai_field_extraction_jobs_update", {
        for: "update",
        to: workspaceRuntimeRole,
        using: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${table.ownerId} = nullif(current_setting('app.user_id', true), '')
          AND ${member} IN ('administrator','operator')
          AND ${scopedRecordWrite}`,
        withCheck: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${table.ownerId} = nullif(current_setting('app.user_id', true), '')
          AND ${member} IN ('administrator','operator')
          AND ${scopedRecordWrite}`,
      }),
      pgPolicy("ai_field_extraction_jobs_delete", {
        for: "delete",
        to: workspaceRuntimeRole,
        using: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${table.ownerId} = nullif(current_setting('app.user_id', true), '')
          AND ${member} IN ('administrator','operator')
          AND ${scopedRecordWrite}`,
      }),
    ];
  },
).enableRLS();

export type AiFieldExtractionJob = typeof aiFieldExtractionJobsTable.$inferSelect;
