# Task #58 — Keep deleted records from leaving private source files behind

Status przy zapisie: Drafts
Zależności: #51

---

## What & Why
Record deletion removes metadata and attempts to delete the private object. If the object store is temporarily unavailable, the error is only logged and the private file can remain orphaned.

## Done looks like
- Failed object deletions are retried or reconciled safely.
- Cleanup never removes an object still referenced by an attachment row.
- Tests cover transient storage failure and repeated cleanup.

## Relevant files
- artifacts/api-server/src/routes/records.ts
- artifacts/api-server/src/lib/sourceAttachmentStorage.ts
- lib/db/src/schema/recordSourceAttachments.ts
