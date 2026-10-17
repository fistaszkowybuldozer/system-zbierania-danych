---
name: Drizzle role schema safety
description: Development role constraints are aligned; avoid destructive schema-push choices and verify the production database before publishing changes.
---

## Development database state

As of 2026-10-01, the development database has the named unique constraint `roles_name_key`, and `users.role_id` is `NOT NULL` with a foreign key to `roles.id`. A normal Drizzle push after aligning the schema completed without a role-table truncation prompt. Existing role rows and user assignments were preserved.

The unused legacy `users.role` column and `user_role` enum were removed from development earlier; application code uses `role_id` and `roles`.

There was no production database as of 2026-10-01. Verify the production environment again before any publish that applies schema changes.

For Replit-managed production, use the normal Publish schema-diff flow; do not run DDL directly against production.

**Why:** a generated diff can confuse equivalent constraints when their names differ; accepting an option that truncates `roles` could break accounts and role assignments.

**How to apply:** before schema changes, verify the target environment and existing data. If a push proposes truncating `roles`, stop and reconcile the existing `roles_name_key` with the Drizzle schema. In this project, confirm the current production database exists before relying on Publish to apply its schema diff.

## Shell database target verification

The agent shell can inherit `REPLIT_ENVIRONMENT=production` even when its `DATABASE_URL` targets development. Before running Drizzle pushes or database tests, compare `current_database()` and the PostgreSQL server version from the shell connection with the development database tool's identity. Never print the connection URL; only use command-local development flags after both identities match.

**Why:** environment flags and the actual database connection can disagree, while database test scripts intentionally reject production flags.

**How to apply:** verify the live connection target before any local schema or fixture command. If the identity does not match development, stop rather than overriding the guard.
