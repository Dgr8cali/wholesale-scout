"use client";

/**
 * Ads → Launch → Sponsored Brands and Sponsored Display: the forms, a preview (the tree, Amazon's creative
 * rules, bids against the floor and ceiling, the budget against the cap), creation paused by default, and the
 * launches with Enable, Retry, Archive and (SB) Check moderation.
 */
import { ArchiveIcon, PlayIcon, RefreshCwIcon, SearchCheckIcon, SendIcon, UploadIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ChipToggle } from "@/components/ui/chip-toggle";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  BRAND_NAME_MAX, HEADLINE_MAX, headlineProblems, MODERATION_NOTE, SBSD_KIND,
  type Moderation, type SbFormat, type SbMatch, type SbSdCheck, type SbSdItem, type SbSdItemKind, type SbSdLaunchInput, type SdLookback,
} from "@/lib/ads/sbsdLaunch";
import type { LaunchLimits } from "@/lib/ads/launchApi";
import { api, when } from "@/lib/ui/client";

interface Brand { brandId: string; brandEntityId: string; name: string }
interface Asset { id: string; kind: "logo" | "video" | "image"; name: string; width: number | null; height: number | null; status: string; error: string | null; ref: string | null; amazon_asset_id: string | null; amazon_version: string | null }
interface Preview { enabled: boolean; connected: boolean; paused: boolean; adType: "SB" | "SD"; items: SbSdItem[]; check: SbSdCheck; limits: LaunchLimits; notes: string[] }
interface ItemRow { key: string; kind: SbSdItemKind; parent: string | null; seq: number; label: string; body: Record<string, unknown>; amazon_id: string | null; status: string; error: string | null }
interface View {
  id: string; asin: string; ad_type: "SB" | "SD"; paused: boolean; status: "creating" | "failed" | "paused" | "enabled" | "archived"; error: string | null;
  created_at: string; enabled_at: string | null; archived_at: string | null; items: ItemRow[]; created: number; total: number; dailyBudget: number;
  moderation: Moderation | null; moderation_checked_at: string | null;
}
interface Result { status: string; message: string | null; launch: View | null }
interface FinderRow { keyword: string; mark: string; rec: { bid: number | null } | null; ads: Record<string, { orders: number; clicks: number }> | null; top: { asin: string; title: string | null; clickShare: number | null; own: boolean }[] }

const gbp = (v: number) => `£${v.toFixed(2)}`;
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const NO_CAP = "I understand there's no cap on this product's daily budget";
const LAUNCH_TONE: Record<View["status"], Tone> = { creating: "info", failed: "bad", paused: "warn", enabled: "good", archived: "neutral" };
const ITEM_TONE: Record<string, Tone> = { created: "good", error: "bad", unknown: "warn", sending: "info", pending: "neutral", archived: "neutral" };
const MOD_TONE: Record<Moderation["state"], Tone> = { pending: "info", approved: "good", live: "good", rejected: "bad", unknown: "neutral" };
const MOD_TEXT: Record<Moderation["state"], string> = { pending: "In moderation", approved: "Approved", live: "Approved, serving", rejected: "Rejected", unknown: "Moderation status unknown" };
const splitAsins = (s: string) => [...new Set(s.toUpperCase().split(/[\s,;]+/).filter(Boolean))];

/** Keywords worth an SB campaign (harvested winners, then ones that sold, then Amazon's picks) and competitor ASINs (Top Search Terms). */
function suggestions(rows: FinderRow[]) {
  const orders = (r: FinderRow) => r.ads?.["30"]?.orders ?? r.ads?.["60"]?.orders ?? 0;
  const keywords = rows.filter((r) => r.mark !== "negative" && !/^b0[a-z0-9]{8}$/i.test(r.keyword))
    .map((r) => ({ text: r.keyword, orders: orders(r), harvested: r.mark === "harvested", bid: r.rec?.bid ?? null }))
    .filter((k) => k.orders > 0 || k.harvested || k.bid != null)
    .sort((a, b) => Number(b.harvested) - Number(a.harvested) || b.orders - a.orders)
    .slice(0, 30);
  const comp = new Map<string, { asin: string; title: string | null; share: number }>();
  for (const r of rows) for (const t of r.top) if (!t.own) comp.set(t.asin, { asin: t.asin, title: t.title, share: Math.max(comp.get(t.asin)?.share ?? 0, t.clickShare ?? 0) });
  for (const r of rows) if (/^b0[a-z0-9]{8}$/i.test(r.keyword) && orders(r) > 0 && !comp.has(r.keyword.toUpperCase())) comp.set(r.keyword.toUpperCase(), { asin: r.keyword.toUpperCase(), title: null, share: 0 });
  return { keywords, competitors: [...comp.values()].sort((a, b) => b.share - a.share).slice(0, 20) };
}

