import { sql } from "drizzle-orm";
import {
  index,
  pgTable,
  serial,
  integer,
  text,
  jsonb,
  timestamp,
  pgEnum,
} from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

export const recordHistoryActionEnum = pgEnum("record_history_action", [
  "created",
  "updated",
  "deleted",
]);

// Structured diff stored per update. Only fields that actually changed are present.
export type RecordChangeSet = {
  title?: { from: string; to: string };
  content?: { from: string; to: string };
  location?: { from: string; to: string };
  typedObject?: { from: string; to: string };
  tags?: { added: string[]; removed: string[] };
  assignee?: { from: string | null; to: string | null };
  dueAt?: { from: string | null; to: string | null; timezone?: string | null };
  priority?: { from: string | null; to: string | null };
  workflowTransition?: {
    fromStatus: string | null;
    toStatus: string;
    transitionLabel: string;
    kind: string;
    reason?: string | null;
    contentVersion?: number;
  };
};

// Intentionally no FK to recordsTable — history must survive record deletion
// (it's what lets us show "record X was deleted" in the log) and must not
// block a DELETE with a referential integrity error.
export const recordHistoryTable = pgTable("record_history", {
  workspaceId: workspaceColumn(),
  id: serial("id").primaryKey(),
  recordId: integer("record_id").notNull(),
  // Snapshot of the record's title at the time of the event, so entries stay
  // readable even after the record itself is deleted.
  recordTitle: text("record_title").notNull(),
  action: recordHistoryActionEnum("action").notNull(),
  changes: jsonb("changes").$type<RecordChangeSet>(),
  // Tag context at the time of this event; nullable only for legacy history.
  tagIds: integer("tag_ids").array(),
  userId: text("user_id").references(() => usersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    // Stamp at insertion rather than transaction start. This prevents a long
    // writer transaction that commits later from appearing before a reader's
    // read-through cursor.
    .default(sql`clock_timestamp()`),
}, (table) => [
  ...tenantPolicies("record_history", "history"),
  // Supports the per-record history endpoint's equality filter and stable
  // newest-first ordering without sorting the record's matching events.
  index("record_history_record_created_id_idx").on(
    table.recordId,
    table.createdAt.desc(),
    table.id.desc(),
  ),
  // The installed Drizzle version cannot declare PostgreSQL INCLUDE columns.
  // Keeping user_id as the final key still covers feed filtering/counting;
  // created_at,id preserve the required ordering.
  index("record_history_created_id_user_idx").on(
    table.createdAt.desc(),
    table.id.desc(),
    table.userId,
  ),
]);

export const insertRecordHistorySchema = createInsertSchema(
  recordHistoryTable,
).omit({ id: true });
export const selectRecordHistorySchema = createSelectSchema(recordHistoryTable);
export type InsertRecordHistory = z.infer<typeof insertRecordHistorySchema>;
export type RecordHistoryEntry = typeof recordHistoryTable.$inferSelect;
