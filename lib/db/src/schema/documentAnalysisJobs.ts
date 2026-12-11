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

export type DocumentAnalysisSourceSnapshot = {
  recordId: number;
  title: string;
  recordVersion: number;
  versionId: string | null;
  documentVersion: number | null;
  fileName: string | null;
  sha256: string | null;
  text: string;
  truncated: boolean;
};

export type DocumentAnalysisCitation = {
  sourceRecordId: number;
  quote: string;
};

export type DocumentAnalysisFinding = {
  text: string;
  citations: DocumentAnalysisCitation[];
};

export type DocumentAnalysisResult = {
  answer: string;
  facts: DocumentAnalysisFinding[];
  discrepancies: DocumentAnalysisFinding[];
  missingData: string[];
};

export const documentAnalysisJobsTable = pgTable(
  "document_analysis_jobs",
  {
    workspaceId: workspaceColumn(),
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    caseId: integer("case_id"),
    sourceRecordIds: integer("source_record_ids").array().notNull(),
    sources: jsonb("sources").$type<DocumentAnalysisSourceSnapshot[]>().notNull(),
    analysisType: text("analysis_type").notNull(),
    question: text("question"),
    status: text("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    result: jsonb("result").$type<DocumentAnalysisResult | null>(),
    errorMessage: text("error_message"),
    savedRecordId: integer("saved_record_id"),
    savedCommentId: integer("saved_comment_id"),
    savedKind: text("saved_kind"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => {
    const sourceAccess = sql`NOT EXISTS (
      SELECT 1 FROM unnest(${table.sourceRecordIds}) AS source_record_id
      WHERE NOT EXISTS (
        SELECT 1 FROM public.records r
        WHERE r.id = source_record_id
          AND r.workspace_id = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${sql.raw(recordPermissionSql("r.id", false))}
      )
    )`;
    const sourceWriteAccess = sql`NOT EXISTS (
      SELECT 1 FROM unnest(${table.sourceRecordIds}) AS source_record_id
      WHERE NOT EXISTS (
        SELECT 1 FROM public.records r
        WHERE r.id = source_record_id
          AND r.workspace_id = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${sql.raw(recordPermissionSql("r.id", true))}
      )
    )`;
    const membership = sql`(SELECT role FROM public.workspace_members
      WHERE user_id = nullif(current_setting('app.user_id', true), '')
        AND workspace_id = nullif(current_setting('app.workspace_id', true), '')::integer)`;
    return [
      index("document_analysis_status_updated_at_idx").on(table.status, table.updatedAt),
      index("document_analysis_owner_created_at_idx").on(table.workspaceId, table.ownerId, table.createdAt),
      uniqueIndex("document_analysis_owner_idempotency_unique").on(
        table.workspaceId,
        table.ownerId,
        table.idempotencyKey,
      ),
      check("document_analysis_status_check", sql`${table.status} IN ('pending','processing','completed','retry_needed')`),
      check("document_analysis_type_check", sql`${table.analysisType} IN ('summary','compare','question','synthesis')`),
      check("document_analysis_attempt_count_check", sql`${table.attemptCount} BETWEEN 0 AND 3`),
      pgPolicy("document_analysis_jobs_read", {
        for: "select",
        to: workspaceRuntimeRole,
        using: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${table.ownerId} = nullif(current_setting('app.user_id', true), '')
          AND ${membership} IS NOT NULL AND ${sourceAccess}`,
      }),
      pgPolicy("document_analysis_jobs_insert", {
        for: "insert",
        to: workspaceRuntimeRole,
        withCheck: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${table.ownerId} = nullif(current_setting('app.user_id', true), '')
          AND ${membership} IS NOT NULL AND ${sourceAccess}`,
      }),
      pgPolicy("document_analysis_jobs_update", {
        for: "update",
        to: workspaceRuntimeRole,
        using: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${table.ownerId} = nullif(current_setting('app.user_id', true), '')
          AND ${membership} IS NOT NULL AND ${sourceAccess}`,
        withCheck: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${table.ownerId} = nullif(current_setting('app.user_id', true), '')
          AND ${membership} IS NOT NULL AND ${sourceAccess}`,
      }),
      pgPolicy("document_analysis_jobs_delete", {
        for: "delete",
        to: workspaceRuntimeRole,
        using: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
          AND ${table.ownerId} = nullif(current_setting('app.user_id', true), '')
          AND ${membership} IN ('administrator','operator') AND ${sourceWriteAccess}`,
      }),
    ];
  },
).enableRLS();

export type DocumentAnalysisJob = typeof documentAnalysisJobsTable.$inferSelect;
