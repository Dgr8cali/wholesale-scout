import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { assetRef, assets, uploadAsset } from "@/lib/server/adsSbSdLaunch";

export const maxDuration = 300;

export const GET = handle(async () => Response.json({ assets: (await assets()).map((a) => ({ ...a, ref: a.amazon_asset_id ? assetRef(a) : null })) }));

/**
 * multipart: file, kind (logo | video), brandEntityId. Checked against Amazon's rules (type, size, dimensions,
 * length), then uploaded to the advertiser's asset library and registered for the brand.
 */
export const POST = handle(async (req: NextRequest) => {
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  const kind = form?.get("kind") === "video" ? "video" : "logo";
  if (!(file instanceof File)) return Response.json({ error: "Choose a file" }, { status: 400 });
  const res = await uploadAsset({ name: file.name, mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) }, kind, String(form?.get("brandEntityId") ?? ""));
  if (!res.asset) return Response.json({ error: res.problems.join(". "), problems: res.problems }, { status: 400 });
  return Response.json({ asset: { ...res.asset, ref: assetRef(res.asset) } });
});
