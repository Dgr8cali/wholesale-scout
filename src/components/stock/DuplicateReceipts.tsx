"use client";

import { CopyIcon } from "lucide-react";
import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import type { DuplicateReceipt } from "@/lib/server/stockDuplicates";
import { BUCKET_LABEL } from "@/lib/stock/levels";
import { api } from "@/lib/ui/client";

/**
 * "Remove the manual copy": an adjustment of −quantity (reason "Duplicate receipt"), with Undo in the
 * toast (deletes that adjustment; the audit log keeps both). WS only.
 */
export async function removeManualCopy(manualId: string, label: string, onDone: () => void) {
  try {
    const r = await api<{ adjustment: { id: string; quantity: number } }>("/api/stock/duplicates", { method: "POST", json: { manualId } });
    onDone();
    toast.success(`Manual copy removed: ${r.adjustment.quantity} × ${label}`, {
      action: {
        label: "Undo",
        onClick: () => api(`/api/stock/movements/${r.adjustment.id}`, { method: "DELETE" }).then(() => { toast.success("Put back"); onDone(); }).catch((e: Error) => toast.error(e.message)),
      },
    });
  } catch (e) {
    toast.error((e as Error).message);
  }
}

export const duplicateWhy = (d: DuplicateReceipt) =>
  `${d.quantity} received by hand on ${d.manualDate} and ${d.quantity} from the Tracker on ${d.trackerDate}${d.supplier ? `, both from ${d.supplier}` : ""}: Stock may count one delivery twice.`;

/** "Already corrected": link the adjustment that fixed it (Undo unlinks it). */
export async function linkCorrection(manualId: string, adjustmentId: string, onDone: () => void) {
  try {
    const r = await api<{ undo: string; message: string }>("/api/stock/duplicates/link", { method: "POST", json: { manualId, adjustmentId } });
    onDone();
    toast.success(r.message, {
      action: { label: "Undo", onClick: () => api(r.undo, { method: "DELETE" }).then(() => { toast.success("Flag back"); onDone(); }).catch((e: Error) => toast.error(e.message)) },
    });
  } catch (e) {
    toast.error((e as Error).message);
  }
}

const shortDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const correctionLabel = (c: DuplicateReceipt["corrections"][number]) => `${c.quantity} on ${shortDay(c.date)} (${BUCKET_LABEL[c.bucket]})${c.reason ? `: ${c.reason}` : ""}`;

/** Pick the adjustment that already fixed the duplicate (prefilled with one for the same quantity). */
export function AlreadyCorrectedDialog({ dup, onClose, onChanged }: { dup: DuplicateReceipt | null; onClose: () => void; onChanged: () => void }) {
  const [pick, setPick] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const chosen = pick || dup?.suggestedCorrectionId || dup?.corrections[0]?.id || "";
  return (
    <Dialog open={!!dup} onOpenChange={(o) => { if (!o) { setPick(""); onClose(); } }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Already corrected</DialogTitle>
          <DialogDescription>Pick the adjustment that fixed the duplicate receipt of {dup?.quantity} × {dup?.sku} on {dup ? shortDay(dup.manualDate) : ""}. It&apos;s linked to the receipt and the flag clears; no stock moves.</DialogDescription>
        </DialogHeader>
        {dup && dup.corrections.length ? (
          <NativeSelect value={chosen} onChange={(e) => setPick(e.target.value)} aria-label="The adjustment that corrected it" className="w-full">
            {dup.corrections.map((c) => <NativeSelectOption key={c.id} value={c.id}>{correctionLabel(c)}{c.id === dup.suggestedCorrectionId ? " · same quantity" : ""}</NativeSelectOption>)}
          </NativeSelect>
        ) : <p className="text-sm text-muted-foreground">No adjustment taking this item&apos;s stock out since the receipt. Record one, or use Remove the manual copy.</p>}
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!chosen || busy} onClick={async () => { setBusy(true); await linkCorrection(dup!.manualId, chosen, onChanged); setBusy(false); setPick(""); onClose(); }}>Link it</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Records → Movements: the possible duplicates, each with "Remove the manual copy" and "Already corrected". */
export function DuplicateReceiptsBanner({ dups, onChanged }: { dups: DuplicateReceipt[]; onChanged: () => void }) {
  const [correcting, setCorrecting] = useState<DuplicateReceipt | null>(null);
  if (!dups.length) return null;
  return (
    <section className="panel space-y-2 border-warn/40 p-4" aria-label="Possible duplicate receipts">
      <p className="flex items-center gap-2 font-medium"><CopyIcon className="size-4 text-warn-ink" /> {dups.length} possible duplicate receipt{dups.length === 1 ? "" : "s"}</p>
      <p className="text-meta text-muted-foreground">A receipt typed by hand that matches a Tracker receipt on item, supplier and quantity within 14 days. Removing the manual copy records an adjustment (reason &ldquo;Duplicate receipt&rdquo;); delete it, or press Undo, to put it back. Already fixed by hand? Already corrected links the adjustment you made.</p>
      <ul className="space-y-2">
        {dups.map((d) => (
          <li key={d.manualId} className="flex flex-wrap items-center gap-2 text-sm">
            <StatusChip tone="warn">Possible duplicate</StatusChip>
            <span className="min-w-0 flex-1"><span className="num">{d.sku}</span> {d.name.slice(0, 50)}: {duplicateWhy(d)} ({BUCKET_LABEL[d.bucket]})</span>
            <Button size="sm" variant="secondary" onClick={() => removeManualCopy(d.manualId, d.sku, onChanged)}>Remove the manual copy</Button>
            <Button size="sm" variant="ghost" onClick={() => setCorrecting(d)}>Already corrected</Button>
          </li>
        ))}
      </ul>
      <AlreadyCorrectedDialog dup={correcting} onClose={() => setCorrecting(null)} onChanged={onChanged} />
    </section>
  );
}
