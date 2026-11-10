import {
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { recordsTable } from "./records";
import { usersTable } from "./users";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

export const recordSourceAttachmentsTable = pgTable(
  "record_source_attachments",
  {
    workspaceId: workspaceColumn(),
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    recordId: integer("record_id").references(() => recordsTable.id, {
      onDelete: "cascade",
    }),
    objectPath: text("object_path").notNull().unique(),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    ...tenantPolicies("record_source_attachments", "attachment"),
    uniqueIndex("record_source_attachments_record_id_unique").on(
      table.recordId,
    ),
  ],
);

export type RecordSourceAttachment =
  typeof recordSourceAttachmentsTable.$inferSelect;
