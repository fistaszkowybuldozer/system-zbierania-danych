-- Development database grants for the non-owner RLS role declared in Drizzle.
-- This file is NOT a production migration and must never run at app startup.
GRANT USAGE ON SCHEMA public TO workspace_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  records, tags, record_tags, record_history, record_creation_idempotency,
  record_source_attachments, document_versions, entity_history, report_definitions, record_views,
  ocr_jobs, ai_field_extraction_jobs, document_analysis_jobs, bulk_tag_jobs, bulk_tag_job_records, push_devices,
  object_types, object_type_versions, folders, cases, case_links, organization_history,
  approval_workflows, approval_workflow_versions, workflow_transitions_history,
  work_reminders, discussion_comments, discussion_comment_history, discussion_mentions,
  case_working_notes, case_working_note_history, integration_credentials,
  integration_access_events TO workspace_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO workspace_runtime;
GRANT SELECT ON users, roles, workspaces, workspace_members, workspace_groups, workspace_access_rules TO workspace_runtime;
GRANT UPDATE (notifications_read_at, notifications_on_created, notifications_on_updated,
  notifications_on_deleted, notifications_on_assigned, notifications_on_due_soon,
  notifications_on_overdue, reminder_lead_hours, notifications_tag_ids) ON workspace_members TO workspace_runtime;
GRANT UPDATE (expo_push_token) ON users TO workspace_runtime;
