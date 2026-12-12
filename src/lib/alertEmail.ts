/**
 * The layout every alert email shares: a subject with the product's short name, the product and its Amazon
 * links at the top, the seller's details wherever a seller is named, then the alert, then the app link.
 * Pure: the HTML and the plain text carry the same information.
 */

export interface SellerInfo {
  sellerId: string;
  /** From Keepa's seller lookup; null when Keepa has no name. */
  name: string | null;
  fba: boolean | null;
  price: number | null;
  /** What the seller is to this alert, e.g. "Cheapest other offer". */
  role?: string;
}

export interface AlertEmailInput {
  /** The alert's name, e.g. "Undercut by a competitor". */
  label: string;
  /** Before the label in the subject, e.g. "Changed, not by you: ". */
  subjectLead?: string;
  asin: string;
  title: string | null;
  /** The alert itself, one paragraph each. */
  body: string[];
  beforeAfter?: { before: string | null; after: string | null };
  sellers?: SellerInfo[];
  list?: { heading: string; items: string[]; after?: string };
  link: { label: string; url: string };
}

export interface AlertMsg { subject: string; text: string; html: string }

const SHORT = 40;
export const UNKNOWN_SELLER = "Seller name unknown";
export const amazonUrl = (asin: string) => `https://www.amazon.co.uk/dp/${encodeURIComponent(asin)}`;
export const offersUrl = (asin: string) => `https://www.amazon.co.uk/gp/offer-listing/${encodeURIComponent(asin)}`;
export const storefrontUrl = (id: string) => `https://www.amazon.co.uk/sp?seller=${encodeURIComponent(id)}`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const gbp = (v: number | null) => (v == null ? "unknown" : `£${v.toFixed(2)}`);

/** A title cut to about 40 characters at a word boundary, with an ellipsis when cut. */
export function shortTitle(title: string, max = SHORT): string {
  const t = title.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const space = cut.lastIndexOf(" ");
  const head = (space >= max / 2 ? cut.slice(0, space) : t.slice(0, max)).replace(/[\s,;:.\-–—|/(&]+$/, "");
  return `${head}…`;
}

/** "Undercut by a competitor: Tetra AlguMin 250ml (B000LXUWU4)", or just the ASIN without a title. */
export function alertSubject(label: string, asin: string, title: string | null | undefined, lead = ""): string {
  const t = title?.trim();
  return `${lead}${label}: ${t ? `${shortTitle(t)} (${asin})` : asin}`;
}

/** "Seller A2W… is at…" → "Seller Fish Direct Ltd (A2W…) is at…" when the name is known. */
export function namedDetail(detail: string, sellerId: string | null | undefined, name: string | null | undefined): string {
  if (!sellerId || !name) return detail;
  return detail.split(`Seller ${sellerId}`).join(`Seller ${name} (${sellerId})`);
}

const how = (fba: boolean | null) => (fba == null ? "unknown" : fba ? "FBA" : "FBM");

function sellerText(s: SellerInfo): string[] {
  return [
    `${s.role ?? "Seller"}: ${s.name ?? UNKNOWN_SELLER}`,
    `  Seller ID: ${s.sellerId}`,
    `  Storefront: ${storefrontUrl(s.sellerId)}`,
    `  Fulfilment: ${how(s.fba)}`,
    `  Price: ${gbp(s.price)}`,
  ];
}

function sellerHtml(s: SellerInfo): string {
  const row = (k: string, v: string) => `<tr><th align="left" style="padding:2px 12px 2px 0;font-weight:normal;color:#555">${k}</th><td style="padding:2px 0">${v}</td></tr>`;
  return `<p style="margin:12px 0 4px"><b>${esc(s.role ?? "Seller")}</b></p><table cellpadding="0" cellspacing="0" style="border-collapse:collapse">`
    + row("Name", s.name ? esc(s.name) : `<i>${UNKNOWN_SELLER}</i>`)
    + row("Seller ID", esc(s.sellerId))
    + row("Storefront", `<a href="${esc(storefrontUrl(s.sellerId))}">${esc(storefrontUrl(s.sellerId))}</a>`)
    + row("Fulfilment", how(s.fba))
    + row("Price", gbp(s.price))
    + `</table>`;
}

export function buildAlertEmail(x: AlertEmailInput): AlertMsg {
  const name = x.title?.trim() || null;
  const text: string[] = [
    `Product: ${name ?? "Title not known yet"}`,
    `ASIN: ${x.asin}`,
    `View on Amazon: ${amazonUrl(x.asin)}`,
    `See all offers: ${offersUrl(x.asin)}`,
    "",
    ...x.body.flatMap((p) => [p, ""]),
  ];
  const html: string[] = [
    `<p style="margin:0 0 4px"><b>${esc(name ?? "Title not known yet")}</b><br>ASIN ${esc(x.asin)}</p>`,
    `<p style="margin:0 0 16px"><a href="${esc(amazonUrl(x.asin))}">View on Amazon</a> · <a href="${esc(offersUrl(x.asin))}">See all offers</a></p>`,
    ...x.body.map((p) => `<p>${esc(p)}</p>`),
  ];
  if (x.beforeAfter) {
    text.push(`Before: ${x.beforeAfter.before ?? "—"}`, `After: ${x.beforeAfter.after ?? "—"}`, "");
    html.push(`<table cellpadding="4" style="border-collapse:collapse"><tr><th align="left">Before</th><td>${esc(x.beforeAfter.before ?? "—")}</td></tr><tr><th align="left">After</th><td>${esc(x.beforeAfter.after ?? "—")}</td></tr></table>`);
  }
  for (const s of x.sellers ?? []) {
    text.push(...sellerText(s), "");
    html.push(sellerHtml(s));
  }
  if (x.list) {
    text.push(x.list.heading, ...x.list.items.map((i) => `- ${i}`), "");
    html.push(`<p><b>${esc(x.list.heading)}</b></p><ul>${x.list.items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`);
    if (x.list.after) { text.push(x.list.after, ""); html.push(`<p>${esc(x.list.after)}</p>`); }
  }
  text.push(`${x.link.label}: ${x.link.url}`);
  html.push(`<p><a href="${esc(x.link.url)}">${esc(x.link.label)}</a></p>`);
  return { subject: alertSubject(x.label, x.asin, name, x.subjectLead), text: text.join("\n"), html: html.join("") };
}
