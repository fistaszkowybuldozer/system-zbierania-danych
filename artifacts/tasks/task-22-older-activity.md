---
task_ref: "#22"
title: "Let users browse activity older than the latest 30 changes"
board_state_at_capture: "Szkic"
depends_on: "#17"
---

# Let users browse activity older than the latest 30 changes

## What & Why
The current activity feed shows the latest 30 changes. Users who have been away longer can miss older activity even though record-specific history remains available.

## Done looks like
- The API supports paging or cursor-based loading for activity
- The mobile activity screen can load older entries without replacing the newest ones
- Loading, end-of-feed, and API error states are clear, with no duplicate entries

## Relevant files
- artifacts/mobile-app/app/activity.tsx
- lib/api-client-react/src/generated/api.ts
- lib/api-client-react/src/generated/api.schemas.ts
- artifacts/api-server (notification endpoint and API schema source)
