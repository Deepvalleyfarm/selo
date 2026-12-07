/**
 * Delivery Demand Intelligence — server side.
 *
 * Reads the authoritative records only (orders, parcels, riderPresence, zones). Every 2 minutes the aggregator
 * classifies active deliveries (core.ts), counts them per pickup zone, publishes zone-level counts to demandMap/current
 * (no personal data, never client-readable), adds to the hourly history (demandHistory/{yyyyMMddHH}) and sends
 * rate-limited busy-zone alerts. Riders and admins read through callables.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { db, loadConfig } from "../config";
import { notify, requireUser } from "../util";
import { haversineKm } from "../domain";
import {
  aggregate, ALERT_MODES, breakdown, DEFAULT_ALERT_RULES, filtersFor, fromOrder, fromParcel, dedupe, GROUP_ORDER, groupOf, levelOf, LEVEL_COLOUR,
  ORDER_ACTIVE_STATES, PARCEL_ACTIVE_STATES, pickAlert, riderScore, slice, zoneScore,
  type AlertPrefs, type Counts, type DemandGroup, type RiderSupply, type UnifiedDeliveryDemand, type ZoneDemand, type ZoneMeta,
} from "./core";

const SNAP = () => db.doc("demandMap/current");
const hourKey = (ms: number) => new Date(ms + 2 * 3600_000).toISOString().slice(0, 13).replace(/[-T]/g, ""); // Lusaka local hour
const HIST = (key: string) => db.doc(`demandHistory/${key}`);
type HistSlice = { u?: number; a?: number; n?: number };
type HistZone = { cityId?: string; r?: number; s?: Record<string, HistSlice> };

export type Snapshot = {
  generatedAtMs: number; zones: (ZoneDemand & { hist: Record<string, number> })[]; seenCategories: string[];
  totals: { active: number; unassigned: number; ready: number; byGroup: Record<string, { active: number; unassigned: number }>; bySource: Record<string, number> };
};

/** Read every active delivery and rider; classify, de-duplicate and count. */
export async function buildSnapshot(nowMs = Date.now()): Promise<{ snap: Snapshot; demands: UnifiedDeliveryDemand[]; riders: (RiderSupply & { zoneIds: string[] })[] }> {
  const cfg: any = await loadConfig();
  const { geoData } = await import("../geozones/store");
  const { resolveZone } = await import("../geozones/core");
  const geo = await geoData();
  const resolve = (p: { lat: number; lng: number }) => { const r = resolveZone(geo.index, p.lat, p.lng); return r ? { zoneId: r.zoneId, cityId: r.cityId } : null; };
  const zones: ZoneMeta[] = geo.zones.filter((z) => z.isActive).map((z) => ({ id: z.id, name: z.name, cityId: z.cityId, centroid: z.centroid, radiusM: z.radiusM }));
  const [orders, parcels, presence] = await Promise.all([
    db.collection("orders").where("state", "in", ORDER_ACTIVE_STATES).limit(5000).get(),
    db.collection("parcels").where("status", "in", PARCEL_ACTIVE_STATES).limit(5000).get(),
    db.collection("riderPresence").where("isOnline", "==", true).limit(3000).get(),
  ]);
  // Older orders have no category on their lines: look it up once from the listing.
  const missing = new Set<string>();
  for (const d of orders.docs) if (!d.get("demandCategory") && !d.get("orgId")) for (const i of (d.get("items") ?? []) as any[]) if (!i.category && i.listingId) missing.add(String(i.listingId));
  const cats = new Map<string, string>();
  const ids = [...missing];
  for (let k = 0; k < ids.length; k += 200) {
    const snaps = await db.getAll(...ids.slice(k, k + 200).map((id) => db.doc(`listings/${id}`)), { fieldMask: ["category"] });
    for (const s of snaps) if (s.exists && s.get("category")) cats.set(s.id, String(s.get("category")));
  }
  const opts = { nowMs, bulkyCategories: cfg.demandBulkyCategories ?? [], unconfirmedCancelMin: Number(cfg.unconfirmedCancelMin ?? 60) };
  const demands = dedupe([
    ...orders.docs.map((d) => fromOrder(d.id, d.data(), (id) => cats.get(id), resolve, opts)),
    ...parcels.docs.map((d) => fromParcel(d.id, d.data(), resolve, opts)),
  ]);
  const max = Number(cfg.maxConcurrentDeliveries ?? 4);
  const riders = presence.docs.map((d) => {
    const g = d.get("geo"), at = g && Number.isFinite(Number(g.lat)) ? { lat: Number(g.lat), lng: Number(g.lng) } : null;
    const zoneIds = (d.get("zoneIds") ?? []) as string[];
    return { uid: d.id, geo: at, zoneIds, zoneId: at ? resolve(at)?.zoneId ?? null : zoneIds[0] ?? null, available: Number(d.get("activeCount") ?? 0) < max };
  });
  const agg = aggregate(demands, zones, riders, nowMs);
  // Usual demand at this hour: the same local hour on each of the last 7 days.
  const hist = await Promise.all(Array.from({ length: 7 }, (_, i) => HIST(hourKey(nowMs - (i + 1) * 86_400_000)).get().catch(() => null)));
  const histAvg = (zid: string, key: string) => {
    const xs = hist.map((h) => { const z: HistZone | undefined = h?.get("zones")?.[zid]; const n = Number(h?.get("samples") ?? 0); return n && z?.s?.[key] ? Number(z.s[key].u ?? 0) / n : null; }).filter((x): x is number => x != null);
    return xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : 0;
  };
  const byGroup: Snapshot["totals"]["byGroup"] = {}, bySource: Record<string, number> = {};
  for (const d of demands) {
    const g = (byGroup[d.group] ??= { active: 0, unassigned: 0 }); g.active++; if (d.assignmentStatus === "unassigned") g.unassigned++;
    bySource[d.sourceType] = (bySource[d.sourceType] ?? 0) + 1;
  }
  const snap: Snapshot = {
    generatedAtMs: nowMs,
    zones: agg.map((z) => ({ ...z, hist: Object.fromEntries(["all", ...Object.keys(z.groups)].map((k) => [k, histAvg(z.zoneId, k)]).filter(([, v]) => (v as number) > 0)) })),
    seenCategories: [...new Set(demands.map((d) => d.categoryName))].sort(),
    totals: { active: demands.length, unassigned: demands.filter((d) => d.assignmentStatus === "unassigned").length, ready: demands.filter((d) => d.ready).length, byGroup, bySource },
  };
  return { snap, demands, riders };
}

