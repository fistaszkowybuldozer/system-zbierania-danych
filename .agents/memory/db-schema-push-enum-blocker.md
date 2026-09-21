---
name: drizzle-kit push hangs on enum rename prompt
description: Why `pnpm --filter @workspace/db run push` can hang/block non-interactively when adding a new Postgres enum, and the workaround.
---

## The problem

The `users` table has a legacy, unused `role` column backed by a Postgres enum type `user_role` (values: administrator/operator/viewer). The app actually uses `role_id`, an integer FK into a separate `roles` table — the old column/type were never dropped from the database.

Because of this orphan, running `drizzle-kit push` (via `pnpm --filter @workspace/db run push`) after adding **any** new enum type to the Drizzle schema triggers an interactive CLI prompt asking whether you're renaming `user_role` into the new enum or creating a genuinely new one. This prompt cannot be resolved non-interactively: piping `\n`/`\r`, `--force`, and `--strict` were all tried and none advance past it.

A follow-up task (see project tasks) exists to drop the orphaned column/type permanently. Until that lands, this will keep happening on any push that adds a new enum.

## Workaround used successfully

Skip `drizzle-kit push` for the affected change. Apply the exact equivalent DDL manually via a direct SQL execution tool/callback (e.g. `CREATE TYPE ... AS ENUM(...)`, `CREATE TABLE ...`, `ALTER TABLE ... ADD COLUMN ...`), matching what Drizzle would have generated. Verify success by querying the resulting schema/table directly. Do not re-run `drizzle-kit push` afterward for the same session — it will re-surface the same unrelated prompt.

**Why:** the ambiguity is inherent to Drizzle Kit's rename-vs-create heuristic when an old enum with a similar/related shape exists; it is not something a differently-worded push invocation can avoid.

**How to apply:** if a `db push` hangs on an interactive prompt about renaming an enum, don't keep retrying flags — apply the DDL manually instead, and confirm via a read-only query.
