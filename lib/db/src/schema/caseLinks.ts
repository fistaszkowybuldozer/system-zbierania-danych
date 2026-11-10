import { sql } from "drizzle-orm";
import { pgTable, integer, text, primaryKey, foreignKey, check, pgPolicy } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { workspaceColumn } from "./workspace-column";
import { workspaceRuntimeRole } from "./workspace-policies";
import { casesTable } from "./cases";
import { recordsTable } from "./records";

// Read visibility follows the referenced document's RLS. Link writes require
// editing the case, not editing a document whose contents do not change.
const allowed = `case_links.workspace_id=nullif(current_setting('app.workspace_id',true),'')::integer
 AND EXISTS (SELECT 1 FROM public.cases c WHERE c.id=case_links.case_id AND c.workspace_id=case_links.workspace_id)
 AND EXISTS (SELECT 1 FROM public.records r WHERE r.id=case_links.record_id AND r.workspace_id=case_links.workspace_id)`;
const write = `${allowed} AND (SELECT role FROM public.workspace_members
 WHERE workspace_id=case_links.workspace_id AND user_id=nullif(current_setting('app.user_id',true),'')) IN ('administrator','operator')`;
export const caseLinksTable = pgTable("case_links", {
  workspaceId: workspaceColumn(),
  caseId: integer("case_id").notNull(),
  recordId: integer("record_id").notNull(),
  kind: text("kind").$type<"document" | "object">().notNull(),
}, (t) => [
  primaryKey({ columns: [t.caseId, t.recordId, t.kind] }),
  foreignKey({ columns: [t.workspaceId, t.caseId], foreignColumns: [casesTable.workspaceId, casesTable.id] }).onDelete("cascade"),
  foreignKey({ columns: [t.workspaceId, t.recordId], foreignColumns: [recordsTable.workspaceId, recordsTable.id] }).onDelete("cascade"),
  check("case_links_kind", sql`${t.kind} IN ('document','object')`),
  pgPolicy("case_links_read", { for: "select", to: workspaceRuntimeRole, using: sql.raw(allowed) }),
  pgPolicy("case_links_insert", { for: "insert", to: workspaceRuntimeRole, withCheck: sql.raw(write) }),
  pgPolicy("case_links_delete", { for: "delete", to: workspaceRuntimeRole, using: sql.raw(write) }),
]).enableRLS();
export const insertCaseLinkSchema = createInsertSchema(caseLinksTable);
export type CaseLink = typeof caseLinksTable.$inferSelect;
