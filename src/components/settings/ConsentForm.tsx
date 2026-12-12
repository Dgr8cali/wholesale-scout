"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/ui/client";

/** Approve or decline on the consent page: the server answers where the browser goes next (back to the app). */
export function ConsentForm({ request }: { request: object }) {
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answer = async (approve: boolean) => {
    setBusy(approve ? "approve" : "decline"); setError(null);
    try {
      const r = await api<{ redirect: string }>("/api/oauth/authorize", { method: "POST", json: { ...request, approve } });
      window.location.assign(r.redirect);
    } catch (e) { setError((e as Error).message); setBusy(null); }
  };
  return (
    <div className="space-y-2">
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => answer(true)} loading={busy === "approve"} disabled={!!busy}>Approve</Button>
        <Button variant="secondary" onClick={() => answer(false)} loading={busy === "decline"} disabled={!!busy}>Decline</Button>
      </div>
    </div>
  );
}
