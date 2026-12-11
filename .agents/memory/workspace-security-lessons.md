---
name: Workspace authorization pitfalls
description: Non-obvious Drizzle and async-context constraints for tenant isolation
---

Await lazy database builders inside the authorization context, never return an unexecuted builder for an outer caller to await.

**Why:** a Drizzle builder is a thenable, not an executing promise. Leaving AsyncLocalStorage before assimilation silently executes its query without the intended tenant scope.

**How to apply:** wrappers around scoped work must assimilate thenables before leaving the context. Test both direct builders and explicit transactions, including concurrent users and rollback.

The installed Drizzle schema-push path drops RLS condition expressions even though its SQL export serializer includes them.

**Why:** observed policy names and roles existed while PostgreSQL policy qualifiers were null. Assuming a successful schema push established authorization would be unsafe.

**How to apply:** verify actual PostgreSQL policy conditions, not just policy names. Development synchronization reapplies canonical exported conditions and startup fails closed. Never bypass the development-only guard for a production environment.

Development setup guards must distinguish the platform environment from an actual application deployment.

**Why:** `REPLIT_ENVIRONMENT` can identify the production Replit platform even inside the development workspace. Rejecting it after a schema push left workspace policy conditions unrepaired.

**How to apply:** check application production/deployment markers and positive workspace context before any schema mutation, preserve the same checks on grants, and never reset inherited markers to bypass them. Verify the database target independently before setup.

Row-locking reads also require the relevant UPDATE policy, even when the application only intends to read a definition.

**Why:** PostgreSQL filtered administrator-managed definitions out of an operator's `SELECT FOR SHARE`, although a plain SELECT was allowed. This can make valid forms appear unavailable.

**How to apply:** when reading shared configuration with stricter write permissions, check the RLS effects of locks before adding them. Do not widen write policies just to make validation reads succeed.

Background jobs that retain source content must recheck access before processing and before storing results. If access is revoked, the job must leave the pending queue without exposing its contents.

**Why:** a worker update under the source owner's RLS context can be denied after access is revoked, leaving a pending job eligible for repeated claims.

**How to apply:** park only the job's status and safe error metadata with a narrowly filtered worker-side update; keep source reads and result serialization behind current access checks, and test revocation after enqueue.

