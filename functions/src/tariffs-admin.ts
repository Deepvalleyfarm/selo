/**
 * Super Admin vehicle tariff management (back office → Configuration → Delivery tariffs).
 *
 * Storage (no duplicate pricing collections):
 *   platformConfig/default.vehicleTariffs      the published set in force (read by the existing quote paths)
 *   platformConfig/default.vehicleTariffsNext  a published set scheduled for a later effective time
 *   platformConfig/default.fuelPrices          petrol/diesel assumptions (estimates only)
 *   tariffVersions/draft                       the working draft (starts from the proposed values; not live)
 *   tariffVersions/v{n}                        every published version with the previous values, who, when, why
 *   fuelPriceHistory/{id}                      every fuel assumption change
 * Drafts: finance or operations admins. Publishing, disabling and fuel prices: Super Admin only.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { db, loadConfig } from "./config";
import { DEFAULT_CONFIG } from "./domain-defaults";
import { audit, requireAdmin } from "./util";
import { deliveryFee, split } from "./domain";
import { quoteParcel, WEIGHT_BANDS, bandMaxKg } from "./parcel-rules";
import {
  activeSet, assess, assessmentTable, compareWithProduction, DEFAULT_FUEL, DEFAULT_SURCHARGES, feeConfigFor, parcelConfigFor, proposedSet, surchargeLines,
  validateSet, type FuelPrices, type TariffSet, type VehicleTariff,
} from "./tariffs";

const DRAFT = () => db.doc("tariffVersions/draft");
const CFG = () => db.doc("platformConfig/default");
const ip = (r: { rawRequest: { ip?: string } }) => r.rawRequest.ip;
type Draft = Omit<TariffSet, "version" | "effectiveFromMs">;
const num = (v: unknown, d = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 10_000) / 10_000 : d; };

/** Shape a client draft (numbers coerced; unknown fields dropped). Validation happens separately. */
function cleanDraft(raw: any): Draft {
  const cats: VehicleTariff[] = (Array.isArray(raw?.categories) ? raw.categories : []).slice(0, 30).map((c: any) => ({
    id: String(c?.id ?? "").trim().toLowerCase(), label: String(c?.label ?? "").trim().slice(0, 40),
    vehicles: (Array.isArray(c?.vehicles) ? c.vehicles : []).map((v: unknown) => String(v).trim()).filter(Boolean).slice(0, 10),
    maxKg: num(c?.maxKg, -1), baseFee: num(c?.baseFee, -1), perKm: num(c?.perKm, -1), minFee: num(c?.minFee, -1), platformPct: num(c?.platformPct, -1),
    fuelType: c?.fuelType === "diesel" ? "diesel" : c?.fuelType === "petrol" ? "petrol" : (c?.fuelType as any), litresPer100Km: num(c?.litresPer100Km, -1),
    maintenancePerKm: num(c?.maintenancePerKm, -1), tyresPerKm: num(c?.tyresPerKm, -1), depreciationPerKm: num(c?.depreciationPerKm, -1), otherPerKm: num(c?.otherPerKm, 0),
    labourPerHour: num(c?.labourPerHour, -1), avgSpeedKmh: num(c?.avgSpeedKmh, -1), active: c?.active !== false,
  }));
  const sc = { ...DEFAULT_SURCHARGES };
  for (const k of Object.keys(sc) as (keyof typeof sc)[]) if (k !== "difficultAccessZoneIds" && raw?.surcharges?.[k] != null) (sc as any)[k] = num(raw.surcharges[k], -1);
  sc.difficultAccessZoneIds = Array.isArray(raw?.surcharges?.difficultAccessZoneIds) ? raw.surcharges.difficultAccessZoneIds.map(String).slice(0, 100) : [];
  return { scope: { marketplace: raw?.scope?.marketplace !== false, parcels: raw?.scope?.parcels !== false }, categories: cats, surcharges: sc,
    returnTripFactor: raw?.returnTripFactor == null ? 0.5 : num(raw.returnTripFactor, -1) };
}

