import {
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

export type AuditedEntityType = "tag" | "report_definition";
export type EntityHistoryAction = "created" | "updated" | "deleted";
export type EntityHistoryField =
  | "name"
  | "color"
  | "description"
  | "queryConfig";
export type EntityHistoryFieldChange = { from: string; to: string };
export type EntityHistoryChanges = Partial<
  Record<EntityHistoryField, EntityHistoryFieldChange>
>;

export const entityHistoryTable = pgTable(
  "entity_history",
  {
    workspaceId: workspaceColumn(),
    id: serial("id").primaryKey(),
    entityType: text("entity_type").$type<AuditedEntityType>().notNull(),
    entityId: integer("entity_id").notNull(),
    entityName: text("entity_name").notNull(),
    action: text("action").$type<EntityHistoryAction>().notNull(),
    changes: jsonb("changes").$type<EntityHistoryChanges>(),
    userId: text("user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    actorName: text("actor_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    ...tenantPolicies("entity_history"),
    index("entity_history_entity_idx").on(
      table.entityType,
      table.entityId,
      table.createdAt,
    ),
    index("entity_history_created_at_idx").on(table.createdAt),
  ],
);

export type EntityHistoryEntry = typeof entityHistoryTable.$inferSelect;