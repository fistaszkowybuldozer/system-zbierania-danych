---
name: API database test bundling
description: Notes for running API TypeScript database tests through the existing esbuild setup.
---

When bundling API tests that import the database and API modules, retain the API build's Pino plugin and the `require` bridge. The test bundle should use CommonJS output so Node built-ins used by database dependencies remain available.

For direct PostgreSQL constraint probes in the bundled tests, use a `pg` pool client and parameterized SQL rather than passing separately-created Drizzle `SQL` objects through a bundled transaction. The direct client reliably surfaces PostgreSQL constraint error codes and lets each probe roll back to a savepoint.

**Why:** A plain ESM bundle hit unsupported dynamic `require`, and a bundle without the Pino transport plugin could not resolve the configured pretty transport. A separate Drizzle SQL fragment also failed to surface the expected constraint violation in this bundled harness, while the raw client check did.

**How to apply:** Reuse the API server's esbuild/Pino setup for database-backed tests, and keep invalid-row probes isolated by savepoint plus rollback.