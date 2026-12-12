import { handle } from "@/lib/server/http";
import { assetRef, assets } from "@/lib/server/adsSbSdLaunch";

export const GET = handle(async () => Response.json({ assets: (await assets()).map((a) => ({ ...a, ref: a.amazon_asset_id ? assetRef(a) : null })) }));

/* Uploads: POST /api/ads/sbsd/assets/upload (streamed, outside the proxy). */