/** The tree: each campaign with its ad group and what's under it. */
function Tree({ items, bad, status }: { items: { key: string; kind: SbSdItemKind; parent: string | null; label: string; body: Record<string, unknown> }[]; bad?: Set<string>; status?: Map<string, ItemRow> }) {
  const kids = (key: string) => items.filter((i) => i.parent === key);
  const detail = (b: Record<string, unknown>) => [
    typeof b.bid === "number" ? `bid ${gbp(b.bid)}` : typeof b.defaultBid === "number" ? `default bid ${gbp(b.defaultBid)}` : null,
    typeof b.budget === "number" ? `${gbp(b.budget)}/day` : null, b.tactic === "T00030" ? "audiences" : b.tactic === "T00020" ? "product targeting" : null,
    b.state ? String(b.state).toLowerCase() : null,
  ].filter(Boolean).join(" · ");
  const row = (it: (typeof items)[number]) => {
    const s = status?.get(it.key);
    return (
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 break-words"><span className="text-muted-foreground">{SBSD_KIND[it.kind].noun}:</span> <span className={SBSD_KIND[it.kind].step === 0 ? "font-medium" : undefined}>{it.label}</span></span>
        <span className="flex items-center gap-2 text-meta text-muted-foreground">
          {detail(it.body)}
          {bad?.has(it.key) && <StatusChip tone="bad">Outside floor/ceiling</StatusChip>}
          {s && <StatusChip tone={ITEM_TONE[s.status] ?? "neutral"} title={s.error ?? s.amazon_id ?? undefined}>{s.status === "pending" ? "Not sent" : s.status[0].toUpperCase() + s.status.slice(1)}</StatusChip>}
        </span>
        {s?.error && <p className="basis-full text-meta text-danger">{s.error}</p>}
      </div>
    );
  };
  return (
    <ul className="space-y-2 text-sm" aria-label="What the launch creates">
      {items.filter((i) => SBSD_KIND[i.kind].step === 0).map((c) => (
        <li key={c.key} className="rounded-lg border border-divider px-3 py-2">
          {row(c)}
          <ul className="mt-1 space-y-1 border-l border-divider pl-3">
            {kids(c.key).map((ag) => (
              <li key={ag.key}>{row(ag)}<ul className="mt-1 space-y-0.5 border-l border-divider pl-3">{kids(ag.key).map((x) => <li key={x.key}>{row(x)}</li>)}</ul></li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/** The SB and SD creator: pick the type, fill the form, preview, create paused. */
export function SbSdCreator({ asin, sku, onLaunched }: { asin: string | null; sku?: string | null; onLaunched?: () => void }) {
  const [type, setType] = useState<"SB" | "SD">("SB");
  const [meta, setMeta] = useState<{ brands: Brand[]; brandsError: string | null; assets: Asset[] } | null>(null);
  const [finder, setFinder] = useState<FinderRow[]>([]);
  const [input, setInput] = useState<SbSdLaunchInput | null>(null);

  const loadMeta = useCallback(() => api<{ brands: Brand[]; brandsError: string | null; assets: Asset[] }>("/api/ads/sbsd/launch?brands=1").then(setMeta).catch((e: Error) => setMeta({ brands: [], brandsError: e.message, assets: [] })), []);
  useEffect(() => { void loadMeta(); }, [loadMeta]);
  useEffect(() => {
    if (!asin) return;
    api<{ rows: FinderRow[] }>(`/api/ads/keyword-finder?asin=${asin}`).then((r) => setFinder(r.rows)).catch(() => setFinder([]));
  }, [asin]);
  const sug = useMemo(() => suggestions(finder), [finder]);

  if (!asin) return <p className="text-sm text-muted-foreground">Pick a product above to create Sponsored Brands or Sponsored Display campaigns for it.</p>;
  return (
    <div className="space-y-3">
      <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={type} onValueChange={(v) => v && setType(v as "SB" | "SD")} aria-label="Ad type">
        <ToggleGroupItem value="SB" className="px-3 text-xs">Sponsored Brands</ToggleGroupItem>
        <ToggleGroupItem value="SD" className="px-3 text-xs">Sponsored Display</ToggleGroupItem>
      </ToggleGroup>
      {type === "SB"
        ? <SbForm asin={asin} meta={meta} reloadMeta={loadMeta} keywords={sug.keywords} onPreview={setInput} />
        : <SdForm key={`${asin}-${sku ?? ""}`} asin={asin} sku={sku ?? ""} competitors={sug.competitors} onPreview={setInput} />}
      {input && <PreviewDialog input={input} onClose={() => setInput(null)} onLaunched={onLaunched} />}
    </div>
  );
}

interface KwDraft { text: string; matchType: SbMatch; bid: string }

function SbForm({ asin, meta, reloadMeta, keywords, onPreview }: {
  asin: string; meta: { brands: Brand[]; brandsError: string | null; assets: Asset[] } | null; reloadMeta: () => void;
  keywords: { text: string; orders: number; harvested: boolean; bid: number | null }[]; onPreview: (i: SbSdLaunchInput) => void;
}) {
  const [format, setFormat] = useState<SbFormat>("productCollection");
  const [brandPick, setBrand] = useState("");
  const [brandNamePick, setBrandName] = useState<string | null>(null);
  const [name, setName] = useState(`SB - ${asin}`);
  const [asins, setAsins] = useState(asin);
  const [headline, setHeadline] = useState("");
  const [logo, setLogo] = useState("");
  const [video, setVideo] = useState("");
  const [lpType, setLpType] = useState<"PRODUCT_LIST" | "STORE">("PRODUCT_LIST");
  const [lpAsins, setLpAsins] = useState("");
  const [storeUrl, setStoreUrl] = useState("");
  const [kws, setKws] = useState<KwDraft[]>([]);
  const [budget, setBudget] = useState("10");
  const [start, setStart] = useState(today());
  const [uploading, setUploading] = useState(false);
  const brands = meta?.brands ?? [];
  // The first brand until one is chosen; its registered name until the ad's is written.
  const brand = brandPick || brands[0]?.brandEntityId || "";
  const brandName = brandNamePick ?? (brands.find((b) => b.brandEntityId === brand)?.name ?? "").slice(0, BRAND_NAME_MAX);
  const head = headlineProblems(headline);
  const regd = (k: "logo" | "video") => (meta?.assets ?? []).filter((a) => a.kind === k && a.status === "registered" && a.ref);

  const upload = async (file: File, kind: "logo" | "video") => {
    if (!brand) { toast.error("Choose your brand first"); return; }
    setUploading(true);
    try {
      const q = new URLSearchParams({ kind, brandEntityId: brand, name: file.name });
      const res = await fetch(`/api/ads/sbsd/assets/upload?${q}`, { method: "POST", body: file, headers: { "Content-Type": file.type || "application/octet-stream" } });
      const j = await res.json() as { asset?: Asset; error?: string };
      if (!res.ok || !j.asset) throw new Error(j.error ?? "Not uploaded");
      toast.success(`${kind === "logo" ? "Logo" : "Video"} uploaded to your Amazon asset library`);
      if (kind === "logo") setLogo(j.asset.ref!); else setVideo(j.asset.ref!);
      reloadMeta();
    } catch (e) { toast.error((e as Error).message); } finally { setUploading(false); }
  };
  const addKw = (text: string, bid: number | null) => setKws((xs) => (xs.some((x) => x.text === text && x.matchType === "exact") ? xs : [...xs, { text, matchType: "exact", bid: String(bid ?? 0.5) }]));
  const preview = () => {
    const list = splitAsins(asins);
    onPreview({
      adType: "SB", format, asin: list[0] ?? asin, name, brandEntityId: brand, brandName, asins: list, headline, logoAssetId: logo || undefined, videoAssetId: video || undefined,
      landingPage: lpType === "STORE" ? { type: "STORE", url: storeUrl } : { type: "PRODUCT_LIST", asins: splitAsins(lpAsins || asins) },
      keywords: kws.map((k) => ({ text: k.text, matchType: k.matchType, bid: Number(k.bid) })), budget: Number(budget), startDate: start,
    });
  };

  return (
    <div className="space-y-3 rounded-lg border border-divider p-3">
      <p className="text-sm text-muted-foreground">{MODERATION_NOTE}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1"><span className="field-label">Format</span>
          <NativeSelect value={format} onChange={(e) => setFormat(e.target.value as SbFormat)} aria-label="Format">
            <NativeSelectOption value="productCollection">Product collection (logo, headline, 3 products)</NativeSelectOption>
            <NativeSelectOption value="video">Video (1 product)</NativeSelectOption>
          </NativeSelect></label>
        <label className="space-y-1"><span className="field-label">Brand (Brand Registry)</span>
          <NativeSelect value={brand} onChange={(e) => { setBrand(e.target.value); setBrandName(null); }} aria-label="Brand">
            <NativeSelectOption value="">{meta ? (brands.length ? "— choose —" : "No brand found") : "Reading your brands…"}</NativeSelectOption>
            {brands.map((b) => <NativeSelectOption key={b.brandEntityId} value={b.brandEntityId}>{b.name}</NativeSelectOption>)}
          </NativeSelect>
          {meta?.brandsError && <span className="text-meta text-danger">{meta.brandsError}</span>}</label>
        <label className="space-y-1"><span className="field-label">Campaign name</span><Input value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="space-y-1"><span className="field-label">{format === "video" ? "ASIN advertised" : "ASINs in the ad (3)"}</span><Input value={asins} onChange={(e) => setAsins(e.target.value)} placeholder="B0…, B0…, B0…" /></label>
        {format === "productCollection" && <>
          <label className="space-y-1"><span className="field-label">Brand name in the ad ({brandName.length}/{BRAND_NAME_MAX})</span><Input value={brandName} maxLength={BRAND_NAME_MAX} onChange={(e) => setBrandName(e.target.value)} /></label>
          <label className="space-y-1"><span className="field-label">Headline ({headline.trim().length}/{HEADLINE_MAX})</span><Input value={headline} onChange={(e) => setHeadline(e.target.value)} aria-invalid={!!headline && head.problems.length > 0} />
            {headline && [...head.problems, ...head.warnings].map((p) => <span key={p} className={`block text-meta ${head.problems.includes(p) ? "text-danger" : "text-warn-ink"}`}>{p}</span>)}</label>
        </>}
        <label className="space-y-1"><span className="field-label">{format === "video" ? "Video" : "Logo"} (asset library)</span>
          <NativeSelect value={format === "video" ? video : logo} onChange={(e) => (format === "video" ? setVideo : setLogo)(e.target.value)} aria-label={format === "video" ? "Video" : "Logo"}>
            <NativeSelectOption value="">— upload or choose —</NativeSelectOption>
            {regd(format === "video" ? "video" : "logo").map((a) => <NativeSelectOption key={a.id} value={a.ref!}>{a.name}{a.width ? ` · ${a.width}×${a.height}` : ""}</NativeSelectOption>)}
          </NativeSelect>
          <span className="flex items-center gap-2 text-meta text-muted-foreground">
            <label className="inline-flex cursor-pointer items-center gap-1 text-primary"><UploadIcon className="size-3.5" /> Upload {format === "video" ? "a video" : "a logo"}
              <input type="file" className="sr-only" accept={format === "video" ? "video/mp4,video/quicktime" : "image/png,image/jpeg"} disabled={uploading} onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f, format === "video" ? "video" : "logo"); e.target.value = ""; }} /></label>
            {uploading ? "Uploading…" : format === "video" ? "MP4/MOV, 16:9 (1920×1080), 6–45 s, ≤500 MB" : "PNG/JPG, ≥400×400 px, ≤1 MB"}
          </span></label>
        {format === "productCollection" && (
          <label className="space-y-1"><span className="field-label">Landing page</span>
            <NativeSelect value={lpType} onChange={(e) => setLpType(e.target.value as "PRODUCT_LIST" | "STORE")} aria-label="Landing page">
              <NativeSelectOption value="PRODUCT_LIST">Product list (3+ ASINs)</NativeSelectOption>
              <NativeSelectOption value="STORE">My Amazon Store page</NativeSelectOption>
            </NativeSelect>
            {lpType === "STORE" ? <Input value={storeUrl} onChange={(e) => setStoreUrl(e.target.value)} placeholder="https://www.amazon.co.uk/stores/…" aria-label="Store page address" />
              : <Input value={lpAsins} onChange={(e) => setLpAsins(e.target.value)} placeholder="Same as the ad's ASINs, or more" aria-label="Landing page ASINs" />}</label>
        )}
        <label className="space-y-1"><span className="field-label">Daily budget (£)</span><Input type="number" min={1} step="0.5" value={budget} onChange={(e) => setBudget(e.target.value)} /></label>
        <label className="space-y-1"><span className="field-label">Start date</span><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
      </div>
      <div className="space-y-2">
        <p className="field-label">Keywords</p>
        {keywords.length > 0 && (
          <div className="flex flex-wrap gap-1.5" aria-label="Suggested keywords">
            {keywords.map((k) => (
              <ChipToggle key={k.text} pressed={kws.some((x) => x.text === k.text)} onPressedChange={(on) => (on ? addKw(k.text, k.bid) : setKws((xs) => xs.filter((x) => x.text !== k.text)))} title={k.harvested ? "Harvested winner" : k.orders ? `${k.orders} orders (30 days)` : "Amazon recommends"}>
                {k.text}{k.harvested ? " ★" : k.orders ? ` · ${k.orders}` : ""}
              </ChipToggle>
            ))}
          </div>
        )}
        {kws.map((k, n) => (
          <div key={`${k.text}-${n}`} className="flex flex-wrap items-center gap-2">
            <Input className="w-56" value={k.text} onChange={(e) => setKws((xs) => xs.map((x, i) => (i === n ? { ...x, text: e.target.value } : x)))} aria-label="Keyword" />
            <NativeSelect value={k.matchType} onChange={(e) => setKws((xs) => xs.map((x, i) => (i === n ? { ...x, matchType: e.target.value as SbMatch } : x)))} aria-label="Match type">
              <NativeSelectOption value="exact">Exact</NativeSelectOption><NativeSelectOption value="phrase">Phrase</NativeSelectOption><NativeSelectOption value="broad">Broad</NativeSelectOption>
            </NativeSelect>
            <Input className="w-24" type="number" step="0.05" min={0} value={k.bid} onChange={(e) => setKws((xs) => xs.map((x, i) => (i === n ? { ...x, bid: e.target.value } : x)))} aria-label="Bid" />
            <Button size="sm" variant="ghost" onClick={() => setKws((xs) => xs.filter((_, i) => i !== n))}>Remove</Button>
          </div>
        ))}
        <Button size="sm" variant="ghost" onClick={() => setKws((xs) => [...xs, { text: "", matchType: "exact", bid: "0.5" }])}>Add a keyword</Button>
      </div>
      <Button onClick={preview}><SearchCheckIcon /> Preview</Button>
    </div>
  );
}

interface TargetDraft { type: "asin" | "category"; value: string; bid: string }

function SdForm({ asin, sku: startSku, competitors, onPreview }: { asin: string; sku: string; competitors: { asin: string; title: string | null; share: number }[]; onPreview: (i: SbSdLaunchInput) => void }) {
  const [name, setName] = useState(`SD - ${asin}`);
  const [sku, setSku] = useState(startSku);
  const [budget, setBudget] = useState("5");
  const [defaultBid, setDefaultBid] = useState("0.5");
  const [start, setStart] = useState(today());
  const [targets, setTargets] = useState<TargetDraft[]>([]);
  const [views, setViews] = useState<{ on: boolean; product: "exactProduct" | "similarProduct"; lookback: SdLookback; bid: string }>({ on: false, product: "exactProduct", lookback: 30, bid: "0.5" });
  const addAsin = (a: string) => setTargets((xs) => (xs.some((x) => x.value === a) ? xs : [...xs, { type: "asin", value: a, bid: defaultBid }]));
  const preview = () => onPreview({
    adType: "SD", asin, sku, name, budget: Number(budget), defaultBid: Number(defaultBid), startDate: start,
    targets: targets.map((t) => (t.type === "asin" ? { type: "asin" as const, asin: t.value.trim().toUpperCase(), bid: Number(t.bid) } : { type: "category" as const, categoryId: t.value.trim(), bid: Number(t.bid) })),
    audiences: views.on ? [{ type: "views", product: views.product, lookback: views.lookback, bid: Number(views.bid) }] : [],
  });
  return (
    <div className="space-y-3 rounded-lg border border-divider p-3">
      <p className="text-sm text-muted-foreground">Cost per click only. Product targeting (competitor ASINs, categories) and views remarketing each get their own campaign, sharing the daily budget figure below each.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1"><span className="field-label">Campaign name</span><Input value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="space-y-1"><span className="field-label">SKU (for the product ad)</span><Input value={sku} onChange={(e) => setSku(e.target.value)} /></label>
        <label className="space-y-1"><span className="field-label">Daily budget per campaign (£)</span><Input type="number" min={1} step="0.5" value={budget} onChange={(e) => setBudget(e.target.value)} /></label>
        <label className="space-y-1"><span className="field-label">Default bid (£)</span><Input type="number" min={0} step="0.05" value={defaultBid} onChange={(e) => setDefaultBid(e.target.value)} /></label>
        <label className="space-y-1"><span className="field-label">Start date</span><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
      </div>
      <div className="space-y-2">
        <p className="field-label">Product targeting</p>
        {competitors.length > 0 && (
          <div className="flex flex-wrap gap-1.5" aria-label="Competitor ASINs from Top Search Terms">
            {competitors.map((c) => <ChipToggle key={c.asin} pressed={targets.some((t) => t.value === c.asin)} onPressedChange={(on) => (on ? addAsin(c.asin) : setTargets((xs) => xs.filter((t) => t.value !== c.asin)))} title={c.title ?? undefined}>{c.asin}{c.share ? ` · ${Math.round(c.share * (c.share <= 1 ? 100 : 1))}% clicks` : ""}</ChipToggle>)}
          </div>
        )}
        {targets.map((t, n) => (
          <div key={n} className="flex flex-wrap items-center gap-2">
            <NativeSelect value={t.type} onChange={(e) => setTargets((xs) => xs.map((x, i) => (i === n ? { ...x, type: e.target.value as "asin" | "category" } : x)))} aria-label="Target type">
              <NativeSelectOption value="asin">ASIN</NativeSelectOption><NativeSelectOption value="category">Category ID</NativeSelectOption>
            </NativeSelect>
            <Input className="w-40" value={t.value} onChange={(e) => setTargets((xs) => xs.map((x, i) => (i === n ? { ...x, value: e.target.value } : x)))} aria-label="Target" />
            <Input className="w-24" type="number" step="0.05" min={0} value={t.bid} onChange={(e) => setTargets((xs) => xs.map((x, i) => (i === n ? { ...x, bid: e.target.value } : x)))} aria-label="Bid" />
            <Button size="sm" variant="ghost" onClick={() => setTargets((xs) => xs.filter((_, i) => i !== n))}>Remove</Button>
          </div>
        ))}
        <Button size="sm" variant="ghost" onClick={() => setTargets((xs) => [...xs, { type: "asin", value: "", bid: defaultBid }])}>Add a target</Button>
      </div>
      <div className="space-y-2">
        <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="checkbox" checked={views.on} onChange={(e) => setViews({ ...views, on: e.target.checked })} /> <b>Views remarketing</b> <span className="text-muted-foreground">shoppers who viewed…</span></label>
        {views.on && (
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect value={views.product} onChange={(e) => setViews({ ...views, product: e.target.value as "exactProduct" | "similarProduct" })} aria-label="Viewed">
              <NativeSelectOption value="exactProduct">this product</NativeSelectOption><NativeSelectOption value="similarProduct">similar products</NativeSelectOption>
            </NativeSelect>
            <NativeSelect value={String(views.lookback)} onChange={(e) => setViews({ ...views, lookback: Number(e.target.value) as SdLookback })} aria-label="Lookback">
              {[7, 14, 30, 60, 90].map((d) => <NativeSelectOption key={d} value={String(d)}>in the last {d} days</NativeSelectOption>)}
            </NativeSelect>
            <Input className="w-24" type="number" step="0.05" min={0} value={views.bid} onChange={(e) => setViews({ ...views, bid: e.target.value })} aria-label="Audience bid" />
          </div>
        )}
      </div>
      <Button onClick={preview}><SearchCheckIcon /> Preview</Button>
    </div>
  );
}

function PreviewDialog({ input, onClose, onLaunched }: { input: SbSdLaunchInput; onClose: () => void; onLaunched?: () => void }) {
  const [paused, setPaused] = useState(true);
  const [noCap, setNoCap] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const load = useCallback((p: boolean) => api<Preview>("/api/ads/sbsd/launch", { method: "POST", json: { action: "preview", input, paused: p } })
    .then((r) => { setPreview(r); setErr(null); }).catch((e: Error) => setErr(e.message)), [input]);
  useEffect(() => { void load(true); }, [load]);
  const create = async () => {
    setBusy(true);
    try {
      const r = await api<Result>("/api/ads/sbsd/launch", { method: "POST", json: { action: "launch", input, paused, noCap } });
      if (r.status === "blocked") { toast.error(r.message ?? "Not created"); return; }
      setResult(r);
      if (r.status === "created") toast.success(paused ? "Created paused in Amazon: check it, then Enable launch" : "Created and enabled in Amazon");
      else toast.error(r.message ?? "The launch stopped");
      onLaunched?.();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const c = preview?.check;
  const bad = new Set(c?.bids.filter((x) => !x.ok).map((x) => x.key) ?? []);
  const needsTick = !!c?.needs.includes("noCap");
  const sendable = !!preview && preview.enabled && preview.connected && !c!.problems.length && (!needsTick || noCap);
  const label = input.adType === "SB" ? "Sponsored Brands" : "Sponsored Display";
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{label}: {input.name || input.asin}</DialogTitle>
          <DialogDescription>Created through the Ads API in order: campaign, ad group, {input.adType === "SB" ? "ad, keywords" : "product ad, targets"}. If a step fails, it stops and shows what was created.</DialogDescription>
        </DialogHeader>
        {result?.launch ? <SbSdCard launch={result.launch} onChange={(l) => setResult({ ...result, launch: l })} open /> : (
          <div className="space-y-3">
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={paused} disabled={busy} onChange={(e) => { setPaused(e.target.checked); setPreview(null); void load(e.target.checked); }} />
              <span><b>Create paused</b> <span className="text-muted-foreground">(recommended) The campaign is created paused; switch it on with Enable launch.</span></span>
            </label>
            {err && <p role="alert" className="text-sm text-danger">{err}</p>}
            {!preview && !err && <p className="text-sm text-muted-foreground">Checking it…</p>}
            {preview && c && (
              <>
                <div className="rounded-lg bg-muted/40 px-3 py-2 text-sm">
                  <p className="text-muted-foreground">Daily budget {gbp(c.totalBudget)} · the product&apos;s enabled campaigns now {gbp(c.budgetNow)} · cap {preview.limits.budgetCap != null ? gbp(preview.limits.budgetCap) : "none set"} · bids {gbp(preview.limits.floor)}–{gbp(preview.limits.ceiling)}</p>
                </div>
                {!preview.enabled && <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-ink">Applying is switched off (Rules → Ad settings → Apply): nothing can be sent.</p>}
                {c.problems.map((p) => <p key={p} role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{p}</p>)}
                {c.warnings.map((w) => <p key={w} className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-ink">{w}</p>)}
                {preview.notes.map((n) => <p key={n} className="text-meta text-muted-foreground">{n}</p>)}
                <Tree items={preview.items} bad={bad} />
                {needsTick && <label className="flex cursor-pointer items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={noCap} onChange={(e) => setNoCap(e.target.checked)} /> {NO_CAP}</label>}
              </>
            )}
          </div>
        )}
        <DialogFooter>
          {result ? <Button onClick={onClose}>Done</Button> : (
            <>
              <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button onClick={create} loading={busy} disabled={busy || !sendable}><SendIcon /> {paused ? "Create paused in Amazon" : "Create enabled in Amazon"}</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SbSdCard({ launch, onChange, open = false }: { launch: View; onChange: (l: View) => void; open?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [noCap, setNoCap] = useState(false);
  const [needNoCap, setNeedNoCap] = useState(false);
  const [archiveTick, setArchiveTick] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const act = async (action: "retry" | "enable" | "archive" | "moderation") => {
    setBusy(action);
    try {
      const r = await api<Result>(`/api/ads/sbsd/launch/${launch.id}`, { method: "POST", json: { action, noCap, archive: archiveTick } });
      if (r.launch) onChange(r.launch);
      if (r.status === "blocked" && /no daily budget cap/.test(r.message ?? "")) setNeedNoCap(true);
      if (r.status === "enabled") toast.success("Enabled in Amazon");
      else if (r.status === "created") toast.success("Everything is created");
      else if (r.status === "archived") toast.success("Archived in Amazon");
      else if (r.status === "checked") toast.success("Moderation status read from Amazon");
      else toast.error(r.message ?? `Not done (${r.status})`);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  const m = launch.moderation;
  return (
    <div className="space-y-2 rounded-lg border border-divider p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">{launch.ad_type === "SB" ? "Sponsored Brands" : "Sponsored Display"} · <span className="num">{launch.asin}</span> · {gbp(launch.dailyBudget)}/day · {launch.created} of {launch.total} created</p>
          <p className="text-meta text-muted-foreground">Created {when(launch.created_at)}{launch.paused ? " paused" : " enabled"}{launch.enabled_at ? ` · enabled ${when(launch.enabled_at)}` : ""}{launch.archived_at ? ` · archived ${when(launch.archived_at)}` : ""}</p>
        </div>
        <span className="flex items-center gap-2">
          {launch.ad_type === "SB" && m && <StatusChip tone={MOD_TONE[m.state]}>{MOD_TEXT[m.state]}</StatusChip>}
          <StatusChip tone={LAUNCH_TONE[launch.status]}>{launch.status === "paused" ? "Paused, ready to enable" : launch.status === "failed" ? "Stopped" : launch.status[0].toUpperCase() + launch.status.slice(1)}</StatusChip>
        </span>
      </div>
      {launch.ad_type === "SB" && (
        <p className="text-meta text-muted-foreground">
          {m ? `Amazon: ${m.status}${m.eta ? ` · expected by ${when(m.eta)}` : ""} · checked ${when(launch.moderation_checked_at)}. ` : ""}Moderation can take up to 72 hours.
        </p>
      )}
      {m?.violations.map((v) => <p key={v} className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{v}</p>)}
      {launch.error && <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{launch.error}</p>}
      <details open={open}>
        <summary className="cursor-pointer text-sm text-muted-foreground">Items</summary>
        <div className="mt-2"><Tree items={launch.items} status={new Map(launch.items.map((i) => [i.key, i]))} /></div>
      </details>
      {launch.status !== "archived" && launch.status !== "creating" && (
        <div className="space-y-2">
          {needNoCap && <label className="flex cursor-pointer items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={noCap} onChange={(e) => setNoCap(e.target.checked)} /> {NO_CAP}</label>}
          <div className="flex flex-wrap items-center gap-2">
            {launch.status === "paused" && <Button size="sm" onClick={() => act("enable")} loading={busy === "enable"} disabled={!!busy || (needNoCap && !noCap)}><PlayIcon /> Enable launch</Button>}
            {launch.status === "failed" && <Button size="sm" onClick={() => act("retry")} loading={busy === "retry"} disabled={!!busy || (needNoCap && !noCap)}><RefreshCwIcon /> Retry</Button>}
            {launch.ad_type === "SB" && launch.items.some((i) => i.kind === "sbAd" && i.amazon_id) && <Button size="sm" variant="secondary" onClick={() => act("moderation")} loading={busy === "moderation"} disabled={!!busy}><SearchCheckIcon /> Check moderation</Button>}
            {!confirmArchive
              ? <Button size="sm" variant="ghost" onClick={() => setConfirmArchive(true)} disabled={!!busy}><ArchiveIcon /> Archive this launch</Button>
              : (
                <span className="flex flex-wrap items-center gap-2">
                  <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="checkbox" checked={archiveTick} onChange={(e) => setArchiveTick(e.target.checked)} /> Archive: I understand Amazon can&apos;t undo it</label>
                  <Button size="sm" variant="destructive" onClick={() => act("archive")} loading={busy === "archive"} disabled={!!busy || !archiveTick}>Archive in Amazon</Button>
                  <Button size="sm" variant="ghost" onClick={() => { setConfirmArchive(false); setArchiveTick(false); }} disabled={!!busy}>Cancel</Button>
                </span>
              )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Every SB and SD launch, newest first. */
export function SbSdLaunches({ refresh }: { refresh?: unknown }) {
  const [list, setList] = useState<View[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<{ launches: View[] }>("/api/ads/sbsd/launch").then((r) => { setList(r.launches); setErr(null); }).catch((e: Error) => setErr(e.message));
  }, [refresh]);
  if (err) return <p role="alert" className="text-sm text-danger">{err}</p>;
  if (!list) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!list.length) return <p className="text-sm text-muted-foreground">No Sponsored Brands or Display launches yet.</p>;
  return <div className="space-y-3">{list.map((l) => <SbSdCard key={l.id} launch={l} onChange={(n) => setList((xs) => xs?.map((x) => (x.id === n.id ? n : x)) ?? null)} />)}</div>;
}
