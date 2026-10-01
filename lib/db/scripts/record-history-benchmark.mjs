#!/usr/bin/env node

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const ROW_COUNT = 500_000;
const RECORD_COUNT = 20_000;
const OWNER_ID = "bench-owner";
const LOCK_KEY = 1_417_201_007;
const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const require = createRequire(path.join(packageRoot, "package.json"));
const { Client } = require(require.resolve("pg", { paths: [packageRoot] }));

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must point at the development database.");
}
if (
  process.env.NODE_ENV === "production" ||
  process.env.REPLIT_ENVIRONMENT === "production"
) {
  throw new Error(
    "This benchmark is development-only and refuses production environments.",
  );
}
if (process.env.RECORD_HISTORY_BENCHMARK_ENV !== "development") {
  throw new Error(
    "Set RECORD_HISTORY_BENCHMARK_ENV=development after verifying DATABASE_URL.",
  );
}

const measureLock = process.argv.includes("--with-lock-benchmark");
if (!measureLock && process.argv.includes("--help")) {
  console.log(
    "Usage: RECORD_HISTORY_BENCHMARK_ENV=development node lib/db/scripts/record-history-benchmark.mjs [--with-lock-benchmark]",
  );
  process.exit(0);
}

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  application_name: "record-history-dev-benchmark",
  statement_timeout: 300_000,
});

const feedSql = `
  SELECT h.id, h.record_id, h.record_title, h.action, h.changes,
         h.created_at, h.user_id, u.email, u.first_name, u.last_name
  FROM record_history_benchmark AS h
  LEFT JOIN record_history_benchmark_users AS u ON h.user_id = u.id
  WHERE (h.user_id IS NULL OR h.user_id <> $1)
    AND h.created_at <= $2::timestamptz
  ORDER BY h.created_at DESC, h.id DESC
  LIMIT 30
`;

const allUnreadSql = `
  SELECT count(*)::bigint AS unread_count
  FROM record_history_benchmark AS h
  WHERE (h.user_id IS NULL OR h.user_id <> $1)
    AND h.created_at > '1970-01-01T00:00:00Z'::timestamptz
    AND h.created_at <= $2::timestamptz
`;

const recentUnreadSql = `
  SELECT count(*)::bigint AS unread_count
  FROM record_history_benchmark AS h
  WHERE (h.user_id IS NULL OR h.user_id <> $1)
    AND h.created_at > $3::timestamptz
    AND h.created_at <= $2::timestamptz
`;

const recordHistorySql = `
  SELECT h.id, h.record_id, h.record_title, h.action, h.changes,
         h.created_at, h.user_id, u.email, u.first_name, u.last_name
  FROM record_history_benchmark AS h
  LEFT JOIN record_history_benchmark_users AS u ON h.user_id = u.id
  WHERE h.record_id = 4200
  ORDER BY h.created_at DESC, h.id DESC
`;

function stringifyPlan(rows) {
  return rows.map((row) => row["QUERY PLAN"]).join("\n");
}

async function explain(sql, values = []) {
  const { rows } = await client.query(
    `EXPLAIN (ANALYZE, BUFFERS, SUMMARY, VERBOSE, FORMAT TEXT) ${sql}`,
    values,
  );
  return stringifyPlan(rows);
}

async function captureCutoff() {
  const { rows } = await client.query(`
    SELECT to_char(
      clock_timestamp() AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
    ) AS read_through,
    to_char(
      (clock_timestamp() - interval '7 days') AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
    ) AS read_at
  `);
  return rows[0];
}

async function runNotificationQueries(cutoff, unreadWindow) {
  const feedStart = performance.now();
  const feedResult = await client.query(feedSql, [OWNER_ID, cutoff.read_through]);
  const feedMs = performance.now() - feedStart;

  const fromEpoch = unreadWindow === "all-unread-from-epoch";
  const countStart = performance.now();
  const countResult = fromEpoch
    ? await client.query(allUnreadSql, [OWNER_ID, cutoff.read_through])
    : await client.query(recentUnreadSql, [
        OWNER_ID,
        cutoff.read_through,
        cutoff.read_at,
      ]);
  const countMs = performance.now() - countStart;
  return {
    feedMs,
    feedRows: feedResult.rowCount,
    unreadCountMs: countMs,
    unreadWindow,
    unreadCount: countResult.rows[0].unread_count,
  };
}