const fuelOf = (cfg: any): FuelPrices => ({ petrol: Number(cfg.fuelPrices?.petrol ?? DEFAULT_FUEL.petrol), diesel: Number(cfg.fuelPrices?.diesel ?? DEFAULT_FUEL.diesel) });
const legacyValues = (c0: any) => { const cfg = { ...DEFAULT_CONFIG, ...c0 } as any; return { deliveryBaseFee: cfg.deliveryBaseFee, deliveryFeePerKm: cfg.deliveryFeePerKm, riderPlatformFeePct: cfg.riderPlatformFeePct,
  parcelBaseFee: cfg.parcelBaseFee, parcelPerKmRate: cfg.parcelPerKmRate, parcelMinFee: cfg.parcelMinFee, parcelPlatformFeePct: cfg.parcelPlatformFeePct,
  parcelHeavyPerKgFee: cfg.parcelHeavyPerKgFee, socialFundPct: cfg.socialFundPct, parcelSocialFundPct: cfg.parcelSocialFundPct, sendingFeeRate: cfg.sendingFeeRate ?? null }; };

async function loadDraft(cfg: any): Promise<{ draft: Draft; proposal: boolean; meta: Record<string, unknown> }> {
  const d = await DRAFT().get();
  if (d.exists) return { draft: cleanDraft(d.data()), proposal: false, meta: { updatedBy: d.get("updatedBy") ?? null, updatedAt: d.get("updatedAt")?.toMillis?.() ?? null } };
  // No draft yet: start from the published set if there is one, otherwise the recommended values (not live until published).
  const live = activeSet(cfg);
  return { draft: live ? cleanDraft(live) : proposedSet(), proposal: !live, meta: {} };
}

/** Everything the Delivery tariffs screen needs. */
export const admin_tariffs = onCall(async (req) => {
  const a = requireAdmin(req, "finance", "operations", "analyst");
  const cfg: any = await loadConfig();
  const { draft, proposal, meta } = await loadDraft(cfg);
  const fuel = fuelOf(cfg);
  const [versions, fuelHist] = await Promise.all([
    db.collection("tariffVersions").where("status", "in", ["published", "superseded", "scheduled", "disabled"]).orderBy("version", "desc").limit(20).get().catch(() => null),
    db.collection("fuelPriceHistory").orderBy("at", "desc").limit(10).get().catch(() => null),
  ]);
  const published = activeSet(cfg);
  return {
    canPublish: a.role === "super_admin", draft, draftIsProposal: proposal, draftMeta: meta, problems: validateSet(draft),
    published: published ? { ...published } : null, scheduled: cfg.vehicleTariffsNext ?? null, legacy: legacyValues(cfg),
    fuel: { ...fuel, isDefault: !cfg.fuelPrices, updatedBy: cfg.fuelPrices?.updatedBy ?? null, updatedAt: cfg.fuelPrices?.updatedAtMs ?? null },
    comparison: compareWithProduction(cfg, draft),
    assessment: assessmentTable(draft, fuel, Number(cfg.socialFundPct ?? 5)),
    publishedAssessment: published ? assessmentTable(published, fuel, Number(cfg.socialFundPct ?? 5)) : null,
    history: (versions?.docs ?? []).map((d) => ({ id: d.id, version: d.get("version"), status: d.get("status"), publishedBy: d.get("publishedBy"), publishedAt: d.get("publishedAt")?.toMillis?.() ?? null,
      effectiveFromMs: d.get("effectiveFromMs") ?? null, reason: d.get("reason") ?? "", scope: d.get("scope") ?? null,
      categories: (d.get("categories") ?? []).map((c: VehicleTariff) => ({ id: c.id, label: c.label, baseFee: c.baseFee, perKm: c.perKm, minFee: c.minFee, platformPct: c.platformPct, active: c.active })),
      previous: d.get("previous") ?? null })),
    fuelHistory: (fuelHist?.docs ?? []).map((d) => ({ id: d.id, petrol: d.get("petrol"), diesel: d.get("diesel"), previous: d.get("previous") ?? null, by: d.get("by"), at: d.get("at")?.toMillis?.() ?? null, reason: d.get("reason") ?? "" })),
    weightBands: WEIGHT_BANDS,
  };
});

/** Save the working draft (never live). */
export const admin_tariffs_saveDraft = onCall(async (req) => {
  const a = requireAdmin(req, "finance", "operations");
  const draft = cleanDraft(req.data?.draft);
  const problems = validateSet(draft);
  await DRAFT().set({ ...draft, status: "draft", updatedBy: a.email, updatedAt: FieldValue.serverTimestamp() });
  await audit(a, "tariffs.draft", "tariffVersions/draft", null, { categories: draft.categories.length, scope: draft.scope }, ip(req));
  return { ok: true, problems };
});

/**
 * Preview fees from the real calculators: marketplace (domain.deliveryFee + split) and parcel (quoteParcel) for each
 * category of the draft (or a draft sent with the request), at a distance and optional parcel weight band.
 */
