# Restoring Wholesale Scout from a backup

How the backups work, what to keep offline, and how to put the app back after losing the database or the whole server. Written for whoever does the restore (you, or someone helping you), on a fresh Ubuntu server or the existing one.

Backups run on the Netcup server (89.58.38.2) as user `akin`, from the scripts in `infra/backup/`. Each run reports to the app (`backup_runs`); a failure, or a newest backup older than 36 hours, is emailed to `ALERT_EMAIL_TO` and shown on Today.

## 1. Secrets to keep offline

Without these, the offsite backups can't be read. They aren't in the repository, and they aren't inside the backups.

| Secret | What it's for | Where it's kept |
|---|---|---|
| **restic repository password** | Decrypts every offsite backup. Lost = every R2 backup is unreadable. | 1. Your password manager, entry "WS backups – restic password". 2. A paper copy, stored at home away from the computer. 3. On the server only: `~/.config/ws-backup/restic-password` (chmod 600). |
| **R2 access key ID and secret** (token `ws-backups`) | Reads and writes the bucket `dgr8cali-backups`. | 1. Your password manager, entry "WS backups – R2 token". 2. On the server: `~/.config/ws-backup/env` (chmod 600). Can be recreated in the Cloudflare dashboard (R2 → Manage API tokens) if lost: the password is the part that can't be. |
| **Cloudflare account login** | Creating a new token, changing the token's IP allowlist, the bucket lock rules. | Your password manager (with 2FA). |
| **R2 account ID** | Part of the repository address. | In the Cloudflare dashboard (R2 overview), and in `~/.config/ws-backup/env`. |

The repository address is `s3:https://<account id>.eu.r2.cloudflarestorage.com/dgr8cali-backups/restic` (EU jurisdiction endpoint).

