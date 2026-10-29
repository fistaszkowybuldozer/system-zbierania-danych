---
name: Push token ownership
description: Push token storage and account-switch behavior for record alerts.
---

Treat each Expo push token as one device registration. Enabling on a signed-in account transfers that token from any previous owner; current clients disable only that device. Older clients send a null token without device identity, so preserve their account-wide cleanup behavior to prevent stale alerts after sign-out. Keep legacy profile-token fallback until older registrations have migrated. Alert text must stay generic and never include record titles or contents.

**Why:** Device tokens identify an installation, not a person. Stale ownership can send private account activity to a device after an account switch; retaining a temporary fallback avoids interrupting existing registrations during the schema transition.

**How to apply:** Keep registration, per-device settings, ownership transfer, sign-out cleanup, and recipient fan-out aligned. Maintain old no-token request semantics during client migration; remove legacy storage only after existing installations have migrated.
