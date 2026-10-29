---
name: Bulk tag result retention policy
description: Scope and compatibility decisions for automatic bulk tag job cleanup.
---

Retain final bulk tag job results for 30 days after completion, including partial failures. Retention concerns operational job results and their selection snapshots, not the records, their tags, or record audit history.

**Why:** Users need time to inspect final counters and partial failures, while keeping these operational results forever would grow storage without benefit. Existing final jobs already have an immutable last-update time; using it preserves their real age without a schema migration or resetting the retention window for legacy results.

**How to apply:** Keep final-job timestamps immutable. If adding retries or editing final job metadata, introduce a separate completion timestamp rather than extending or shortening result retention accidentally.
