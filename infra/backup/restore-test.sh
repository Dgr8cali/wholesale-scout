#!/usr/bin/env bash
# Restore test (Step 8.0): the newest R2 snapshot restored into a throwaway Postgres container, never over live.
# Run monthly by the ws-restore-test user timer (first Sunday, 04:30 UK), or by hand. The same order as a real
# restore (docs/RESTORE.md): the config volume (pgsodium's root key) first, then Postgres, the roles, the databases.
# Passes when every table's restored row count lies between the counts taken just before and just after the dump,
# and the vault's encrypted secrets decrypt. Reported to WS (backup_runs); a failure is emailed and shown on Today.
. "$(dirname "$0")/common.sh"
load_restic
WORK="$STATE/restore"
C=ws-restore-test
ENVF=$(mktemp "$STATE/env.XXXXXX")
cleanup() { docker rm -f "$C" >/dev/null 2>&1 || true; rm -rf "$WORK" "$ENVF"; }
trap cleanup EXIT
fail() { report restore_test failed "$started" "$1" "$(jq -n --argjson d "$(( $(date +%s) - t0 ))" --arg s "${snap:-}" '{durationS: $d, snapshot: (if $s == "" then null else $s end)}')"; log "FAILED: $1"; exit 1; }
started=$(date -Is); t0=$(date +%s)
cleanup; mkdir -p "$WORK"

log "restoring the newest snapshot from R2"
snap=$(restic snapshots --tag nightly --host ws-netcup --latest 1 --json | jq -r '.[-1].short_id // empty')
[ -n "$snap" ] || fail "no snapshot in the repository"
restic restore "$snap" --target "$WORK" --quiet 2>"$STATE/restore.err" || fail "restic restore failed: $(tail -c 300 "$STATE/restore.err" | tr '\n' ' ')"
t_restic=$(( $(date +%s) - t0 ))
src=$(find "$WORK" -type d -path '*/stage/db' | head -1)
[ -n "$src" ] && [ -s "$src/postgres.dump" ] || fail "the snapshot has no database dump"
image=$(cat "$src/postgres-image.txt")

log "scratch container from $image (no network)"
printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 24)" > "$ENVF"
docker create --name "$C" --network none --env-file "$ENVF" "$image" >/dev/null || fail "creating the scratch container failed"
# 1. The config volume first: pgsodium's root key must be in place before Postgres starts.
docker cp -a - "$C:/etc/" < "$src/postgresql-custom.tar" || fail "restoring the config volume failed"
docker start "$C" >/dev/null || fail "starting the scratch container failed"
ready=
for _ in $(seq 1 120); do
  logs=$(docker logs "$C" 2>&1 || true)
  if [[ $logs == *"PostgreSQL init process complete"* ]] && docker exec "$C" pg_isready -q -U postgres 2>/dev/null; then ready=1; break; fi
  sleep 2
done
[ -n "$ready" ] || fail "the scratch Postgres didn't start in 4 minutes"
sleep 3; docker exec "$C" pg_isready -q -U postgres || fail "the scratch Postgres stopped after starting"

# 2. Roles, then the databases (errors for objects the image already has are expected and counted).
docker exec -i "$C" psql -U supabase_admin -d postgres -q < "$src/globals.sql" > "$STATE/restore-globals.log" 2>&1 || true
docker cp "$src/postgres.dump" "$C:/tmp/postgres.dump" >/dev/null
docker cp "$src/_supabase.dump" "$C:/tmp/_supabase.dump" >/dev/null
docker exec "$C" pg_restore -U supabase_admin -d postgres --clean --if-exists /tmp/postgres.dump > "$STATE/restore-pg.log" 2>&1 || true
docker exec "$C" psql -U supabase_admin -d postgres -qc "create database _supabase" >/dev/null 2>&1 || true
docker exec "$C" pg_restore -U supabase_admin -d _supabase --clean --if-exists /tmp/_supabase.dump >> "$STATE/restore-pg.log" 2>&1 || true
restore_errors=$(grep -c "pg_restore: error:" "$STATE/restore-pg.log" || true)

# 3. Row counts: restored vs the counts taken around the dump (exact), and vs live now (for information).
count_rows "$C" postgres > "$WORK/restored.tsv" || fail "counting the restored rows failed"
count_rows "$DB" postgres > "$WORK/live.tsv" || fail "counting the live rows failed"
cmp=$(jq -Rn --rawfile b "$src/counts-before.tsv" --rawfile a "$src/counts-after.tsv" --rawfile r "$WORK/restored.tsv" --rawfile l "$WORK/live.tsv" '
  def tsv(s): s | split("\n") | map(select(length > 0) | split("\t") | {key: .[0], value: (.[1] | tonumber)}) | from_entries;
  (tsv($b)) as $b | (tsv($a)) as $a | (tsv($r)) as $r | (tsv($l)) as $l
  | [$b | keys[] | . as $t | {t: $t, before: $b[$t], after: ($a[$t] // $b[$t]), restored: $r[$t], live: $l[$t]}
     | .ok = (.restored != null and .restored >= ([.before, .after] | min) and .restored <= ([.before, .after] | max))]
  | {tables: length, matched: (map(select(.ok)) | length), mismatched: map(select(.ok | not)),
     main: (sort_by(-(.restored // 0)) | .[0:12] | map({t, restored, live}))}')
matched=$(jq '.matched' <<<"$cmp"); tables=$(jq '.tables' <<<"$cmp")

# 4. The vault's secrets decrypt with the restored pgsodium key (none stored is fine).
vault=$(docker exec "$C" psql -U supabase_admin -d postgres -At -c "select count(*) || '/' || count(decrypted_secret) from vault.decrypted_secrets" 2>&1 || echo "error")

duration=$(( $(date +%s) - t0 ))
detail=$(jq -n --argjson c "$cmp" --arg v "$vault" --argjson e "$restore_errors" --argjson tr "$t_restic" --argjson d "$duration" --arg s "$snap" \
  '{snapshot: $s, durationS: $d, detail: {tables: $c.tables, matched: $c.matched, mismatched: $c.mismatched[0:20], main: $c.main, vaultDecrypted: $v, pgRestoreErrors: $e, restoreFromR2S: $tr}}')
log "tables $matched/$tables match; vault $vault; pg_restore errors $restore_errors; ${duration}s"
if [ "$matched" != "$tables" ]; then fail "$((tables - matched)) of $tables tables don't match the backup's counts: $(jq -r '[.mismatched[0:5][] | "\(.t) \(.restored) vs \(.before)"] | join(", ")' <<<"$cmp")"; fi
case "$vault" in error*|*ERROR*) fail "the vault didn't decrypt: is pgsodium's root key the right one?";; esac
v_all=${vault%/*}; v_ok=${vault#*/}
[ "$v_all" = "$v_ok" ] || fail "only $v_ok of $v_all vault secrets decrypted"
report restore_test ok "$started" "$matched/$tables tables match, vault $vault decrypted, ${duration}s" "$detail"
jq -r '.main[] | "\(.t)\t\(.restored)\t\(.live)"' <<<"$cmp" > "$STATE/last-restore-main.tsv"
