/**
 * Back office dashboards — pure aggregation (no I/O, unit-tested). The callables in ./admin.ts read only the fields
 * needed (select) for a bounded window and send these summaries, so the browser never loads whole collections.
 *
 * Money is never added across currencies: every amount is kept per currency (orders carry the seller country's
 * currency; documents written before local-currency commerce have none and are Zambian kwacha).
 */
export const HOME = "ZM";
export const OPEN_ORDER = ["ESCROW_LOCKED", "BROADCASTING", "RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"];
export const DONE_ORDER = ["DELIVERED", "COMPLETED"];
export const NOT_SALE = ["INITIATED", "PAYMENT_PENDING", "PAYMENT_FAILED", "CANCELLED", "REFUNDED", "EXPIRED"];
export const OPEN_PARCEL = ["AWAITING_RIDER", "RIDER_ASSIGNED", "AWAITING_PAYMENT", "IN_TRANSIT", "AWAITING_DELIVERY_CODE", "AT_ORIGIN_HUB", "IN_TRANSIT_INTERTOWN", "AT_DESTINATION_HUB"];
export const DONE_PARCEL = ["DELIVERED", "COMPLETED"];
export const NOT_SALE_PARCEL = ["PENDING_PAYMENT", "CANCELLED", "REFUNDED", "EXPIRED"];

export type OrderRow = { state?: string; totalNgwee?: number; deliveryNgwee?: number; currency?: string | null; countryCode?: string | null; restaurant?: boolean; createdMs?: number | null };
export type ParcelRow = { status?: string; totalNgwee?: number; currency?: string | null; countryCode?: string | null; org?: boolean; intertown?: boolean; createdMs?: number | null };

const cur = (r: { currency?: string | null }) => r.currency || "ZMW";
const cc = (r: { countryCode?: string | null }) => r.countryCode || HOME;
const add = (m: Record<string, number>, k: string, v: number) => { m[k] = (m[k] ?? 0) + v; };
const dayKey = (ms: number) => new Date(ms + 2 * 3_600_000).toISOString().slice(0, 10); // Lusaka day

export const inCountry = <T extends { countryCode?: string | null }>(rows: T[], country: string | null) => (country ? rows.filter((r) => cc(r) === country) : rows);

export function summariseOrders(rows: OrderRow[]) {
  const gmv: Record<string, number> = {}, held: Record<string, number> = {}, byState: Record<string, number> = {}, byCountry: Record<string, number> = {};
  let sales = 0, open = 0, delivered = 0, refunded = 0, restaurant = 0;
  for (const o of rows) {
    const s = String(o.state ?? "");
    add(byState, s, 1); add(byCountry, cc(o), 1);
    if (o.restaurant) restaurant++;
    if (s === "REFUNDED") refunded++;
    if (!NOT_SALE.includes(s)) { sales++; add(gmv, cur(o), o.totalNgwee ?? 0); }
    if (OPEN_ORDER.includes(s)) { open++; add(held, cur(o), s === "PICKED_UP" || s === "IN_TRANSIT" || s === "AWAITING_DELIVERY_CODE" ? (o.deliveryNgwee ?? 0) : (o.totalNgwee ?? 0)); }
    if (DONE_ORDER.includes(s)) delivered++;
  }
  return { count: rows.length, sales, open, delivered, refunded, restaurant, gmv, held, byState, byCountry, averageBasket: avgPer(gmv, rows.filter((o) => !NOT_SALE.includes(String(o.state ?? "")))) };
}

function avgPer(totals: Record<string, number>, rows: { currency?: string | null }[]) {
  const n: Record<string, number> = {};
  for (const r of rows) add(n, cur(r), 1);
  return Object.fromEntries(Object.entries(totals).map(([c, v]) => [c, n[c] ? Math.round(v / n[c]) : 0]));
}

export function summariseParcels(rows: ParcelRow[]) {
  const revenue: Record<string, number> = {}, byStatus: Record<string, number> = {};
  let paid = 0, open = 0, delivered = 0, failed = 0, business = 0, intertown = 0;
  for (const p of rows) {
    const s = String(p.status ?? "");
    add(byStatus, s, 1);
    if (p.org) business++;
    if (p.intertown) intertown++;
    if (!NOT_SALE_PARCEL.includes(s)) { paid++; add(revenue, cur(p), p.totalNgwee ?? 0); }
    if (OPEN_PARCEL.includes(s)) open++;
    if (DONE_PARCEL.includes(s)) delivered++;
    if (s === "DELIVERY_FAILED") failed++;
  }
  return { count: rows.length, paid, open, delivered, failed, business, intertown, revenue, byStatus, successPct: delivered + failed ? Math.round((delivered / (delivered + failed)) * 1000) / 10 : null };
}

/** One point per Lusaka day in the window (oldest first), so the chart has no gaps. Money stays per currency. */
export function dailySeries(orders: OrderRow[], parcels: ParcelRow[], days: number, now: number) {
  const out = new Map<string, { day: string; orders: number; parcels: number; gmv: Record<string, number> }>();
  for (let i = days - 1; i >= 0; i--) { const d = dayKey(now - i * 86_400_000); out.set(d, { day: d, orders: 0, parcels: 0, gmv: {} }); }
  for (const o of orders) { if (o.createdMs == null) continue; const p = out.get(dayKey(o.createdMs)); if (!p) continue; p.orders++; if (!NOT_SALE.includes(String(o.state ?? ""))) add(p.gmv, cur(o), o.totalNgwee ?? 0); }
  for (const x of parcels) { if (x.createdMs == null) continue; const p = out.get(dayKey(x.createdMs)); if (p) p.parcels++; }
  return [...out.values()];
}

export const clampDays = (v: unknown) => { const n = Math.round(Number(v)); return [1, 7, 30, 90].includes(n) ? n : 7; };
