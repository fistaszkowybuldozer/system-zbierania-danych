---
task_ref: "#20"
title: "Ensure every account always has a valid role"
board_state_at_capture: "Szkic"
depends_on: "#16"
---

# Ensure every account always has a valid role

## What & Why
The application schema says every user must have a role ID, but the development database currently allows `users.role_id` to be null. The current user has a valid viewer role, but the database should enforce the same rule as the application so future accounts cannot end up without permissions.

## Done looks like
- Every existing account has a valid role assignment before the database constraint is tightened.
- The database enforces that a user cannot be saved without a valid role.
- Existing role assignments and access behavior remain unchanged.

## Relevant files
- `lib/db/src/schema/users.ts`
- `lib/db/src/schema/roles.ts`
