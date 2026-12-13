/**
 * Amazon Selling Partner API client (EU endpoint, UK marketplace).
 *
 * Auth is Login with Amazon: the refresh token is exchanged for a one-hour access
 * token, cached in memory, and sent as x-amz-access-token. SP-API no longer needs
 * AWS SigV4 signing.
 *
 * Only import this from server code: it reads secrets from process.env.
 */
import { parseCatalogItem, parseCompetitivePricing, parseFeesEstimate, parseRestrictions } from "./parse";
import type {
  CatalogMatch,
  CompetitivePrice,
  FeesEstimate,
  LookupAttempt,
  ListingOffers,
  LookupTrace,
  Restriction,
  SpApiConfig,
} from "./types";

export * from "./types";

const LWA_URL = "https://api.amazon.com/auth/o2/token";
const EU_ENDPOINT = "https://sellingpartnerapi-eu.amazon.com";

export class SpApiError extends Error {
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message);
  }
}

export function spApiConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SpApiConfig | null {
  const { SPAPI_CLIENT_ID, SPAPI_CLIENT_SECRET, SPAPI_REFRESH_TOKEN } = env;
  if (!SPAPI_CLIENT_ID || !SPAPI_CLIENT_SECRET || !SPAPI_REFRESH_TOKEN) return null;
  return {
    clientId: SPAPI_CLIENT_ID,
    clientSecret: SPAPI_CLIENT_SECRET,
    refreshToken: SPAPI_REFRESH_TOKEN,
    marketplaceId: env.SPAPI_MARKETPLACE_ID || "A1F83G8C2ARO7P",
    sellerId: env.SPAPI_SELLER_ID || null,
    endpoint: env.SPAPI_ENDPOINT || EU_ENDPOINT,
  };
}

type Fetch = typeof fetch;

/** Extra attempts for fee estimates that come back as Amazon-side ServerErrors. */
const FEE_RETRIES = 2;

/** SP-API's documented rate (requests/second) and burst per operation, for the token buckets. */
const RATE_LIMITS: Record<string, { rate: number; burst: number }> = {
  catalog: { rate: 2, burst: 2 }, // searchCatalogItems
  feesSingle: { rate: 1, burst: 2 }, // getMyFeesEstimateForASIN
  feesBatch: { rate: 0.5, burst: 1 }, // getMyFeesEstimates (20 per request)
  restrictions: { rate: 5, burst: 10 }, // getListingsRestrictions
  pricing: { rate: 0.5, burst: 1 }, // getCompetitivePricing (20 per request)
  offersBatch: { rate: 0.1, burst: 1 }, // getItemOffersBatch (20 per request)
  listingsItem: { rate: 5, burst: 10 }, // getListingsItem
  catalogItem: { rate: 2, burst: 2 }, // getCatalogItem
  listingsPatch: { rate: 5, burst: 10 }, // patchListingsItem
  definitions: { rate: 5, burst: 10 }, // getDefinitionsProductType
  aplus: { rate: 10, burst: 10 }, // searchContentPublishRecords
  // @amazon-rule api.reports
  createReport: { rate: 0.0167, burst: 15 },
  getReport: { rate: 2, burst: 15 },
  getReportDocument: { rate: 0.0167, burst: 15 },
  inventory: { rate: 2, burst: 2 }, // getInventorySummaries
  // @amazon-rule api.orders-v0
  orders: { rate: 0.0167, burst: 20 }, // getOrders (v0; removed 27 Mar 2027)
  orderItems: { rate: 0.5, burst: 30 }, // getOrderItems (v0)
  // Orders v2026-01-01 (developer-docs.amazon/sp-api/reference/searchorders.md, getorder-3.md, read 13 Dec 2026). @amazon-rule api.orders-v2026-rate
  searchOrders: { rate: 0.0056, burst: 20 },
  getOrder: { rate: 0.5, burst: 30 },
  // Solicitations: Amazon allows 1/s with a burst of 5; a burst of 1 keeps at least a second between calls.
  solicitations: { rate: 1, burst: 1 },
  // Finances v0: listFinancialEvents and listFinancialEventGroups, 0.5/s with a burst of 30. Removed 27 Aug 2027. @amazon-rule api.finances-v0
  finEvents: { rate: 0.5, burst: 30 },
  finGroups: { rate: 0.5, burst: 30 },
  // Product Pricing v2022-05-01 getCompetitiveSummary: 0.033/s, burst 1, 20 ASINs a request. @amazon-rule api.pricing-competitive-summary
  competitiveSummary: { rate: 0.033, burst: 1 },
  // Product Pricing v0 getItemOffers (one ASIN): 0.5/s, burst 1. Fallback only. @amazon-rule api.pricing-item-offers-v0
  itemOffers: { rate: 0.5, burst: 1 },
  // Fulfillment Inbound v2024-03-20 (listInboundPlans, getInboundPlan, getShipment, listShipmentItems): 2/s, burst 6.
  inbound: { rate: 2, burst: 6 },
  // Fulfillment Inbound v0 (getShipments, getShipmentItemsByShipmentId): 2/s, burst 30.
  inboundV0: { rate: 2, burst: 30 },
};

export interface InboundPlanSummary { planId: string; name: string | null; status: string | null; createdAt: string | null; updatedAt: string | null }
export interface InboundShipmentDetail { shipmentId: string; confirmationId: string | null; name: string | null; status: string | null }
export interface InboundItem { asin: string | null; fnsku: string | null; msku: string | null; quantity: number }
export interface InboundV0Shipment { shipmentId: string; name: string | null; status: string | null }
/** v0's per-SKU line: units shipped and units Amazon has received. */
export interface InboundV0Item { fnsku: string | null; msku: string | null; quantity: number; received: number }

/** Retry-After as milliseconds (seconds, or an HTTP date), at most a minute; null when absent. */
export function retryAfterMs(h: string | null, now = Date.now()): number | null {
  if (!h) return null;
  const n = Number(h);
  const ms = Number.isFinite(n) ? n * 1000 : Date.parse(h) - now;
  return Number.isFinite(ms) && ms >= 0 ? Math.min(60_000, ms) : null;
}

/** Amazon refused the app's refresh token or access token itself: stop and reconnect, don't retry. */
export function isSpTokenRejected(e: unknown): boolean {
  return e instanceof SpApiError && (/^LWA token exchange failed/.test(e.message) || e.status === 401 || (e.status === 403 && /token/i.test(e.message)));
}

export interface ShippedOrder { orderId: string; purchaseDate: string | null; earliestDeliveryDate?: string | null; latestDeliveryDate: string | null; asins?: string[] }