async function measureLockCase(unreadWindow) {
  const oldStart = performance.now();
  await client.query("BEGIN");
  const oldAcquireStart = performance.now();
  await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
  const oldAcquiredAt = performance.now();
  const oldWaitMs = oldAcquiredAt - oldAcquireStart;
  const oldCutoff = await captureCutoff();
  const oldQueries = await runNotificationQueries(oldCutoff, unreadWindow);
  await client.query("COMMIT");
  const oldEnd = performance.now();

  const shortStart = performance.now();
  await client.query("BEGIN");
  const shortAcquireStart = performance.now();
  await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
  const shortAcquiredAt = performance.now();
  const shortWaitMs = shortAcquiredAt - shortAcquireStart;
  const shortCutoff = await captureCutoff();
  await client.query("COMMIT");
  const shortEnd = performance.now();

  const outsideStart = performance.now();
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const outsideQueries = await runNotificationQueries(
    shortCutoff,
    unreadWindow,
  );
  await client.query("COMMIT");
  const outsideEnd = performance.now();

  return {
    oldFullQueryLock: {
      acquisitionWaitMs: Number(oldWaitMs.toFixed(3)),
      heldMs: Number((oldEnd - oldAcquiredAt).toFixed(3)),
      fullTransactionMs: Number((oldEnd - oldStart).toFixed(3)),
      queries: oldQueries,
    },
    shortCutoffLock: {
      acquisitionWaitMs: Number(shortWaitMs.toFixed(3)),
      heldMs: Number((shortEnd - shortAcquiredAt).toFixed(3)),
      transactionMs: Number((shortEnd - shortStart).toFixed(3)),
      repeatableReadQueriesOutsideLockMs: Number(
        (outsideEnd - outsideStart).toFixed(3),
      ),
      queries: outsideQueries,
    },
  };
}

async function measureLockDurations() {
  return {
    lockKey: LOCK_KEY,
    cases: {
      "recent-unread-seven-days": await measureLockCase(
        "recent-unread-seven-days",
      ),
      "all-unread-from-epoch": await measureLockCase(
        "all-unread-from-epoch",
      ),
    },
  };
}

