---
name: Notification cursor precision
description: Preserve PostgreSQL precision when acknowledging a notification snapshot.
---

Pass the notification feed's exact server-issued cursor back unchanged when marking it read. Do not replace it with the client's current time or round-trip it through a JavaScript Date.

**Why:** PostgreSQL timestamps carry microseconds while JavaScript Date only carries milliseconds. Rounding can leave already-viewed events unread; using the acknowledgment time can instead mark newer, unseen changes as read.

**How to apply:** Keep the cursor as an opaque ISO string in clients. Advance read state monotonically on the server, and acknowledge only after successfully loading the feed.

## Short notification barriers

The notification barrier may end after capturing the cutoff, before reading or
counting history, only while history is append-only and every writer acquires
the shared barrier before stamping its event with the database clock.

**Why:** Older in-flight writes must commit before the cutoff is captured.
Later writes then have timestamps beyond that cutoff, so counting them outside
the barrier cannot hide unseen activity when a user acknowledges the response.
Keeping a large unread scan inside the barrier unnecessarily stalls all writers.

**How to apply:** Preserve those write-ordering invariants when changing record
transactions. If history becomes mutable, backfilled, or purged, reconsider this
cutoff proof rather than assuming an MVCC snapshot taken after barrier release
can recover earlier activity. Keep feed and count in a shared read snapshot.