import { pgTable, serial, text, integer, jsonb, unique, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

export const objectTypesTable = pgTable("object_types", {
  workspaceId: workspaceColumn(),
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  position: integer("position").notNull().default(0),
  retired: integer("retired").notNull().default(0),
}, () => tenantPolicies("object_types")).enableRLS();
export const objectTypeVersionsTable = pgTable("object_type_versions", {
  workspaceId: workspaceColumn(),
  id: serial("id").primaryKey(),
  typeId: integer("type_id").notNull().references(() => objectTypesTable.id),
  version: integer("version").notNull(),
  status: text("status").notNull().default("draft"),
  definition: jsonb("definition").$type<{ fields: unknown[]; recordTemplate: string; caseTemplate: string }>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [unique("object_type_version_unique").on(t.typeId, t.version), ...tenantPolicies("object_type_versions")]).enableRLS();
export const insertObjectTypeSchema = createInsertSchema(objectTypesTable).omit({ id: true });
export const insertObjectTypeVersionSchema = createInsertSchema(objectTypeVersionsTable).omit({ id: true });
