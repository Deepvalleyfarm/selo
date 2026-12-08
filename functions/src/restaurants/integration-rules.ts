/**
 * Restaurant Phase 6 — Enterprise Integrations Centre: pure rules (no I/O, unit-tested).
 *
 * One standard contract for every external system ("adapter"): SeloNaChipa emits order/menu events and accepts
 * menu/stock/order-status updates; each integration only differs in where it sends, how it authenticates and how
 * fields are mapped. There is no per-vendor order engine. No third-party POS is listed as supported until a tested
 * adapter exists — restaurants use the Custom API builder, the SeloNaChipa POS contract, or file import meanwhile.
 */

/* ---------------------------------------------------------------- catalogue */

export type Category = "pos" | "inventory" | "accounting" | "payments" | "delivery" | "crm" | "erp" | "ordering" | "custom";
export const CATEGORY_LABEL: Record<Category, string> = {
  pos: "Restaurant POS systems", inventory: "Inventory management", accounting: "Accounting and finance", payments: "Payment providers",
  delivery: "Delivery and courier platforms", crm: "Customer relationship management", erp: "Enterprise resource planning",
  ordering: "External ordering channels", custom: "Custom API integrations",
};

export type ConnectorId = "custom_api" | "selo_pos_contract" | "menu_file_import";
export interface Connector { id: ConnectorId; name: string; categories: Category[]; status: "available"; summary: string; methods: string[]; limits: string }
/** Connectors that are implemented and tested. Vendor-specific POS adapters are added here only once proven. */
export const CONNECTORS: Connector[] = [
  { id: "selo_pos_contract", name: "SeloNaChipa POS contract", categories: ["pos", "inventory", "ordering", "erp"], status: "available",
    summary: "Your POS (or its vendor) implements our published webhook contract: we send signed order events, it sends menu, stock and order-status updates back.",
    methods: ["Signed webhooks out (orders)", "Signed webhooks in (menu, stock, order status)"],
    limits: "Needs your POS vendor or IT team to support HTTPS webhooks. Field names are fixed by the contract." },
  { id: "custom_api", name: "Custom REST API", categories: ["pos", "inventory", "accounting", "crm", "erp", "delivery", "ordering", "custom"], status: "available",
    summary: "Point SeloNaChipa at any HTTPS JSON API: choose endpoints, authentication and map our fields to theirs without code.",
    methods: ["Outbound calls per event", "Signed webhooks in", "Field, product, branch and status mapping"],
    limits: "JSON over HTTPS only. Public internet addresses only (no private networks). No custom code runs on our servers." },
  { id: "menu_file_import", name: "Menu file import (CSV)", categories: ["pos", "inventory"], status: "available",
    summary: "For systems without an API: export prices and availability from your POS as CSV and upload them here.",
    methods: ["CSV upload: external id, name, price, available"],
    limits: "Updates existing menu items (prices and availability); it doesn't create new items or receive orders." },
];
/** Named systems restaurants ask for, shown as "not yet supported" with the route that works today. */
export const REQUESTED_SYSTEMS = ["Lightspeed", "Square", "Toast", "Loyverse", "Odoo", "Sage", "QuickBooks", "Xero", "Uber Eats", "Bolt Food"];

/* ---------------------------------------------------------------- configuration */

export const EVENT_TYPES = ["order.paid", "order.accepted", "order.rejected", "order.preparing", "order.ready", "order.collected", "order.picked_up",
  "order.delivered", "order.cancelled", "order.refunded", "menu.updated"] as const;
export type EventType = typeof EVENT_TYPES[number];
export const INBOUND_TYPES = ["menu.upsert", "stock.update", "order.status"] as const;
export type InboundType = typeof INBOUND_TYPES[number];

export type AuthMethod = "none" | "api_key_header" | "bearer" | "basic" | "oauth2_client_credentials";
export interface Endpoint { method: "GET" | "POST" | "PUT" | "PATCH"; path: string }
export interface IntegrationConfig {
  connector: ConnectorId; name: string; env: "test" | "production";
  baseUrl: string; auth: AuthMethod; apiKeyHeader?: string; tokenUrl?: string;
  headers: Record<string, string>;
  endpoints: Partial<Record<EventType | "health", Endpoint>>;
  events: EventType[];
  fieldMap: Record<string, string>;          // external path → SeloNaChipa path, e.g. "order.ref" → "orderId"
  productMap: Record<string, string>;        // external product id → listing id
  branchMap: Record<string, string>;         // external branch id → branch id
  orderStatusMap: Record<string, string>;    // external status → SeloNaChipa action (accept | preparing | ready | reject)
  paymentStatusMap: Record<string, string>;  // SeloNaChipa payment status → external value
  retry: { maxAttempts: number };
  syncMinutes: number;
  credentialExpiresAt?: number | null;
}

