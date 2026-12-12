import { createHmac, timingSafeEqual } from "node:crypto";

/** Five minutes either way: Svix's own default tolerance. */
export const SIG_TOLERANCE_S = 300;

/**
 * Resend's webhook signature (Svix): HMAC-SHA256 over "{svix-id}.{svix-timestamp}.{raw body}" with the
 * base64 key after "whsec_", sent base64 in svix-signature as space-separated "v1,<sig>" entries.
 */
export function verifySvix(secret: string | undefined, headers: { id: string | null; timestamp: string | null; signature: string | null }, body: string, now = Date.now()): boolean {
  if (!secret || !headers.id || !headers.timestamp || !headers.signature) return false;
  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > SIG_TOLERANCE_S) return false;
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  if (!key.length) return false;
  const want = createHmac("sha256", key).update(`${headers.id}.${headers.timestamp}.${body}`).digest();
  return headers.signature.split(" ").some((part) => {
    const [v, sig] = part.split(",");
    if (v !== "v1" || !sig) return false;
    const got = Buffer.from(sig, "base64");
    return got.length === want.length && timingSafeEqual(got, want);
  });
}
