---
task_ref: "#21"
title: "Catch unread-count and deleted-record regressions before release"
board_state_at_capture: "Szkic"
depends_on: "#17"
---

# Catch unread-count and deleted-record regressions before release

## What & Why
The mobile activity feed and record history now rely on API responses, focus-based read marking, and conditional navigation. These user-visible paths currently have no mobile tests, so regressions could hide behind a successful typecheck.

## Done looks like
- Tests cover unread badge counts, including the compact badge display and Polish count wording
- Opening activity marks unread changes as read and refreshes the count
- Deleted activity entries cannot navigate to an unavailable record
- History renders author, date, field/tag changes, plus loading, empty, and error states

## Relevant files
- artifacts/mobile-app/app/(tabs)/index.tsx
- artifacts/mobile-app/app/activity.tsx
- artifacts/mobile-app/app/records/[id].tsx
- artifacts/mobile-app/components/RecordHistoryList.tsx
- Use the existing test setup if available; otherwise add the smallest suitable mobile test setup.
