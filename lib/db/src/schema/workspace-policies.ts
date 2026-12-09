import { sql } from "drizzle-orm";
import { pgPolicy, pgRole } from "drizzle-orm/pg-core";

export const workspaceRuntimeRole = pgRole("workspace_runtime", { inherit: false, createDb: false, createRole: false });
const uid = `nullif(current_setting('app.user_id',true),'')`;
const wid = `nullif(current_setting('app.workspace_id',true),'')::integer`;
const membership = `(SELECT role FROM public.workspace_members WHERE user_id=${uid} AND workspace_id=${wid})`;
const tenant = (table: string) => `"${table}".workspace_id=${wid} AND ${membership} IS NOT NULL`;
export const recordPermissionSql = (id: string, write = false) => `(
  ${membership} = 'administrator' OR NOT EXISTS (
    SELECT 1 FROM public.workspace_access_rules ar
    WHERE ar.workspace_id=${wid}
      AND ((ar.target_type='record' AND ar.target_id=${id})
        OR (ar.target_type='collection' AND ${id}=ANY(ar.record_ids)))
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(ar.grants) g
        WHERE ${write ? "(g->>'write')::boolean AND" : ""}
          ((g->>'kind'='user' AND g->>'id'=${uid})
          OR (g->>'kind'='group' AND EXISTS (
            SELECT 1 FROM public.workspace_groups wg
            WHERE wg.workspace_id=${wid} AND wg.id::text=g->>'id'
              AND ${uid}=ANY(wg.user_ids))))
      )
  )
)`;

export function tenantPolicies(table: string, kind: "record" | "history" | "attachment" | "owner" | "recipient" | "tenant" = "tenant") {
  const base = tenant(table);
  const access = (write: boolean) => {
    if (kind === "record") return recordPermissionSql(`"${table}".id`, write);
    if (kind === "history") return recordPermissionSql(`"${table}".record_id`, write);
    if (kind === "attachment") return `(
      ("${table}".record_id IS NULL AND "${table}".owner_id=${uid})
      OR EXISTS (SELECT 1 FROM public.records WHERE id="${table}".record_id
        AND workspace_id=${wid} AND ${recordPermissionSql("public.records.id", write)})
    )`;
    if (kind === "owner") return `"${table}".owner_id=${uid}${table === "record_creation_idempotency" ? ` AND (response IS NULL OR ${recordPermissionSql("(response->>'id')::integer", false)})` : ""}${table === "ocr_jobs" ? ` AND EXISTS (SELECT 1 FROM public.record_source_attachments a WHERE a.id=ocr_jobs.attachment_id)` : ""}${table === "bulk_tag_jobs" ? ` AND NOT EXISTS (SELECT 1 FROM unnest(record_ids) selected_id WHERE NOT ${recordPermissionSql("selected_id", false)})` : ""}`;
    if (kind === "recipient") return write ? "true" : `"${table}".recipient_user_id=${uid}`;
    return "true";
  };
  const read = `${base} AND ${access(false)}`;
  const write = `${base} AND ${["object_types", "object_type_versions", "approval_workflows", "approval_workflow_versions"].includes(table) ? `${membership} = 'administrator'` : table === "record_views" ? "true" : `${membership} IN ('administrator','operator')`} AND ${access(true)}`;
  return [
    pgPolicy(`${table}_read`, { for: "select", to: workspaceRuntimeRole, using: sql.raw(read) }),
    pgPolicy(`${table}_insert`, { for: "insert", to: workspaceRuntimeRole, withCheck: sql.raw(write) }),
    pgPolicy(`${table}_update`, { for: "update", to: workspaceRuntimeRole, using: sql.raw(write), withCheck: sql.raw(write) }),
    pgPolicy(`${table}_delete`, { for: "delete", to: workspaceRuntimeRole, using: sql.raw(write) }),
  ];
}

export function linkPolicies(table: "record_tags" | "bulk_tag_job_records") {
  const allowed = table === "record_tags"
    ? `EXISTS (SELECT 1 FROM public.records r WHERE r.id=record_tags.record_id)
       AND EXISTS (SELECT 1 FROM public.tags t WHERE t.id=record_tags.tag_id)`
    : `EXISTS (SELECT 1 FROM public.bulk_tag_jobs j WHERE j.id=bulk_tag_job_records.job_id)`;
  const write = table === "record_tags"
    ? `${allowed} AND ${recordPermissionSql("record_tags.record_id", true)}`
    : allowed;
  return [
    pgPolicy(`${table}_read`, { for: "select", to: workspaceRuntimeRole, using: sql.raw(allowed) }),
    pgPolicy(`${table}_insert`, { for: "insert", to: workspaceRuntimeRole, withCheck: sql.raw(`${membership} IN ('administrator','operator') AND ${write}`) }),
    pgPolicy(`${table}_delete`, { for: "delete", to: workspaceRuntimeRole, using: sql.raw(`${membership} IN ('administrator','operator') AND ${write}`) }),
  ];
}
