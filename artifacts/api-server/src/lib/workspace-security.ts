import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Fail closed when a database copy/publish omitted role privileges or RLS.
// No schema changes or grants are made by the running application.
export async function verifyWorkspaceSecurity(): Promise<void> {
  const result = await db.execute(sql`
    SELECT NOT rolsuper AND NOT rolbypassrls AS safe
    FROM pg_roles WHERE rolname='workspace_runtime'
  `);
  if (result.rows[0]?.safe !== true) throw new Error("Workspace runtime role is absent or unsafe");
  const policies = await db.execute(sql`
    SELECT count(*)::integer AS count FROM pg_class
    WHERE relnamespace='public'::regnamespace AND relrowsecurity
    AND relname IN ('records','record_history','record_tags','record_creation_idempotency',
      'record_source_attachments','entity_history','report_definitions','record_views',
      'ocr_jobs','bulk_tag_jobs','bulk_tag_job_records','tags','object_types','object_type_versions',
      'folders','cases','case_links','organization_history','document_versions',
       'approval_workflows','approval_workflow_versions','workflow_transitions_history','work_reminders',
       'discussion_comments','discussion_comment_history','discussion_mentions',
       'case_working_notes','case_working_note_history')
  `);
  if (policies.rows[0]?.count !== 28) throw new Error("Workspace row security is incomplete");
  const conditions = await db.execute(sql`
    SELECT count(*)::integer AS count FROM pg_policy p
    JOIN pg_class c ON c.oid=p.polrelid
    WHERE c.relnamespace='public'::regnamespace
    AND p.polname LIKE '%\\_%' AND (p.polqual IS NOT NULL OR p.polwithcheck IS NOT NULL)
    AND c.relname IN ('records','record_history','record_tags','record_creation_idempotency',
      'record_source_attachments','entity_history','report_definitions','record_views',
      'ocr_jobs','bulk_tag_jobs','bulk_tag_job_records','tags','object_types','object_type_versions',
      'folders','cases','case_links','organization_history','document_versions',
       'approval_workflows','approval_workflow_versions','workflow_transitions_history','work_reminders',
       'discussion_comments','discussion_comment_history','discussion_mentions',
       'case_working_notes','case_working_note_history')
  `);
  if (conditions.rows[0]?.count !== 101) throw new Error("Workspace policy conditions are missing");
  const grants = await db.execute(sql`
    SELECT has_table_privilege('workspace_runtime','records','SELECT,INSERT,UPDATE,DELETE')
      AND has_table_privilege('workspace_runtime','object_types','SELECT,INSERT,UPDATE,DELETE')
      AND has_table_privilege('workspace_runtime','object_type_versions','SELECT,INSERT,UPDATE,DELETE')
      AND has_table_privilege('workspace_runtime','folders','SELECT,INSERT,UPDATE,DELETE')
      AND has_table_privilege('workspace_runtime','cases','SELECT,INSERT,UPDATE,DELETE')
      AND has_table_privilege('workspace_runtime','case_links','SELECT,INSERT,DELETE')
      AND has_table_privilege('workspace_runtime','organization_history','SELECT,INSERT')
      AND has_table_privilege('workspace_runtime','document_versions','SELECT,INSERT,UPDATE,DELETE')
      AND has_table_privilege('workspace_runtime','approval_workflows','SELECT,INSERT,UPDATE,DELETE')
      AND has_table_privilege('workspace_runtime','approval_workflow_versions','SELECT,INSERT,UPDATE,DELETE')
      AND has_table_privilege('workspace_runtime','workflow_transitions_history','SELECT,INSERT')
       AND has_table_privilege('workspace_runtime','work_reminders','SELECT,INSERT,UPDATE,DELETE')
       AND has_table_privilege('workspace_runtime','discussion_comments','SELECT,INSERT,UPDATE')
       AND has_table_privilege('workspace_runtime','discussion_comment_history','SELECT,INSERT')
       AND has_table_privilege('workspace_runtime','discussion_mentions','SELECT,INSERT,UPDATE')
       AND has_table_privilege('workspace_runtime','case_working_notes','SELECT,INSERT,UPDATE')
       AND has_table_privilege('workspace_runtime','case_working_note_history','SELECT,INSERT') AS allowed
  `);
  if (grants.rows[0]?.allowed !== true) throw new Error("Workspace runtime database grants are missing");
}
