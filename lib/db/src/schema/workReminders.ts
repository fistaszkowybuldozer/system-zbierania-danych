import { sql } from "drizzle-orm";
import {
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { usersTable } from "./users";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";
import type { WorkPriority } from "./records";

export type WorkReminderRuleKey = "assigned" | "due_soon" | "overdue";

export const workRemindersTable = pgTable(
  "work_reminders",
  {
    workspaceId: workspaceColumn(),
    id: serial("id").primaryKey(),
    entityType: text("entity_type").$type<"record" | "case">().notNull(),
    entityId: integer("entity_id").notNull(),
    entityTitle: text("entity_title").notNull(),
    recipientUserId: text("recipient_user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    ruleKey: text("rule_key").$type<WorkReminderRuleKey>().notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }),
    dueTimezone: text("due_timezone"),
    priority: text("priority").$type<WorkPriority>(),
    workflowStatusLabel: text("workflow_status_label"),
    message: text("message").notNull(),
    pushDispatchedAt: timestamp("push_dispatched_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    unique("work_reminders_dedupe_unique").on(
      t.workspaceId,
      t.entityType,
      t.entityId,
      t.recipientUserId,
      t.ruleKey,
      t.dedupeKey,
    ),
    index("work_reminders_recipient_created_idx").on(
      t.workspaceId,
      t.recipientUserId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    ...tenantPolicies("work_reminders", "recipient"),
  ],
).enableRLS();

export const insertWorkReminderSchema = createInsertSchema(workRemindersTable).omit({ id: true });
export type WorkReminderRow = typeof workRemindersTable.$inferSelect;
