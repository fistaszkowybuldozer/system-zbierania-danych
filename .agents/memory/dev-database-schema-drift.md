---
name: Development database schema drift
description: An observed mismatch between the development PostgreSQL schema and current shared Drizzle models.
---

The development database can lag the application schema even when test code and shared types expect newer columns or tables. Database-backed API tests may fail during fixture setup before reaching the behavior under test. On 2026-12-28, the verified development database lacked `integration_credentials`, so integration creation returned 500.

**Why:** API integration attempts in October 2026 reached the verified development cluster, but user inserts failed because `notifications_tag_ids` was absent. A later integration test exposed a separate missing table. Both failures were schema drift, not application regressions.

**How to apply:** Confirm the configured database is the development cluster before running write tests. If the schema is stale, report the specific missing object and review the proposed changes before any development-only schema push; never force a push as part of an unrelated feature task.
