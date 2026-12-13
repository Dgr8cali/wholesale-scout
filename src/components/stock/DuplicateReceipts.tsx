"use client";

import { CopyIcon } from "lucide-react";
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

/** Records → Movements: the possible duplicates, each with "Remove the manual copy". */
export function DuplicateReceiptsBanner({ dups, onChanged }: { dups: DuplicateReceipt[]; onChanged: () => void }) {
  if (!dups.length) return null;
  return (
    <section className="panel space-y-2 border-warn/40 p-4" aria-label="Possible duplicate receipts">
      <p className="flex items-center gap-2 font-medium"><CopyIcon className="size-4 text-warn-ink" /> {dups.length} possible duplicate receipt{dups.length === 1 ? "" : "s"}</p>
      <p className="text-meta text-muted-foreground">A receipt typed by hand that matches a Tracker receipt on item, supplier and quantity within 14 days. Removing the manual copy records an adjustment (reason &ldquo;Duplicate receipt&rdquo;); delete it, or press Undo, to put it back.</p>
      <ul className="space-y-2">
        {dups.map((d) => (
          <li key={d.manualId} className="flex flex-wrap items-center gap-2 text-sm">
            <StatusChip tone="warn">Possible duplicate</StatusChip>
            <span className="min-w-0 flex-1"><span className="num">{d.sku}</span> {d.name.slice(0, 50)}: {duplicateWhy(d)} ({BUCKET_LABEL[d.bucket]})</span>
            <Button size="sm" variant="secondary" onClick={() => removeManualCopy(d.manualId, d.sku, onChanged)}>Remove the manual copy</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
