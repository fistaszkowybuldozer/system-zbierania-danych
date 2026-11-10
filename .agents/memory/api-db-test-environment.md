---
name: API test database isolation
description: Safely run database-writing API tests when shell environment flags disagree with the configured database.
---

API integration tests must only use development data. If an environment marker blocks the test command, first verify that the configured `DATABASE_URL` reaches the same development database as the database tool, using non-secret database identity metadata and never printing the URL.

**Why:** Replit documents `REPLIT_ENVIRONMENT` as a platform-environment marker, not proof that this application is deployed. A development workspace can inherit its production value, while the tests write temporary rows.

**How to apply:** compare the configured connection with the development database identity; if they do not match unambiguously, stop. Use `REPLIT_DEPLOYMENT=1`, application `NODE_ENV=production`, and positive development-workspace detection for guards. Do not overwrite runtime markers just to make a guard pass.