/** One order of Orders v2026-01-01 searchOrders/getOrder, as far as WS reads it (no buyer data). */
export interface OrderV2026 {
  orderId: string; createdTime?: string;
  fulfillment?: { fulfillmentStatus?: string; deliverByWindow?: { earliestDateTime?: string; latestDateTime?: string } };
  orderItems?: { product?: { asin?: string } }[];
}
/** An Orders v2026-01-01 order as the v0-shaped ShippedOrder the review requests read. */
export function shippedOrderOfV2026(o: OrderV2026): ShippedOrder {
  return {
    orderId: o.orderId, purchaseDate: o.createdTime ?? null,
    earliestDeliveryDate: o.fulfillment?.deliverByWindow?.earliestDateTime ?? null, latestDeliveryDate: o.fulfillment?.deliverByWindow?.latestDateTime ?? null,
    asins: [...new Set((o.orderItems ?? []).map((i) => i.product?.asin).filter((a): a is string => !!a))],
  };
}

interface Bucket {
  tokens: number;
  at: number;
  /** Callers queue on this, so parallel requests share the bucket fairly. */
  turn: Promise<void>;
}

export class SpApiClient {
  private token: { value: string; expiresAt: number } | null = null;
  private buckets = new Map<string, Bucket>();
  private tokenInFlight: Promise<string> | null = null;

