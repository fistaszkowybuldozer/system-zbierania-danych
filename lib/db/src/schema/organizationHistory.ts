import { pgTable, serial, integer, text, timestamp, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

// Deliberately no entity FK: deletion must not erase the audit trail.
export const organizationHistoryTable = pgTable("organization_history", {
  workspaceId: workspaceColumn(),
  id: serial("id").primaryKey(),
  entityType: text("entity_type").notNull(),
  entityId: integer("entity_id").notNull(),
  action: text("action").notNull(),
  userId: text("user_id").notNull(),
  changes: jsonb("changes").$type<{ [key: string]: unknown }>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, () => tenantPolicies("organization_history")).enableRLS();
export const insertOrganizationHistorySchema = createInsertSchema(organizationHistoryTable).omit({ id: true });
