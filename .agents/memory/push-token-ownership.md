---
name: Push token ownership
description: Push token storage and account-switch behavior for record alerts.
---

Store one Expo push token per account in the current implementation. A token registered by a different account must be removed from the previous account; clear the token before completing sign-out when possible. Alert text must stay generic and never include record titles or contents.

**Why:** Device tokens identify an installation, not a person. Stale ownership can send private account activity to a device after an account switch, and sensitive record text should not appear in lock-screen notifications.

**How to apply:** If expanding to multiple devices, move tokens into a per-device table and update registration, account ownership, logout cleanup, and recipient fan-out together.
