---
name: Additive reference keys
description: Drizzle push ordering and composite reference keys on populated tables
---

When adding a composite foreign key to an existing populated table, verify that its prerequisite unique key exists before applying the dependent foreign key. Use a named `unique(...)` constraint whose column order matches the table's physical column order (in both existing and fresh databases), NOT a `uniqueIndex(...)`.

**Why:** In this project's installed Drizzle Kit (0.31.9), a `uniqueIndex` referenced by a foreign key is mistakenly filtered out during introspection (`pg_stat_user_indexes LEFT JOIN pg_constraint ON con.conindid = idx.indexrelid` without filtering `contype`), causing every subsequent `drizzle-kit push` to fail with `42P07` (`already exists`). Meanwhile, `unique(...)` constraints are introspected via `information_schema.constraint_column_usage`, which returns columns in physical `ordinal_position` order; if the Drizzle schema lists columns in the opposite order, Drizzle treats the constraint as changed and prompts to truncate the table.

**How to apply:** Declare composite reference targets as `unique(...)` constraints matching physical column order (and order the columns in the Drizzle table definition accordingly so fresh databases match existing ones). The development preflight in `push-schema-development.mjs` ensures missing prerequisite unique constraints exist (and promotes equivalent standalone unique indexes in-place via `UNIQUE USING INDEX`) before `drizzle-kit push`, fails closed on reported schema errors, and verifies resulting foreign keys, policy conditions, and grants. Never select truncation or use a production migration to work around this.

Treat database errors emitted by the schema CLI as a failed synchronization even when its exit code is zero.

**Why:** an FK error was printed to stderr with a successful exit status, allowing permission repair to run against tables whose policies had never been created.

**How to apply:** derive additive prerequisite indexes from the canonical schema before synchronization. Fail closed on reported schema errors and verify the resulting foreign keys, policy conditions, and grants before declaring setup successful.

Cast catalog column names to `text` when aggregating them into arrays for comparison through the PostgreSQL client.

**Why:** `name[]` was returned as a raw array string, unlike parsed `text[]`; comparing it with a JavaScript array falsely rejected an existing valid index.

**How to apply:** use text arrays for catalog comparisons and verify the already-existing-index path against PostgreSQL, not only mocks.
