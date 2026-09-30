---
task_ref: "#9"
title: "Let users register new accounts from the mobile app"
board_state_at_capture: "Szkic"
depends_on: "#4"
---

# Let users register new accounts from the mobile app

  ## What & Why
  The mobile sign-in screen only supports logging into an existing account. There is no sign-up flow in the mobile app. New users must create their account through another channel (web or Clerk dashboard) before they can use the mobile app.

  ## Done looks like
  - A sign-up screen exists in the mobile app (email + password)
  - Navigating from sign-in to sign-up works
  - After successful sign-up, the user is logged in automatically

  ## Relevant files
  - `artifacts/mobile-app/app/sign-in.tsx` — current sign-in screen (add navigation to sign-up here)
  - `artifacts/mobile-app/app/_layout.tsx` — root layout that controls which screens show when unauthenticated
  - Use `@clerk/expo/legacy` for `useSignUp` (same reason as useSignIn)
