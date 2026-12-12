import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { changeLog } from "@/lib/server/adsApply";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ?run=<uuid>: only that run's rows (an auto run's link); ?asin=: only that product's (its History tab). */
export const GET = handle(async (req: NextRequest) => {
  const run = req.nextUrl.searchParams.get("run");
  const asin = (req.nextUrl.searchParams.get("asin") ?? "").toUpperCase();
  return Response.json({ rows: await changeLog(300, run && UUID.test(run) ? run : undefined, /^[A-Z0-9]{10}$/.test(asin) ? asin : undefined) });
});
