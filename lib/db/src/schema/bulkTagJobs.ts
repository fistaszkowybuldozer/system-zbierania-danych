import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies, linkPolicies } from "./workspace-policies";

export type BulkTagJobStatus =
  | "pending"
  | "processing"
  | "completed"
  | "partial_failure";

export const bulkTagJobsTable = pgTable(
  "bulk_tag_jobs",
  {
    workspaceId: workspaceColumn(),
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    // Immutable authorization snapshot of the accepted selection. Retained when
    // records are deleted so counters do not expose subsequently restricted data.
    recordIds: integer("record_ids").array().notNull().default(sql`'{}'::integer[]`),
    tagIds: jsonb("tag_ids").$type<number[]>().notNull(),
    action: text("action").$type<"add" | "remove">().notNull(),
    status: text("status")
      .$type<BulkTagJobStatus>()
      .notNull()
      .default("pending"),
    targetCount: integer("target_count").notNull(),
    requestedCount: integer("requested_count").notNull().default(0),
    changedCount: integer("changed_count").notNull().default(0),
    cursor: integer("cursor").notNull().default(0),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Frozen after completion/partial failure; starts the final-result retention.
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    ...tenantPolicies("bulk_tag_jobs", "owner"),
    index("bulk_tag_jobs_owner_created_idx").on(table.ownerId, table.createdAt),
    index("bulk_tag_jobs_status_created_idx").on(table.status, table.createdAt),
    check(
      "bulk_tag_jobs_status_check",
      sql`${table.status} in ('pending', 'processing', 'completed', 'partial_failure')`,
    ),
    check("bulk_tag_jobs_action_check", sql`${table.action} in ('add', 'remove')`),
    check(
      "bulk_tag_jobs_counts_check",
      sql`${table.targetCount} >= 0 and ${table.requestedCount} >= 0 and ${table.changedCount} >= 0 and ${table.changedCount} <= ${table.requestedCount}`,
    ),
  ],
);

export type BulkTagJob = typeof bulkTagJobsTable.$inferSelect;

export const bulkTagJobRecordsTable = pgTable(
  "bulk_tag_job_records",
  {
    jobId: uuid("job_id")
      .notNull()
      .references(() => bulkTagJobsTable.id, { onDelete: "cascade" }),
    // Deliberately no FK to records: deleted records must stay in the immutable
    // selection so the worker can report that the accepted operation was partial.
    recordId: integer("record_id").notNull(),
  },
  (table) => [...linkPolicies("bulk_tag_job_records"), primaryKey({ columns: [table.jobId, table.recordId] })],
);

export type BulkTagJobRecord = typeof bulkTagJobRecordsTable.$inferSelect;
