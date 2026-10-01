# Record history notification benchmark

This development-only benchmark compares the notification feed, unread-count,
and per-record history query plans against 500,000 synthetic rows in
session-local PostgreSQL `TEMP` tables. It does not insert into, update, or
delete from `public.record_history`, and it has no application fixture
dependency.

## Reproduce

First verify the shell's `DATABASE_URL` is the development target by comparing
its `current_database()` and PostgreSQL server version with the development
database identity returned by the database tool. Never print or copy the
connection URL. The measured run used `heliumdb`, PostgreSQL 16.10; both
connections reported the same identity. The workspace shell inherited
production flags, so the following command supplied development-only,
command-local flags after that identity match was confirmed. The script retains
production guards and requires the explicit benchmark marker:

```sh
NODE_ENV=development \
REPLIT_ENVIRONMENT=development \
RECORD_HISTORY_BENCHMARK_ENV=development \
node lib/db/scripts/record-history-benchmark.mjs --with-lock-benchmark
```

The optional lock phase acquires the application's shared development advisory
lock key (`1417201007`). It can temporarily block development record writers;
do not run the lock phase against production. `EXPLAIN ANALYZE` executes the
read queries it measures. Closing the benchmark connection drops all its
temporary fixture tables.

## Fixture and queries

Measured 2026-10-01 on development; run 1 completed at 12:28:28 UTC and run 2
at 12:30:43 UTC:

- 500,000 rows and 20,000 record IDs (about 25 events per record).
- Synthetic 31-second timestamp spacing over about 180 days.
- 87.21% of rows attributed to the requesting user, 4,950 null-user rows,
  and 10,533 rows attributed to `deleted-actor`, which is intentionally absent
  from the fixture users table to represent a deleted user / null left join.
- Average title width: 49.44 characters. Average non-null JSON change width:
  562.22 bytes.
- Temporary history table size: 333 MB.

The plans use the same queries and data before and after index creation:

1. Own-user-dominated feed: left join user detail, exclude the owner while
   preserving null users, order by `created_at DESC, id DESC`, limit 30.
2. All unread count: same exclusion, from epoch through the read-through cutoff.
3. Recent unread count: same exclusion, last seven days through the cutoff.
4. Record history: left join actor details for `record_id = 4200`, newest first.

## Results

`EXPLAIN (ANALYZE, BUFFERS)` execution times from the **first run**; buffer
counts below are PostgreSQL temporary/local buffers. The script emits the
complete text plans for every case.

| Workload | Before indexes | With indexes | Plan change |
| --- | ---: | ---: | --- |
| Own-user-dominated feed | 156.814 ms; 41,207 local reads | 0.180 ms; 42 local hits + 21 reads | 500k-row sequential scan, hash join and top-N sort → ordered global-index scan; 201 owner rows filtered before returning 30 |
| All unread from epoch | 110.459 ms; 41,207 local reads | 48.497 ms; 6 local hits + 2,525 reads | 500k-row sequential scan → covering index-only scan; 63,935 counted, 436,065 filtered, zero heap fetches |
| Recent unread, seven days | 102.950 ms; 41,207 local reads | 1.797 ms; 4 local hits + 98 reads | 500k-row sequential scan → range-bounded index-only scan; 2,494 counted, 17,016 filtered, zero heap fetches |
| Record 4200 history | 82.887 ms; 41,207 local reads | 0.367 ms; 1 local hit + 28 reads | 500k-row sequential scan → matching record-history index scan for 25 rows; a small final sort remains after the hash join |

The all-unread count still scans the full covering index because its cursor is
at epoch; it is not an index seek to a narrow range. The index nevertheless
reduced buffers and measured time by avoiding wide heap rows. The recent count
and feed can use the timestamp order/range directly.

The benchmark was rerun after extending the lock phase. Second-run plans had
the same access paths; their timings are retained separately rather than
replacing the first-run baseline above:

