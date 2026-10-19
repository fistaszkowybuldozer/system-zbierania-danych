---
name: API test database isolation
description: Safely run database-writing API tests when shell environment flags disagree with the configured database.
---

API integration tests must only use development data. If a production environment marker blocks the test command, do not simply remove the guard: first verify that the configured `DATABASE_URL` reaches the same development database as the database tool, using non-secret database identity metadata and never printing the URL. Only then explicitly set the test process environment to development.

**Why:** the shell can report a production marker even when its configured database connection is the development database, and these tests write temporary rows.

**How to apply:** when the guard fires, compare the configured connection with the development database identity. If they do not match unambiguously, stop; otherwise run with explicit development markers.
