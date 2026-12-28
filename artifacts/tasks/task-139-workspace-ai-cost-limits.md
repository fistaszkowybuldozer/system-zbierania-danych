# Task #139 — Dodaj limit łącznych kosztów AI dla przestrzeni roboczej

Status przy zapisie: Drafts
Zależności: #128

---

## What & Why
Each extraction has bounded file size, pages, output, and retries. A workspace-level allowance would also limit aggregate usage across many separate jobs.

## Done looks like
- Track provider usage for completed and failed extraction attempts.
- Let administrators configure a daily or monthly workspace allowance.
- Reject new jobs clearly when the allowance is exhausted, without changing existing records.

## Relevant files
- lib/db/src/schema/aiFieldExtractionJobs.ts
- artifacts/api-server/src/lib/fieldExtractionWorker.ts
- artifacts/api-server/src/routes/field-extractions.ts
