/**
 * Amazon changes watch (Step 7.6), the pure part: what each public source is, how its text is normalised to
 * lines, the line diff, and the email. The daily job (server/amazonWatch.ts) fetches and stores; this decides
 * what changed. Sources checked 13 Dec 2026: the readme.io docs answer `<page>.md` with clean markdown (the
 * plain URL gives ~800 KB of HTML that changes on every build), the Ads API release notes are RSS 2.0.
 */

export interface WatchSource { id: string; label: string; url: string; kind: "markdown" | "rss" }

export const WATCH_SOURCES: WatchSource[] = [
  { id: "sp-api-deprecations", label: "SP-API deprecation schedule", url: "https://developer-docs.amazon/sp-api/docs/sp-api-deprecations.md", kind: "markdown" },
  { id: "sp-api-release-notes", label: "SP-API release notes", url: "https://developer-docs.amazon/sp-api/docs/sp-api-release-notes.md", kind: "markdown" },
  { id: "ads-api-rss", label: "Amazon Ads API release notes", url: "https://d3a0d0y2hgofx6.cloudfront.net/rss/en-us/ad-api-rss.xml", kind: "rss" },
];
/** A Product Type Definitions snapshot is source `ptd:<PRODUCT_TYPE>`. */
export const PTD_PREFIX = "ptd:";
export const sourceLabel = (id: string) => WATCH_SOURCES.find((s) => s.id === id)?.label ?? (id.startsWith(PTD_PREFIX) ? `Product Type Definitions: ${id.slice(PTD_PREFIX.length)}` : id);
export const sourceUrl = (id: string) => WATCH_SOURCES.find((s) => s.id === id)?.url ?? (id.startsWith(PTD_PREFIX) ? "https://developer-docs.amazon/sp-api/docs/product-type-definitions-api" : null);

/** Lines longer than this are cut in a diff. */
export const LINE_MAX = 400;
/** At most this many added and this many removed lines are kept per change. */
export const DIFF_MAX_LINES = 60;

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Markdown to comparable lines: no front matter (its updatedAt changes on its own), no blank lines, spaces collapsed. */
export function normaliseMarkdown(text: string): string[] {
  const t = text.replace(/^﻿/, "");
  if (/^\s*<(!doctype|html)/i.test(t)) throw new Error("got an HTML page, not markdown");
  const body = t.replace(/^---\n[\s\S]*?\n---\n/, "");
  // Table rows pad their cells with spaces and dashes to line up: collapse them so a wider column elsewhere isn't a change.
  return body.split("\n").map((l) => clean(l).replace(/\|\s*:?-{3,}:?\s*/g, "|---").replace(/\s*\|\s*/g, " | ").trim()).filter(Boolean);
}

const decode = (s: string) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/<[^>]+>/g, " ")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const tag = (block: string, name: string) => clean(decode(block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] ?? ""));

export interface RssItem { date: string | null; title: string; link: string | null; description: string }
export function parseRss(xml: string): RssItem[] {
  return [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)].map((m) => {
    const pub = tag(m[1], "pubDate"), t = Date.parse(pub);
    return { date: Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null, title: tag(m[1], "title"), link: tag(m[1], "link") || null, description: tag(m[1], "description") };
  }).filter((i) => i.title);
}
/** One line per item: date, title, the start of its description, link. */
export const rssLines = (xml: string) => parseRss(xml).map((i) => [i.date ?? "no date", i.title, i.description.slice(0, 240), i.link].filter(Boolean).join(" | "));

const LIMIT_KEYS = ["maxLength", "minLength", "maxUtf8ByteLength", "minUtf8ByteLength", "maxItems", "minItems", "maxUniqueItems", "minUniqueItems", "maximum", "minimum", "exclusiveMaximum", "exclusiveMinimum"];
/**
 * A product type's schema as lines: the required attributes, then every limit by attribute path
 * ("generic_keyword.value: maxLength 500, maxUtf8ByteLength 2000"). Enum lists and descriptions aren't compared
 * (they change often and aren't limits).
 */
