import { integer } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// The constant fallback preserves existing rows and legacy system seed data.
// Authenticated writes always supply the transaction-local active workspace.
export const workspaceColumn = () => integer("workspace_id").notNull()
  .default(sql`coalesce(nullif(current_setting('app.workspace_id', true), ''), '1')::integer`);
