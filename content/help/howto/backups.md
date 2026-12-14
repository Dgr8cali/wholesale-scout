---
title: Backups
summary: What is backed up each night, where it goes, how you're told when a backup fails, and how to check one by hand.
synonyms: [backup, backups, restore, restic, r2, cloudflare, disaster recovery, database dump, pg_dump, restore test]
workspace: general
order: 8
---
The server backs up the app's database and settings every night at 03:15 UK time. Nothing in the app needs to be switched on for this: it runs on the server, and reports each run back to the app.

## What's backed up

- **The database**: everything in the app (all its tables, users, scheduled jobs and settings), plus Supabase's own `_supabase` database and the database roles.
- **The database's config volume**, which holds the key that decrypts the vault's secrets. A restore puts it back first.
- **Settings files**: the app's and Supabase's environment files, Caddy and fail2ban, the cron table, and KaliStudio's environment and config (`~/kalistudio/web.env`, its shared folder and its systemd units).
- **Not backed up**: `~/kalistudio-slots` (KaliStudio's build slots; revisit at KaliStudio launch) and KaliStudio's own database, which is on Supabase Cloud.

## Where it goes

| Copy | Where | Kept |
|---|---|---|
| **Offsite backup (R2)** | Cloudflare R2 (EU), encrypted with restic before it leaves the server. Objects can't be deleted for 7 days, even with the keys. | 7 daily, 4 weekly, 6 monthly |
| **Local backup copy** | `~/backups` on the server: fast to restore, but on the same disk. | 7 days |

Once a month (the first Sunday, 04:30 UK) the newest offsite backup is restored into a throwaway database on the server and every table's row count is checked against the backup. This never touches the live database.

## When something's wrong

You get an email to `ALERT_EMAIL_TO` straight away, whatever the digest setting, and a line on **Today** under System, when:

- a backup or the restore test fails;
- the newest good backup is more than 36 hours old (a missed night);
- the restore test hasn't passed for 35 days.

Each problem is emailed at most once a day while it lasts. The email switch is **Backups** in **Settings → Notifications**.

## Check a backup by hand

On the server:

```
systemctl --user list-timers 'ws-*'
journalctl --user -u ws-backup --since -2d
journalctl --user -u ws-restore-test --since -40d
ls -lh ~/backups
```

To run one now: `systemctl --user start ws-backup` (or `ws-restore-test`). The full restore steps, and the secrets you need to keep offline, are in `docs/RESTORE.md` in the code.
