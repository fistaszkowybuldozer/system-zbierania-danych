import {
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaceColumn } from "./workspace-column";
import { tenantPolicies } from "./workspace-policies";

/**
 * Durable receipt for a successful keyed record creation. Intentionally has
 * no foreign key to records or users: retries must still resolve after a
 * record is deleted, and receipt retention must not block account cleanup.
 */
export const recordCreationIdempotencyTable = pgTable(
  "record_creation_idempotency",
  {
    workspaceId: workspaceColumn(),
    id: serial("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    payloadHash: text("payload_hash").notNull(),
    response: jsonb("response"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    ...tenantPolicies("record_creation_idempotency", "owner"),
    uniqueIndex("record_creation_idempotency_owner_key_unique").on(
      table.workspaceId,
      table.ownerId,
      table.idempotencyKey,
    ),
  ],
);

export type RecordCreationIdempotencyReceipt =
  typeof recordCreationIdempotencyTable.$inferSelect;
