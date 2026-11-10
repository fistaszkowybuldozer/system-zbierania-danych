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

