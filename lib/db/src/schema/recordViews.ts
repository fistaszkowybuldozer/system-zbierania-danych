import { pgTable, serial, text, jsonb, timestamp, index } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

export type RecordViewFilters = {
  source?: "web_form" | "mobile" | "api";
  tagId?: number;
  from?: string;
  to?: string;
  assigneeId?: string;
  priority?: "low" | "normal" | "high" | "urgent";
  deadlineStatus?: "overdue" | "due_soon" | "upcoming" | "none" | "closed";
};

export const recordViewsTable = pgTable(
  "record_views",
  {
    workspaceId: workspaceColumn(),
    id: serial("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    filters: jsonb("filters").$type<RecordViewFilters>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [...tenantPolicies("record_views", "owner"), index("record_views_owner_id_idx").on(table.ownerId)],
);

export type RecordView = typeof recordViewsTable.$inferSelect;
