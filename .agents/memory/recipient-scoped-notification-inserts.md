---
name: Recipient-scoped notification inserts
description: PostgreSQL row-level security behavior when an application inserts a notification for another user.
---

When the sender is not the notification recipient, avoid returning the inserted row under the sender's recipient-scoped RLS context. Insert without `RETURNING`, then retrieve server-side identifiers in a separate trusted context; keep recipient-only SELECT policies intact.

**Why:** PostgreSQL applies the sender's SELECT policy to rows exposed by `INSERT ... RETURNING`. A row addressed to someone else can therefore fail even when its INSERT `WITH CHECK` policy passes.

**How to apply:** For mention or activity notification creation, validate sender and recipient permissions in the service, insert under the sender's workspace context without returning recipient-private fields, and fetch only internal dispatch identifiers in a trusted server context.
