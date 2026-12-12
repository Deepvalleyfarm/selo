/**
 * Delivery Demand Intelligence — the pure engine (no Firestore; unit-tested).
 *
 * One unified model for every delivery that needs a rider: marketplace orders of any category, restaurant orders and
 * parcels (customer, merchant/business, partner API). Each authoritative record (orders/{id}, parcels/{id}) maps to at
 * most one UnifiedDeliveryDemand keyed "order:{id}" / "parcel:{id}", so one delivery is counted once however many
 * products it carries. Nothing is copied: the aggregator reads the live records and publishes zone-level counts only
 * (no names, numbers, addresses or exact points).
 *
 * Categories come from the marketplace taxonomy (listings.CATEGORIES) and the categories seen on live orders. Filter
 * groups exist only when a real category maps to them; an unknown future category still counts (under its own name and
 * a keyword-matched group, or "Other eligible deliveries").
 */
import { haversineKm } from "../domain";
import { bandMaxKg, VEHICLE_MAX_KG } from "../parcel-rules";

export type LL = { lat: number; lng: number };
export type DemandGroup = "food" | "groceries" | "bakery" | "retail" | "electronics" | "household" | "hardware" | "general" | "parcels" | "other";
export const GROUP_ORDER: DemandGroup[] = ["food", "groceries", "bakery", "retail", "electronics", "household", "hardware", "general", "parcels", "other"];
export const GROUP_LABEL: Record<DemandGroup, string> = {
  food: "Food", groceries: "Groceries", bakery: "Bakery", retail: "Retail", electronics: "Electronics", household: "Household goods",
  hardware: "Hardware & building", general: "General merchandise", parcels: "Parcels", other: "Other eligible deliveries",
};

/** Existing taxonomy → filter group. */
const CATEGORY_GROUP: Record<string, DemandGroup> = {
  "Fast food": "food", "Fresh produce": "groceries", Groceries: "groceries", Agriculture: "groceries", Electronics: "electronics",
  "Phones & accessories": "electronics", Fashion: "retail", Beauty: "retail", Baby: "retail", Home: "household", Furniture: "household",
  Hardware: "hardware", "Building materials": "hardware", "Vehicles & parts": "general", Other: "general", Services: "other",
  Parcels: "parcels",
};
/** Categories added later fall into a group by name, or "other". */
const KEYWORDS: [RegExp, DemandGroup][] = [
  [/bak|bread|cake|pastr/i, "bakery"], [/food|meal|restaurant|takeaway|drink|beverage|snack/i, "food"], [/grocer|produce|vegetable|fruit|meat|fish/i, "groceries"],
  [/phone|electronic|computer|gadget/i, "electronics"], [/fashion|cloth|shoe|beauty|cosmetic|accessor|baby|toy/i, "retail"],
  [/home|household|kitchen|furniture|appliance/i, "household"], [/hardware|building|construction|tool/i, "hardware"], [/parcel|courier/i, "parcels"],
];
export function groupOf(category: string | null | undefined): DemandGroup {
  const c = String(category ?? "").trim();
  if (!c) return "general";
  return CATEGORY_GROUP[c] ?? KEYWORDS.find(([re]) => re.test(c))?.[1] ?? "other";
}

export type Filter = { id: string; label: string; categories: string[] };
/**
 * Map filters: ALL first, then every group a real category maps to (taxonomy + categories seen on live deliveries),
 * Parcels whenever the parcel service exists. A filter id is "all", a group id, or an exact category name.
 */
export function filtersFor(taxonomy: string[], seen: string[] = [], parcels = true): Filter[] {
  const cats = [...new Set([...taxonomy, ...seen].filter(Boolean))];
  const byGroup = new Map<DemandGroup, string[]>();
  for (const c of cats) { const g = groupOf(c); if (g === "parcels") continue; byGroup.set(g, [...(byGroup.get(g) ?? []), c]); }
  if (parcels) byGroup.set("parcels", ["Parcels"]);
  return [{ id: "all", label: "All categories", categories: cats },
    ...GROUP_ORDER.filter((g) => byGroup.has(g)).map((g) => ({ id: g, label: GROUP_LABEL[g], categories: byGroup.get(g)! }))];
}

