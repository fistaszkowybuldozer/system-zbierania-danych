---
name: Drizzle schema-push blockers
description: Legacy users enum cleanup and the separate roles constraint mismatch that still interrupts schema pushes.
---

## Resolved legacy enum blocker

On 2026-09-30, the development database was verified to have one user with `users.role = 'viewer'` and the active `role_id` also resolving to `viewer`. Code uses `role_id`/`roles`, not the legacy enum. The unused `users.role` column and `user_role` enum were then dropped; no users or active role assignments were deleted. The current Drizzle schema already omits both.

This cleanup was applied only to the development database. For Replit-managed production, use the normal Publish schema-diff flow; do not run DDL directly against production.

## Remaining unrelated push prompt

After the cleanup, a temporary new-enum smoke test reached a different Drizzle prompt first: it wanted to add `roles_name_unique`, even though the database already has an equivalent unique constraint named `roles_name_key`. The prompt offers truncating `roles`; do not choose truncation. The schema-push attempt was stopped before applying changes, and the temporary enum fixture was removed.

The database also currently allows `users.role_id` to be null although the source schema marks it not-null; existing users have non-null role IDs. These are separate schema-alignment issues, not the removed `user_role` rename ambiguity.

**Why:** the old type no longer exists in development, so it cannot be mistaken for a future enum there. Schema pushes may still stop on independent drift, and accepting a prompt that truncates `roles` could break active role assignments.

**How to apply:** if the old rename prompt reappears, first check which database environment is targeted; production may not yet reflect the dev cleanup. If a push asks to truncate `roles` to recreate its unique constraint, stop and reconcile the existing `roles_name_key` constraint with the Drizzle schema rather than accepting truncation.
