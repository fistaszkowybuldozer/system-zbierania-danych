---
name: Mobile device test scheduling
description: Defer mobile-device testing until the user is ready and track pending runs in the project test queue.
---

Mobile-device tests are deferred until the user explicitly says they are ready. Record this offline authentication acceptance run and subsequent mobile-device tests in `artifacts/mobile-app/tests/DEVICE-TEST-QUEUE.md`; do not start a device run before that confirmation.

**Why:** The user wants to leave all mobile-device testing until the end and decide when to begin.

**How to apply:** Add newly identified device tests to the queue with their setup, acceptance criteria, and status. Continue non-device work when appropriate, but leave device-only verification pending until the user signals readiness.