const HEADER_RE = /^[A-Za-z0-9-]{1,60}$/;
const FORBIDDEN_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding", "cookie", "authorization", "x-forwarded-for", "x-real-ip"]);
const PATH_RE = /^\/[A-Za-z0-9\-._~/{}%:@!$&'()*+,;=]*$/;
const MAP_KEY_RE = /^[A-Za-z0-9_.\[\]-]{1,80}$/;

export function cleanConfig(raw: any): { config?: IntegrationConfig; problem?: string } {
  const r = raw ?? {};
  const connector = CONNECTORS.find((c) => c.id === r.connector)?.id;
  if (!connector) return { problem: "Choose a supported connector." };
  const name = String(r.name ?? "").trim().slice(0, 60);
  if (name.length < 3) return { problem: "Give the integration a name." };
  const env = r.env === "production" ? "production" : "test";
  const auth: AuthMethod = (["none", "api_key_header", "bearer", "basic", "oauth2_client_credentials"] as const).includes(r.auth) ? r.auth : "none";
  let baseUrl = "";
  if (connector !== "menu_file_import") {
    const p = urlProblem(String(r.baseUrl ?? ""));
    if (p) return { problem: p };
    baseUrl = String(r.baseUrl).replace(/\/+$/, "");
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers ?? {})) {
    if (!HEADER_RE.test(k) || FORBIDDEN_HEADERS.has(k.toLowerCase())) return { problem: `The header "${k}" isn't allowed.` };
    if (/[\r\n]/.test(String(v))) return { problem: `The header "${k}" has an invalid value.` };
    headers[k] = String(v).slice(0, 300);
  }
  if (Object.keys(headers).length > 10) return { problem: "Use at most 10 custom headers." };
  const endpoints: IntegrationConfig["endpoints"] = {};
  for (const [k, v] of Object.entries(r.endpoints ?? {})) {
    if (![...EVENT_TYPES, "health"].includes(k as any)) continue;
    const e = v as any; if (!e?.path) continue;
    if (!PATH_RE.test(String(e.path)) || String(e.path).includes("..")) return { problem: `The path for ${k} isn't valid. It must start with "/".` };
    // Events are always sent with a body; the health check may be a GET.
    const allowed = k === "health" ? ["GET", "POST"] : ["POST", "PUT", "PATCH"];
    endpoints[k as EventType] = { method: allowed.includes(e.method) ? e.method : (k === "health" ? "GET" : "POST"), path: String(e.path).slice(0, 200) };
  }
  const events = (Array.isArray(r.events) ? r.events : []).filter((e: any) => (EVENT_TYPES as readonly string[]).includes(e)) as EventType[];
  const cleanMap = (m: any, label: string, max = 2000): Record<string, string> | string => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(m ?? {})) {
      if (!MAP_KEY_RE.test(k) || String(v).length > 120) return `A ${label} entry ("${k}") isn't valid.`;
      out[k] = String(v);
    }
    return Object.keys(out).length > max ? `Too many ${label} entries.` : out;
  };
  const maps: Record<string, Record<string, string>> = {};
  for (const [k, label] of [["fieldMap", "field mapping"], ["productMap", "product mapping"], ["branchMap", "branch mapping"], ["orderStatusMap", "order status mapping"], ["paymentStatusMap", "payment status mapping"]] as const) {
    const m = cleanMap(r[k], label); if (typeof m === "string") return { problem: m }; maps[k] = m;
  }
  for (const a of Object.values(maps.orderStatusMap)) if (!["accept", "preparing", "ready", "reject"].includes(a)) return { problem: `Order status mapping can only lead to accept, preparing, ready or reject (got "${a}").` };
  const config: IntegrationConfig = {
    connector, name, env, baseUrl, auth, apiKeyHeader: auth === "api_key_header" ? (HEADER_RE.test(String(r.apiKeyHeader ?? "")) ? String(r.apiKeyHeader) : "X-API-Key") : undefined,
    tokenUrl: auth === "oauth2_client_credentials" ? String(r.tokenUrl ?? "") : undefined,
    headers, endpoints, events, fieldMap: maps.fieldMap, productMap: maps.productMap, branchMap: maps.branchMap, orderStatusMap: maps.orderStatusMap,
    paymentStatusMap: maps.paymentStatusMap, retry: { maxAttempts: Math.min(10, Math.max(1, Number(r.retry?.maxAttempts) || 6)) },
    syncMinutes: Math.min(1440, Math.max(5, Number(r.syncMinutes) || 15)), credentialExpiresAt: Number(r.credentialExpiresAt) > 0 ? Number(r.credentialExpiresAt) : null,
  };
  // Optional fields left unset are dropped (stored documents can't hold undefined).
  return { config: JSON.parse(JSON.stringify(config)) };
}

