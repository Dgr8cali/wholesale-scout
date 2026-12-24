/** The connection's one-line state, for Settings → Amazon Ads. */
export interface ConnectionState { connected: boolean; needsReconnect?: boolean; notShared?: boolean; profileName?: string | null }
export function connectionChip(c: ConnectionState): { tone: "good" | "bad" | "neutral"; text: string } {
  if (!c.connected) return { tone: "neutral", text: "Not connected" };
  if (c.needsReconnect) return { tone: "bad", text: "Needs reconnecting" };
  if (c.notShared) return { tone: "bad", text: "Account not shared" };
  return { tone: "good", text: `Connected${c.profileName ? `: ${c.profileName}` : ""}` };
}