export const admin_tariffs_preview = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "analyst");
  const cfg: any = await loadConfig();
  const draft = req.data?.draft ? cleanDraft(req.data.draft) : (await loadDraft(cfg)).draft;
  const km = num(req.data?.km, NaN);
  if (!(km >= 0 && km <= 1000)) throw new HttpsError("invalid-argument", "Enter a distance between 0 and 1,000 km.");
  const band = WEIGHT_BANDS.includes(req.data?.weightBand) ? String(req.data.weightBand) : undefined;
  const set = { ...draft, version: 0, effectiveFromMs: 0 } as TariffSet;
  const fuel = fuelOf(cfg);
  const rows = draft.categories.filter((c) => !req.data?.categoryId || c.id === req.data.categoryId).map((c) => {
    const lines = surchargeLines(set.surcharges, km, { difficultAccess: req.data?.difficultAccess === true, loadKg: band ? bandMaxKg(band) : undefined });
    const f = feeConfigFor(cfg, c, lines);
    const fee = deliveryFee(km, f);
    const s = split(0, fee, f);
    const pq = quoteParcel(km, 0, 0, parcelConfigFor(cfg, set, c, lines), band);
    return { id: c.id, label: c.label, active: c.active, km,
      marketplace: { deliveryNgwee: fee, minApplied: fee === Math.round(c.minFee * 100) + (f.deliverySurchargeNgwee ?? 0) && c.minFee * 100 > (c.baseFee + km * c.perKm) * 100,
        riderPayoutNgwee: s.riderNetNgwee, platformNgwee: s.riderPlatformFeeNgwee, socialFundNgwee: s.socialFundNgwee, surcharges: lines.filter((l) => l.code !== "heavy_load") },
      parcel: { deliveryNgwee: pq.deliveryNgwee, serviceFeeNgwee: pq.sendingNgwee, totalNgwee: pq.totalNgwee, riderPayoutNgwee: pq.riderEarningsNgwee, platformNgwee: pq.platformFeeNgwee, socialFundNgwee: pq.socialFundNgwee },
      estimate: assess(c, fuel, km, { returnTripFactor: draft.returnTripFactor, socialFundPct: Number(cfg.socialFundPct ?? 5) }) };
  });
  return { km, weightBand: band ?? null, rows };
});

/** Publish the draft (Super Admin). Immediately, or at a later effective time. Completed and paid orders keep their own snapshot. */
export const admin_tariffs_publish = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const reason = String(req.data?.reason ?? "").trim();
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Say why the tariffs are changing (at least 5 characters).");
  const now = Date.now();
  const effectiveFromMs = req.data?.effectiveFromMs == null ? now : Math.round(Number(req.data.effectiveFromMs));
  if (!Number.isFinite(effectiveFromMs) || effectiveFromMs < now - 60_000) throw new HttpsError("invalid-argument", "The effective time can't be in the past.");
  const d = await DRAFT().get();
  if (!d.exists) throw new HttpsError("failed-precondition", "Save the draft before publishing.");
  const draft = cleanDraft(d.data());
  const problems = validateSet(draft);
  if (problems.length) throw new HttpsError("failed-precondition", `Fix these first: ${problems.slice(0, 3).join(" ")}`);
  const r = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(CFG())).data() ?? {};
    const lastVersion = Math.max(Number(cur.vehicleTariffs?.version ?? 0), Number(cur.vehicleTariffsNext?.version ?? 0), Number(cur.tariffVersionSeq ?? 0));
    const version = lastVersion + 1;
    const immediate = effectiveFromMs <= now + 60_000;
    const set: TariffSet = { ...draft, version, effectiveFromMs: immediate ? now : effectiveFromMs, publishedAt: now, publishedBy: a.email, reason };
    const previous = cur.vehicleTariffs ? { kind: "vehicle_tariffs", version: cur.vehicleTariffs.version, categories: cur.vehicleTariffs.categories, scope: cur.vehicleTariffs.scope }
      : { kind: "legacy", ...legacyValues(cur) };
    tx.set(CFG(), { ...(immediate ? { vehicleTariffs: set, vehicleTariffsNext: FieldValue.delete() } : { vehicleTariffsNext: set }),
      tariffVersionSeq: version, version: (cur.version ?? 0) + 1, updatedBy: a.email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(db.doc(`tariffVersions/v${version}`), { ...set, status: immediate ? "published" : "scheduled", previous, publishedAt: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp() });
    if (immediate && cur.vehicleTariffs?.version) tx.set(db.doc(`tariffVersions/v${cur.vehicleTariffs.version}`), { status: "superseded", supersededAt: FieldValue.serverTimestamp(), supersededBy: version }, { merge: true });
    return { version, immediate, previous };
  });
  await audit(a, "tariffs.publish", `tariffVersions/v${r.version}`, r.previous, { version: r.version, effectiveFromMs, reason, scope: draft.scope }, ip(req));
  return { ok: true, version: r.version, effectiveFromMs: r.immediate ? now : effectiveFromMs, scheduled: !r.immediate };
});