/* ---------------------------------------------------------------- outbound network safety (SSRF) */

/** URL rules before any DNS lookup: HTTPS, standard ports, no credentials, no IP literals of private ranges, no local names. */
export function urlProblem(u: string): string | null {
  let url: URL;
  try { url = new URL(u); } catch { return "Enter the full API address, starting with https://"; }
  if (url.protocol !== "https:") return "The API address must use https://";
  if (url.username || url.password) return "Don't put usernames or passwords in the address; use the authentication step.";
  if (url.port && !["443", "8443"].includes(url.port)) return "Only ports 443 and 8443 are allowed.";
  const h = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h.includes(".") || /\.(local|internal|localhost|lan|home|corp)$/.test(h) || h === "localhost") return "Use a public internet address.";
  if (/^[\d.]+$/.test(h) || h.includes(":")) { if (blockedIp(h)) return "That address is on a private or reserved network."; }
  return null;
}

/** True for loopback, private, link-local, CGNAT, multicast, reserved and cloud-metadata addresses (IPv4 and IPv6). */
export function blockedIp(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (v.includes(":")) {
    if (v === "::" || v === "::1") return true;
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v); if (m) return blockedIp(m[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff|2001:db8|64:ff9b)/.test(v);
  }
  const p = v.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

/* ---------------------------------------------------------------- field mapping (no code execution) */

/** Reads "a.b[0].c" from an object. */
export function getPath(o: any, path: string): unknown {
  return path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean).reduce((x, k) => (x == null ? undefined : x[k]), o);
}
/** Writes "a.b[0].c" into an object, creating containers. */
export function setPath(o: any, path: string, value: unknown) {
  const keys = path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
  let cur = o;
  keys.forEach((k, i) => {
    if (["__proto__", "constructor", "prototype"].includes(k)) throw new Error("unsafe key");
    if (i === keys.length - 1) { cur[k] = value; return; }
    if (cur[k] == null || typeof cur[k] !== "object") cur[k] = /^\d+$/.test(keys[i + 1]) ? [] : {};
    cur = cur[k];
  });
  return o;
}

/** The SeloNaChipa standard event body every adapter starts from (versioned contract). */
export interface StandardOrder {
  orderId: string; status: string; paymentStatus: string; paymentRef: string | null; fulfilment: string; branchId: string | null; externalBranchId: string | null;
  createdAt: string; customer: { firstName: string }; notes: string | null;
  items: { listingId: string; externalProductId: string | null; title: string; qty: number; unitNgwee: number; lineNgwee: number; modifiers: string[] }[];
  totals: { foodNgwee: number; deliveryNgwee: number; serviceFeeNgwee: number; processingFeeNgwee: number; totalNgwee: number; currency: string };
}

export function invert(m: Record<string, string>) { return Object.fromEntries(Object.entries(m).map(([k, v]) => [v, k])); }

export function standardOrder(o: any, id: string, c: Pick<IntegrationConfig, "productMap" | "branchMap" | "paymentStatusMap">): StandardOrder {
  const prod = invert(c.productMap), branch = invert(c.branchMap);
  const pay = o.paymentStatus === "PAID" || ["ESCROW_LOCKED", "BROADCASTING", "RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE", "DELIVERED", "COMPLETED"].includes(o.state) ? "PAID"
    : o.state === "REFUNDED" ? "REFUNDED" : "PENDING";
  return {
    orderId: id, status: o.kitchen?.status ?? o.state, paymentStatus: c.paymentStatusMap[pay] ?? pay, paymentRef: o.paidRef ?? null, fulfilment: o.fulfilment ?? "delivery",
    branchId: o.branchId ?? null, externalBranchId: o.branchId ? branch[o.branchId] ?? null : null,
    createdAt: new Date(o.createdMs ?? Date.now()).toISOString(), customer: { firstName: String(o.buyerName ?? "").split(" ")[0] || "Customer" }, notes: o.instructions ?? null,
    items: (o.items ?? []).map((i: any) => ({ listingId: i.listingId, externalProductId: prod[i.listingId] ?? null, title: i.title, qty: i.qty, unitNgwee: i.unitNgwee ?? 0,
      lineNgwee: i.lineNgwee ?? 0, modifiers: i.mods ?? [] })),
    totals: { foodNgwee: o.goodsNgwee ?? 0, deliveryNgwee: o.deliveryNgwee ?? 0, serviceFeeNgwee: o.serviceFeeNgwee ?? 0, processingFeeNgwee: o.processingFeeNgwee ?? 0,
      totalNgwee: o.totalNgwee ?? 0, currency: String(o.currency ?? "ZMW") },
  };
}

