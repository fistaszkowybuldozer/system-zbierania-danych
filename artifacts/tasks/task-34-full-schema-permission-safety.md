# Task #34 — Catch permission-data loss when the full application schema changes

Status przy zapisie: Drafts
Zależności: #27

---

## What & Why
The isolated Drizzle regression covers the real roles schema with a minimal users fixture and an unrelated additive table. It does not exercise the complete application schema or all foreign-key relationships, so cross-table diff regressions could escape this focused check.

## Done looks like
- Extend the disposable PostgreSQL test approach to the complete exported application schema in lib/db/src/schema/index.ts.
- Seed roles, users, and representative records linked to them, then apply an unrelated additive change with the installed Drizzle CLI.
- Reject destructive prompts, verify all seeded rows and relationships survive, and clean up the isolated cluster.
- Never connect test pushes to development or production and never use forced push.

## Relevant files
- lib/db/tests/roles-schema-push.test.ts
- lib/db/src/schema/index.ts
- lib/db/src/schema/users.ts
- lib/db/package.json
