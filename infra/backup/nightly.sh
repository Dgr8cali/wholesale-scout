#!/usr/bin/env bash
# Nightly backup (Step 8.0), run by the ws-backup user timer at 03:15 UK at the lowest CPU and disk priority.
#  1. dump the databases and copy the config into a staging folder (the live database keeps running);
#  2. keep a compressed copy in ~/backups for 7 days (fast, same disk);
#  3. restic backup to Cloudflare R2 (encrypted, offsite), then forget by 7 daily / 4 weekly / 6 monthly,
#     never anything younger than 8 days (the bucket locks data/, snapshots/, keys/ and config for 7 days);
#  4. Sundays: prune whole unused packs only (--max-unused unlimited: nothing young is repacked) and check 5%.
# Each result is reported to WS (backup_runs); a failure or a missed night is emailed and shown on Today.
. "$(dirname "$0")/common.sh"
STAGE="$STATE/stage"
cleanup() { rm -rf "$STAGE"; }
trap cleanup EXIT
started=$(date -Is)
rm -rf "$STAGE"; mkdir -p "$STAGE"

log "dumping"
if ! err=$(dump_all "$STAGE/db" 0 2>&1 >/dev/null); then
  report local failed "$started" "dump failed: ${err:0:300}"; report r2 failed "$started" "dump failed: ${err:0:300}"; exit 1
fi
copy_files "$STAGE/files"
warnings=$( [ -f "$STAGE/files/WARNINGS.txt" ] && paste -sd ', ' "$STAGE/files/WARNINGS.txt" || true )

# The local copy: one .tar.zst a night, kept 7 days; the old pg_dump-only files go after 7 days too.
log "local copy"
lstart=$(date -Is)
mkdir -p "$LOCAL_DIR"; chmod 700 "$LOCAL_DIR"
out="$LOCAL_DIR/ws-$(date +%F).tar.zst"
if tar -C "$STAGE" -cf - db files | zstd -q -T2 -6 -o "$out.part" -f && mv "$out.part" "$out"; then
  chmod 600 "$out"
  find "$LOCAL_DIR" -maxdepth 1 \( -name 'ws-*.tar.zst' -o -name 'supabase-*.dump' -o -name 'supabase-env-*.bak' \) -mtime +$((LOCAL_KEEP_DAYS - 1)) -delete
  size=$(stat -c %s "$out")
  report local "$([ -n "$warnings" ] && echo warning || echo ok)" "$lstart" "${warnings:+not copied: $warnings}" "$(jq -n --argjson s "$size" --arg f "$out" '{totalBytes: $s, snapshot: $f}')"
else
  rm -f "$out.part"; report local failed "$lstart" "writing $out failed"
fi

# Offsite: restic to R2.
log "restic backup"
load_restic
rstart=$(date -Is)
if ! summary=$(restic backup "$STAGE" --tag nightly --host ws-netcup --json --quiet 2>"$STATE/restic.err" | jq -c 'select(.message_type == "summary")'); then
  report r2 failed "$rstart" "restic backup failed: $(tail -c 300 "$STATE/restic.err" | tr '\n' ' ')"; exit 1
fi
snap=$(jq -r '.snapshot_id[0:8]' <<<"$summary"); added=$(jq -r '.data_added' <<<"$summary"); total=$(jq -r '.total_bytes_processed' <<<"$summary")
notes=()
[ -n "$warnings" ] && notes+=("not copied: $warnings")
if ! restic forget --tag nightly --host ws-netcup --keep-within 8d --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --quiet 2>"$STATE/forget.err"; then
  notes+=("forget: $(tail -c 200 "$STATE/forget.err" | tr '\n' ' ')")
fi
if [ "$(date +%u)" = 7 ]; then
  if ! restic prune --max-unused unlimited --quiet 2>"$STATE/prune.err"; then
    if grep -q ObjectLockedByBucketPolicy "$STATE/prune.err"; then notes+=("prune: some unused data is still inside the 7-day lock; removed next week")
    else notes+=("prune: $(tail -c 200 "$STATE/prune.err" | tr '\n' ' ')"); fi
  fi
  restic check --read-data-subset=5% --quiet 2>"$STATE/check.err" || { report r2 failed "$rstart" "restic check failed: $(tail -c 300 "$STATE/check.err" | tr '\n' ' ')"; exit 1; }
fi
status=ok; [ ${#notes[@]} -gt 0 ] && status=warning
report r2 "$status" "$rstart" "$(IFS='; '; echo "${notes[*]:-}")" "$(jq -n --arg s "$snap" --argjson a "$added" --argjson t "$total" '{snapshot: $s, bytesAdded: $a, totalBytes: $t}')"
log "done: snapshot $snap, added $added bytes"
