import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  timestamp,
  integer,
  boolean,
} from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { rolesTable } from "./roles";

export const usersTable = pgTable("users", {
  id: text("id").primaryKey(), // Clerk user ID
  email: text("email").notNull(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  roleId: integer("role_id")
    .notNull()
    .references(() => rolesTable.id)
    .default(3), // default to "viewer" (seeded as id=3)
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  // Cursor for the notification feed: entries newer than this are "unread".
  // Null means the user has never opened the notification panel.
  notificationsReadAt: timestamp("notifications_read_at", {
    withTimezone: true,
  }),
  notificationsOnCreated: boolean("notifications_on_created")
    .notNull()
    .default(true),
  notificationsOnUpdated: boolean("notifications_on_updated")
    .notNull()
    .default(true),
  notificationsOnDeleted: boolean("notifications_on_deleted")
    .notNull()
    .default(true),
  notificationsTagIds: integer("notifications_tag_ids")
    .array()
    .notNull()
    .default(sql`'{}'::integer[]`),
  // Legacy one-token registration, retained until existing installations migrate.
  expoPushToken: text("expo_push_token"),
});

export const insertUserSchema = createInsertSchema(usersTable);
export const selectUserSchema = createSelectSchema(usersTable);
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof usersTable.$inferSelect;
