---
name: Offline authentication and retries
description: Constraints for cold-start offline access and duplicate-safe record synchronization.
---

Offline data entry must preserve the authenticated account during a native cold start, not just while the app remains open. Keep Clerk's native resource cache enabled in addition to the token cache.

**Why:** A persisted session token alone does not supply the user/client resources needed to render authenticated screens without a connection. The resource-cache API is experimental in the installed Clerk Expo version, so upgrades must verify offline cold starts explicitly.

**How to apply:** Exercise a previously signed-in native app after force-closing and restarting in airplane mode. Do not enable the SecureStore-based resource cache on web.

A queued record's retry identifier must stay unchanged after timeouts, lost responses, and failed local acknowledgements. The server's durable receipt must outlive record deletion.

**Why:** An uncertain response is not evidence that creation failed; recreating the identifier or discarding the receipt can create a second record on a later retry.

**How to apply:** Treat local persistence errors as failures, retain the original queue entry until durable acknowledgement, and scope all queued data and receipts to the original account.

An account change does not end outstanding network or storage operations. Coordinate local read/modify/write operations across all instances of the same account queue, and never acknowledge or mark an upload failed after its account becomes inactive.

**Why:** Signing out and returning to the same account before an old upload completes can leave two queue instances alive. An old in-memory snapshot can overwrite newly entered records even though both instances correctly use the same account key.

**How to apply:** Keep a delayed-response regression for account A → another account/signed-out → A, including new local records before both successful and rejected old responses arrive.