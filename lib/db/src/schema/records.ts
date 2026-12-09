import {
  pgTable,
  serial,
  text,
  varchar,
  timestamp,
  pgEnum,
  integer,
  jsonb,
  unique,
} from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";
import type { WorkflowState } from "./approvalWorkflows";

export const recordSourceEnum = pgEnum("record_source", [
  "web_form",
  "mobile",
  "api",
]);

export type WorkPriority = "low" | "normal" | "high" | "urgent";

export const recordsTable = pgTable("records", {
  id: serial("id").primaryKey(),
  workspaceId: workspaceColumn(),
  title: text("title").notNull(),
  content: text("content").notNull().default(""),
  location: varchar("location", { length: 1000 }),
  source: recordSourceEnum("source").notNull().default("web_form"),
  createdBy: text("created_by").references(() => usersTable.id),
  assigneeId: text("assignee_id").references(() => usersTable.id, { onDelete: "set null" }),
  dueAt: timestamp("due_at", { withTimezone: true }),
  dueTimezone: text("due_timezone"),
  priority: text("priority").$type<WorkPriority>(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  version: integer("version").notNull().default(1),
  typedObject: jsonb("typed_object").$type<{
    typeId: number; schemaVersion: number;
    values: { [key: string]: string | number | string[] | null };
  }>(),
  workflowState: jsonb("workflow_state").$type<WorkflowState | null>(),
}, (t) => [unique("records_workspace_id_unique").on(t.id, t.workspaceId), ...tenantPolicies("records", "record")]).enableRLS();

export const insertRecordSchema = createInsertSchema(recordsTable).omit({
  id: true,
});
export const selectRecordSchema = createSelectSchema(recordsTable);
export type InsertRecord = z.infer<typeof insertRecordSchema>;
export type Record = typeof recordsTable.$inferSelect;
