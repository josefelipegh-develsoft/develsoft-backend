#!/bin/sh
set -eu
tmp=restore_test_$$
file=$(mktemp)
pg(){ docker compose exec -T postgres "$@"; }
trap 'rm -f "$file"' EXIT
pg pg_dump -U "$PGUSER" -Fc "$PGDATABASE" > "$file"
pg createdb -U "$PGUSER" "$tmp"
trap 'pg dropdb -U "$PGUSER" "$tmp"; rm -f "$file"' EXIT
pg pg_restore --exit-on-error -U "$PGUSER" -d "$tmp" < "$file"
for table in orders contexts events jobs access team_members team_sessions team_audit team_invitations; do
  query="SELECT md5(coalesce(string_agg(row_to_json(t)::text,'' ORDER BY row_to_json(t)::text),'')) FROM $table t"
  test "$(pg psql -At -U "$PGUSER" -d "$tmp" -c "$query")" = "$(pg psql -At -U "$PGUSER" -d "$PGDATABASE" -c "$query")"
done
echo 'Restauración verificada'
