import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { profitSettings, saveProfitSettings } from "@/lib/server/profit";

export const GET = handle(async () => Response.json(await profitSettings()));

/** Any of: vatRegistered, vatFrom (YYYY-MM-DD), feesIncludeVat. */
export const PUT = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    return Response.json(await saveProfitSettings({
      ...(b.vatRegistered !== undefined ? { vatRegistered: b.vatRegistered === true } : {}),
      ...(b.vatFrom !== undefined ? { vatFrom: String(b.vatFrom) } : {}),
      ...(b.feesIncludeVat !== undefined ? { feesIncludeVat: b.feesIncludeVat === true } : {}),
    }));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
