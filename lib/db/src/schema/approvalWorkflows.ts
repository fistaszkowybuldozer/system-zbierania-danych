import { sql } from "drizzle-orm";
import {
  pgTable,
  serial,
  text,
  integer,
  boolean,
  jsonb,
  timestamp,
  unique,
  index,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";
import { objectTypesTable } from "./objectTypes";
import { usersTable } from "./users";

export type WorkflowRole = "administrator" | "operator";
export type WorkflowTransitionKind = "standard" | "approve" | "reject";
export type WorkflowHistoryKind = WorkflowTransitionKind | "assigned" | "migrated";

export type WorkflowStatusDef = {
  key: string;
  label: string;
  color?: string;
  isInitial?: boolean;
  isFinal?: boolean;
};

export type WorkflowTransitionDef = {
  key: string;
  label: string;
  fromStatus: string;
  toStatus: string;
  allowedRoles: WorkflowRole[];
  kind: WorkflowTransitionKind;
  requireReason?: boolean;
  requireAttachment?: boolean;
  requiredFields?: string[];
};

export type WorkflowDefinition = {
  statuses: WorkflowStatusDef[];
  transitions: WorkflowTransitionDef[];
};

export type WorkflowApprovalStamp = {
  approvedBy: string;
  approvedByName: string;
  approvedAt: string;
  approvedVersion: number;
  transitionKey: string;
  transitionLabel: string;
  statusKey: string;
  statusLabel: string;
};

export type WorkflowState = {
  workflowId: number;
  workflowVersion: number;
  statusKey: string;
  statusLabel: string;
  statusColor?: string | null;
  isFinal: boolean;
  updatedAt: string;
  updatedBy: string | null;
  updatedByName: string | null;
  lastReason?: string | null;
  lastTransitionKind?: WorkflowHistoryKind;
  approval?: WorkflowApprovalStamp | null;
};

export const approvalWorkflowsTable = pgTable(
  "approval_workflows",
  {
    workspaceId: workspaceColumn(),
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    targetKind: text("target_kind").$type<"case" | "object_type">().notNull(),
    objectTypeId: integer("object_type_id").references(() => objectTypesTable.id),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  () => tenantPolicies("approval_workflows"),
).enableRLS();

export const approvalWorkflowVersionsTable = pgTable(
  "approval_workflow_versions",
  {
    workspaceId: workspaceColumn(),
    id: serial("id").primaryKey(),
    workflowId: integer("workflow_id")
      .notNull()
      .references(() => approvalWorkflowsTable.id),
    version: integer("version").notNull(),
    status: text("status").$type<"draft" | "published" | "withdrawn">().notNull().default("draft"),
    definition: jsonb("definition").$type<WorkflowDefinition>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("approval_workflow_version_unique").on(t.workflowId, t.version),
    ...tenantPolicies("approval_workflow_versions"),
  ],
).enableRLS();

export const workflowTransitionsHistoryTable = pgTable(
  "workflow_transitions_history",
  {
    workspaceId: workspaceColumn(),
    id: serial("id").primaryKey(),
    entityType: text("entity_type").$type<"case" | "record">().notNull(),
    entityId: integer("entity_id").notNull(),
    workflowId: integer("workflow_id").notNull(),
    workflowVersion: integer("workflow_version").notNull(),
    transitionKey: text("transition_key").notNull(),
    transitionLabel: text("transition_label").notNull(),
    transitionKind: text("transition_kind").$type<WorkflowHistoryKind>().notNull(),
    fromStatus: text("from_status"),
    fromStatusLabel: text("from_status_label"),
    toStatus: text("to_status").notNull(),
    toStatusLabel: text("to_status_label").notNull(),
    reason: text("reason"),
    actorId: text("actor_id").references(() => usersTable.id),
    actorName: text("actor_name").notNull(),
    contentVersion: integer("content_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index("workflow_transitions_entity_idx").on(
      t.entityType,
      t.entityId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    ...tenantPolicies("workflow_transitions_history"),
  ],
).enableRLS();

export const insertApprovalWorkflowSchema = createInsertSchema(approvalWorkflowsTable).omit({ id: true });
export const insertApprovalWorkflowVersionSchema = createInsertSchema(approvalWorkflowVersionsTable).omit({ id: true });
export const insertWorkflowTransitionHistorySchema = createInsertSchema(workflowTransitionsHistoryTable).omit({ id: true });

export type ApprovalWorkflow = typeof approvalWorkflowsTable.$inferSelect;
export type ApprovalWorkflowVersion = typeof approvalWorkflowVersionsTable.$inferSelect;
export type WorkflowTransitionHistoryRow = typeof workflowTransitionsHistoryTable.$inferSelect;