/** Hourly history: sums per zone and group (averaged by the run count `samples`), plus new deliveries since the last run. */
async function addHistory(snap: Snapshot, demands: UnifiedDeliveryDemand[], lastRunMs: number) {
  const inc = FieldValue.increment;
  const zones: Record<string, any> = {};
  for (const z of snap.zones) {
    const s: Record<string, any> = {};
    const put = (k: string, c: Counts) => { if (c.active) s[k] = { u: inc(c.unassigned), a: inc(c.active) }; };
    put("all", z.all);
    for (const [g, c] of Object.entries(z.groups)) put(g, c!);
    if (Object.keys(s).length || z.availableRiders) zones[z.zoneId] = { cityId: z.cityId, r: inc(z.availableRiders), s };
  }
  // New deliveries go into the hour they were placed in (the first run ever looks back one hour).
  const fresh = new Map<string, Record<string, any>>();
  const cityOf = new Map(snap.zones.map((z) => [z.zoneId, z.cityId]));
  for (const d of demands) {
    if (!d.pickupZoneId || !(d.createdAtMs > lastRunMs)) continue;
    const key = hourKey(d.createdAtMs), zs = fresh.get(key) ?? fresh.set(key, {}).get(key)!;
    const z = (zs[d.pickupZoneId] ??= { cityId: cityOf.get(d.pickupZoneId) ?? null, s: {} });
    for (const k of ["all", d.group]) z.s[k] = { n: (z.s[k]?.n ?? 0) + 1 };
  }
  const cur = hourKey(snap.generatedAtMs);
  for (const [key, zs] of fresh) {
    const target = key === cur ? zones : {};
    for (const [zid, z] of Object.entries(zs)) for (const [k, v] of Object.entries(z.s as Record<string, { n: number }>)) {
      const tz = (target[zid] ??= { cityId: z.cityId, s: {} }); (tz.s ??= {}); tz.s[k] = { ...(tz.s[k] ?? {}), n: inc(v.n) };
    }
    if (key !== cur) await HIST(key).set({ hour: key, zones: target, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  await HIST(hourKey(snap.generatedAtMs)).set({ hour: hourKey(snap.generatedAtMs), samples: inc(1), zones, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
}

async function publish(snap: Snapshot) {
  await SNAP().set({ ...snap, updatedAt: FieldValue.serverTimestamp() });
}

/** Busy-zone alerts in each rider's chosen categories (deduplicated per zone and filter, rate-limited, quiet at night). */
async function sendAlerts(snap: Snapshot, nowMs: number, override: Partial<typeof DEFAULT_ALERT_RULES> = {}) {
  const cfg: any = await loadConfig();
  if (cfg.demandAlertsEnabled === false) return 0;
  const rules = { ...DEFAULT_ALERT_RULES, minUnassigned: Number(cfg.demandAlertMinUnassigned ?? 6), zoneRepeatMin: Number(cfg.demandAlertZoneRepeatMin ?? 60),
    gapMin: Number(cfg.demandAlertGapMin ?? 20), maxPer3h: Number(cfg.demandAlertMaxPer3h ?? 3), maxKm: Number(cfg.demandAlertMaxKm ?? 12), ...override };
  const hot = snap.zones.filter((z) => z.all.unassigned >= rules.minUnassigned);
  if (!hot.length) return 0;
  // Riders seen in the last 3 days (online or not: an alert is how an offline rider learns it's worth going online).
  const since = new Date(nowMs - 3 * 86_400_000);
  const pres = await db.collection("riderPresence").where("lastPingAt", ">=", since).limit(2000).get();
  let sent = 0;
  for (let k = 0; k < pres.docs.length && sent < 300; k += 100) {
    const chunk = pres.docs.slice(k, k + 100);
    const [users, logs] = await Promise.all([
      db.getAll(...chunk.map((d) => db.doc(`users/${d.id}`)), { fieldMask: ["vehicle", "riderSettings", "role", "accountStatus"] }),
      db.getAll(...chunk.map((d) => db.doc(`demandAlerts/${d.id}`))),
    ]);
    for (let i = 0; i < chunk.length; i++) {
      const p = chunk[i], u = users[i];
      if (!u.exists || (u.get("role") && u.get("role") !== "RIDER") || ["SUSPENDED", "DEACTIVATED"].includes(String(u.get("accountStatus") ?? ""))) continue;
      if (Number(p.get("activeCount") ?? 0) > 0) continue;                                      // busy delivering
      const g = p.get("geo");
      const pick = pickAlert(hot, u.get("riderSettings")?.demandAlerts as AlertPrefs | undefined,
        { geo: g && Number.isFinite(Number(g.lat)) ? { lat: Number(g.lat), lng: Number(g.lng) } : null, zoneIds: p.get("zoneIds") ?? [], vehicle: u.get("vehicle") ?? null },
        { lastAt: logs[i].get("lastAt"), sent: logs[i].get("sent") ?? [] }, nowMs, rules);
      if (!pick) continue;
      const kept = ((logs[i].get("sent") ?? []) as { key: string; at: number }[]).filter((s) => nowMs - s.at < 6 * 3600_000).slice(-20);
      await logs[i].ref.set({ lastAt: nowMs, sent: [...kept, { key: pick.key, at: nowMs }] });
      await notify(p.id, pick.title, pick.body, "DEMAND_ALERT", "selo://rider/demand").catch((e) => logger.warn("demand alert", p.id, String(e)));
      sent++;
    }
  }
  return sent;
}

/** One aggregation run (scheduled, or on demand when the published map is stale). */
export async function runDemand(nowMs = Date.now(), opts: { history?: boolean; alerts?: boolean; alertRules?: Partial<typeof DEFAULT_ALERT_RULES> } = {}) {
  const prev = Number((await SNAP().get()).get("generatedAtMs") ?? 0);
  const { snap, demands } = await buildSnapshot(nowMs);
  await publish(snap);
  if (opts.history !== false) await addHistory(snap, demands, prev || nowMs - 3600_000);
  const alerts = opts.alerts === false ? 0 : await sendAlerts(snap, nowMs, opts.alertRules);
  return { zones: snap.zones.length, deliveries: snap.totals.active, unassigned: snap.totals.unassigned, alerts };
}

export const demand_aggregate = onSchedule({ schedule: "every 2 minutes", timeoutSeconds: 120, memory: "512MiB" }, async () => {
  const r = await runDemand();
  logger.info("demand", r);
});

async function currentSnapshot(maxAgeMs = 4 * 60_000): Promise<Snapshot> {
  const s = await SNAP().get();
  if (s.exists && Date.now() - Number(s.get("generatedAtMs") ?? 0) <= maxAgeMs) return s.data() as Snapshot;
  const { snap } = await buildSnapshot();
  await publish(snap);
  return snap;
}

async function taxonomy(): Promise<string[]> { return (await import("../listings")).CATEGORIES; }

function filterLabel(filter: string, filters: { id: string; label: string; categories: string[] }[]) {
  return filters.find((f) => f.id === filter)?.label ?? filter;
}
function validFilter(raw: unknown, filters: { id: string; categories: string[] }[]): string {
  const f = typeof raw === "string" ? raw : "all";
  return filters.some((x) => x.id === f) || filters[0].categories.includes(f) ? f : "all";
}

/**
 * Rider Demand Map: zone heat and personal opportunity for the chosen filter (default ALL CATEGORIES), in the rider's
 * city. Counts only — no customer, parcel or address data leaves the server.
 */
export const rider_demandMap = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const [snap, cfg, user, pres, zonesDoc] = await Promise.all([currentSnapshot(), loadConfig(), db.doc(`users/${uid}`).get(), db.doc(`riderPresence/${uid}`).get(), db.doc(`riderZones/${uid}`).get()]);
  const filters = filtersFor(await taxonomy(), snap.seenCategories);
  const filter = validFilter(req.data?.filter, filters);
  const g = pres.get("geo");
  const geo = g && Number.isFinite(Number(g.lat)) ? { lat: Number(g.lat), lng: Number(g.lng) } : null;
  const vehicle = (user.get("vehicle") as string | undefined) ?? null;
  const myZones = (zonesDoc.get("activeZoneIds") ?? pres.get("zoneIds") ?? []) as string[];
  // The rider's city: where they are, else where their delivery zones are; else every zone.
  const nearest = geo ? [...snap.zones].sort((a, b) => haversineKm(geo, a) - haversineKm(geo, b))[0] : undefined;
  const cityIds = new Set(nearest && haversineKm(geo!, nearest) < 40 ? [nearest.cityId] : snap.zones.filter((z) => myZones.includes(z.zoneId)).map((z) => z.cityId));
  const zones = snap.zones.filter((z) => !cityIds.size || cityIds.has(z.cityId));
  const t = ((cfg as any).demandLevelThresholds ?? [3, 8, 15]) as number[];
  const out = zones.map((z) => {
    const c = slice(z, filter);
    const histKey = (GROUP_ORDER as string[]).includes(filter) ? filter : filter === "all" ? "all" : groupOf(filter);
    const p = riderScore(z, filter, { geo, vehicle }, z.hist?.[histKey] ?? 0);
    const level = levelOf(c, t);
    return {
      zoneId: z.zoneId, name: z.name, lat: z.lat, lng: z.lng, radiusM: z.radiusM, level, colour: LEVEL_COLOUR[level],
      active: c.active, unassigned: c.unassigned, ready: c.ready, preparing: c.unassigned - c.ready, new15: c.n15, new30: c.n30, new60: c.n60,
      availableRiders: z.availableRiders, incomingRiders: z.incomingRiders, zoneScore: zoneScore(c, z.availableRiders, z.incomingRiders, z.hist?.[histKey] ?? 0),
      score: p.score, feasible: p.feasible, notFeasible: c.unassigned - p.feasible, distanceKm: p.km == null ? null : Math.round(p.km * 10) / 10, etaMin: p.eta,
      breakdown: breakdown(z), myZone: myZones.includes(z.zoneId),
    };
  }).sort((a, b) => b.score - a.score || b.unassigned - a.unassigned);
  const counts = (id: string) => zones.reduce((n, z) => n + slice(z, id).unassigned, 0);
  const prefs = (user.get("riderSettings")?.demandAlerts ?? { mode: "all" }) as AlertPrefs;
  return {
    generatedAtMs: snap.generatedAtMs, filter, filterLabel: filterLabel(filter, filters), vehicle,
    filters: filters.map((f) => ({ id: f.id, label: f.label, unassigned: counts(f.id) })),
    zones: out, best: out.find((z) => z.score > 0)?.zoneId ?? null,
    legend: [{ level: "low", label: "Low", colour: LEVEL_COLOUR.low }, { level: "moderate", label: "Moderate", colour: LEVEL_COLOUR.moderate },
      { level: "high", label: "High", colour: LEVEL_COLOUR.high }, { level: "very_high", label: "Very high", colour: LEVEL_COLOUR.very_high }],
    alerts: { mode: prefs.mode ?? "all", groups: prefs.groups ?? [] },
    alertGroups: filters.filter((f) => f.id !== "all").map((f) => ({ id: f.id, label: f.label })),
  };
});

/** Which busy-zone alerts this rider gets: all categories, food, parcels, groceries & retail, chosen groups, or none. */
export const rider_setDemandAlerts = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const mode = String(req.data?.mode ?? "");
  if (!(ALERT_MODES as string[]).includes(mode)) throw new HttpsError("invalid-argument", "Choose which delivery alerts you want.");
  const groups = Array.isArray(req.data?.groups) ? (req.data.groups as unknown[]).map(String).filter((g) => (GROUP_ORDER as string[]).includes(g)).slice(0, 10) : [];
  if (mode === "custom" && !groups.length) throw new HttpsError("invalid-argument", "Pick at least one category.");
  await db.doc(`users/${uid}`).set({ riderSettings: { demandAlerts: { mode, groups: mode === "custom" ? groups : [] } } }, { merge: true });
  return { ok: true, mode, groups };
});

/**
 * Back office Demand Intelligence: marketplace-wide demand now (by zone, category and source), rider supply against
 * demand, and the hourly trend for the chosen period, filtered by category and city.
 */
export const admin_demandIntelligence = onCall(async (req) => {
  const { scope } = await (await import("../franchise/scope")).requireScopedAdmin(req, "operations", "dispatcher", "analyst");
  const sc = await import("../franchise/scope");
  const geo = scope === null ? null : await (await import("../geozones/store")).geoData();
  const zoneVisible = (z: { zoneId: string; cityId: string }) => scope === null || sc.inScope(scope, sc.areaChain(geo!, { zoneId: z.zoneId, cityId: z.cityId }));
  const snap = await currentSnapshot(req.data?.refresh ? 0 : 4 * 60_000);
  const filters = filtersFor(await taxonomy(), snap.seenCategories);
  const filter = validFilter(req.data?.filter, filters);
  const hours = Math.max(1, Math.min(168, Math.round(Number(req.data?.hours ?? 24))));
  const cityId = typeof req.data?.cityId === "string" && req.data.cityId ? req.data.cityId : null;
  const zones = snap.zones.filter((z) => zoneVisible(z) && (!cityId || z.cityId === cityId));
  const histKey = (GROUP_ORDER as string[]).includes(filter) ? filter : filter === "all" ? "all" : groupOf(filter);
  const rows = zones.map((z) => {
    const c = slice(z, filter);
    return { zoneId: z.zoneId, name: z.name, cityId: z.cityId, lat: z.lat, lng: z.lng, level: levelOf(c), active: c.active, unassigned: c.unassigned, ready: c.ready,
      new15: c.n15, new30: c.n30, new60: c.n60, availableRiders: z.availableRiders, incomingRiders: z.incomingRiders,
      score: zoneScore(c, z.availableRiders, z.incomingRiders, z.hist?.[histKey] ?? 0), usual: z.hist?.[histKey] ?? 0, breakdown: breakdown(z),
      demandPerRider: Math.round((c.unassigned / Math.max(1, z.availableRiders)) * 10) / 10 };
  }).sort((a, b) => b.unassigned - a.unassigned || b.active - a.active);
  const byCategory = new Map<string, { active: number; unassigned: number; group: DemandGroup }>();
  for (const z of zones) for (const [name, c] of Object.entries(z.categories)) {
    const x = byCategory.get(name) ?? { active: 0, unassigned: 0, group: groupOf(name) };
    x.active += c.active; x.unassigned += c.unassigned; byCategory.set(name, x);
  }
  const byGroup = GROUP_ORDER.map((g) => ({ id: g, label: filters.find((f) => f.id === g)?.label ?? g,
    active: zones.reduce((n, z) => n + (z.groups[g]?.active ?? 0), 0), unassigned: zones.reduce((n, z) => n + (z.groups[g]?.unassigned ?? 0), 0),
    score: Math.round(zones.reduce((m, z) => Math.max(m, zoneScore(z.groups[g] ?? slice(z, "__none"), z.availableRiders, z.incomingRiders)), 0)) }))
    .filter((g) => g.active > 0 || filters.some((f) => f.id === g.id));
  const sources: Record<string, number> = {};
  for (const z of zones) for (const [k, v] of Object.entries(z.sources)) sources[k] = (sources[k] ?? 0) + (v ?? 0);
  // Hourly trend (Lusaka hours), oldest first.
  const now = Date.now();
  const keys = Array.from({ length: hours }, (_, i) => hourKey(now - (hours - 1 - i) * 3600_000));
  const docs = await db.getAll(...keys.map((k) => HIST(k)));
  const trend = docs.map((d, i) => {
    const n = Number(d.get("samples") ?? 0);
    const zs = Object.entries((d.get("zones") ?? {}) as Record<string, HistZone>).filter(([id, z]) => zoneVisible({ zoneId: id, cityId: String(z.cityId ?? "") }) && (!cityId || z.cityId === cityId));
    const sum = (f: (z: HistZone) => number) => zs.reduce((a, [, z]) => a + f(z), 0);
    return { hour: keys[i], avgUnassigned: n ? Math.round((sum((z) => Number(z.s?.[histKey]?.u ?? 0)) / n) * 10) / 10 : 0,
      avgActive: n ? Math.round((sum((z) => Number(z.s?.[histKey]?.a ?? 0)) / n) * 10) / 10 : 0,
      newDeliveries: sum((z) => Number(z.s?.[histKey]?.n ?? 0)), avgRiders: n ? Math.round((sum((z) => Number(z.r ?? 0)) / n) * 10) / 10 : 0 };
  });
  const sumNew = (k: "n15" | "n30" | "n60") => zones.reduce((a, z) => a + slice(z, filter)[k], 0);
  return {
    generatedAtMs: snap.generatedAtMs, filter, filters: filters.map((f) => ({ id: f.id, label: f.label })),
    cities: [...new Set(snap.zones.filter(zoneVisible).map((z) => z.cityId))].sort(), cityId, hours,
    totals: { active: rows.reduce((a, r) => a + r.active, 0), unassigned: rows.reduce((a, r) => a + r.unassigned, 0), ready: rows.reduce((a, r) => a + r.ready, 0),
      new15: sumNew("n15"), new30: sumNew("n30"), new60: sumNew("n60"), availableRiders: zones.reduce((a, z) => a + z.availableRiders, 0),
      incomingRiders: zones.reduce((a, z) => a + z.incomingRiders, 0), parcels: zones.reduce((a, z) => a + (z.groups.parcels?.active ?? 0), 0),
      parcelsUnassigned: zones.reduce((a, z) => a + (z.groups.parcels?.unassigned ?? 0), 0) },
    byGroup, byCategory: [...byCategory.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.active - a.active),
    sources, zones: rows, trend,
  };
});
