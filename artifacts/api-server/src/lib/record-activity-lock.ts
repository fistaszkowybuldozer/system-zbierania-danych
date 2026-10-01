import { sql } from "drizzle-orm";

// Writers share this transaction-scoped lock; notification snapshots take it
// exclusively. A reader must not capture its cutoff/snapshot before an older
// uncommitted activity row commits, or acknowledging that cutoff can hide it.
// Readers release the lock immediately after capturing the clock/cursor;
// append-only history reads and full counts must run outside that barrier.
// Every history writer must acquire its shared lock BEFORE clock_timestamp().
export const RECORD_ACTIVITY_ADVISORY_LOCK_KEY = 1_417_201_007;

export const recordActivityWriteLock = sql`
  SELECT pg_advisory_xact_lock_shared(${RECORD_ACTIVITY_ADVISORY_LOCK_KEY})
`;

export const recordActivityReadLock = sql`
  SELECT pg_advisory_xact_lock(${RECORD_ACTIVITY_ADVISORY_LOCK_KEY})
`;