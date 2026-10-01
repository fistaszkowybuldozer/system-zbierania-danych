import {
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Durable receipt for a successful keyed record creation. Intentionally has
 * no foreign key to records or users: retries must still resolve after a
 * record is deleted, and receipt retention must not block account cleanup.
 */
export const recordCreationIdempotencyTable = pgTable(
  "record_creation_idempotency",
  {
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
    unique("record_creation_idempotency_owner_key_unique").on(
      table.ownerId,
      table.idempotencyKey,
    ),
  ],
);

export type RecordCreationIdempotencyReceipt =
  typeof recordCreationIdempotencyTable.$inferSelect;