| Workload | Second-run baseline | Second-run with indexes |
| --- | ---: | ---: |
| Own-user-dominated feed | 144.802 ms; seq scan + top-N sort; 41,207 local reads | 0.382 ms; ordered global-index scan; 43 hits + 20 reads |
| All unread from epoch | 124.603 ms; seq scan; 41,207 local reads | 38.222 ms; index-only scan; 6 hits + 2,525 reads, zero heap fetches |
| Recent unread, seven days | 106.938 ms; seq scan; 41,207 local reads | 1.479 ms; range-bounded index-only scan; 4 hits + 98 reads, zero heap fetches |
| Record 4200 history | 85.469 ms; seq scan + sort; 41,207 local reads | 0.122 ms; matching record-history index scan; 1 hit + 28 reads |

### Advisory-lock interval

The second run compared the old shape (exclusive transaction lock, capture
cutoff, then feed and unread query before commit) with the short phase (lock,
capture cutoff, commit; then run the same bounded queries in a repeatable-read
transaction). It tested both a seven-day read cursor and the worst-case
all-unread cursor from epoch. Both use the same development lock key and the
temporary table fixture.

| Read-cursor case | Old lock acquisition / held / total | Old feed + unread query | Short lock acquisition / held / total | Queries outside short lock |
| --- | ---: | ---: | ---: | ---: |
| Seven-day unread | 0.862 / 7.423 / 8.653 ms | 2.402 + 3.484 ms; count 2,494 | 0.335 / 0.822 / 1.387 ms | 5.238 ms total; feed 1.444 ms, count 2.540 ms |
| All unread from epoch | 0.284 / 39.758 / 40.522 ms | 1.378 + 37.681 ms; count 63,935 | 0.244 / 0.409 / 0.934 ms | 38.992 ms total; feed 1.292 ms, count 37.120 ms |

Each case returned 30 feed entries. The seven-day and epoch unread counts were
2,494 and 63,935, respectively. In the worst-case all-unread case, the short
cutoff transaction held the lock for 0.409 ms while the same feed/count work
ran outside it for 38.992 ms. There was no intentional competing lock holder,
so acquisition figures are uncontended statement-start-to-grant durations
(including client round-trip/scheduling), not estimates of contention wait
under load. The old/new full timings were measured after the query-plan runs
had warmed the session's table/cache state.

## Indexes and development schema

The benchmark justifies these two B-tree indexes, now declared in
`recordHistory.ts`:

```text
(record_id, created_at DESC, id DESC)
(created_at DESC, id DESC, user_id)
```

The first supports the record equality lookup and required chronological
ordering. The second supports the global feed's ordering/cutoff and covers the
`user_id` filter for range counts. The installed Drizzle API has no PostgreSQL
`INCLUDE` declaration; `user_id` is therefore a trailing key column, rather
than `INCLUDE (user_id)`. The benchmark uses that same definition. It preserves
the requested leading timestamp/id order and allows index-only count plans.

Before applying schema changes, development catalog inspection showed only
`record_history_pkey` and zero history rows. A normal, non-force Drizzle push
completed. Afterwards the catalog showed exactly the two additive indexes and
the primary key; `public.record_history` remained at zero rows. No production
DDL was run.

## Limitations

- These are two synthetic development runs, not a production workload or a
  repeated median. Hardware, PostgreSQL settings, cache state, data density,
  user mix, and actor joins affect observed plans and timings.
- The benchmark distribution is deterministic. Null and deleted-user cases
  approximate left-join behavior; no application users or history records were
  used.
- Index build/write overhead and ongoing storage are not measured. The global
  index deliberately covers only the projected filter key, not wide titles or
  JSON payloads.
- The user filter is an `OR` condition for `user_id IS NULL OR user_id <> owner`;
  it is evaluated as a filter even with the timestamp index. No separate
  user-only index was added because the measured query is dominated by ordering
  and timestamp range access.
- The global index uses a final key column in Drizzle because `INCLUDE` is not
  exposed by the installed Drizzle version. Revisit the definition if Drizzle
  adds first-class include-column support.