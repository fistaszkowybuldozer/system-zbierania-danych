---
task_ref: "#19"
title: "Keep future database updates from asking to remove existing roles"
board_state_at_capture: "Szkic"
depends_on: "#16"
---

# Keep future database updates from asking to remove existing roles

## What & Why
A smoke test of a normal schema update now gets past the removed legacy enum, but stops at a separate mismatch: Drizzle wants to add a unique constraint named roles_name_unique and asks whether it should truncate the roles table. The database already has an equivalent unique constraint named roles_name_key. Users should not have to risk deleting their role records just to apply an unrelated schema change.

## Done looks like
- The schema accurately recognizes the existing unique constraint on role names.
- A schema push no longer asks to truncate the roles table.
- Existing roles and user assignments remain intact.

## Relevant files
- `lib/db/src/schema/roles.ts`
- `lib/db/drizzle.config.ts`