export function ptdLines(schema: unknown): string[] {
  const s = (schema ?? {}) as { required?: unknown; properties?: Record<string, unknown> };
  const out: string[] = [];
  const req = Array.isArray(s.required) ? (s.required as unknown[]).map(String).sort() : [];
  out.push(`required: ${req.join(", ") || "none"}`);
  const walk = (node: unknown, path: string, depth: number) => {
    if (!node || typeof node !== "object" || depth > 8) return;
    const n = node as Record<string, unknown>;
    const lim = LIMIT_KEYS.filter((k) => typeof n[k] === "number").map((k) => `${k} ${n[k]}`);
    if (lim.length) out.push(`${path}: ${lim.join(", ")}`);
    if (Array.isArray(n.required) && depth > 0 && n.required.length) out.push(`${path} requires: ${(n.required as unknown[]).map(String).sort().join(", ")}`);
    if (n.items) walk(n.items, path, depth + 1);
    if (n.properties && typeof n.properties === "object") for (const [k, v] of Object.entries(n.properties as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) walk(v, path ? `${path}.${k}` : k, depth + 1);
  };
  for (const [k, v] of Object.entries(s.properties ?? {}).sort(([a], [b]) => a.localeCompare(b))) walk(v, k, 1);
  return out;
}

export interface LineDiff { added: string[]; removed: string[]; more: number }
/** Lines added and removed (as sets: a line moving isn't a change), at most DIFF_MAX_LINES each; `more` counts the rest. */
export function diffLines(before: string[], after: string[]): LineDiff {
  const b = new Set(before), a = new Set(after);
  const added = [...new Set(after.filter((l) => !b.has(l)))], removed = [...new Set(before.filter((l) => !a.has(l)))];
  const cut = (l: string) => (l.length > LINE_MAX ? `${l.slice(0, LINE_MAX - 1)}…` : l);
  return {
    added: added.slice(0, DIFF_MAX_LINES).map(cut), removed: removed.slice(0, DIFF_MAX_LINES).map(cut),
    more: Math.max(0, added.length - DIFF_MAX_LINES) + Math.max(0, removed.length - DIFF_MAX_LINES),
  };
}
export const isEmptyDiff = (d: LineDiff) => !d.added.length && !d.removed.length;

/** A short, stable fingerprint of lines (FNV-1a), to tell whether a source changed without comparing it all. */
export function hashLines(lines: string[]): string {
  let h = 0x811c9dc5;
  const s = lines.join("\n");
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${h.toString(16).padStart(8, "0")}:${lines.length}`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export interface WatchChange { source: string; diff: LineDiff }

/** The "Amazon changes" email: per source, what was added and removed, and a reminder to update the register. */
export function changesEmail(changes: WatchChange[], recheck: { id: string; rule: string }[], appUrl: string): { subject: string; text: string; html: string } {
  const names = changes.map((c) => sourceLabel(c.source));
  const subject = `Amazon changes: ${names.length === 1 ? names[0] : `${names.length} sources`}`;
  const link = `${appUrl.replace(/\/$/, "")}/settings?tab=amazon-rules`;
  const text: string[] = ["Amazon changed these pages since yesterday. Check whether a rule WS depends on moved, then update docs/AMAZON_RULES.md and the code.", ""];
  const html: string[] = [`<p style="margin:0 0 12px">Amazon changed these pages since yesterday. Check whether a rule WS depends on moved, then update the register and the code.</p>`];
  for (const c of changes) {
    const url = sourceUrl(c.source);
    text.push(`== ${sourceLabel(c.source)}${url ? ` (${url})` : ""}`);
    html.push(`<h3 style="margin:16px 0 4px;font-size:15px">${esc(sourceLabel(c.source))}${url ? ` <a href="${esc(url)}" style="font-weight:normal;font-size:13px">source</a>` : ""}</h3>`);
    for (const l of c.diff.added) text.push(`+ ${l}`);
    for (const l of c.diff.removed) text.push(`- ${l}`);
    if (c.diff.more) text.push(`… and ${c.diff.more} more lines`);
    text.push("");
    const rows = [...c.diff.added.map((l) => `<div style="color:#060">+ ${esc(l)}</div>`), ...c.diff.removed.map((l) => `<div style="color:#900">− ${esc(l)}</div>`)];
    html.push(`<div style="font-family:ui-monospace,Menlo,monospace;font-size:12px;line-height:1.5">${rows.join("")}${c.diff.more ? `<div>… and ${c.diff.more} more lines</div>` : ""}</div>`);
  }
  if (recheck.length) {
    text.push(`Rules due a re-check (over 90 days or never checked): ${recheck.map((r) => r.id).join(", ")}`, "");
    html.push(`<p style="margin:16px 0 0">Rules due a re-check: ${recheck.map((r) => `<code>${esc(r.id)}</code>`).join(", ")}</p>`);
  }
  text.push(`Rules we depend on: ${link}`);
  html.push(`<p style="margin:16px 0 0"><a href="${esc(link)}">Open Rules we depend on</a></p>`);
  return { subject, text: text.join("\n"), html: html.join("\n") };
}
