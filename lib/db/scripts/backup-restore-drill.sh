#!/usr/bin/env bash
set -euo pipefail
umask 077

for command_name in initdb pg_ctl createdb pg_dump pg_restore psql; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Backup/restore drill requires '$command_name' on PATH." >&2
    exit 1
  fi
done

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/postgres-restore-drill.XXXXXX")"
socket_dir="$work_dir/socket"
mkdir -m 700 "$socket_dir"
data_dir="$work_dir/data"
archive="$work_dir/backup.dump"
server_started=0

cleanup() {
  if [[ "$server_started" == "1" ]]; then
    pg_ctl -D "$data_dir" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  rm -rf "$work_dir"
}
trap cleanup EXIT

port="$(node -e '
  const server = require("node:net").createServer();
  server.listen(0, "127.0.0.1", () => {
    console.log(server.address().port);
    server.close();
  });
')"

initdb \
  --pgdata="$data_dir" \
  --username=postgres \
  --auth-local=trust \
  --auth-host=trust \
  --no-instructions >/dev/null

pg_ctl \
  --pgdata="$data_dir" \
  --options="-F -p $port -h 127.0.0.1 -k $socket_dir" \
  --wait start >/dev/null
server_started=1

export PGHOST=127.0.0.1
export PGPORT="$port"
export PGUSER=postgres
export PGCONNECT_TIMEOUT=5

createdb backup_source
createdb restore_check

DATABASE_URL="postgresql://postgres@127.0.0.1:$port/backup_source" \
  pnpm exec drizzle-kit push --config ./drizzle.config.ts

psql --no-psqlrc --set=ON_ERROR_STOP=1 --dbname=backup_source <<'SQL'
INSERT INTO roles (id, name, description) VALUES
  (1, 'administrator', 'Drill administrator'),
  (2, 'operator', 'Drill operator'),
  (3, 'viewer', 'Drill viewer');
INSERT INTO users (id, email, role_id)
VALUES ('backup-drill-user', 'backup-drill@example.invalid', 2);
INSERT INTO tags (id, name, color)
VALUES (1, 'backup-drill-tag', '#123456');
INSERT INTO records (id, title, content, created_by)
VALUES (1, 'backup-drill-record', 'restore marker', 'backup-drill-user');
INSERT INTO record_tags (record_id, tag_id) VALUES (1, 1);
INSERT INTO record_history (id, record_id, record_title, action, changes, user_id)
VALUES (
  1,
  1,
  'backup-drill-record',
  'updated',
  '{"title":{"from":"before","to":"backup-drill-record"}}',
  'backup-drill-user'
);
INSERT INTO entity_history (
  id, entity_type, entity_id, entity_name, action, changes, user_id, actor_name
)
VALUES (
  1,
  'tag',
  1,
  'backup-drill-tag',
  'created',
  '{"name":{"from":"","to":"backup-drill-tag"}}',
  'backup-drill-user',
  'Backup drill'
);
SQL

pg_dump \
  --format=custom \
  --no-owner \
  --no-privileges \
  --file="$archive" \
  --dbname=backup_source
pg_restore --list "$archive" >/dev/null

restore_started_at="$(date +%s%3N)"
pg_restore \
  --exit-on-error \
  --no-owner \
  --no-privileges \
  --dbname=restore_check \
  "$archive"

psql --no-psqlrc --set=ON_ERROR_STOP=1 --dbname=restore_check <<'SQL'
DO $$
BEGIN
  IF (SELECT count(*) FROM roles) <> 3
    OR NOT EXISTS (SELECT 1 FROM roles WHERE name = 'administrator')
    OR NOT EXISTS (SELECT 1 FROM roles WHERE name = 'operator')
    OR NOT EXISTS (SELECT 1 FROM roles WHERE name = 'viewer') THEN
    RAISE EXCEPTION 'Role completeness check failed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id
    WHERE u.id = 'backup-drill-user' AND r.name = 'operator'
  ) THEN
    RAISE EXCEPTION 'User role assignment check failed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM records r
    JOIN users u ON u.id = r.created_by
    WHERE r.id = 1 AND r.title = 'backup-drill-record'
      AND r.content = 'restore marker' AND u.id = 'backup-drill-user'
  ) THEN
    RAISE EXCEPTION 'Record completeness check failed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM tags t
    JOIN record_tags rt ON rt.tag_id = t.id
    JOIN records r ON r.id = rt.record_id
    WHERE t.id = 1 AND t.name = 'backup-drill-tag'
      AND t.color = '#123456' AND r.id = 1
  ) THEN
    RAISE EXCEPTION 'Tag and record association check failed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM record_history
    WHERE record_id = 1 AND record_title = 'backup-drill-record'
      AND action = 'updated'
      AND changes->'title'->>'to' = 'backup-drill-record'
  ) THEN
    RAISE EXCEPTION 'Record history check failed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM entity_history
    WHERE entity_type = 'tag' AND entity_id = 1
      AND entity_name = 'backup-drill-tag'
      AND action = 'created' AND actor_name = 'Backup drill'
  ) THEN
    RAISE EXCEPTION 'Entity history check failed';
  END IF;
END
$$;
SQL

restore_elapsed_ms="$(( $(date +%s%3N) - restore_started_at ))"
archive_bytes="$(wc -c < "$archive" | tr -d ' ')"
echo "PASS: backup archive restored and records, tags, roles, and histories verified."
printf 'Restore and validation time: %d.%03ds\n' \
  "$((restore_elapsed_ms / 1000))" "$((restore_elapsed_ms % 1000))"
echo "Temporary archive size: ${archive_bytes} bytes (removed on exit)."
