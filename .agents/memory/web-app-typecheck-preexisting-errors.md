---
name: pre-existing typecheck failures in web-app/mockup-sandbox
description: calendar.tsx and spinner.tsx fail `tsc --noEmit` with duplicate @types/react errors — confirmed pre-existing, not caused by your changes.
---

## The problem

`pnpm --filter @workspace/web-app run typecheck` (and the same for `@workspace/mockup-sandbox`) fails with TS2322 errors in `src/components/ui/calendar.tsx` and `src/components/ui/spinner.tsx`, all of the form "Two different types with this name exist, but they are unrelated" on `ref` props. This is the classic symptom of two resolved copies of `@types/react` in the dependency tree (structural types that look identical but come from different module instances).

## Confirmed pre-existing

Verified via `git stash` (removing all in-progress changes) that these exact same two errors reproduce on a clean `main` checkout with zero modifications. This is an environment/dependency-tree issue, not something introduced by feature work.

**Why this matters:** don't waste a debugging cycle assuming your own edits caused this. When `pnpm run typecheck` fails, check whether the failure is specifically in `calendar.tsx`/`spinner.tsx` (pre-existing) versus files you actually touched — if it's the former, verify your own changed files show no errors and move on; fixing the duplicate `@types/react` install is a separate, unscoped cleanup.

**How to apply:** when validating a change, prefer `pnpm --filter <package> run typecheck` scoped to the package you touched, and check the specific error locations against files you edited rather than treating any non-zero exit code as your own regression.