/* ------------------------------------------------------------------ unified record */

export type SourceType = "marketplace_order" | "restaurant_order" | "customer_parcel" | "merchant_parcel" | "partner_parcel";
export interface UnifiedDeliveryDemand {
  deliveryId: string;                 // "order:{id}" | "parcel:{id}" — the idempotency key
  sourceType: SourceType; sourceId: string;
  categoryId: string; categoryName: string; group: DemandGroup;
  pickupZoneId: string | null; destinationZoneId: string | null; cityId: string | null;
  pickupCoordinates: LL | null;       // internal only: never published
  deliveryStatus: string;
  assignmentStatus: "unassigned" | "assigned";
  /** Ready for a rider now (paid and released / parcel awaiting rider). Unassigned but not ready = being prepared. */
  ready: boolean;
  isEligibleForAssignment: boolean;
  /** Smallest vehicle capacity (kg) that can take it: 5 = anyone. */
  minVehicleKg: number;
  riderUid: string | null;
  createdAtMs: number; updatedAtMs: number;
}

export type Resolve = (p: LL) => { zoneId: string | null; cityId: string | null } | null;
const ms = (t: any): number => (t?.toMillis ? t.toMillis() : typeof t === "number" ? t : t instanceof Date ? t.getTime() : 0);
const ll = (v: any): LL | null => v && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lng)) ? { lat: Number(v.lat), lng: Number(v.lng) } : null;

