import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { bearerIs } from "@/lib/server/secrets";
import { scheduleCall, scheduleNext } from "@/lib/server/kick";
import { stalledHunts } from "@/lib/server/plHunt";
import { stalledRuns } from "@/lib/server/watchdog";
import { advanceSync } from "@/lib/server/amazonSync";
import { advanceAdsPulls } from "@/lib/server/adsApiPulls";
import { advanceReviewRequests } from "@/lib/server/reviewRequests";
import { advanceAutoApply } from "@/lib/server/adsAuto";
import { advanceProfit } from "@/lib/server/profit";
import { advanceReimbursements } from "@/lib/server/reimb";
import { advanceReviewTracker } from "@/lib/server/reviewTracker";
import { advanceKeywordFinder } from "@/lib/server/keywordFinder";
import { advanceNotify } from "@/lib/server/notify";
import { advanceListingWatch } from "@/lib/server/listingWatch";
import { advanceListingGuard } from "@/lib/server/listingGuard";
import { advanceListingOptimiser } from "@/lib/server/listingOptimiser";
import { advanceDayparting } from "@/lib/server/daypart";
import { advanceGoalPhases } from "@/lib/server/adsGoals";
import { advanceRestock } from "@/lib/server/restock";
import { advanceAmazonWatch } from "@/lib/server/amazonWatch";
import { advanceCompetitors } from "@/lib/server/competitors";
import { advanceBackups } from "@/lib/server/backups";

/**
 * Restart processing chains that have died (Supabase pg_cron calls this every minute; see
 * migration 20260927000100_watchdog.sql). Harmless when nothing's stalled.
 */
export const GET = handle(async (req: NextRequest) => {
  if (!bearerIs(req.headers.get("authorization"), process.env.CRON_SECRET, process.env.WATCHDOG_SECRET)) return Response.json({ error: "Unauthorised" }, { status: 401 });
  const stalled = await stalledRuns();
  for (const s of stalled) scheduleNext(req.nextUrl.origin, s.runId, s.path);
  // Niche Hunt jobs run the same way: a dead chain (or one waiting for Keepa tokens) carries on.
  const hunts = await stalledHunts().catch(() => []);
  for (const id of hunts) scheduleCall(req.nextUrl.origin, `/api/pl/hunt/${id}/process`);
  // Dayparting first (a moved bid must go back on time): restores due, the daily schedule refresh and bid watch,
  // the hourly windows (only in Apply mode, kill switch on, product switched on), the 17:50 summary.
  const dayparting = await advanceDayparting().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // The nightly Amazon sync for the tracker moves one step a minute (it does nothing until due).
  const sync = await advanceSync().catch((e: Error) => ({ error: e.message }));
  // Amazon Ads: the daily pull (from 06:30 UK) and the pending reports, one tick a minute (nothing when not connected).
  const ads = await advanceAdsPulls().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Request a Review: the daily run from 10:00 UK, a batch of orders a tick (nothing while switched off).
  const reviews = await advanceReviewRequests().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Ads auto-apply: the rules again after the daily pull (06:45), the run at 07:00 UK on each product's days (nothing while switched off).
  const autoApply = await advanceAutoApply().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Profit: SP-API Finances, read-only: the 180-day backfill a window a tick, then the last 14 days again from 06:50 UK.
  const profit = await advanceProfit().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // FBA reimbursement finder, read-only: the 18-month backfill, then the daily re-read from 05:45 UK (three report requests a tick at most), then the checks.
  const reimbursements = await advanceReimbursements().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Review tracker: once a day after the review-request run (from 10:30 UK), one batched Keepa call for ratings.
  const reviewTracker = await advanceReviewTracker().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Keyword finder: Brand Analytics reports (one request a tick, open ones checked) and weekly Ads keyword recommendations, read-only.
  const keywordFinder = await advanceKeywordFinder().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Listing watch: every hour, each active ASIN's offers (getItemOffersBatch, read-only), 20 a minute; hijacker and Buy Box alerts.
  const listingWatch = await advanceListingWatch().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Listing guard: once a day from 07:30 UK, each ASIN's listing and catalog entry (read-only); content, status and issue alerts.
  const listingGuard = await advanceListingGuard().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  const listingOptimiser = await advanceListingOptimiser().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Ads goals: a launch plan reaching a new phase proposes its goal (Launch, then Grow) once, in-app and by email; nothing is switched.
  const goals = await advanceGoalPhases().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Restock plan: once a day from 08:00 UK, the statuses saved and an email for the SKUs that turned "now" (WS's own data; nothing sent to Amazon).
  const restock = await advanceRestock().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Amazon changes: once a day from 06:00 UK, Amazon's deprecation schedule, release notes and your product types' definitions compared with yesterday's (read-only).
  const amazonWatch = await advanceAmazonWatch().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Competitors: once a day from 07:00 UK, one getCompetitiveSummary batch of up to 20 ASINs a minute, catalog and Keepa (read-only).
  const competitors = await advanceCompetitors().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Backups (Step 8.0): a failed or stale nightly backup, or a failed or overdue restore test, is emailed (once a day each).
  const backups = await advanceBackups().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  // Email notifications: failed sends retried (at most 3 times), and the daily digest at 18:00 UK when it's switched on.
  const notify = await advanceNotify().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
  return Response.json({ restarted: stalled, hunts, sync, ads, reviews, autoApply, profit, reimbursements, reviewTracker, keywordFinder, listingWatch, listingGuard, listingOptimiser, dayparting, goals, restock, amazonWatch, competitors, backups, notify });
});
