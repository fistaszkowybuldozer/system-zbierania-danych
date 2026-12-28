# Task #93 — Keep active OCR analyses from being marked as interrupted

Status przy zapisie: Drafts
Zależności: #72

---

## What & Why
A worker restart should recover abandoned analyses without interrupting a job that is still within its normal processing window.

## Done looks like
- A test leaves a recent job in processing and runs the recovery mechanism.
- The job remains processing and its attempt count, result, and source image remain unchanged.
- A job older than the recovery threshold is still moved to controlled retry.

## Relevant files
- artifacts/api-server/src/lib/ocrJobWorker.ts
- artifacts/api-server/src/test/api-integration.test.ts
