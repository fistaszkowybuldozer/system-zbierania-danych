import { pgTable, serial, text, timestamp, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

export const reportDefinitionsTable = pgTable("report_definitions", {
  workspaceId: workspaceColumn(),
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  // JSON config for what query to run: { type: "count_by_tag" | "count_by_source" | "count_by_month" | "records_by_tag", tagId?: number }
  queryConfig: jsonb("query_config").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
}, () => tenantPolicies("report_definitions")).enableRLS();

export const insertReportDefinitionSchema = createInsertSchema(
  reportDefinitionsTable,
).omit({ id: true });
export const selectReportDefinitionSchema = createSelectSchema(
  reportDefinitionsTable,
);
export type InsertReportDefinition = z.infer<
  typeof insertReportDefinitionSchema
>;
export type ReportDefinition = typeof reportDefinitionsTable.$inferSelect;
