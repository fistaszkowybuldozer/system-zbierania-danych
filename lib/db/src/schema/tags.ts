import { pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

export const tagsTable = pgTable("tags", {
  workspaceId: workspaceColumn(),
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  color: text("color").notNull().default("#6366f1"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
}, (t) => [...tenantPolicies("tags"), uniqueIndex("tags_workspace_name_unique").on(t.workspaceId, t.name)]).enableRLS();

export const insertTagSchema = createInsertSchema(tagsTable).omit({ id: true });
export const selectTagSchema = createSelectSchema(tagsTable);
export type InsertTag = z.infer<typeof insertTagSchema>;
export type Tag = typeof tagsTable.$inferSelect;