Everything else the app needs (the WS `.env`, Supabase's `.env` with the JWT secret and keys, `.cron.env`) is inside each backup.

## 2. What each backup holds

A restic snapshot (tag `nightly`, host `ws-netcup`) restores to `…/.cache/ws-backup/stage/` with:

- `db/postgresql-custom.tar`: the Postgres config volume (`/etc/postgresql-custom`), including **`pgsodium_root.key`**, the key the vault's secrets are encrypted with.
- `db/globals.sql`: the roles (`pg_dumpall --globals-only`).
- `db/postgres.dump`: the main database (custom format): public, auth, storage, cron, net, realtime, vault and the rest.
- `db/_supabase.dump`: Supabase's own database (analytics, pooler).
- `db/postgres-image.txt`, `db/postgres-version.txt`: the image the dump came from (restore into the same one).
- `db/counts-before.tsv`, `db/counts-after.tsv`: row counts taken just before and after the dump.
- `files/`: WS `.env` and `.cron.env`, the crontab, `~/supabase` (`.env`, `docker-compose.yml`, `volumes/` except the database data), the storage files (`supabase/storage-files.tar`), `/etc/caddy`, `/etc/fail2ban`, KaliStudio's systemd units and `kalistudio-apply-schedules`, `~/kalistudio/web.env`, `~/kalistudio-shared`, `~/kalistudio-data`. `WARNINGS.txt` lists anything that couldn't be copied that night.

The local copy, `~/backups/ws-YYYY-MM-DD.tar.zst` (7 days), holds the same `db/` and `files/` and isn't encrypted (it's on the server's own disk, chmod 600).

**Not backed up**: `~/kalistudio-slots` (KaliStudio's build slots, rebuilt by its deploy) – **not backed up – revisit at KaliStudio launch**. KaliStudio's own database is on Supabase Cloud (eu-central-1), outside this backup. Whether Netcup keeps server snapshots is unknown: don't count on it.

## 3. Checking the backups

On the server:

```
systemctl --user list-timers 'ws-*'              # next and last runs
journalctl --user -u ws-backup --since -2d       # last night's log
journalctl --user -u ws-restore-test --since -40d
ls -lh ~/backups
set -a; . ~/.config/ws-backup/env; set +a; export AWS_DEFAULT_REGION=auto
restic snapshots --tag nightly                   # offsite snapshots
```

Run one now: `systemctl --user start ws-backup` (or `ws-restore-test`). The app's Today page shows a System line while a problem lasts.

Retention: 7 daily, 4 weekly, 6 monthly snapshots (`forget`), and every snapshot from the last 8 days. The bucket refuses to delete or overwrite restic's data, keys, snapshots and config for 7 days after they're written (bucket lock), so a stolen key or a bad script can't erase the last week. `prune` runs on Sundays only.

## 4. Restore order

Always this order. The config volume comes **before** the database: Postgres reads `pgsodium_root.key` when it starts, and a database started with a new key can't decrypt the vault's secrets (the Supabase image makes a new random key if none is there).

1. Get the files back (R2, or the local copy).
2. Put back Supabase's config (`~/supabase/.env`, `docker-compose.yml`, `volumes/`).
3. Put back the Postgres config volume (`postgresql-custom.tar`) into the `supabase_db-config` volume.
4. Start only the database container, empty.
5. Restore the roles (`globals.sql`), then `postgres.dump`, then `_supabase.dump`.
6. Check row counts against `counts-before.tsv` / `counts-after.tsv`, and that the vault decrypts.
7. Start the rest of Supabase, put back the storage files, then the app.

## 5. Restoring step by step

### 5.1 Get the files

From R2 (any machine with restic 0.16+ and the secrets above):

```
export AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=… AWS_DEFAULT_REGION=auto
export RESTIC_REPOSITORY='s3:https://<account id>.eu.r2.cloudflarestorage.com/dgr8cali-backups/restic'
export RESTIC_PASSWORD_FILE=~/restic-password      # typed in from the password manager, chmod 600
restic snapshots --tag nightly
restic restore latest --tag nightly --target ~/restore      # or a snapshot id
cd ~/restore/home/akin/.cache/ws-backup/stage
```

The R2 token only accepts the server's addresses. From anywhere else, add that address to the token's IP allowlist in the Cloudflare dashboard first (or make a temporary read-only token).

From the local copy instead: `mkdir ~/restore && zstd -dc ~/backups/ws-YYYY-MM-DD.tar.zst | tar -C ~/restore -xf - && cd ~/restore`.

### 5.2 Supabase config

On a fresh server: install Docker, clone this repository to `~/wholesale-scout`, then:

```
mkdir -p ~/supabase && cp -a files/supabase/. ~/supabase/
rm ~/supabase/storage-files.tar 2>/dev/null; cp files/supabase/storage-files.tar ~/storage-files.tar
```

### 5.3 The Postgres config volume (before the database)

```
cd ~/supabase
docker compose create db                 # creates the container and its volumes, doesn't start it
docker cp -a - supabase-db:/etc/ < ~/restore/…/stage/db/postgresql-custom.tar
docker run --rm -v supabase_db-config:/c alpine ls -l /c/pgsodium_root.key   # must be there
```

### 5.4 The database

Start the database alone, on the image in `postgres-image.txt`, with an **empty** data directory (move any old `volumes/db/data` aside, don't delete it):

```
docker compose up -d db
docker exec supabase-db pg_isready -U postgres     # repeat until "accepting connections"
docker exec -i supabase-db psql -U supabase_admin -d postgres < db/globals.sql            # "already exists" errors are normal
docker cp db/postgres.dump supabase-db:/tmp/ && docker cp db/_supabase.dump supabase-db:/tmp/
docker exec supabase-db pg_restore -U supabase_admin -d postgres --clean --if-exists /tmp/postgres.dump
docker exec supabase-db pg_restore -U supabase_admin -d _supabase --clean --if-exists /tmp/_supabase.dump
```

`pg_restore` prints errors for objects the image already made (extensions, Supabase's own schemas); those are expected. What matters is step 5.5.

### 5.5 Check it

```
. ~/wholesale-scout/infra/backup/common.sh     # for count_rows
count_rows supabase-db postgres > /tmp/restored.tsv
diff <(cut -f1 db/counts-after.tsv) <(cut -f1 /tmp/restored.tsv)   # same tables
paste db/counts-before.tsv /tmp/restored.tsv | awk -F'\t' '$2 != $4'  # rows that differ (should be none, or only tables written during the dump)
docker exec supabase-db psql -U supabase_admin -d postgres -c "select count(*), count(decrypted_secret) from vault.decrypted_secrets"
```

The two counts in the last line must match: if `decrypted_secret` is null, the config volume (the pgsodium key) wasn't restored first. Stop, redo 5.3 and 5.4.

### 5.6 The rest

```
cd ~/supabase && docker compose up -d
docker cp - supabase-storage:/var/lib/ < ~/storage-files.tar   # the storage files
cp files/wholesale-scout/.env files/wholesale-scout/.cron.env ~/wholesale-scout/
crontab files/crontab.txt                                          # check it first
sudo cp -a files/etc/caddy/. /etc/caddy/ && sudo systemctl reload caddy
cd ~/wholesale-scout && ./infra/deploy.sh                          # or make deploy from the Mac
./infra/backup/install.sh                                          # the backup timers again
```

KaliStudio's files are under `files/kalistudio/` and `files/systemd/` (units go back to `/etc/systemd/system/`, with sudo).

## 6. Restore tests

`infra/backup/restore-test.sh` (monthly, first Sunday 04:30 UK, `ws-restore-test.timer`) does 5.1, 5.3, 5.4 and 5.5 into a throwaway container with no network, from the newest R2 snapshot, and never touches the live database. It passes when every table's restored row count is between the counts taken before and after the dump, and every vault secret decrypts. It reports the time taken.

### First restore test

14 Dec 2026, 18:40 UK, from snapshot `7c886fb2` (the first nightly, run by hand at 18:39 UK), on the live server, alongside the running app:

| Step | Time |
|---|---|
| Nightly backup (dump, local copy, upload to R2) | 22 s; 239 MB of dumps and files, 56 MiB in R2 after compression (4.3×), 50 MB local copy |
| Restore from R2 (`restic restore`, 303 files, 239 MiB) | 5 s |
| Scratch Postgres start with the config volume, roles, `pg_restore` of both databases, counts | 34 s |
| **Whole restore test** | **39 s** |

Result: **185 of 185 tables** restored with exactly the backup's row counts, and the same as live at the time (largest: offers 24,994, results 21,052, products 11,467, brand_products 10,657). `pg_restore` errors: 0. Roles: 14 "already exists" errors for roles the image makes itself (expected). The vault holds no secrets yet (0/0), so decryption was checked by key instead: the backed-up `pgsodium_root.key` has the same SHA-256 as the live one. Database size 196 MB.

A full restore onto a new server adds installing Docker, cloning the repository, pulling the Supabase images and starting the rest of the stack: allow about an hour, most of it the image pulls.
