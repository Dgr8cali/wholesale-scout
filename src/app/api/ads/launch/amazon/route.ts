import type { NextRequest } from "next/server";
import type { LaunchInput } from "@/lib/ads/launch";
import { handle } from "@/lib/server/http";
import { launches, launchInAmazon, previewApiLaunch } from "@/lib/server/adsLaunch";

export const maxDuration = 300;
const ASIN = /^[A-Z0-9]{10}$/;

/** ?asin= (optional): the Launches list, newest first, each with its items. */
export const GET = handle(async (req: NextRequest) => {
  const asin = req.nextUrl.searchParams.get("asin");
  if (asin && !ASIN.test(asin)) return Response.json({ error: "Not an ASIN" }, { status: 400 });
  return Response.json({ launches: await launches(asin) });
});

/**
 * { action: "preview" | "launch", input: LaunchInput, paused?: boolean (default true), noCap?: boolean }
 * preview: the tree, counts, budget and every bid checked, nothing sent. launch: checked again, then created at Amazon.
 */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; input?: LaunchInput; paused?: boolean; noCap?: boolean };
  if (b.action !== "preview" && b.action !== "launch") return Response.json({ error: "Unknown action" }, { status: 400 });
  if (!b.input) return Response.json({ error: "input" }, { status: 400 });
  const i: LaunchInput = { ...b.input, asin: String(b.input.asin ?? "").toUpperCase(), sku: String(b.input.sku ?? ""), price: Number(b.input.price), dailyBudget: Number(b.input.dailyBudget), targetAcos: Number(b.input.targetAcos), startingBid: Number(b.input.startingBid) };
  if (!(i.dailyBudget > 0) || !(i.startingBid > 0) || !(i.targetAcos > 0 && i.targetAcos < 1) || !(i.price > 0)) return Response.json({ error: "Price, daily budget, target ACoS and starting bid must be set" }, { status: 400 });
  const choice = { paused: b.paused !== false, noCap: b.noCap === true };
  try {
    return Response.json(b.action === "preview" ? await previewApiLaunch(i, choice) : await launchInAmazon(i, choice));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
