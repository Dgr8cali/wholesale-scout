# shellcheck shell=bash
# Shared by the backup scripts (Step 8.0). Sourced, not run. See docs/RESTORE.md.
# Secrets: ~/.config/ws-backup/env (R2 keys, RESTIC_REPOSITORY, RESTIC_PASSWORD_FILE) and ~/wholesale-scout/.cron.env
# (CRON_SECRET). Neither is ever printed, copied into a backup or passed on a command line.
set -euo pipefail
umask 077
WS_DIR="$HOME/wholesale-scout"
STATE="$HOME/.cache/ws-backup"          # staging, restic's cache, logs; plaintext dumps are deleted after each run
LOCAL_DIR="$HOME/backups"               # the local copy (same disk: fast restores, not offsite)
LOCAL_KEEP_DAYS=7
DB=supabase-db
mkdir -p "$STATE"

log() { printf '%s %s\n' "$(date -Is)" "$*"; }

load_restic() {
  set -a; . "$HOME/.config/ws-backup/env"; set +a
  export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-auto}"
  export RESTIC_CACHE_DIR="$STATE/restic-cache"
}

# report KIND STATUS STARTED [MESSAGE] [EXTRA_JSON]: one row in WS's backup_runs (never fails the caller).
report() {
  local kind=$1 status=$2 started=$3 message=${4:-} extra=${5:-'{}'} hdr code
  hdr=$(mktemp "$STATE/hdr.XXXXXX")
  ( . "$WS_DIR/.cron.env"; printf 'Authorization: Bearer %s\n' "$CRON_SECRET" ) > "$hdr"
  code=$(jq -n --arg kind "$kind" --arg status "$status" --arg startedAt "$started" --arg finishedAt "$(date -Is)" \
      --arg message "$message" --argjson extra "$extra" \
      '{kind: $kind, status: $status, startedAt: $startedAt, finishedAt: $finishedAt, message: (if $message == "" then null else $message end)} + $extra' \
    | curl -s -o /dev/null -w '%{http_code}' -m 30 -H @"$hdr" -H 'content-type: application/json' --data-binary @- \
      http://127.0.0.1:3010/api/cron/backup-report || true)
  rm -f "$hdr"
  log "reported $kind $status to WS (HTTP $code)"
}

# The SQL that counts the rows of the main tables (every public table, auth.users, storage.objects, cron.job).
COUNT_SQL="select format('select %L, count(*) from %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r' and (n.nspname = 'public' or (n.nspname, c.relname) in (('auth','users'), ('storage','objects'), ('cron','job')))
order by 1 \\gexec"

# count_rows CONTAINER DATABASE > file.tsv ("schema.table<TAB>rows", sorted)
count_rows() {
  printf '%s\n' "$COUNT_SQL" | docker exec -i "$1" psql -U supabase_admin -d "$2" -At -F $'\t' -v ON_ERROR_STOP=1 | sort
}

# dump_all DIR LEVEL: the database set, read from the running container (never stopped). LEVEL 0 for restic
# (it compresses and de-duplicates), 6 for the local copy.
dump_all() {
  # Each step checks its own result: this runs inside `if`, where set -e doesn't apply.
  local dir=$1 z=$2
  mkdir -p "$dir" || return 1
  count_rows "$DB" postgres > "$dir/counts-before.tsv" || { echo "counting rows failed" >&2; return 1; }
  docker exec "$DB" nice -n 19 pg_dump -U supabase_admin -d postgres --format=custom --compress="$z" > "$dir/postgres.dump" || { echo "pg_dump postgres failed" >&2; return 1; }
  docker exec "$DB" nice -n 19 pg_dump -U supabase_admin -d _supabase --format=custom --compress="$z" > "$dir/_supabase.dump" || { echo "pg_dump _supabase failed" >&2; return 1; }
  count_rows "$DB" postgres > "$dir/counts-after.tsv" || { echo "counting rows failed" >&2; return 1; }
  docker exec "$DB" pg_dumpall -U supabase_admin --globals-only > "$dir/globals.sql" || { echo "pg_dumpall --globals-only failed" >&2; return 1; }
  # The Postgres config volume, pgsodium's root key included: restore it BEFORE the database (docs/RESTORE.md).
  docker cp "$DB:/etc/postgresql-custom" - > "$dir/postgresql-custom.tar" || { echo "copying the config volume failed" >&2; return 1; }
  tar -tf "$dir/postgresql-custom.tar" | grep -q 'postgresql-custom/pgsodium_root.key' || { echo "pgsodium_root.key missing from the config volume copy" >&2; return 1; }
  docker exec "$DB" psql -U supabase_admin -d postgres -At -c "select version()" > "$dir/postgres-version.txt" || return 1
  docker inspect -f '{{.Config.Image}}' "$DB" > "$dir/postgres-image.txt" || return 1
  [ -s "$dir/postgres.dump" ] && [ -s "$dir/globals.sql" ] || { echo "a dump file is empty" >&2; return 1; }
}

# copy_files DIR: the config that can't be recreated. KaliStudio: its env and config only, nothing from
# ~/kalistudio-slots except the web.env the ~/kalistudio symlink points at. Never ~/.config/ws-backup.
copy_files() {
  local dir=$1 warn=()
  mkdir -p "$dir"/{wholesale-scout,supabase,systemd,kalistudio}
  cp -p "$WS_DIR/.env" "$WS_DIR/.cron.env" "$dir/wholesale-scout/" || warn+=("wholesale-scout env")
  crontab -l > "$dir/crontab.txt" || warn+=("crontab")
  tar -C "$HOME/supabase" -cf - --exclude=volumes/db/data .env docker-compose.yml volumes | tar -C "$dir/supabase" -xf - || warn+=("supabase config")
  docker cp supabase-storage:/var/lib/storage - > "$dir/supabase/storage-files.tar" || warn+=("storage files")
  tar -C / -cf - etc/caddy etc/fail2ban | tar -C "$dir" -xf - || warn+=("caddy/fail2ban")
  cp -a /etc/systemd/system/kalistudio-* "$dir/systemd/" || warn+=("kalistudio systemd units")
  [ -d "$HOME/.config/systemd/user" ] && { cp -a "$HOME/.config/systemd/user" "$dir/systemd/user" || warn+=("user systemd units"); }
  cp -p /usr/local/sbin/kalistudio-apply-schedules "$dir/kalistudio/" || warn+=("kalistudio-apply-schedules")
  cp -pL "$HOME/kalistudio/web.env" "$dir/kalistudio/web.env" || warn+=("kalistudio web.env")
  cp -a "$HOME/kalistudio-shared" "$HOME/kalistudio-data" "$dir/kalistudio/" || warn+=("kalistudio-shared/data")
  if [ ${#warn[@]} -gt 0 ]; then printf '%s\n' "${warn[@]}" > "$dir/WARNINGS.txt"; fi
  return 0
}