/** Order states that still need (or have) a rider. Everything else — INITIATED (unpaid), delivered, refunded… — is out. */
const ORDER_ACTIVE = new Set(["ESCROW_LOCKED", "BROADCASTING", "RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"]);
const PARCEL_ACTIVE = new Set(["AWAITING_RIDER", "RIDER_ASSIGNED", "AWAITING_PAYMENT", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"]);
export const ORDER_ACTIVE_STATES = [...ORDER_ACTIVE];
export const PARCEL_ACTIVE_STATES = [...PARCEL_ACTIVE];

export type DemandOpts = { nowMs: number; bulkyCategories?: string[]; unconfirmedCancelMin?: number; scheduledLeadMin?: number };

/**
 * The delivery's category: the category stored on the order (new orders), else the line categories (old orders: looked
 * up from the listing), weighted by quantity; restaurant orders are food.
 */
export function orderCategory(o: any, lookup: (listingId: string) => string | undefined): string {
  if (o.demandCategory) return String(o.demandCategory);
  const tally = new Map<string, number>();
  for (const i of (o.items ?? []) as any[]) {
    const c = String(i.category ?? lookup(String(i.listingId ?? "")) ?? "").trim();
    if (c) tally.set(c, (tally.get(c) ?? 0) + Math.max(1, Number(i.qty) || 1));
  }
  const best = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return best ?? (o.orgId ? "Fast food" : "Other");
}

export function fromOrder(id: string, o: any, lookup: (listingId: string) => string | undefined, resolve: Resolve, opts: DemandOpts): UnifiedDeliveryDemand | null {
  if (!o || !ORDER_ACTIVE.has(String(o.state))) return null;
  if (o.fulfilment === "collection") return null;                                          // buyer collects: no rider
  const created = ms(o.createdAt);
  const confirmed = Boolean(o.packedAt || o.sellerConfirmedAt);
  // A paid order the seller never confirmed is about to be cancelled and refunded (60-minute rule): not an opportunity.
  if (o.state === "ESCROW_LOCKED" && !o.orgId && !o.isParcel && !confirmed && created && opts.nowMs - created >= (opts.unconfirmedCancelMin ?? 60) * 60_000) return null;
  const pickup = ll(o.pickupGeo), drop = ll(o.dropoffGeo);
  const at = pickup ? resolve(pickup) : null, to = drop ? resolve(drop) : null;
  const unassigned = !o.riderUid && (o.state === "ESCROW_LOCKED" || o.state === "BROADCASTING");
  const isParcel = !!o.isParcel;
  const cat = isParcel ? "Parcels" : orderCategory(o, lookup);
  const group = isParcel ? "parcels" : groupOf(cat);
  const kitchenReady = o.orgId && ["ready"].includes(String(o.kitchen?.status ?? ""));
  return {
    deliveryId: `order:${id}`, sourceType: isParcel ? "customer_parcel" : o.orgId ? "restaurant_order" : "marketplace_order", sourceId: id,
    categoryId: cat, categoryName: cat, group,
    pickupZoneId: at?.zoneId ?? o.zoneId ?? null, destinationZoneId: to?.zoneId ?? null, cityId: at?.cityId ?? null, pickupCoordinates: pickup,
    deliveryStatus: String(o.state), assignmentStatus: unassigned ? "unassigned" : "assigned",
    ready: unassigned && (o.state === "BROADCASTING" || !!kitchenReady),
    isEligibleForAssignment: unassigned && o.state === "BROADCASTING",
    minVehicleKg: (opts.bulkyCategories ?? []).includes(cat) ? 15 : 5,
    riderUid: o.riderUid ?? null, createdAtMs: created, updatedAtMs: ms(o.updatedAt) || created,
  };
}

export function fromParcel(id: string, p: any, resolve: Resolve, opts: DemandOpts): UnifiedDeliveryDemand | null {
  if (!p || !PARCEL_ACTIVE.has(String(p.status))) return null;
  if (p.env === "sandbox" || p.paymentStatus === "SANDBOX") return null;                   // API test traffic
  const sched = ms(p.scheduledFor);
  if (p.status === "AWAITING_RIDER" && sched && sched - opts.nowMs > (opts.scheduledLeadMin ?? 30) * 60_000) return null; // booked for later
  const pickup = ll(p.pickup), drop = ll(p.dropoff);
  const at = pickup ? resolve(pickup) : null, to = drop ? resolve(drop) : null;
  const unassigned = p.status === "AWAITING_RIDER" && !p.riderUid;
  const sourceType: SourceType = p.senderRole === "PARTNER" || p.partnerId ? "partner_parcel" : p.orgId || p.courier || p.senderRole === "SELLER" ? "merchant_parcel" : "customer_parcel";
  const created = ms(p.createdAt);
  return {
    deliveryId: `parcel:${id}`, sourceType, sourceId: id, categoryId: "Parcels", categoryName: "Parcels", group: "parcels",
    pickupZoneId: at?.zoneId ?? null, destinationZoneId: to?.zoneId ?? null, cityId: at?.cityId ?? p.cityId ?? null, pickupCoordinates: pickup,
    deliveryStatus: String(p.status), assignmentStatus: unassigned ? "unassigned" : "assigned", ready: unassigned, isEligibleForAssignment: unassigned,
    minVehicleKg: Math.max(5, bandMaxKg(String(p.weightBand ?? "Under 1 kg"))),
    riderUid: p.riderUid ?? null, createdAtMs: created, updatedAtMs: ms(p.updatedAt) || created,
  };
}

/** Same delivery read twice (two queries, retries) → one entry. Later update wins. */
export function dedupe(list: (UnifiedDeliveryDemand | null)[]): UnifiedDeliveryDemand[] {
  const m = new Map<string, UnifiedDeliveryDemand>();
  for (const d of list) if (d && (!m.has(d.deliveryId) || m.get(d.deliveryId)!.updatedAtMs <= d.updatedAtMs)) m.set(d.deliveryId, d);
  return [...m.values()];
}

/* ------------------------------------------------------------------ aggregation */

/** Counts for one zone and one slice (all, a group or a category). u15/u30 = unassigned needing ≥ 15 / 30 kg vehicles. */
export type Counts = { active: number; unassigned: number; ready: number; n15: number; n30: number; n60: number; u15: number; u30: number };
const zero = (): Counts => ({ active: 0, unassigned: 0, ready: 0, n15: 0, n30: 0, n60: 0, u15: 0, u30: 0 });
function add(c: Counts, d: UnifiedDeliveryDemand, nowMs: number) {
  c.active++;
  if (d.assignmentStatus === "unassigned") {
    c.unassigned++; if (d.ready) c.ready++;
    if (d.minVehicleKg > 5) c.u15++; if (d.minVehicleKg > 15) c.u30++;
  }
  const age = nowMs - d.createdAtMs;
  if (d.createdAtMs && age <= 60 * 60_000) { c.n60++; if (age <= 30 * 60_000) c.n30++; if (age <= 15 * 60_000) c.n15++; }
}

export type ZoneMeta = { id: string; name: string; cityId: string; centroid: LL; radiusM: number };
export type RiderSupply = { uid: string; zoneId: string | null; available: boolean; geo?: LL | null };
export interface ZoneDemand {
  zoneId: string; name: string; cityId: string; lat: number; lng: number; radiusM: number;
  all: Counts; groups: Partial<Record<DemandGroup, Counts>>; categories: Record<string, Counts>;
  sources: Partial<Record<SourceType, number>>;
  availableRiders: number; incomingRiders: number;
}

/**
 * Per-zone counts. Available riders: online, below their job limit, currently in the zone. Incoming riders: on a
 * delivery that ends in the zone (they will be free there soon), and not already counted there.
 */
export function aggregate(demands: UnifiedDeliveryDemand[], zones: ZoneMeta[], riders: RiderSupply[], nowMs: number): ZoneDemand[] {
  const byId = new Map<string, ZoneDemand>();
  const z = (id: string) => byId.get(id);
  for (const m of zones) byId.set(m.id, { zoneId: m.id, name: m.name, cityId: m.cityId, lat: m.centroid.lat, lng: m.centroid.lng, radiusM: m.radiusM,
    all: zero(), groups: {}, categories: {}, sources: {}, availableRiders: 0, incomingRiders: 0 });
  for (const d of dedupe(demands)) {
    const zd = d.pickupZoneId ? z(d.pickupZoneId) : undefined;
    if (!zd) continue;
    add(zd.all, d, nowMs);
    add(zd.groups[d.group] ??= zero(), d, nowMs);
    add(zd.categories[d.categoryName] ??= zero(), d, nowMs);
    zd.sources[d.sourceType] = (zd.sources[d.sourceType] ?? 0) + 1;
  }
  const here = new Map<string, string | null>();
  for (const r of riders) { here.set(r.uid, r.zoneId); if (r.available && r.zoneId && z(r.zoneId)) z(r.zoneId)!.availableRiders++; }
  const incoming = new Map<string, Set<string>>();
  for (const d of demands) {
    if (!d.riderUid || !d.destinationZoneId || !z(d.destinationZoneId) || here.get(d.riderUid) === d.destinationZoneId) continue;
    (incoming.get(d.destinationZoneId) ?? incoming.set(d.destinationZoneId, new Set()).get(d.destinationZoneId)!).add(d.riderUid);
  }
  for (const [id, s] of incoming) z(id)!.incomingRiders = s.size;
  return [...byId.values()];
}

/** The counts a filter selects ("all", a group id or an exact category). */
export function slice(zd: ZoneDemand, filter: string): Counts {
  if (!filter || filter === "all") return zd.all;
  if ((GROUP_ORDER as string[]).includes(filter)) return zd.groups[filter as DemandGroup] ?? zero();
  return zd.categories[filter] ?? zero();
}

/* ------------------------------------------------------------------ heat level and opportunity score */

export type Level = "low" | "moderate" | "high" | "very_high";
export const LEVEL_COLOUR: Record<Level, string> = { low: "#16A34A", moderate: "#EAB308", high: "#F97316", very_high: "#DC2626" };
/** Unassigned pressure (ready counts fully, being prepared counts half) against thresholds [moderate, high, very high]. */
export const pressure = (c: Counts) => c.ready + 0.5 * (c.unassigned - c.ready);
export function levelOf(c: Counts, t: number[] = [3, 8, 15]): Level {
  const p = pressure(c);
  return p >= t[2] ? "very_high" : p >= t[1] ? "high" : p >= t[0] ? "moderate" : "low";
}

/** Growth: share of the last hour's new deliveries that arrived in the last 15 minutes, against an even spread (0.25). */
export const momentum = (c: Counts) => c.n60 > 0 ? Math.max(-1, Math.min(1, (c.n15 / c.n60 - 0.25) / 0.75)) : 0;

/**
 * Zone opportunity 0–100 for a slice. Unassigned pressure against supply (available + half the incoming riders),
 * saturating; plus recent growth and the zone's usual demand at this hour (historyAvg = average unassigned).
 */
export function zoneScore(c: Counts, availableRiders: number, incomingRiders: number, historyAvg = 0): number {
  const p = pressure(c);
  if (p <= 0) return 0;
  const ratio = p / (availableRiders + 0.5 * incomingRiders + 1);
  const base = 100 * (1 - Math.exp(-ratio / 2));
  const s = 0.72 * base + 14 * Math.max(0, momentum(c)) + 14 * Math.min(1, historyAvg / 8);
  return Math.max(1, Math.min(100, Math.round(s)));
}

/** Deliveries this vehicle may take: heavy parcels and bulky goods need a motorbike or car. Unknown vehicle = bicycle. */
export function feasibleUnassigned(c: Counts, vehicle: string | null | undefined): number {
  const cap = VEHICLE_MAX_KG[String(vehicle ?? "")] ?? 5;
  return Math.max(0, c.unassigned - (cap < 15 ? c.u15 : cap < 30 ? c.u30 : 0));
}
const SPEED_KMH: Record<string, number> = { "On foot": 5, Bicycle: 14, Motorbike: 28, Car: 24 };
export const travelMin = (km: number, vehicle?: string | null) => Math.round((km * 1.3) / (SPEED_KMH[String(vehicle ?? "")] ?? 22) * 60);

export type RiderView = { geo: LL | null; vehicle: string | null };
/**
 * Personal score for one rider: the zone score using only deliveries their vehicle can carry, reduced with travel
 * time (a zone 20 minutes away keeps ~70%). Never promises a job: a feasible count of 0 scores 0.
 */
export function riderScore(zd: ZoneDemand, filter: string, r: RiderView, historyAvg = 0) {
  const c = slice(zd, filter);
  const feasible = feasibleUnassigned(c, r.vehicle);
  const km = r.geo ? haversineKm(r.geo, { lat: zd.lat, lng: zd.lng }) : null;
  const eta = km == null ? null : travelMin(km, r.vehicle);
  if (feasible <= 0) return { score: 0, feasible, km, eta };
  const scaled: Counts = { ...c, unassigned: feasible, ready: Math.min(c.ready, feasible) };
  const base = zoneScore(scaled, zd.availableRiders, zd.incomingRiders, historyAvg);
  const near = eta == null ? 0.8 : 0.55 + 0.45 / (1 + eta / 25);
  return { score: Math.round(base * near), feasible, km, eta };
}

/* ------------------------------------------------------------------ rider alerts */

export type AlertMode = "all" | "food" | "parcels" | "grocery_retail" | "custom" | "off";
export type AlertPrefs = { mode: AlertMode; groups?: string[] };
export const ALERT_MODES: AlertMode[] = ["all", "food", "parcels", "grocery_retail", "custom", "off"];
export function alertGroups(p: AlertPrefs | null | undefined): DemandGroup[] | "all" | null {
  const mode = p?.mode ?? "all";
  if (mode === "off") return null;
  if (mode === "all") return "all";
  if (mode === "food") return ["food", "bakery"];
  if (mode === "parcels") return ["parcels"];
  if (mode === "grocery_retail") return ["groceries", "retail"];
  const g = (p?.groups ?? []).filter((x): x is DemandGroup => (GROUP_ORDER as string[]).includes(x));
  return g.length ? g : null;
}
function combine(zd: ZoneDemand, gs: DemandGroup[] | "all"): Counts {
  if (gs === "all") return zd.all;
  const c = zero();
  for (const g of gs) { const x = zd.groups[g]; if (x) for (const k of Object.keys(c) as (keyof Counts)[]) c[k] += x[k]; }
  return c;
}

export type AlertLog = { lastAt?: number; sent?: { key: string; at: number }[] };
export type AlertRules = { minUnassigned: number; zoneRepeatMin: number; gapMin: number; maxPer3h: number; maxKm: number; quietStartHour: number; quietEndHour: number };
export const DEFAULT_ALERT_RULES: AlertRules = { minUnassigned: 6, zoneRepeatMin: 60, gapMin: 20, maxPer3h: 3, maxKm: 12, quietStartHour: 22, quietEndHour: 6 };

const listJoin = (xs: string[]) => xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
/** Busy-zone message in the rider's own filter. */
export function alertText(zd: ZoneDemand, gs: DemandGroup[] | "all", c: Counts): { title: string; body: string } {
  const n = c.unassigned, z = zd.name;
  const present = GROUP_ORDER.filter((g) => (zd.groups[g]?.unassigned ?? 0) > 0 && (gs === "all" || gs.includes(g)));
  const growing = momentum(c) > 0.3;
  if (gs !== "all" && gs.length === 1 && gs[0] === "parcels") return { title: "Parcels waiting", body: `${n} unassigned parcel deliveries near ${z}.` };
  if (gs !== "all" && gs.includes("food") && !gs.some((g) => g !== "food" && g !== "bakery")) return { title: "Food orders waiting", body: `${n} food deliveries are awaiting riders near ${z}.` };
  if (gs !== "all") {
    const names = listJoin(gs.map((g) => GROUP_LABEL[g].toLowerCase()));
    return { title: "Delivery demand rising", body: growing ? `${names[0].toUpperCase()}${names.slice(1)} delivery demand is increasing in ${z} (${n} waiting).` : `${n} ${names} deliveries are waiting near ${z}.` };
  }
  if (present.length > 1) return { title: "High delivery demand", body: `High delivery demand detected in ${z}: ${n} delivery opportunities across ${listJoin(present.map((g) => GROUP_LABEL[g].toLowerCase()))}.` };
  return { title: "High delivery demand", body: `High delivery demand detected in ${z}: ${n} deliveries waiting for riders.` };
}

/**
 * At most one alert for a rider this run: the best zone within reach that passes their filter and threshold, not
 * alerted for this zone+filter within zoneRepeatMin, at least gapMin since any alert, ≤ maxPer3h, outside quiet hours
 * (local time, Africa/Lusaka = UTC+2).
 */
export function pickAlert(zones: ZoneDemand[], prefs: AlertPrefs | null | undefined, rider: { geo: LL | null; zoneIds: string[]; vehicle: string | null },
  log: AlertLog, nowMs: number, rules: AlertRules = DEFAULT_ALERT_RULES): { zone: ZoneDemand; key: string; title: string; body: string } | null {
  const gs = alertGroups(prefs);
  if (!gs) return null;
  const hour = new Date(nowMs + 2 * 3600_000).getUTCHours();
  if (rules.quietStartHour > rules.quietEndHour ? hour >= rules.quietStartHour || hour < rules.quietEndHour : hour >= rules.quietStartHour && hour < rules.quietEndHour) return null;
  if (log.lastAt && nowMs - log.lastAt < rules.gapMin * 60_000) return null;
  const sent = (log.sent ?? []).filter((s) => nowMs - s.at < 3 * 3600_000);
  if (sent.length >= rules.maxPer3h) return null;
  const filterKey = gs === "all" ? "all" : [...gs].sort().join("+");
  let best: { zone: ZoneDemand; key: string; c: Counts; score: number } | null = null;
  for (const zd of zones) {
    const reach = rider.zoneIds.includes(zd.zoneId) || (rider.geo ? haversineKm(rider.geo, { lat: zd.lat, lng: zd.lng }) <= rules.maxKm : false);
    if (!reach) continue;
    const c = combine(zd, gs);
    const feasible = feasibleUnassigned(c, rider.vehicle);
    if (feasible < rules.minUnassigned) continue;
    const key = `${zd.zoneId}|${filterKey}`;
    if (sent.some((s) => s.key === key && nowMs - s.at < rules.zoneRepeatMin * 60_000)) continue;
    const score = zoneScore({ ...c, unassigned: feasible, ready: Math.min(c.ready, feasible) }, zd.availableRiders, zd.incomingRiders);
    if (!best || score > best.score) best = { zone: zd, key, c: { ...c, unassigned: feasible }, score };
  }
  if (!best) return null;
  return { zone: best.zone, key: best.key, ...alertText(best.zone, gs, best.c) };
}

/** Zone breakdown shown when a rider taps a zone (group rows with at least one delivery, in fixed order). */
export function breakdown(zd: ZoneDemand) {
  return GROUP_ORDER.filter((g) => (zd.groups[g]?.active ?? 0) > 0).map((g) => ({ id: g, label: GROUP_LABEL[g], unassigned: zd.groups[g]!.unassigned, active: zd.groups[g]!.active }));
}
