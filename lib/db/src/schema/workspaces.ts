import { sql } from "drizzle-orm";
import { pgTable, serial, text, integer, timestamp, primaryKey, boolean, jsonb } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const workspacesTable = pgTable("workspaces", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  accessRevision: integer("access_revision").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const workspaceMembersTable = pgTable("workspace_members", {
  workspaceId: integer("workspace_id").notNull().references(() => workspacesTable.id),
  userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  role: text("role").$type<"administrator" | "operator" | "viewer">().notNull(),
  notificationsReadAt: timestamp("notifications_read_at", { withTimezone: true }),
  notificationsOnCreated: boolean("notifications_on_created").notNull().default(true),
  notificationsOnUpdated: boolean("notifications_on_updated").notNull().default(true),
  notificationsOnDeleted: boolean("notifications_on_deleted").notNull().default(true),
  notificationsOnAssigned: boolean("notifications_on_assigned").notNull().default(true),
  notificationsOnDueSoon: boolean("notifications_on_due_soon").notNull().default(true),
  notificationsOnOverdue: boolean("notifications_on_overdue").notNull().default(true),
  reminderLeadHours: integer("reminder_lead_hours").notNull().default(24),
  notificationsTagIds: integer("notifications_tag_ids").array().notNull().default(sql`'{}'::integer[]`),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })]);
export const workspaceGroupsTable = pgTable("workspace_groups", {
  id: serial("id").primaryKey(),
  workspaceId: integer("workspace_id").notNull().references(() => workspacesTable.id),
  name: text("name").notNull(),
  userIds: text("user_ids").array().notNull().default(sql`'{}'::text[]`),
});
export type AccessGrant = { kind: "user" | "group"; id: string; write: boolean };
// Rules survive record deletion, so historical metadata keeps its restrictions.
// All applicable rules must grant access; a rule with no grants is admin-only.
export const workspaceAccessRulesTable = pgTable("workspace_access_rules", {
  id: serial("id").primaryKey(),
  workspaceId: integer("workspace_id").notNull().references(() => workspacesTable.id),
  name: text("name").notNull(),
  targetType: text("target_type").$type<"record" | "collection">().notNull(),
  targetId: integer("target_id").notNull(),
  recordIds: integer("record_ids").array().notNull().default(sql`'{}'::integer[]`),
  grants: jsonb("grants").$type<AccessGrant[]>().notNull().default([]),
});