/** Stop using vehicle tariffs (Super Admin): checkout goes back to the platform's base/per-km fees. Paid orders keep theirs. */
export const admin_tariffs_disable = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const reason = String(req.data?.reason ?? "").trim();
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Say why (at least 5 characters).");
  const cfg: any = await loadConfig();
  const seq = Math.max(Number(cfg.tariffVersionSeq ?? 0), Number(cfg.vehicleTariffs?.version ?? 0)) + 1;
  await db.runTransaction(async (tx) => {
    tx.set(CFG(), { vehicleTariffs: FieldValue.delete(), vehicleTariffsNext: FieldValue.delete(), tariffVersionSeq: seq, updatedBy: a.email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(db.doc(`tariffVersions/v${seq}`), { version: seq, status: "disabled", reason, publishedBy: a.email, publishedAt: FieldValue.serverTimestamp(), categories: [],
      previous: cfg.vehicleTariffs ? { kind: "vehicle_tariffs", version: cfg.vehicleTariffs.version, categories: cfg.vehicleTariffs.categories } : null });
    if (cfg.vehicleTariffs?.version) tx.set(db.doc(`tariffVersions/v${cfg.vehicleTariffs.version}`), { status: "superseded", supersededBy: seq }, { merge: true });
  });
  await audit(a, "tariffs.disable", "platformConfig/default", { version: cfg.vehicleTariffs?.version ?? null }, { reason }, ip(req));
  return { ok: true };
});

/** Update the petrol/diesel assumptions (Super Admin). Changes estimates only — never a published tariff or an order. */
export const admin_fuelPrices_update = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const petrol = num(req.data?.petrol, NaN), diesel = num(req.data?.diesel, NaN);
  if (!(petrol > 0 && petrol < 200) || !(diesel > 0 && diesel < 200)) throw new HttpsError("invalid-argument", "Enter fuel prices per litre between K0 and K200.");
  const reason = String(req.data?.reason ?? "").trim().slice(0, 200);
  const cfg: any = await loadConfig();
  const previous = fuelOf(cfg);
  const now = Date.now();
  await CFG().set({ fuelPrices: { petrol, diesel, updatedBy: a.email, updatedAtMs: now } }, { merge: true });
  await db.collection("fuelPriceHistory").add({ petrol, diesel, previous, by: a.email, at: FieldValue.serverTimestamp(), reason });
  await audit(a, "fuel.update", "platformConfig/default.fuelPrices", previous, { petrol, diesel, reason }, ip(req));
  const { draft } = await loadDraft(cfg);
  return { ok: true, previous, fuel: { petrol, diesel }, assessment: assessmentTable(draft, { petrol, diesel }, Number(cfg.socialFundPct ?? 5)) };
});

/* ------------------------------------------------------------------ delivery affordability & performance */

const DONE = new Set(["DELIVERED", "COMPLETED"]), CANCELLED = new Set(["REFUNDED", "CANCELLED"]);

/**
 * Delivery economics from the order and parcel records (their own snapshots): charge, distance, payout, platform revenue,
 * estimated fuel/operating cost, completion and cancellation, delivery as % of goods, rider utilisation. Filters: date
 * range, vehicle category, rider, city, status. Estimates use the current category assumptions and fuel prices.
 */