/**
 * Builds the body sent to the external system: the standard event, reshaped by the field map
 * (external path ← SeloNaChipa path). With no field map the standard body is sent unchanged.
 */
export function mapOutbound(event: { id: string; type: string; data: Record<string, unknown> }, fieldMap: Record<string, string>) {
  const standard = { id: event.id, type: event.type, version: "2026-12-01", data: event.data };
  if (!Object.keys(fieldMap).length) return standard;
  const out: Record<string, unknown> = {};
  for (const [ext, ours] of Object.entries(fieldMap)) {
    const v = ours.startsWith("=") ? ours.slice(1) : getPath(standard, ours);   // "=value" sets a constant
    if (v !== undefined) setPath(out, ext, v);
  }
  return out;
}

/** Turns an inbound order-status message into a kitchen action, through the restaurant's status map. */
export function inboundAction(externalStatus: string, map: Record<string, string>): "accept" | "preparing" | "ready" | "reject" | null {
  const a = map[externalStatus] ?? map[externalStatus.toLowerCase()];
  return a === "accept" || a === "preparing" || a === "ready" || a === "reject" ? a : null;
}

/* ---------------------------------------------------------------- CSV menu import */

export interface MenuRow { externalId: string; name: string; priceNgwee: number | null; available: boolean | null }
/** Parses "external_id,name,price,available" CSV (header required; quoted fields supported). */
export function parseMenuCsv(text: string): { rows: MenuRow[]; problems: string[] } {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  const split = (l: string) => { const out: string[] = []; let cur = "", q = false;
    for (let i = 0; i < l.length; i++) { const ch = l[i];
      if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch; }
    out.push(cur); return out.map((s) => s.trim()); };
  if (!lines.length) return { rows: [], problems: ["The file is empty."] };
  const head = split(lines[0]).map((h) => h.toLowerCase().replace(/\s+/g, "_"));
  const col = (n: string[]) => head.findIndex((h) => n.includes(h));
  const ci = col(["external_id", "id", "sku", "product_id"]), ni = col(["name", "product", "title"]), pi = col(["price", "price_k", "price_zmw"]), ai = col(["available", "in_stock", "availability"]);
  if (ci < 0) return { rows: [], problems: ["Add a column named external_id (your POS product ID)."] };
  if (pi < 0 && ai < 0) return { rows: [], problems: ["Add a price column, an available column, or both."] };
  const rows: MenuRow[] = [], problems: string[] = [];
  lines.slice(1, 5001).forEach((l, n) => {
    const c = split(l); const id = c[ci]; if (!id) { problems.push(`Line ${n + 2}: no external_id.`); return; }
    let price: number | null = null;
    if (pi >= 0 && c[pi] !== undefined && c[pi] !== "") { const k = Number(c[pi].replace(/[^\d.\-]/g, "")); if (!Number.isFinite(k) || k <= 0 || k > 100000) { problems.push(`Line ${n + 2}: price "${c[pi]}" isn't valid.`); return; } price = Math.round(k * 100); }
    const av = ai >= 0 ? String(c[ai] ?? "").toLowerCase() : "";
    rows.push({ externalId: id.slice(0, 80), name: ni >= 0 ? (c[ni] ?? "").slice(0, 120) : "", priceNgwee: price,
      available: av === "" ? null : ["1", "yes", "true", "y", "available", "in stock"].includes(av) });
  });
  return { rows, problems };
}

/* ---------------------------------------------------------------- health */

export function health(i: { status: string; lastSuccessAt?: number | null; failed24h: number; pending: number; credentialExpiresAt?: number | null }, now: number) {
  const warnings: string[] = [];
  if (i.credentialExpiresAt && i.credentialExpiresAt - now < 14 * 86_400_000) warnings.push(i.credentialExpiresAt < now ? "Credentials have expired." : "Credentials expire within 14 days.");
  if (i.failed24h > 0) warnings.push(`${i.failed24h} event${i.failed24h === 1 ? "" : "s"} failed in the last 24 h.`);
  if (i.pending > 50) warnings.push(`${i.pending} events waiting to be sent.`);
  const level = i.status !== "active" ? "inactive" : (i.credentialExpiresAt && i.credentialExpiresAt < now) || i.failed24h >= 10 ? "down" : warnings.length ? "degraded" : "healthy";
  return { level, warnings };
}
