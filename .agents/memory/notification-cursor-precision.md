---
name: Notification cursor precision
description: Preserve PostgreSQL precision when acknowledging a notification snapshot.
---

Pass the notification feed's exact server-issued cursor back unchanged when marking it read. Do not replace it with the client's current time or round-trip it through a JavaScript Date.

**Why:** PostgreSQL timestamps carry microseconds while JavaScript Date only carries milliseconds. Rounding can leave already-viewed events unread; using the acknowledgment time can instead mark newer, unseen changes as read.

**How to apply:** Keep the cursor as an opaque ISO string in clients. Advance read state monotonically on the server, and acknowledge only after successfully loading the feed.