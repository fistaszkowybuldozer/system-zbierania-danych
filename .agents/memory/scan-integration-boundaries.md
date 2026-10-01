---
name: Scan integration test boundaries
description: Avoid overstating OCR coverage when browser and native authentication boundaries differ.
---

Browser scan tests with an in-memory API and a substitute queue provider complement, but do not replace, device and authenticated API acceptance.

**Why:** A test-only error/retry interface can pass without the production screen offering recovery. Native URI multipart adapters also do not exercise the device's file access or soft keyboard.

**How to apply:** Drive production recovery controls in browser tests, verify the actual queue separately, and report unexecuted camera, permission, keyboard and Clerk-verification checks explicitly. Never bypass a production environment guard to run database-writing tests.