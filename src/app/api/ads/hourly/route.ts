import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { hourlyStatus, importHourlyCsv } from "@/lib/server/adsHourly";

export const maxDuration = 60;

/** Hourly data on hand for dayparting: coverage, gaps, latest imports, inbound email set up or not. */
export const GET = handle(async () => Response.json(await hourlyStatus()));

/** { name, text }: an hourly campaign report CSV uploaded by hand (a backfill, or when the email didn't come). */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { name?: unknown; text?: unknown };
  if (typeof b.text !== "string" || !b.text.trim()) return Response.json({ error: "No file" }, { status: 400 });
  if (b.text.length > 10_000_000) return Response.json({ error: "The file is over 10 MB: export a shorter date range" }, { status: 400 });
  try {
    return Response.json(await importHourlyCsv(b.text, typeof b.name === "string" ? b.name.slice(0, 200) : "hourly.csv"));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
