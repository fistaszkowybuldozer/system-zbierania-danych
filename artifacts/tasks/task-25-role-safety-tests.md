---
task_ref: "#25"
title: "Catch role problems before they block a user from signing in"
board_state_at_capture: "Szkic"
---

# Catch role problems before they block a user from signing in

## What & Why
The database now rejects missing or invalid user roles, and the existing sign-in flow assigns a default role on first access. Automated regression checks would catch changes that accidentally prevent valid users from accessing the app.

## Done looks like
- A first authenticated request creates a user with the intended viewer role.
- Role updates accept valid roles and reject unknown role names without changing the existing assignment.
- Database checks confirm that a user cannot be stored with a missing or nonexistent role.
- Tests cover startup role seeding and keep all existing role assignments intact.

## Out of scope
- Changing the role model or adding new permission levels.
- Automatically repairing production data.

## Relevant files
- artifacts/api-server/src/middlewares/auth.ts
- artifacts/api-server/src/routes/users.ts
- artifacts/api-server/src/bootstrap.ts
- lib/db/src/schema/roles.ts
- lib/db/src/schema/users.ts
