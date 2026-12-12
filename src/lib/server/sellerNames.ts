import "server-only";
import { getKeepa, type KeepaClient } from "../keepa/client";
import { chunks, db } from "./db";

/** A name is reused for 30 days; a seller goes to Keepa at most once a day, named or not. */
export const NAME_TTL_DAYS = 30;
export const RETRY_HOURS = 24;
const DAY = 86_400_000;

type Row = { seller_id: string; name: string | null; checked_at: string; named_at: string | null };

async function rows(ids: string[]): Promise<{ names: Row[]; keepa: { seller_id: string; name: string | null; fetched_at: string }[] }> {
  const d = db();
  const names: Row[] = [], keepa: { seller_id: string; name: string | null; fetched_at: string }[] = [];
  for (const c of chunks(ids)) {
    const [a, b] = await Promise.all([
      d.from("seller_names").select("seller_id, name, checked_at, named_at").in("seller_id", c),
      // Profiles the sourcing screen already fetched: their names cost nothing.
      d.from("keepa_sellers").select("seller_id, name, fetched_at").in("seller_id", c),
    ]);
    if (!a.error) names.push(...((a.data ?? []) as Row[]));
    if (!b.error) keepa.push(...((b.data ?? []) as typeof keepa));
  }
  return { names, keepa };
}

/** Names already known (no Keepa call): for pages. Null for a seller without one. */
export async function cachedSellerNames(ids: (string | null | undefined)[]): Promise<Map<string, string | null>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const out = new Map<string, string | null>();
  if (!want.length) return out;
  const { names, keepa } = await rows(want);
  for (const k of keepa) if (k.name) out.set(k.seller_id, k.name);
  for (const r of names) if (r.name) out.set(r.seller_id, r.name);
  for (const id of want) if (!out.has(id)) out.set(id, null);
  return out;
}

/**
 * Seller names for alerts: from the cache when named in the last 30 days, otherwise one Keepa seller request
 * for all the rest (1 token each, 100 a request), skipping any seller already tried in the last 24 hours.
 * A seller Keepa has no name for keeps null ("Seller name unknown"). Never throws: a failed lookup leaves ids.
 */
export async function sellerNames(ids: (string | null | undefined)[], opts: { now?: Date; keepa?: KeepaClient } = {}): Promise<Map<string, string | null>> {
  const now = opts.now ?? new Date();
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const out = new Map<string, string | null>();
  if (!want.length) return out;
  const { names, keepa: profiles } = await rows(want);
  const fresh = (at: string | null | undefined) => !!at && now.getTime() - Date.parse(at) < NAME_TTL_DAYS * DAY;
  const byId = new Map(names.map((r) => [r.seller_id, r]));
  const need: string[] = [];
  for (const id of want) {
    const r = byId.get(id);
    const p = profiles.find((x) => x.seller_id === id);
    if (r?.name && fresh(r.named_at)) out.set(id, r.name);
    else if (p?.name && fresh(p.fetched_at)) out.set(id, p.name);
    else {
      out.set(id, r?.name ?? p?.name ?? null);
      if (!r || now.getTime() - Date.parse(r.checked_at) >= RETRY_HOURS * 3_600_000) need.push(id);
    }
  }
  const keepa = opts.keepa ?? getKeepa();
  if (!need.length || !keepa.available) return out;
  try {
    const res = await keepa.lookupSellers(need);
    const asked = need.slice(0, need.length - (res.exhausted?.skipped ?? 0));
    const at = now.toISOString();
    const upserts = asked.map((id) => {
      const name = res.profiles.get(id)?.name?.trim() || null;
      if (name) out.set(id, name);
      // No name from Keepa: keep an older one, and don't ask again for a day.
      return name ? { seller_id: id, name, checked_at: at, named_at: at } : { seller_id: id, name: byId.get(id)?.name ?? null, checked_at: at, named_at: byId.get(id)?.named_at ?? null };
    });
    if (upserts.length) {
      const saved = await db().from("seller_names").upsert(upserts, { onConflict: "seller_id" });
      if (saved.error) console.error(`[sellers] storing names failed: ${saved.error.message}`);
    }
    console.log(`[sellers] Keepa seller names: asked ${asked.length}, named ${upserts.filter((u) => u.name && u.named_at === at).length}, tokens ${res.tokensUsed}`);
  } catch (e) {
    console.error(`[sellers] Keepa seller lookup failed: ${(e as Error).message.slice(0, 200)}`);
  }
  return out;
}
