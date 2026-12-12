"use client";

import { ChevronRightIcon, CopyIcon, DownloadIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { ChipRemove } from "@/components/ui/chip-toggle";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TextButton } from "@/components/ui/text-button";
import type { ListingKeyword } from "@/lib/server/keywordFinder";
import { api } from "@/lib/ui/client";
import { cn } from "@/lib/utils";

/**
 * A product's listing keywords on the dashboard: terms to work into the title, bullets and backend
 * search terms. Kept in the app; nothing here edits the Amazon listing. Copy or download as text.
 */
export function ListingKeywordsPanel({ asin }: { asin: string }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ListingKeyword[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const load = useCallback(() => { api<{ keywords: ListingKeyword[] }>(`/api/ads/listing-keywords?asin=${asin}`).then((x) => { setRows(x.keywords); setError(null); }).catch((e: Error) => setError(e.message)); }, [asin]);
  useEffect(() => { load(); }, [load]);
  const post = async (json: Record<string, unknown>) => {
    try { await api("/api/ads/listing-keywords", { method: "POST", json: { asin, ...json } }); load(); return true; } catch (e) { toast.error((e as Error).message); return false; }
  };
  const add = async () => { if (adding.trim() && (await post({ action: "add", keywords: adding.split(/[,\n]/).map((x) => x.trim()).filter(Boolean) }))) setAdding(""); };
  const copy = async () => {
    try { await navigator.clipboard.writeText((rows ?? []).map((r) => r.keyword).join("\n")); toast.success(`${rows?.length ?? 0} keywords copied`); } catch { toast.error("Couldn't copy: use Download instead"); }
  };
  return (
    <div>
      <TextButton aria-expanded={open} className="text-meta font-medium" onClick={() => setOpen((v) => !v)}>
        <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} /> Listing keywords
        {rows && <span className="num ml-1 font-normal text-muted-foreground">{rows.length}</span>}
      </TextButton>
      {open && (
        <div className="mt-2 space-y-3">
          {error ? <ErrorState title="Couldn't load the listing keywords" message={error} onRetry={load} /> : !rows ? <Skeleton className="h-16 rounded-xl" /> : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Input className="h-8 w-full sm:w-64" placeholder="Add keywords (comma or one a line)" value={adding} onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} aria-label="Add listing keywords" />
                <Button size="sm" variant="secondary" disabled={!adding.trim()} onClick={add}><PlusIcon /> Add</Button>
                <Button size="sm" variant="ghost" disabled={!rows.length} onClick={copy}><CopyIcon /> Copy</Button>
                <Button size="sm" variant="ghost" disabled={!rows.length} asChild={!!rows.length}>
                  {rows.length ? <a href={`/api/ads/listing-keywords?asin=${asin}&format=txt`} download><DownloadIcon /> Download .txt</a> : <span><DownloadIcon /> Download .txt</span>}
                </Button>
                <InfoTip label="About listing keywords">
                  <p>Terms to work into the title, bullets and backend search terms. They&apos;re kept here only: nothing edits the Amazon listing. Add them from <Link className="link" href={`/ads/keywords?asin=${asin}`}>Ads → Keywords</Link> or type them here.</p>
                </InfoTip>
              </div>
              {rows.length ? (
                <ul className="flex flex-wrap gap-1.5" aria-label="Listing keywords">
                  {rows.map((r) => (
                    <li key={r.norm}><ChipRemove label={`Remove ${r.keyword}`} onClick={() => post({ action: "remove", norm: r.norm })}>{r.keyword}</ChipRemove></li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted-foreground">None yet. Add keywords from <Link className="link" href={`/ads/keywords?asin=${asin}`}>Ads → Keywords</Link> (Add to listing keywords).</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