try {
  await client.connect();

  const { rows: [environment] } = await client.query(`
    SELECT current_database() AS database_name,
           current_setting('server_version') AS server_version,
           current_setting('transaction_read_only') AS read_only
  `);
  if (environment.read_only === "on") {
    throw new Error("Refusing to benchmark on a read-only database.");
  }

  await client.query(`
    CREATE TEMP TABLE record_history_benchmark_users (
      id text PRIMARY KEY,
      email text NOT NULL,
      first_name text NOT NULL,
      last_name text NOT NULL
    ) ON COMMIT PRESERVE ROWS;

    CREATE TEMP TABLE record_history_benchmark (
      id integer PRIMARY KEY,
      record_id integer NOT NULL,
      record_title text NOT NULL,
      action text NOT NULL,
      changes jsonb,
      user_id text,
      created_at timestamptz NOT NULL
    ) ON COMMIT PRESERVE ROWS;

    INSERT INTO record_history_benchmark_users (id, email, first_name, last_name)
    SELECT 'bench-owner', 'owner@example.invalid', 'Fixture', 'Owner'
    UNION ALL
    SELECT 'bench-other-' || lpad(n::text, 3, '0'),
           'other-' || n || '@example.invalid',
           'Fixture',
           'Actor ' || n
    FROM generate_series(1, 20) AS n;

    INSERT INTO record_history_benchmark
      (id, record_id, record_title, action, changes, user_id, created_at)
    SELECT
      event_id,
      (event_id % ${RECORD_COUNT}) + 1,
      format('Record %s — service access review and follow-up', (event_id % ${RECORD_COUNT}) + 1),
      CASE WHEN event_id % 12 = 0 THEN 'created'
           WHEN event_id % 12 = 1 THEN 'deleted'
           ELSE 'updated'
      END,
      CASE WHEN event_id % 12 IN (0, 1) THEN NULL ELSE
        jsonb_build_object(
          'title', jsonb_build_object(
            'from', format('Previous service access assessment %s', event_id % 1000),
            'to', format('Service access review and follow-up %s', event_id)
          ),
          'content', jsonb_build_object(
            'from', repeat('Prior review noted access scope and follow-up checks. ', 3)
                    || 'version ' || event_id,
            'to', repeat('Updated review notes permissions, evidence and next steps. ', 3)
                  || 'version ' || event_id
          ),
          'tags', jsonb_build_object('added', jsonb_build_array('reviewed'), 'removed', jsonb_build_array())
        )
      END,
      CASE
        WHEN event_id % 101 = 0 THEN NULL
        WHEN event_id % 47 = 0 THEN 'deleted-actor'
        WHEN event_id % 10 <> 0 THEN 'bench-owner'
        ELSE 'bench-other-' || lpad((((event_id / 10) % 20) + 1)::text, 3, '0')
      END,
      clock_timestamp() - ((${ROW_COUNT} - event_id) * interval '31 seconds')
    FROM generate_series(1, ${ROW_COUNT}) AS event_id;
  `);

  await client.query("VACUUM (ANALYZE) record_history_benchmark");
  await client.query("ANALYZE record_history_benchmark_users");

  const { rows: [distribution] } = await client.query(`
    SELECT count(*)::int AS rows,
           round(100.0 * count(*) FILTER (WHERE user_id = 'bench-owner') / count(*), 2) AS own_user_pct,
           count(*) FILTER (WHERE user_id IS NULL)::int AS null_user_rows,
           count(*) FILTER (WHERE user_id = 'deleted-actor')::int AS deleted_user_rows,
           avg(length(record_title))::numeric(8,2) AS avg_title_chars,
           avg(octet_length(changes::text)) FILTER (WHERE changes IS NOT NULL)::numeric(8,2) AS avg_nonnull_changes_json_bytes,
           pg_size_pretty(pg_total_relation_size('record_history_benchmark')) AS fixture_size
    FROM record_history_benchmark
  `);

  const cutoff = await captureCutoff();
  const workloads = [
    {
      name: "own-user-dominated-notification-feed",
      sql: feedSql,
      values: [OWNER_ID, cutoff.read_through],
    },
    {
      name: "all-unread-count-from-epoch",
      sql: allUnreadSql,
      values: [OWNER_ID, cutoff.read_through],
    },
    {
      name: "recent-unread-count-seven-days",
      sql: recentUnreadSql,
      values: [OWNER_ID, cutoff.read_through, cutoff.read_at],
    },
    { name: "record-history-for-record-4200", sql: recordHistorySql },
  ];

  const plans = {};
  for (const workload of workloads) {
    plans[workload.name] = {
      baseline: await explain(workload.sql, workload.values),
    };
  }

  await client.query(`
    CREATE INDEX record_history_benchmark_record_created_id_idx
      ON record_history_benchmark (record_id, created_at DESC, id DESC);
    CREATE INDEX record_history_benchmark_created_id_user_idx
      ON record_history_benchmark (created_at DESC, id DESC, user_id);
  `);
  await client.query("ANALYZE record_history_benchmark");

  for (const workload of workloads) {
    plans[workload.name].withIndexes = await explain(
      workload.sql,
      workload.values,
    );
  }

  const lockDurations = measureLock
    ? await measureLockDurations()
    : "Skipped; rerun with --with-lock-benchmark to briefly acquire the shared development activity lock.";

  console.log(
    JSON.stringify(
      {
        benchmark: "record-history-notifications",
        generatedAt: new Date().toISOString(),
        environment,
        fixture: {
          rowCount: ROW_COUNT,
          distinctRecordCount: RECORD_COUNT,
          distribution,
          note: "All records are in session-local TEMP tables; no application record_history rows are inserted or changed.",
        },
        candidateIndexes: [
          "(record_id, created_at DESC, id DESC)",
          "(created_at DESC, id DESC, user_id) — covering trailing key; current Drizzle lacks PostgreSQL INCLUDE support.",
        ],
        cutoff,
        plans,
        lockDurations,
        caveats: [
          "EXPLAIN ANALYZE executes the measured SELECT statements.",
          "The same temporary table is used for baseline and indexed plans; run order and shared buffers can affect timings.",
          "The global feed index is benchmarked with user_id as a trailing key to match the Drizzle schema declaration.",
          "The lock timing phase uses the application's development advisory-lock key; do not run it against production.",
        ],
      },
      null,
      2,
    ),
  );
} finally {
  await client.end();
}