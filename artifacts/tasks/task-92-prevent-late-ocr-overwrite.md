# Task #92 — Prevent a late AI response from replacing a retried OCR result

Status przy zapisie: Drafts
Zależności: #72

---

## What & Why
An OCR request from a previous worker can finish after recovery and a new attempt has started. Protect the user's current result from being overwritten by that late response.

## Done looks like
- A test holds an old provider response until after recovery and a retry begins.
- The old response cannot complete or overwrite the newer attempt's job state or result.
- The job retains the finite retry limit.

## Relevant files
- artifacts/api-server/src/lib/ocrJobWorker.ts
- artifacts/api-server/src/test/api-integration.test.ts
