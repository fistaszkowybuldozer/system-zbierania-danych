import { pgTable, serial, text, integer, boolean, unique, foreignKey, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

export const foldersTable = pgTable("folders", {
  workspaceId: workspaceColumn(),
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  parentId: integer("parent_id"),
  archived: boolean("archived").notNull().default(false),
  version: integer("version").notNull().default(1),
}, (t) => [
  unique("folders_workspace_id_unique").on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.parentId], foreignColumns: [t.workspaceId, t.id] }),
  check("folders_not_self_parent", sql`${t.parentId} IS NULL OR ${t.parentId} <> ${t.id}`),
  ...tenantPolicies("folders"),
]).enableRLS();
export const insertFolderSchema = createInsertSchema(foldersTable).omit({ id: true });
export type Folder = typeof foldersTable.$inferSelect;
