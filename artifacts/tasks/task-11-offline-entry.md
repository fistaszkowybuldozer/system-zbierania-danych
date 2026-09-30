---
task_ref: "#11"
title: "Allow offline data entry that syncs when internet returns"
board_state_at_capture: "Szkic"
depends_on: "#4"
---

# Allow offline data entry that syncs when internet returns

  ## What & Why
  Field operators often work in areas with poor connectivity. Currently the mobile app requires an active connection to save records. Adding offline support would let operators fill in forms without internet and have them sync automatically when connectivity is restored.

  ## Done looks like
  - Records entered offline are stored locally (AsyncStorage or SQLite)
  - A sync indicator shows pending/synced status
  - When connection is restored, pending records are submitted automatically
  - Conflicts (e.g. duplicate submission) are handled gracefully

  ## Relevant files
  - `artifacts/mobile-app/app/(tabs)/add.tsx` — add record screen
  - `artifacts/mobile-app/app/(tabs)/index.tsx` — home screen (shows pending records)
  - `lib/api-client-react/src/generated/api.ts` — generated API hooks
