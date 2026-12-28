import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaceRuntimeRole } from "./workspace-policies";
import { workspaceMembersTable, workspacesTable } from "./workspaces";
import { usersTable } from "./users";

export const INTEGRATION_SCOPES = [
  "records:read",
  "records:write",
  "files:download",
  "analysis:run",
] as const;
export type IntegrationScope = (typeof INTEGRATION_SCOPES)[number];

const adminMember = sql`EXISTS (
  SELECT 1 FROM ${workspaceMembersTable} m
  WHERE m.workspace_id = ${sql.raw('"integration_credentials".workspace_id')}
    AND m.user_id = nullif(current_setting('app.user_id', true), '')
    AND m.role = 'administrator'
)`;
const workspaceMatches = sql`"integration_credentials".workspace_id =
  nullif(current_setting('app.workspace_id', true), '')::integer`;

export const integrationCredentialsTable = pgTable(
  "integration_credentials",
  {
    id: uuid("id").primaryKey(),
    workspaceId: integer("workspace_id").notNull().references(() => workspacesTable.id, { onDelete: "cascade" }),
    createdBy: text("created_by").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    scopes: jsonb("scopes").$type<IntegrationScope[]>().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    rateWindowAt: timestamp("rate_window_at", { withTimezone: true }).notNull().defaultNow(),
    rateWindowCount: integer("rate_window_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("integration_credentials_token_hash_unique").on(table.tokenHash),
    index("integration_credentials_workspace_created_idx").on(table.workspaceId, table.createdAt),
    check("integration_credentials_scopes_nonempty", sql`jsonb_array_length(${table.scopes}) > 0`),
    check("integration_credentials_rate_count_nonnegative", sql`${table.rateWindowCount} >= 0`),
    pgPolicy("integration_credentials_admin_read", {
      for: "select",
      to: workspaceRuntimeRole,
      using: sql`${workspaceMatches} AND ${adminMember}`,
    }),
    pgPolicy("integration_credentials_admin_insert", {
      for: "insert",
      to: workspaceRuntimeRole,
      withCheck: sql`${workspaceMatches} AND ${adminMember} AND created_by = nullif(current_setting('app.user_id', true), '')`,
    }),
    pgPolicy("integration_credentials_admin_update", {
      for: "update",
      to: workspaceRuntimeRole,
      using: sql`${workspaceMatches} AND ${adminMember}`,
      withCheck: sql`${workspaceMatches} AND ${adminMember}`,
    }),
    pgPolicy("integration_credentials_admin_delete", {
      for: "delete",
      to: workspaceRuntimeRole,
      using: sql`${workspaceMatches} AND ${adminMember}`,
    }),
  ],
).enableRLS();

export const integrationAccessEventsTable = pgTable(
  "integration_access_events",
  {
    id: uuid("id").primaryKey(),
    workspaceId: integer("workspace_id").notNull().references(() => workspacesTable.id, { onDelete: "cascade" }),
    integrationId: uuid("integration_id").notNull().references(() => integrationCredentialsTable.id, { onDelete: "cascade" }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    method: text("method").notNull(),
    operation: text("operation").notNull(),
    statusCode: integer("status_code").notNull(),
  },
  (table) => [
    index("integration_access_events_workspace_time_idx").on(table.workspaceId, table.occurredAt),
    index("integration_access_events_integration_time_idx").on(table.integrationId, table.occurredAt),
    pgPolicy("integration_access_events_admin_read", {
      for: "select",
      to: workspaceRuntimeRole,
      using: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
        AND EXISTS (SELECT 1 FROM ${workspaceMembersTable} m
          WHERE m.workspace_id = ${table.workspaceId}
            AND m.user_id = nullif(current_setting('app.user_id', true), '')
            AND m.role = 'administrator')`,
    }),
    pgPolicy("integration_access_events_member_insert", {
      for: "insert",
      to: workspaceRuntimeRole,
      withCheck: sql`${table.workspaceId} = nullif(current_setting('app.workspace_id', true), '')::integer
        AND EXISTS (SELECT 1 FROM ${workspaceMembersTable} m
          WHERE m.workspace_id = ${table.workspaceId}
            AND m.user_id = nullif(current_setting('app.user_id', true), ''))`,
    }),
  ],
).enableRLS();
