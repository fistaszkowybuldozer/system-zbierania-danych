-- Read-only acceptance oracle. Run against the isolated DEVELOPMENT test DB:
-- psql ... -v run_id=native-20261017-001 -v account_id=<account-A-id> \
--   -f tests/offline-native/server-count.sql
-- Supply connection credentials through your local secret manager, not argv.
-- Expected: every row has copies=1, correct_owner=true, correct_payload=true.
-- Before reconnect (and while signed in as B): every row must have copies=0.
BEGIN READ ONLY;
WITH expected(title) AS (
  VALUES (:'run_id' || '-one'), (:'run_id' || '-two'), (:'run_id' || '-three')
)
SELECT expected.title,
       count(records.id) AS copies,
       array_agg(records.id ORDER BY records.id) FILTER (WHERE records.id IS NOT NULL) AS record_ids,
       coalesce(bool_and(records.created_by = :'account_id'), false) AS correct_owner,
       coalesce(bool_and(records.source = 'mobile' AND records.content = expected.title), false)
         AS correct_payload
FROM expected
LEFT JOIN records ON records.title = expected.title
GROUP BY expected.title
ORDER BY expected.title;
ROLLBACK;
