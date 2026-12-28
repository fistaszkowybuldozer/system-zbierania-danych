# Task #59 — Confirm temporary scanned images are removed after 30 days

Status przy zapisie: Drafts
Zależności: #51

---

## What & Why
Unclaimed source images expire after 30 days and a scheduled cleanup removes their private objects and metadata. The current integration tests cover upload, attachment, access, and record deletion, but not the expiry boundary.

## Done looks like
- An unexpired staged image remains available.
- An expired, unclaimed image loses both its private object and metadata.
- An image already attached to a record is not removed by staged-upload cleanup.

## Relevant files
- artifacts/api-server/src/lib/sourceAttachmentStorage.ts
- lib/db/src/schema/recordSourceAttachments.ts
