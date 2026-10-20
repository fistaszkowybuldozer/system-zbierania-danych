---
name: Development database schema drift
description: An observed mismatch between the development PostgreSQL schema and current shared Drizzle models.
---

The development database can lag the application schema even when test code and shared types expect newer columns. In that state, database-backed API tests may fail during fixture setup before reaching the behavior under test.

**Why:** API integration attempts in October 2026 reached the verified development cluster, but user inserts failed because `notifications_tag_ids` was absent. This was unrelated to the OCR test change.

**How to apply:** Confirm the configured database is the development cluster before running write tests. If the schema is stale, report the specific missing column and avoid forcing a schema push as part of an unrelated feature task.