  constructor(
    readonly config: SpApiConfig,
    private readonly fetchImpl: Fetch = fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  /** LWA refresh-token exchange. Cached until a minute before expiry. */
  async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt - 60_000) return this.token.value;
    // Parallel requests share one exchange.
    this.tokenInFlight ??= this.exchangeToken().finally(() => {
      this.tokenInFlight = null;
    });
    return this.tokenInFlight;
  }

  private async exchangeToken(): Promise<string> {
    const res = await this.fetchImpl(LWA_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: this.config.refreshToken,
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
      }).toString(),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!res.ok || !body.access_token) {
      throw new SpApiError(`LWA token exchange failed: ${body.error_description ?? res.status}`, res.status, body);
    }
    this.token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  private bucket(op: string): Bucket | null {
    const cfg = RATE_LIMITS[op];
    if (!cfg) return null;
    let b = this.buckets.get(op);
    if (!b) this.buckets.set(op, (b = { tokens: cfg.burst, at: Date.now(), turn: Promise.resolve() }));
    return b;
  }

  /** Token bucket per operation: bursts up to Amazon's burst, then its steady rate. Safe in parallel. */
  private async throttle(op: string) {
    const cfg = RATE_LIMITS[op];
    const b = this.bucket(op);
    if (!cfg || !b) return;
    const mine = b.turn.then(async () => {
      const now = Date.now();
      b.tokens = Math.min(cfg.burst, b.tokens + ((now - b.at) / 1000) * cfg.rate);
      b.at = now;
      if (b.tokens < 1) {
        await this.sleep(((1 - b.tokens) / cfg.rate) * 1000);
        b.tokens = 1;
        b.at = Date.now();
      }
      b.tokens -= 1;
    });
    b.turn = mine.catch(() => {});
    await mine;
  }

  /** After a 429, empty the bucket so parallel callers back off too. */
  private drain(op: string) {
    const b = this.bucket(op);
    if (b) {
      b.tokens = Math.min(b.tokens, 0);
      b.at = Date.now();
    }
  }

  /** Called before each retry on a 429/5xx (Step 7.9a: weekly jobs record their retries; none are silent). */
  onRetry: ((r: { op: string; status: number; attempt: number; waitMs: number; message: string | null }) => void) | null = null;

  /** Signed request with retries on 429 and 5xx (exponential backoff, 4 attempts). */
  async request<T>(op: string, method: "GET" | "POST" | "PATCH", path: string, opts: { query?: Record<string, string>; body?: unknown; /** No retry on a 429 (the caller backs off itself). */ failFast429?: boolean } = {}): Promise<T> {
    const url = new URL(path, this.config.endpoint);
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);

    for (let attempt = 0; ; attempt++) {
      await this.throttle(op);
      const res = await this.fetchImpl(url, {
        method,
        headers: {
          "x-amz-access-token": await this.accessToken(),
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": "WholesaleScout/0.1 (Language=TypeScript)",
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
      // A POST may answer 201 with no body (Solicitations).
      if (res.ok) { const text = await res.text(); return (text ? JSON.parse(text) : {}) as T; }
      const retryable = res.status === 429 || res.status >= 500;
      if (res.status === 429) this.drain(op);
      if (res.status === 401 || res.status === 403) this.token = null;
      if (!retryable || attempt >= 3 || (res.status === 429 && opts.failFast429)) {
        const body = await res.json().catch(() => undefined);
        const msg = (body as { errors?: { message?: string }[] } | undefined)?.errors?.[0]?.message;
        throw new SpApiError(`SP-API ${op} ${res.status}${msg ? `: ${msg}` : ""}`, res.status, body);
      }
      const waitMs = retryAfterMs(res.headers.get("retry-after")) ?? 2 ** attempt * 1000;
      if (this.onRetry) {
        const b = await res.clone().json().catch(() => undefined) as { errors?: { message?: string }[] } | undefined;
        this.onRetry({ op, status: res.status, attempt: attempt + 1, waitMs, message: b?.errors?.[0]?.message ?? null });
      }
      await this.sleep(waitMs);
    }
  }

  /**
   * Shipped orders created since a date, one page (getOrders). Only the order ID, purchase date and
   * latest delivery date are read: nothing about the buyer.
   */
  async shippedOrders(createdAfter: Date, nextToken?: string | null): Promise<{ orders: ShippedOrder[]; nextToken: string | null }> {
    const query: Record<string, string> = nextToken
      ? { MarketplaceIds: this.config.marketplaceId, NextToken: nextToken }
      : { MarketplaceIds: this.config.marketplaceId, CreatedAfter: createdAfter.toISOString(), OrderStatuses: "Shipped" };
    const r = await this.request<{ payload?: { Orders?: { AmazonOrderId: string; PurchaseDate?: string; EarliestDeliveryDate?: string; LatestDeliveryDate?: string }[]; NextToken?: string } }>("orders", "GET", "/orders/v0/orders", { query });
    return {
      orders: (r.payload?.Orders ?? []).map((o) => ({ orderId: o.AmazonOrderId, purchaseDate: o.PurchaseDate ?? null, earliestDeliveryDate: o.EarliestDeliveryDate ?? null, latestDeliveryDate: o.LatestDeliveryDate ?? null })),
      nextToken: r.payload?.NextToken || null,
    };
  }

  /**
   * The same list from Orders v2026-01-01 (searchOrders: GET /orders/2026-01-01/orders), replacing v0 getOrders before
   * its removal on 27 Mar 2027. fulfillmentStatuses SHIPPED (v0 "Shipped"), includedData FULFILLMENT for the delivery
   * window; the items (ASINs) come embedded. nextToken goes back as paginationToken. No buyer data is asked for.
   * Source: developer-docs.amazon/sp-api/docs/orders-api-migration-guide, read 13 Dec 2026.
   */
  async shippedOrdersV2026(createdAfter: Date, nextToken?: string | null): Promise<{ orders: ShippedOrder[]; nextToken: string | null }> {
    const query: Record<string, string> = {
      marketplaceIds: this.config.marketplaceId, createdAfter: createdAfter.toISOString(), fulfillmentStatuses: "SHIPPED", includedData: "FULFILLMENT", maxResultsPerPage: "100",
      ...(nextToken ? { paginationToken: nextToken } : {}),
    };
    const r = await this.request<{ orders?: OrderV2026[]; pagination?: { nextToken?: string } }>("searchOrders", "GET", "/orders/2026-01-01/orders", { query });
    return { orders: (r.orders ?? []).map(shippedOrderOfV2026), nextToken: r.pagination?.nextToken || null };
  }

  /** The ASINs in an order from Orders v2026-01-01 getOrder (items always included). */
  async orderAsinsV2026(orderId: string): Promise<string[]> {
    const r = await this.request<{ order?: OrderV2026 } & Partial<OrderV2026>>("getOrder", "GET", `/orders/2026-01-01/orders/${encodeURIComponent(orderId)}`);
    return shippedOrderOfV2026((r.order ?? r) as OrderV2026).asins ?? [];
  }

  /** The ASINs in an order (getOrderItems; only the ASIN is read). */
  async orderAsins(orderId: string): Promise<string[]> {
    const r = await this.request<{ payload?: { OrderItems?: { ASIN?: string }[] } }>("orderItems", "GET", `/orders/v0/orders/${encodeURIComponent(orderId)}/orderItems`);
    return (r.payload?.OrderItems ?? []).map((i) => i.ASIN).filter((a): a is string => !!a);
  }

  /** The solicitation actions Amazon offers for an order now (getSolicitationActionsForOrder): their names. */
  async solicitationActions(orderId: string): Promise<string[]> {
    const r = await this.request<{ _links?: { actions?: { name?: string; href?: string }[] }; _embedded?: { actions?: { name?: string; _links?: { self?: { href?: string; name?: string } } }[] } }>(
      "solicitations", "GET", `/solicitations/v1/orders/${encodeURIComponent(orderId)}`, { query: { marketplaceIds: this.config.marketplaceId } });
    const names = new Set<string>();
    for (const a of r._links?.actions ?? []) { if (a.name) names.add(a.name); if (a.href) names.add(a.href.split("?")[0].split("/").pop()!); }
    for (const a of r._embedded?.actions ?? []) { if (a.name) names.add(a.name); const h = a._links?.self; if (h?.name) names.add(h.name); if (h?.href) names.add(h.href.split("?")[0].split("/").pop()!); }
    return [...names];
  }

  /** Amazon's own Request a Review for an order (createProductReviewAndSellerFeedbackSolicitation): no text of ours. */
  async requestReview(orderId: string): Promise<void> {
    await this.request("solicitations", "POST", `/solicitations/v1/orders/${encodeURIComponent(orderId)}/solicitations/productReviewAndSellerFeedback`, { query: { marketplaceIds: this.config.marketplaceId } });
  }

  /**
   * One page of financial events posted in [postedAfter, postedBefore) (Finances v0
   * listFinancialEvents). The raw payload: the caller reads what it needs (no buyer data is in it
   * beyond order IDs). With a NextToken, Amazon ignores the dates and returns the next page.
   */
  async financialEvents(postedAfter: Date, postedBefore: Date, nextToken?: string | null): Promise<{ events: Record<string, unknown>; nextToken: string | null }> {
    const query: Record<string, string> = nextToken
      ? { NextToken: nextToken, MaxResultsPerPage: "100" }
      : { PostedAfter: postedAfter.toISOString(), PostedBefore: postedBefore.toISOString(), MaxResultsPerPage: "100" };
    const r = await this.request<{ payload?: { FinancialEvents?: Record<string, unknown>; NextToken?: string } }>("finEvents", "GET", "/finances/v0/financialEvents", { query });
    return { events: r.payload?.FinancialEvents ?? {}, nextToken: r.payload?.NextToken || null };
  }

  /** One page of financial event groups (settlements) started after a date (listFinancialEventGroups). */
  async financialEventGroups(startedAfter: Date, nextToken?: string | null): Promise<{ groups: Record<string, unknown>[]; nextToken: string | null }> {
    const query: Record<string, string> = nextToken
      ? { NextToken: nextToken, MaxResultsPerPage: "100" }
      : { FinancialEventGroupStartedAfter: startedAfter.toISOString(), MaxResultsPerPage: "100" };
    const r = await this.request<{ payload?: { FinancialEventGroupList?: Record<string, unknown>[]; NextToken?: string } }>("finGroups", "GET", "/finances/v0/financialEventGroups", { query });
    return { groups: r.payload?.FinancialEventGroupList ?? [], nextToken: r.payload?.NextToken || null };
  }

  /** Ask Amazon for a report over [start, end]; it's generated in the background (see getReport). */
  async createReport(reportType: string, start: Date, end: Date, options?: Record<string, string>, call: { failFast429?: boolean } = {}): Promise<string> {
    const r = await this.request<{ reportId: string }>("createReport", "POST", "/reports/2021-06-30/reports", {
      failFast429: call.failFast429,
      body: { reportType, marketplaceIds: [this.config.marketplaceId], dataStartTime: start.toISOString(), dataEndTime: end.toISOString(), ...(options ? { reportOptions: options } : {}) },
    });
    return r.reportId;
  }

  /** A report's progress: IN_QUEUE, IN_PROGRESS, DONE (with its document), CANCELLED (no data) or FATAL. */
  async getReport(reportId: string): Promise<{ status: string; documentId: string | null }> {
    const r = await this.request<{ processingStatus: string; reportDocumentId?: string }>("getReport", "GET", `/reports/2021-06-30/reports/${reportId}`);
    return { status: r.processingStatus, documentId: r.reportDocumentId ?? null };
  }

  /** Inbound plans (Fulfillment Inbound v2024-03-20), most recently updated first, one page. */
  async inboundPlans(paginationToken?: string | null): Promise<{ plans: InboundPlanSummary[]; nextToken: string | null }> {
    const r = await this.request<{ inboundPlans?: { inboundPlanId: string; name?: string; status?: string; createdAt?: string; lastUpdatedAt?: string }[]; pagination?: { nextToken?: string } }>(
      "inbound", "GET", "/inbound/fba/2024-03-20/inboundPlans",
      { query: { pageSize: "30", sortBy: "LAST_UPDATED_TIME", sortOrder: "DESC", ...(paginationToken ? { paginationToken } : {}) } },
    );
    return {
      plans: (r.inboundPlans ?? []).map((p) => ({ planId: p.inboundPlanId, name: p.name ?? null, status: p.status ?? null, createdAt: p.createdAt ?? null, updatedAt: p.lastUpdatedAt ?? null })),
      nextToken: r.pagination?.nextToken ?? null,
    };
  }

  /** A plan's shipment IDs. */
  async inboundPlanShipments(planId: string): Promise<string[]> {
    const r = await this.request<{ shipments?: { shipmentId: string }[] }>("inbound", "GET", `/inbound/fba/2024-03-20/inboundPlans/${encodeURIComponent(planId)}`);
    return (r.shipments ?? []).map((s) => s.shipmentId);
  }

  /** A shipment's status and its confirmation ID (FBA15…, the ID the inventory ledger's receipts carry). */
  async inboundShipment(planId: string, shipmentId: string): Promise<InboundShipmentDetail> {
    const r = await this.request<{ shipmentId: string; shipmentConfirmationId?: string; name?: string; status?: string }>(
      "inbound", "GET", `/inbound/fba/2024-03-20/inboundPlans/${encodeURIComponent(planId)}/shipments/${encodeURIComponent(shipmentId)}`,
    );
    return { shipmentId: r.shipmentId ?? shipmentId, confirmationId: r.shipmentConfirmationId ?? null, name: r.name ?? null, status: r.status ?? null };
  }

  /** A shipment's items and the units shipped (every page). */
  async inboundShipmentItems(planId: string, shipmentId: string): Promise<InboundItem[]> {
    const out: InboundItem[] = [];
    let token: string | null = null;
    for (let page = 0; page < 50; page++) {
      const r: { items?: { asin?: string; fnsku?: string; msku?: string; quantity?: number }[]; pagination?: { nextToken?: string } } = await this.request(
        "inbound", "GET", `/inbound/fba/2024-03-20/inboundPlans/${encodeURIComponent(planId)}/shipments/${encodeURIComponent(shipmentId)}/items`,
        { query: { pageSize: "1000", ...(token ? { paginationToken: token } : {}) } },
      );
      for (const i of r.items ?? []) out.push({ asin: i.asin ?? null, fnsku: i.fnsku ?? null, msku: i.msku ?? null, quantity: Number(i.quantity) || 0 });
      token = r.pagination?.nextToken ?? null;
      if (!token) break;
    }
    return out;
  }

  /**
   * Shipments (Fulfillment Inbound v0 getShipments) in these statuses last updated in the range, one page;
   * pass the page's nextToken for the next. No retry on a 429: the caller backs off.
   */
  async inboundV0Shipments(q: { statuses: string[]; updatedAfter: Date; updatedBefore: Date; nextToken?: string | null }): Promise<{ shipments: InboundV0Shipment[]; nextToken: string | null }> {
    const query: Record<string, string> = q.nextToken
      ? { QueryType: "NEXT_TOKEN", NextToken: q.nextToken, MarketplaceId: this.config.marketplaceId }
      : { QueryType: "DATE_RANGE", ShipmentStatusList: q.statuses.join(","), LastUpdatedAfter: q.updatedAfter.toISOString(), LastUpdatedBefore: q.updatedBefore.toISOString(), MarketplaceId: this.config.marketplaceId };
    const r = await this.request<{ payload?: { ShipmentData?: { ShipmentId: string; ShipmentName?: string; ShipmentStatus?: string }[]; NextToken?: string } }>(
      "inboundV0", "GET", "/fba/inbound/v0/shipments", { query, failFast429: true },
    );
    return {
      shipments: (r.payload?.ShipmentData ?? []).map((x) => ({ shipmentId: x.ShipmentId, name: x.ShipmentName ?? null, status: x.ShipmentStatus ?? null })),
      nextToken: r.payload?.NextToken ?? null,
    };
  }

  /** A v0 shipment's items: QuantityShipped and QuantityReceived per SKU (getShipmentItemsByShipmentId). No retry on a 429. */
  async inboundV0Items(shipmentId: string): Promise<InboundV0Item[]> {
    const r = await this.request<{ payload?: { ItemData?: { SellerSKU?: string; FulfillmentNetworkSKU?: string; QuantityShipped?: number; QuantityReceived?: number }[] } }>(
      "inboundV0", "GET", `/fba/inbound/v0/shipments/${encodeURIComponent(shipmentId)}/items`, { query: { MarketplaceId: this.config.marketplaceId }, failFast429: true },
    );
    return (r.payload?.ItemData ?? []).map((i) => ({ fnsku: i.FulfillmentNetworkSKU ?? null, msku: i.SellerSKU ?? null, quantity: Number(i.QuantityShipped) || 0, received: Number(i.QuantityReceived) || 0 }));
  }

  /** A finished report's text (downloaded from Amazon's short-lived link, unzipped when it's gzipped). */
  async reportText(documentId: string): Promise<string> {
    const d = await this.request<{ url: string; compressionAlgorithm?: string }>("getReportDocument", "GET", `/reports/2021-06-30/documents/${documentId}`);
    const res = await this.fetchImpl(d.url);
    if (!res.ok) throw new SpApiError(`Report download ${res.status}`, res.status, undefined);
    const buf = Buffer.from(await res.arrayBuffer());
    const { gunzipSync } = await import("node:zlib");
    // Amazon's flat files are Latin-1 (Windows-1252) for the UK.
    return (d.compressionAlgorithm === "GZIP" ? gunzipSync(buf) : buf).toString("latin1");
  }

  /** A finished JSON report (Brand Analytics), parsed. */
  async reportJson(documentId: string): Promise<unknown> {
    const d = await this.request<{ url: string; compressionAlgorithm?: string }>("getReportDocument", "GET", `/reports/2021-06-30/documents/${documentId}`);
    const res = await this.fetchImpl(d.url);
    if (!res.ok) throw new SpApiError(`Report download ${res.status}`, res.status, undefined);
    const buf = Buffer.from(await res.arrayBuffer());
    const { gunzipSync } = await import("node:zlib");
    return JSON.parse((d.compressionAlgorithm === "GZIP" ? gunzipSync(buf) : buf).toString("utf8"));
  }

  /** A finished report read a piece at a time (for reports too big to hold: Top Search Terms), as UTF-8 text. */
  async reportStream(documentId: string, onText: (text: string) => void | Promise<void>): Promise<number> {
    const d = await this.request<{ url: string; compressionAlgorithm?: string }>("getReportDocument", "GET", `/reports/2021-06-30/documents/${documentId}`);
    const res = await this.fetchImpl(d.url);
    if (!res.ok || !res.body) throw new SpApiError(`Report download ${res.status}`, res.status, undefined);
    const { Readable } = await import("node:stream");
    const { createGunzip } = await import("node:zlib");
    const { StringDecoder } = await import("node:string_decoder");
    let src = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>) as NodeJS.ReadableStream;
    if (d.compressionAlgorithm === "GZIP") src = src.pipe(createGunzip());
    const dec = new StringDecoder("utf8");
    let bytes = 0;
    // Awaited, so a paced reader slows the download too (the socket waits). Nothing touches the disk.
    for await (const chunk of src as AsyncIterable<Buffer>) { bytes += chunk.length; await onText(dec.write(chunk)); }
    await onText(dec.end());
    return bytes;
  }

  /** Your FBA stock per SKU (fulfillable, inbound, reserved, unsellable), every page. */
  async fbaInventory(): Promise<{ sku: string; asin: string; fulfillable: number; inbound: number; reserved: number; unsellable: number; total: number }[]> {
    const out: { sku: string; asin: string; fulfillable: number; inbound: number; reserved: number; unsellable: number; total: number }[] = [];
    let next: string | undefined;
    do {
      type Summary = { asin: string; sellerSku: string; totalQuantity?: number; inventoryDetails?: {
        fulfillableQuantity?: number; inboundWorkingQuantity?: number; inboundShippedQuantity?: number; inboundReceivingQuantity?: number;
        reservedQuantity?: { totalReservedQuantity?: number }; unfulfillableQuantity?: { totalUnfulfillableQuantity?: number } } };
      const r = await this.request<{ payload?: { inventorySummaries?: Summary[] }; pagination?: { nextToken?: string } }>("inventory", "GET", "/fba/inventory/v1/summaries", {
        query: { details: "true", granularityType: "Marketplace", granularityId: this.config.marketplaceId, marketplaceIds: this.config.marketplaceId, ...(next ? { nextToken: next } : {}) },
      });
      for (const s of r.payload?.inventorySummaries ?? []) {
        const d = s.inventoryDetails ?? {};
        out.push({
          sku: s.sellerSku, asin: s.asin, fulfillable: d.fulfillableQuantity ?? 0,
          inbound: (d.inboundWorkingQuantity ?? 0) + (d.inboundShippedQuantity ?? 0) + (d.inboundReceivingQuantity ?? 0),
          reserved: d.reservedQuantity?.totalReservedQuantity ?? 0, unsellable: d.unfulfillableQuantity?.totalUnfulfillableQuantity ?? 0, total: s.totalQuantity ?? 0,
        });
      }
      next = r.pagination?.nextToken;
    } while (next);
    return out;
  }

  /** Catalog lookup by EAN. Every ASIN an EAN maps to is returned. */
  async catalogByEans(eans: string[]): Promise<Map<string, CatalogMatch[]>> {
    return (await this.lookupEans(eans)).matches;
  }

  private async searchCatalog(identifiersType: LookupAttempt["identifiersType"], codes: string[], pageToken?: string) {
    return this.request<{ items?: unknown[]; numberOfResults?: number; pagination?: { nextToken?: string } }>(
      "catalog", "GET", "/catalog/2022-04-01/items", {
        query: {
          identifiers: codes.join(","),
          identifiersType,
          marketplaceIds: this.config.marketplaceId,
          includedData: "summaries,attributes,dimensions,identifiers,relationships,salesRanks,classifications,productTypes,images",
          pageSize: "20",
          ...(pageToken ? { pageToken } : {}),
        },
      },
    );
  }

  /**
   * Resolve EANs to catalog items, with a trace per EAN. Every pass is batched and items are
   * attributed by their identifiers, so a miss costs a fraction of a request:
   *
   * 1. EANs, 20 per request, following nextToken.
   * 2. Where a batch came back truncated (Amazon reports more results than it returns, and
   *    sometimes gives no token), its unmatched EANs again, 5 per request.
   * 3. Still unmatched: the GTIN-14 form, 20 per request; then UPC for codes of 12 digits or
   *    fewer, 20 per request.
   */
  async lookupEans(eans: string[]): Promise<{ matches: Map<string, CatalogMatch[]>; traces: Map<string, LookupTrace> }> {
    const matches = new Map<string, CatalogMatch[]>();
    const traces = new Map<string, LookupTrace>(eans.map((e) => [e, { outcome: "search_miss", attempts: [] }]));
    const lastRaw = new Map<string, unknown>();
    const add = (ean: string, item: CatalogMatch) => {
      const list = matches.get(ean) ?? [];
      if (!list.some((x) => x.asin === item.asin)) list.push(item);
      matches.set(ean, list);
    };

    /** One batched pass: `codes` maps each EAN to the identifier sent for it. */
    const pass = async (type: LookupAttempt["identifiersType"], batch: { ean: string; code: string }[], size: number) => {
      const truncated: string[] = [];
      for (let i = 0; i < batch.length; i += size) {
        const chunk = batch.slice(i, i + size);
        const found = new Map<string, number>();
        let total: number | undefined, returned = 0, token: string | undefined, error: string | undefined, lastPage: unknown;
        try {
          for (let page = 0; page < 5; page++) {
            const res = await this.searchCatalog(type, chunk.map((c) => c.code), token);
            total = res.numberOfResults;
            returned += res.items?.length ?? 0;
            lastPage = res;
            for (const raw of res.items ?? []) {
              const item = parseCatalogItem(raw, this.config.marketplaceId);
              for (const { ean, code } of chunk) {
                if (item.eans.some((e) => sameGtin(e, code) || sameGtin(e, ean))) {
                  add(ean, item);
                  found.set(ean, (found.get(ean) ?? 0) + 1);
                }
              }
            }
            token = res.pagination?.nextToken;
            if (!token) break;
          }
        } catch (e) {
          error = (e as Error).message;
          lastPage = { error, body: (e as SpApiError).body };
        }
        const label = chunk.length === 1 ? chunk[0].code : `batch of ${chunk.length}`;
        for (const { ean } of chunk) {
          traces.get(ean)!.attempts.push({ identifiersType: type, code: label, items: found.get(ean) ?? 0, total, ...(error ? { error } : {}) });
          if (!found.has(ean)) lastRaw.set(ean, lastPage);
        }
        if (!error && total != null && total > returned) truncated.push(...chunk.map((c) => c.ean).filter((e) => !found.has(e)));
      }
      return truncated;
    };

    const unmatched = () => eans.filter((e) => !matches.has(e));
    const bare = (e: string) => e.replace(/\D/g, "").replace(/^0+/, "");

    const truncated = await pass("EAN", eans.map((ean) => ({ ean, code: ean })), 20);
    const cut = truncated.filter((e) => !matches.has(e));
    if (cut.length) {
      const still = await pass("EAN", cut.map((ean) => ({ ean, code: bare(ean).padStart(13, "0") })), 5);
      // Five EANs can still overflow a page; those few go one at a time.
      if (still.length) await pass("EAN", still.filter((e) => !matches.has(e)).map((ean) => ({ ean, code: bare(ean).padStart(13, "0") })), 1);
    }
    await pass("GTIN", unmatched().filter((e) => bare(e).length <= 14).map((ean) => ({ ean, code: bare(ean).padStart(14, "0") })), 20);
    await pass("UPC", unmatched().filter((e) => bare(e).length <= 12).map((ean) => ({ ean, code: bare(ean).padStart(12, "0") })), 20);

    for (const ean of eans) {
      const trace = traces.get(ean)!;
      if (matches.has(ean)) {
        trace.outcome = "matched";
        continue;
      }
      // A miss counts only if Amazon answered the last query for it; otherwise it's an API error.
      trace.outcome = trace.attempts.at(-1)?.error ? "api_error" : "search_miss";
      trace.raw = JSON.stringify(lastRaw.get(ean) ?? null).slice(0, 1500);
      console.log(`[catalog] ${ean} ${trace.outcome}: ${JSON.stringify(trace.attempts)} raw=${trace.raw}`);
    }
    return { matches, traces };
  }

  /** Full catalog items by ASIN, 20 per request (an ASIN check). ASINs Amazon doesn't know are absent. */
  async catalogByAsins(asins: string[]): Promise<Map<string, CatalogMatch>> {
    const out = new Map<string, CatalogMatch>();
    const unique = [...new Set(asins)];
    for (let i = 0; i < unique.length; i += 20) {
      const chunk = unique.slice(i, i + 20);
      const res = await this.request<{ items?: unknown[] }>("catalog", "GET", "/catalog/2022-04-01/items", {
        query: {
          identifiers: chunk.join(","), identifiersType: "ASIN", marketplaceIds: this.config.marketplaceId,
          includedData: "summaries,attributes,dimensions,identifiers,relationships,salesRanks,classifications,productTypes,images", pageSize: "20",
        },
      });
      for (const raw of res.items ?? []) {
        const item = parseCatalogItem(raw, this.config.marketplaceId);
        if (item.asin) out.set(item.asin.toUpperCase(), item);
      }
    }
    return out;
  }

  /** Main image per ASIN (catalog search by ASIN, 20 per request). null when Amazon has none. */
  async imagesByAsins(asins: string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    const unique = [...new Set(asins)];
    for (let i = 0; i < unique.length; i += 20) {
      const chunk = unique.slice(i, i + 20);
      const res = await this.request<{ items?: unknown[] }>("catalog", "GET", "/catalog/2022-04-01/items", {
        query: { identifiers: chunk.join(","), identifiersType: "ASIN", marketplaceIds: this.config.marketplaceId, includedData: "images", pageSize: "20" },
      });
      for (const a of chunk) out.set(a, null);
      for (const raw of res.items ?? []) {
        const item = parseCatalogItem(raw, this.config.marketplaceId);
        if (item.asin) out.set(item.asin, item.imageUrl);
      }
    }
    return out;
  }

  /**
   * getMyFeesEstimateForASIN — Amazon's fee for one ASIN at a price, FBA. Amazon returns
   * intermittent "ServerError" results with HTTP 200, so those are asked again.
   */
  async getMyFeesEstimate(asin: string, price: number): Promise<FeesEstimate> {
    let result: FeesEstimate;
    for (let attempt = 0; ; attempt++) {
      const res = await this.request<{ payload?: { FeesEstimateResult?: unknown } }>(
        "feesSingle",
        "POST",
        `/products/fees/v0/items/${encodeURIComponent(asin)}/feesEstimate`,
        { body: { FeesEstimateRequest: this.feesRequest(asin, price) } },
      );
      result = parseFeesEstimate(res.payload?.FeesEstimateResult, asin);
      if (!result.retryable || attempt >= FEE_RETRIES) return result;
      await this.sleep(1000 * (attempt + 1));
    }
  }

  /** getMyFeesEstimates — up to 20 ASIN/price pairs per call; ServerError items are asked again. */
  async getMyFeesEstimates(items: { asin: string; price: number }[]): Promise<FeesEstimate[]> {
    const out: FeesEstimate[] = new Array(items.length);
    let todo = items.map((item, index) => ({ ...item, index }));
    for (let attempt = 0; todo.length; attempt++) {
      const retry: typeof todo = [];
      for (let i = 0; i < todo.length; i += 20) {
        const chunk = todo.slice(i, i + 20);
        const res = await this.request<unknown[]>("feesBatch", "POST", "/products/fees/v0/feesEstimate", {
          body: chunk.map(({ asin, price }) => ({
            FeesEstimateRequest: this.feesRequest(asin, price),
            IdType: "ASIN",
            IdValue: asin,
          })),
        });
        chunk.forEach((item, j) => {
          const r = parseFeesEstimate(res?.[j], item.asin);
          out[item.index] = r;
          if (r.retryable && attempt < FEE_RETRIES) retry.push(item);
        });
      }
      todo = retry;
      if (todo.length) await this.sleep(1000 * (attempt + 1));
    }
    return out;
  }

  private feesRequest(asin: string, price: number) {
    return {
      MarketplaceId: this.config.marketplaceId,
      IsAmazonFulfilled: true,
      PriceToEstimateFees: { ListingPrice: { CurrencyCode: "GBP", Amount: Math.round(price * 100) / 100 } },
      Identifier: `ws-${asin}-${Math.round(price * 100)}`,
    };
  }

  /** getListingsRestrictions — whether this seller account can list the ASIN new. */
  async getListingsRestrictions(asin: string): Promise<Restriction> {
    if (!this.config.sellerId) {
      return { asin, status: "unknown", reasons: [{ code: "NO_SELLER_ID", message: "Set SPAPI_SELLER_ID to check gating", links: [] }] };
    }
    const res = await this.request<{ restrictions?: unknown[] }>("restrictions", "GET", "/listings/2021-08-01/restrictions", {
      query: {
        asin,
        sellerId: this.config.sellerId,
        marketplaceIds: this.config.marketplaceId,
        conditionType: "new_new",
        reasonLocale: "en_GB",
      },
    });
    return parseRestrictions(asin, res.restrictions ?? []);
  }

  /** getCompetitivePricing — current Buy Box and offer count, up to 20 ASINs per call. */
  /**
   * Who sells each listing now (new condition), 20 ASINs a request: whether Amazon holds an
   * offer, how many offers are FBA, and the Buy Box. Free, and enough to rule rows out
   * before any Keepa token.
   */
  async getItemOffersBatch(asins: string[]): Promise<Map<string, ListingOffers>> {
    const out = new Map<string, ListingOffers>();
    for (let i = 0; i < asins.length; i += 20) {
      const chunk = asins.slice(i, i + 20);
      const res = await this.request<{ responses?: unknown[] }>("offersBatch", "POST", "/batches/products/pricing/v0/itemOffers", {
        body: {
          requests: chunk.map((asin) => ({
            uri: `/products/pricing/v0/items/${asin}/offers`, method: "GET",
            MarketplaceId: this.config.marketplaceId, ItemCondition: "New", CustomerType: "Consumer",
          })),
        },
      });
      for (const o of parseItemOffers(res.responses ?? [])) out.set(o.asin, o);
    }
    return out;
  }

  /**
   * Every New offer on up to 20 ASINs, raw (getItemOffersBatch, read-only), for the listing watch.
   * A whole-batch 429 is retried with backoff by request(); entries Amazon throttled inside the
   * batch come back in `throttled` for the caller to try again later, other failures in `failed`.
   */
  async itemOffersRaw(asins: string[]): Promise<{ payloads: Map<string, unknown>; throttled: string[]; failed: { asin: string; error: string }[] }> {
    const chunk = asins.slice(0, 20);
    const res = await this.request<{ responses?: { status?: { statusCode?: number; reasonPhrase?: string }; body?: { payload?: { ASIN?: string }; errors?: { message?: string }[] }; request?: { Asin?: string; uri?: string } }[] }>(
      "offersBatch", "POST", "/batches/products/pricing/v0/itemOffers", {
        body: {
          requests: chunk.map((asin) => ({
            uri: `/products/pricing/v0/items/${asin}/offers`, method: "GET",
            MarketplaceId: this.config.marketplaceId, ItemCondition: "New", CustomerType: "Consumer",
          })),
        },
      });
    const out = { payloads: new Map<string, unknown>(), throttled: [] as string[], failed: [] as { asin: string; error: string }[] };
    const seen = new Set<string>();
    (res.responses ?? []).forEach((r, i) => {
      const fromUri = r.request?.uri?.match(/items\/([A-Z0-9]{10})\//)?.[1];
      const asin = r.body?.payload?.ASIN ?? r.request?.Asin ?? fromUri ?? chunk[i];
      if (!asin) return;
      seen.add(asin);
      const code = r.status?.statusCode ?? 200;
      if (code === 429) out.throttled.push(asin);
      else if (code >= 300 || !r.body?.payload) out.failed.push({ asin, error: `${code}${r.body?.errors?.[0]?.message ? `: ${r.body.errors[0].message}` : r.status?.reasonPhrase ? `: ${r.status.reasonPhrase}` : ""}` });
      else out.payloads.set(asin, r.body.payload);
    });
    // An ASIN Amazon left out of the answer is tried again too.
    for (const a of chunk) if (!seen.has(a)) out.throttled.push(a);
    return out;
  }

  /**
   * Competitive summary for up to 20 ASINs (Product Pricing v2022-05-01 getCompetitiveSummary, read-only): featured offer,
   * up to 20 lowest New offers, reference prices (WasPrice…). A 429 on the whole batch is thrown at once (failFast429) so
   * the caller backs off; each ASIN's own status comes back in its response.
   * Source: developer-docs.amazon.com/sp-api/reference/getcompetitivesummary (read 13 Dec 2026). @amazon-rule api.pricing-competitive-summary
   */
  async competitiveSummary(asins: string[]): Promise<{ responses?: { status?: { statusCode?: number; reasonPhrase?: string }; body?: unknown }[] }> {
    if (asins.length > 20) throw new Error("getCompetitiveSummary takes at most 20 ASINs a request");
    return this.request("competitiveSummary", "POST", "/batches/products/pricing/2022-05-01/items/competitiveSummary", {
      failFast429: true,
      body: {
        requests: asins.map((asin) => ({
          asin, marketplaceId: this.config.marketplaceId, includedData: ["featuredBuyingOptions", "referencePrices", "lowestPricedOffers"],
          lowestPricedOffersInputs: [{ itemCondition: "New", offerType: "Consumer" }],
          method: "GET", uri: "/products/pricing/2022-05-01/items/competitiveSummary",
        })),
      },
    });
  }

  /** One ASIN's New offers (Product Pricing v0 getItemOffers, read-only): the fallback when the batch call fails for it. @amazon-rule api.pricing-item-offers-v0 */
  async itemOffersV0(asin: string): Promise<unknown> {
    const r = await this.request<{ payload?: unknown }>("itemOffers", "GET", `/products/pricing/v0/items/${encodeURIComponent(asin)}/offers`, {
      failFast429: true, query: { MarketplaceId: this.config.marketplaceId, ItemCondition: "New", CustomerType: "Consumer" },
    });
    return r.payload ?? null;
  }

  /** Raw catalog items for up to 20 ASINs (searchCatalogItems: summaries, images, salesRanks, relationships). @amazon-rule api.catalog-items */
  async catalogItemsRaw(asins: string[]): Promise<unknown[]> {
    if (asins.length > 20) throw new Error("searchCatalogItems takes at most 20 identifiers a request");
    const res = await this.request<{ items?: unknown[] }>("catalog", "GET", "/catalog/2022-04-01/items", {
      query: { identifiers: asins.join(","), identifiersType: "ASIN", marketplaceIds: this.config.marketplaceId, includedData: "summaries,images,salesRanks,relationships", pageSize: "20" },
    });
    return res.items ?? [];
  }

  /** Your listing for a SKU (getListingsItem, read-only): summaries, attributes, issues, offers. Null when Amazon has none (404). */
  async listingsItem(sku: string): Promise<unknown | null> {
    const seller = this.config.sellerId;
    if (!seller) throw new Error("SPAPI_SELLER_ID isn't set");
    try {
      return await this.request("listingsItem", "GET", `/listings/2021-08-01/items/${encodeURIComponent(seller)}/${encodeURIComponent(sku)}`, {
        query: { marketplaceIds: this.config.marketplaceId, includedData: "summaries,attributes,issues,offers", issueLocale: "en_GB" },
      });
    } catch (e) {
      if (e instanceof SpApiError && e.status === 404) return null;
      throw e;
    }
  }

  /**
   * Change your listing (patchListingsItem). VALIDATION_PREVIEW checks it with Amazon and changes
   * nothing; without a mode it's the real submission. Only the Listing optimiser's Send to Amazon calls it.
   */
  async patchListingsItem(sku: string, body: unknown, opts: { mode?: "VALIDATION_PREVIEW" } = {}): Promise<{ sku?: string; status?: string; submissionId?: string; issues?: { code?: string; message?: string; severity?: string; attributeNames?: string[] }[] }> {
    const seller = this.config.sellerId;
    if (!seller) throw new Error("SPAPI_SELLER_ID isn't set");
    return this.request("listingsPatch", "PATCH", `/listings/2021-08-01/items/${encodeURIComponent(seller)}/${encodeURIComponent(sku)}`, {
      query: { marketplaceIds: this.config.marketplaceId, issueLocale: "en_GB", ...(opts.mode ? { mode: opts.mode } : {}) }, body,
    });
  }

  /** A product type's JSON Schema (getDefinitionsProductType, then the schema document it links to). Read-only. */
  async productTypeSchema(productType: string): Promise<{ schema: unknown; version: string | null }> {
    const def = await this.request<{ schema?: { link?: { resource?: string } }; productTypeVersion?: { version?: string } }>("definitions", "GET", `/definitions/2020-09-01/productTypes/${encodeURIComponent(productType)}`, {
      query: { marketplaceIds: this.config.marketplaceId, requirements: "LISTING", locale: "en_GB" },
    });
    const link = def.schema?.link?.resource;
    if (!link) throw new Error(`No schema link for product type ${productType}`);
    const res = await this.fetchImpl(link);
    if (!res.ok) throw new SpApiError(`Product type schema ${productType}: ${res.status}`, res.status);
    return { schema: await res.json(), version: def.productTypeVersion?.version ?? null };
  }

  /** Whether A+ content is published for an ASIN (searchContentPublishRecords); null when the account can't read A+ (403). */
  async aplusPublished(asin: string): Promise<boolean | null> {
    try {
      const r = await this.request<{ publishRecordList?: unknown[] }>("aplus", "GET", "/aplus/2020-11-01/contentPublishRecords", { query: { marketplaceId: this.config.marketplaceId, asin } });
      return (r.publishRecordList ?? []).length > 0;
    } catch (e) {
      if (e instanceof SpApiError && (e.status === 403 || e.status === 404 || e.status === 400)) return null;
      throw e;
    }
  }

  /** One catalog item (getCatalogItem, read-only): summaries, attributes, images, classifications, product types. Null on 404. */
  async catalogItem(asin: string): Promise<unknown | null> {
    try {
      return await this.request("catalogItem", "GET", `/catalog/2022-04-01/items/${encodeURIComponent(asin)}`, {
        query: { marketplaceIds: this.config.marketplaceId, includedData: "summaries,attributes,images,classifications,productTypes" },
      });
    } catch (e) {
      if (e instanceof SpApiError && e.status === 404) return null;
      throw e;
    }
  }

  async getCompetitivePricing(asins: string[]): Promise<Map<string, CompetitivePrice>> {
    const out = new Map<string, CompetitivePrice>();
    for (let i = 0; i < asins.length; i += 20) {
      const chunk = asins.slice(i, i + 20);
      const res = await this.request<{ payload?: unknown[] }>("pricing", "GET", "/products/pricing/v0/competitivePrice", {
        query: { MarketplaceId: this.config.marketplaceId, Asins: chunk.join(","), ItemType: "Asin" },
      });
      for (const p of parseCompetitivePricing(res.payload ?? [])) out.set(p.asin, p);
    }
    return out;
  }
}

/** Amazon.co.uk's own seller ID. */
const AMAZON_UK_SELLER_ID = "A3P5ROKL5A1OLE";

/** Batch getItemOffers responses into who's selling each ASIN; failed entries are left out. */
export function parseItemOffers(responses: unknown[]): ListingOffers[] {
  const out: ListingOffers[] = [];
  for (const r of responses as { status?: { statusCode?: number }; body?: { payload?: Record<string, unknown> } }[]) {
    const p = r.body?.payload as {
      ASIN?: string;
      Summary?: { TotalOfferCount?: number; NumberOfOffers?: { condition?: string; fulfillmentChannel?: string; OfferCount?: number }[]; BuyBoxPrices?: { condition?: string; LandedPrice?: { Amount?: number } }[] };
      Offers?: { SellerId?: string; IsBuyBoxWinner?: boolean }[];
    } | undefined;
    if (!p?.ASIN || (r.status?.statusCode && r.status.statusCode >= 300)) continue;
    const s = p.Summary ?? {};
    const isNew = (c?: string) => !c || c.toLowerCase() === "new";
    const fba = (s.NumberOfOffers ?? []).filter((n) => isNew(n.condition) && n.fulfillmentChannel === "Amazon").reduce((a, n) => a + (n.OfferCount ?? 0), 0);
    const bb = (s.BuyBoxPrices ?? []).find((b) => isNew(b.condition))?.LandedPrice?.Amount;
    out.push({
      asin: p.ASIN,
      amazon: (p.Offers ?? []).some((o) => o.SellerId === AMAZON_UK_SELLER_ID),
      fbaOffers: s.NumberOfOffers ? fba : null,
      totalOffers: s.TotalOfferCount ?? null,
      buyBox: bb != null ? Number(bb) : null,
      buyBoxSellerId: (p.Offers ?? []).find((o) => o.IsBuyBoxWinner)?.SellerId ?? null,
    });
  }
  return out;
}

/** Identifier variants to try, one at a time, for an EAN a batch didn't resolve. */
export function lookupCandidates(ean: string): [LookupAttempt["identifiersType"], string][] {
  const digits = ean.replace(/\D/g, "");
  const bare = digits.replace(/^0+/, "");
  if (!bare) return [];
  const out: [LookupAttempt["identifiersType"], string][] = [];
  if (bare.length <= 13) out.push(["EAN", bare.padStart(13, "0")]);
  if (bare.length <= 12) out.push(["UPC", bare.padStart(12, "0")]);
  if (bare.length <= 14) out.push(["GTIN", bare.padStart(14, "0")]);
  return out;
}

/** EAN-13, UPC-12 and GTIN-14 of the same item differ only by leading zeros. */
export function sameGtin(a: string, b: string): boolean {
  const n = (s: string) => s.replace(/\D/g, "").replace(/^0+/, "");
  return n(a) === n(b) && n(a) !== "";
}

let shared: SpApiClient | null | undefined;
/** The process-wide client, or null when SP-API credentials aren't configured. */
export function getSpApi(): SpApiClient | null {
  if (shared === undefined) {
    const cfg = spApiConfigFromEnv();
    shared = cfg ? new SpApiClient(cfg) : null;
  }
  return shared;
}
