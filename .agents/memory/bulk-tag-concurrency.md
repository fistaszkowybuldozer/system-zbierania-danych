---
name: Bulk tag concurrency
description: Transaction isolation and row locking for concurrent bulk tag changes.
---

Bulk tag mutations that lock their target records should use read-committed isolation and read tag links only after acquiring those row locks. A competing request then waits for the first writer and calculates its actual changes from the newly committed state, rather than aborting with a repeatable-read serialization conflict or counting stale changes.

**Why:** Concurrent same-selection bulk changes need both requests to complete with accurate changed/unchanged counts and only one history entry per actually changed record.

**How to apply:** For bulk changes serialized by per-record `FOR UPDATE`, keep state reads after the lock query and test overlapping HTTP requests against the same filtered records, including response totals, final links, and history.
