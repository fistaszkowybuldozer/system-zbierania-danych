import { pgTable, serial, text, integer, boolean, jsonb, unique, foreignKey } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";
import { foldersTable } from "./folders";
import type { recordsTable } from "./records";
import type { WorkflowState } from "./approvalWorkflows";

export const casesTable = pgTable("cases", {
  workspaceId: workspaceColumn(),
  id: serial("id").primaryKey(),
  subject: text("subject").notNull(),
  description: text("description").notNull().default(""),
  notes: text("notes").notNull().default(""),
  folderId: integer("folder_id"),
  archived: boolean("archived").notNull().default(false),
  version: integer("version").notNull().default(1),
  typedObject: jsonb("typed_object").$type<typeof recordsTable.$inferSelect.typedObject>(),
  workflowState: jsonb("workflow_state").$type<WorkflowState | null>(),
}, (t) => [
  unique("cases_workspace_id_unique").on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.folderId], foreignColumns: [foldersTable.workspaceId, foldersTable.id] }),
  ...tenantPolicies("cases"),
]).enableRLS();
export const insertCaseSchema = createInsertSchema(casesTable).omit({ id: true });
export type Case = typeof casesTable.$inferSelect;
