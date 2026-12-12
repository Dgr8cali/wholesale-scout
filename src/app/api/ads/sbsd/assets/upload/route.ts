import type { NextRequest } from "next/server";
import { SESSION_COOKIE, sessionFor } from "@/lib/server/auth";
import { assetRef, uploadAssetStream } from "@/lib/server/adsSbSdLaunch";

export const maxDuration = 300;

/**
 * The file itself as the body (Content-Type its type), ?kind=logo|video&brandEntityId=…&name=…. Streamed to a temp
 * file and on to Amazon's asset library, never held in memory. The proxy doesn't run on this path (it would buffer the
 * body), so the session is checked here: a signed-in session only.
 */
export async function POST(req: NextRequest) {
  let live;
  try { live = await sessionFor(req.cookies.get(SESSION_COOKIE)?.value); } catch { return Response.json({ error: "Couldn't check the sign-in" }, { status: 503 }); }
  if (!live) return Response.json({ error: "Sign in to Wholesale Scout first." }, { status: 401 });
  const q = req.nextUrl.searchParams;
  const kind = q.get("kind") === "video" ? "video" : "logo";
  const res = await uploadAssetStream(req.body, { kind, name: (q.get("name") ?? `${kind}`).slice(0, 200), mime: (req.headers.get("content-type") ?? "").split(";")[0].trim(), brandEntityId: q.get("brandEntityId") ?? "" });
  if (!res.asset) return Response.json({ error: res.problems.join(". "), problems: res.problems }, { status: res.busy ? 429 : 400 });
  return Response.json({ asset: { ...res.asset, ref: assetRef(res.asset) } });
}
