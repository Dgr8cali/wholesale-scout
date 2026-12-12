---
title: Add an environment variable
summary: Every environment variable the app reads, what it does, and how to set it locally and on the server.
synonyms: [env, env var, secret, api key, configuration, server, netcup, vercel, env.local, credentials]
order: 7
workspace: general
---
Keys and passwords (Supabase, Amazon SP-API, Keepa, Qogita, email) aren't stored in the app's database or code. They're environment variables: set in `.env.local` on your computer, and in `~/wholesale-scout/.env` on the server for the live app (https://ws.dgr8cali.co.uk).

## Set one locally

1. Open `.env.local` in the project's root folder (create it if it isn't there). It is not committed to git.
2. Add one line per variable, `NAME=value`, with no spaces around `=`:

   ```
   KEEPA_API_KEY=your-key-here
   ```

3. Stop `npm run dev` and start it again. The app only reads the file when it starts.

`make migrate` reads `.env.local` too, for `DATABASE_URL` (the server's database through the SSH tunnel it opens).

## Set one on the server

1. SSH to the server and open `~/wholesale-scout/.env` (the template is `infra/env.server.example`).
2. Add one line per variable, `NAME=value`. Docker Compose reads this file and treats `$` as the start of a variable, so write a `$` in a value as `$$`.
3. Run `make deploy` from your computer. The running app doesn't see new or changed variables until it is restarted.

The app moved off Vercel on 17 Oct 2026; `wholesale-scout.vercel.app` now only redirects here.

## Check it worked

The status dots in the top bar show **Supabase**, **SP-API**, **Gating** and **Keepa**. Hover a red one for the variable it wants, e.g. "Set SPAPI_SELLER_ID (your merchant token) for gating checks". The status check reports only whether each is set, never the values.

## Every variable the app reads

### Required

| Variable | What it's for |
|---|---|
| `SUPABASE_URL` | Your Supabase project's URL. Without it and the key, every page that loads data fails with "SUPABASE_URL and SUPABASE_SERVICE_KEY must be set". |
| `SUPABASE_SERVICE_KEY` | Supabase's service-role key, used by the server only. |
| `AUTH_ALLOWED_EMAILS` | Who can sign in (comma-separated; `akin@dgr8cali.co.uk`). There's no sign-up. Empty: nobody can, and the sign-in page says so; locally (not production) the app then runs open. See [Signing in](/help/pages/sign-in). |
| `APP_PASSWORD` | The emergency password. The sign-in page offers it only until your first passkey exists, or with `AUTH_PASSWORD_FALLBACK=1`. |
| `AUTH_PASSWORD_FALLBACK` | `1` turns the app password back on everywhere (the sign-in page, and `Authorization: Bearer`/Basic for scripts). Off by default; for when you're locked out. The browser checks (`npm run test:a11y`) start their local server with it on. |
| `AUTH_EMAIL_FROM` | Optional. The sender of sign-in links, e.g. `Wholesale Scout <login@dgr8cali.co.uk>` (a domain verified in Resend). Else `ALERT_EMAIL_FROM`, else Resend's test sender, which only delivers to your Resend account's own address. Sign-in links need `RESEND_API_KEY`. |

### Amazon SP-API

| Variable | What it's for |
|---|---|
| `SPAPI_CLIENT_ID` | Your SP-API app's LWA client ID. All three of these are needed for any Amazon data (catalogue match, dimensions, fees, offers). |
| `SPAPI_CLIENT_SECRET` | The LWA client secret. |
| `SPAPI_REFRESH_TOKEN` | The refresh token from authorising the app on your seller account. |
| `SPAPI_SELLER_ID` | Optional but needed for gating: your merchant token. Without it the [Gating and blocks](/help/gates/gating) gate is skipped ("Set SPAPI_SELLER_ID to check gating"). |
| `SPAPI_MARKETPLACE_ID` | Optional. Defaults to Amazon UK (`A1F83G8C2ARO7P`). |
| `SPAPI_ENDPOINT` | Optional. Defaults to the EU endpoint, `https://sellingpartnerapi-eu.amazon.com`. |

### Keepa

| Variable | What it's for |
|---|---|
| `KEEPA_API_KEY` | Your Keepa key (64 letters and digits). Without a real key the app uses a stub and the history gates are skipped. See [Keepa tokens](/help/concepts/keepa-tokens). |
| `KEEPA_MODE` | Optional. Set to `stub` to use the stub even when a key is set. |

### Qogita

| Variable | What it's for |
|---|---|
| `QOGITA_EMAIL` | Your Qogita login. With the password, it lets the app pull from Qogita on the [Qogita](/help/pages/qogita) page and in the nightly pull, and add to your Qogita cart. |
| `QOGITA_PASSWORD` | Your Qogita password. |

### Scheduled jobs

| Variable | What it's for |
|---|---|
| `CRON_SECRET` | Lets the server's crontab call `/api/cron/…` without signing in, and carries the app's calls to its own API (a run's next step); it never opens pages or sign-in (it reads the secret from `~/wholesale-scout/.cron.env`, single-quoted, with `$$` written as `$`). Needed for the nightly Qogita pull (03:00) and the weekly watchlist check (Sunday 06:00); without it those calls are refused. |
| `WATCHDOG_SECRET` | Optional. The bearer secret Supabase's watchdog job uses to call `/api/cron/watchdog`, which restarts runs that have stalled. The same value goes in Supabase Vault as `watchdog_secret`, with the app's watchdog address as `watchdog_url`. `CRON_SECRET` is accepted there too. |

### Email alerts

| Variable | What it's for |
|---|---|
| `SMTP_HOST` | Your mailbox's outgoing server, e.g. `mail.dgr8cali.co.uk`. With `SMTP_USER`, `SMTP_PASS` and `ALERT_EMAIL_TO`, [notifications](/help/howto/email-notifications) are emailed; without them, alerts stay in the app. |
| `SMTP_PORT` | Optional. `465` (TLS from the start, the default) or `587` (STARTTLS). On 465 the app falls back to 587 by itself if 465 can't be reached. The certificate is always checked. |
| `SMTP_USER` | The mailbox's login, usually the full address. |
| `SMTP_PASS` | The mailbox's password. Never shown in the app or in emails. |
| `RESEND_API_KEY` | Optional, instead of SMTP. Used only when the SMTP variables aren't all set. |
| `ALERT_EMAIL_TO` | Where notifications go. Several addresses can be separated by commas. |
| `ALERT_EMAIL_FROM` | Optional. The sender, e.g. `Wholesale Scout <alerts@dgr8cali.co.uk>`. Defaults to the SMTP user. |
| `APP_URL` | Optional. The app's address used in email links. Falls back to `https://ws.dgr8cali.co.uk`. |

### Database migrations

| Variable | What it's for |
|---|---|
| `DATABASE_URL` | The Postgres connection string `make migrate` uses: the server's database through its SSH tunnel (`127.0.0.1:5433`). Only the migration script uses it; set it in `.env.local`. |

### Set for you

`NODE_ENV` (set by Next.js) is read by the app, but you don't set it.

## Keep secrets secret

Never paste keys into help articles, issues, chat or commits. `.env.local` stays on your computer; the server's `.env` is readable only by its owner. If a key leaks, make a new one at the provider, update it in both places and redeploy.
