import { sql } from "drizzle-orm";

// Writers share this transaction-scoped lock; notification snapshots take it
// exclusively. A reader must not capture its cutoff/snapshot before an older
// uncommitted activity row commits, or acknowledging that cutoff can hide it.
export const RECORD_ACTIVITY_ADVISORY_LOCK_KEY = 1_417_201_007;

export const recordActivityWriteLock = sql`
  SELECT pg_advisory_xact_lock_shared(${RECORD_ACTIVITY_ADVISORY_LOCK_KEY})
`;

export const recordActivityReadLock = sql`
  SELECT pg_advisory_xact_lock(${RECORD_ACTIVITY_ADVISORY_LOCK_KEY})
`;