export const admin_deliveryEconomics = onCall(async (req) => {
  const sc = await import("./franchise/scope");
  const { scope } = await sc.requireScopedAdmin(req, "finance", "operations", "analyst");
  const cfg: any = await loadConfig();
  const toMs = Number(req.data?.toMs) || Date.now(), fromMs = Number(req.data?.fromMs) || toMs - 30 * 86_400_000;
  if (toMs - fromMs > 93 * 86_400_000) throw new HttpsError("invalid-argument", "Choose a period of at most 3 months.");
  const want = { category: req.data?.categoryId || null, rider: req.data?.riderUid || null, city: req.data?.cityId || null, status: String(req.data?.status ?? "all") };
  const { Timestamp } = await import("firebase-admin/firestore");
  const [orders, parcels] = await Promise.all([
    db.collection("orders").where("createdAt", ">=", Timestamp.fromMillis(fromMs)).where("createdAt", "<=", Timestamp.fromMillis(toMs)).limit(4000).get(),
    db.collection("parcels").where("createdAt", ">=", Timestamp.fromMillis(fromMs)).where("createdAt", "<=", Timestamp.fromMillis(toMs)).limit(4000).get(),
  ]);
  const { geoData } = await import("./geozones/store");
  const { resolveZone } = await import("./geozones/core");
  const geo = await geoData();
  const zoneAt = (p: any) => p && Number.isFinite(Number(p.lat)) ? resolveZone(geo.index, Number(p.lat), Number(p.lng)) : null;
  const cityAt = (p: any) => zoneAt(p)?.cityId ?? null;
  // Area-limited admins: only deliveries picked up in their area (zone where known, else city).
  const visible = (p: any, cityId: string | null) => scope === null || sc.inScope(scope, sc.areaChain(geo, { zoneId: zoneAt(p)?.zoneId ?? null, cityId }));
  const set = activeSet(cfg) ?? ({ ...proposedSet(), version: 0, effectiveFromMs: 0 } as TariffSet);
  const draftCats = (await loadDraft(cfg)).draft.categories;
  const catById = (id: string) => set.categories.find((c) => c.id === id) ?? draftCats.find((c) => c.id === id);
  const fuel = fuelOf(cfg);
  type Row = { kind: "order" | "parcel"; category: string; state: string; paid: boolean; km: number; chargeNgwee: number; goodsNgwee: number; payoutNgwee: number; platformNgwee: number; riderUid: string | null; cityId: string | null };
  const rows: Row[] = [];
  for (const d of orders.docs) {
    const o = d.data();
    if (o.fulfilment === "collection" || !(o.deliveryNgwee > 0)) continue;
    const s = split(o.goodsNgwee ?? 0, o.deliveryNgwee, o.feeSnapshot ?? cfg);
    rows.push({ kind: "order", category: o.deliveryVehicleCategory ?? "legacy", state: String(o.state), paid: o.paymentStatus === "PAID" || !["INITIATED", "CANCELLED"].includes(o.state),
      km: Number(o.distanceKm ?? 0), chargeNgwee: o.deliveryNgwee, goodsNgwee: Number(o.goodsNgwee ?? 0), payoutNgwee: s.riderNetNgwee, platformNgwee: s.riderPlatformFeeNgwee,
      riderUid: o.riderUid ?? null, cityId: cityAt(o.pickupGeo) });
    if (!visible(o.pickupGeo, rows[rows.length - 1].cityId)) rows.pop();
  }
  for (const d of parcels.docs) {
    const p = d.data();
    if (p.env === "sandbox" || !p.fees) continue;
    rows.push({ kind: "parcel", category: p.fees.tariff?.categoryId ?? "legacy", state: String(p.status), paid: p.status !== "PENDING_PAYMENT" && !(p.status === "CANCELLED" && !p.paidAt),
      km: Number(p.distanceKm ?? 0), chargeNgwee: Number(p.fees.deliveryNgwee ?? 0), goodsNgwee: 0, payoutNgwee: Number(p.fees.riderEarningsNgwee ?? 0),
      platformNgwee: Number(p.fees.platformFeeNgwee ?? 0), riderUid: p.riderUid ?? null, cityId: p.cityId ?? cityAt(p.pickup) });
    if (!visible(p.pickup, rows[rows.length - 1].cityId)) rows.pop();
  }
  const filtered = rows.filter((r) => (!want.category || r.category === want.category) && (!want.rider || r.riderUid === want.rider) && (!want.city || r.cityId === want.city)
    && (want.status === "all" || (want.status === "completed" ? DONE.has(r.state) : want.status === "cancelled" ? CANCELLED.has(r.state) : !DONE.has(r.state) && !CANCELLED.has(r.state))));
  const groups = new Map<string, Row[]>();
  for (const r of filtered) groups.set(r.category, [...(groups.get(r.category) ?? []), r]);
  const avg = (xs: number[]) => xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0;
  const byCategory = [...groups.entries()].map(([id, rs]) => {
    const c = catById(id);
    const paid = rs.filter((r) => r.paid);
    const est = c ? paid.map((r) => assess(c, fuel, r.km, { returnTripFactor: set.returnTripFactor, socialFundPct: Number(cfg.socialFundPct ?? 5) })) : [];
    const goods = paid.filter((r) => r.kind === "order" && r.goodsNgwee > 0);
    const unpaidCancelled = rs.filter((r) => r.kind === "order" && !r.paid && CANCELLED.has(r.state));
    return { id, label: c?.label ?? (id === "legacy" ? "Before vehicle tariffs" : id), deliveries: paid.length, completed: rs.filter((r) => DONE.has(r.state)).length,
      cancelled: rs.filter((r) => CANCELLED.has(r.state)).length, avgChargeNgwee: avg(paid.map((r) => r.chargeNgwee)), avgKm: Math.round(avg(paid.map((r) => r.km * 100))) / 100,
      avgPayoutNgwee: avg(paid.map((r) => r.payoutNgwee)), platformRevenueNgwee: paid.reduce((a, r) => a + r.platformNgwee, 0), chargesNgwee: paid.reduce((a, r) => a + r.chargeNgwee, 0),
      payoutsNgwee: paid.reduce((a, r) => a + r.payoutNgwee, 0),
      estFuelNgwee: avg(est.map((e) => e.fuelNgwee)), estOperatingNgwee: avg(est.map((e) => e.operatingCostNgwee)), estimated: !!c,
      payoutBelowEstimate: !!c && est.length > 0 && avg(paid.map((r) => r.payoutNgwee)) < avg(est.map((e) => e.operatingCostNgwee)),
      deliveryPctOfGoods: goods.length ? Math.round((goods.reduce((a, r) => a + r.chargeNgwee, 0) / Math.max(1, goods.reduce((a, r) => a + r.goodsNgwee, 0))) * 1000) / 10 : null,
      // Proxy only: orders created but never paid and then cancelled; their delivery share vs paid orders. Not proof that price caused it.
      unpaidCancelled: unpaidCancelled.length, unpaidDeliveryPctOfGoods: unpaidCancelled.length ? Math.round((unpaidCancelled.reduce((a, r) => a + r.chargeNgwee, 0) / Math.max(1, unpaidCancelled.reduce((a, r) => a + r.goodsNgwee, 0))) * 1000) / 10 : null };
  }).sort((a, b) => b.deliveries - a.deliveries);
  const riders = new Map<string, { deliveries: number; earningsNgwee: number; km: number }>();
  for (const r of filtered) if (r.riderUid && DONE.has(r.state)) { const x = riders.get(r.riderUid) ?? { deliveries: 0, earningsNgwee: 0, km: 0 }; x.deliveries++; x.earningsNgwee += r.payoutNgwee; x.km += r.km; riders.set(r.riderUid, x); }
  const top = [...riders.entries()].sort((a, b) => b[1].deliveries - a[1].deliveries).slice(0, 25);
  const names = top.length ? await db.getAll(...top.map(([u]) => db.doc(`users/${u}`)), { fieldMask: ["fullName", "vehicle"] }) : [];
  const days = Math.max(1, (toMs - fromMs) / 86_400_000);
  return {
    fromMs, toMs, truncated: orders.size >= 4000 || parcels.size >= 4000, fuel, categories: set.categories.map((c) => ({ id: c.id, label: c.label })),
    cities: [...new Set(rows.map((r) => r.cityId).filter(Boolean))].sort(),
    totals: { deliveries: filtered.filter((r) => r.paid).length, chargesNgwee: filtered.filter((r) => r.paid).reduce((a, r) => a + r.chargeNgwee, 0),
      payoutsNgwee: filtered.filter((r) => r.paid).reduce((a, r) => a + r.payoutNgwee, 0), platformRevenueNgwee: filtered.filter((r) => r.paid).reduce((a, r) => a + r.platformNgwee, 0),
      completed: filtered.filter((r) => DONE.has(r.state)).length, cancelled: filtered.filter((r) => CANCELLED.has(r.state)).length },
    byCategory,
    riders: top.map(([uid, x], i) => ({ uid, name: names[i]?.get("fullName") ?? uid, vehicle: names[i]?.get("vehicle") ?? null, deliveries: x.deliveries, earningsNgwee: x.earningsNgwee,
      perDay: Math.round((x.deliveries / days) * 10) / 10, avgKm: Math.round((x.km / x.deliveries) * 10) / 10 })),
  };
});
