/** Demo-mode stand-ins for the tariff callables (same payload shapes as functions/src/tariffs-admin.ts; illustrative only). */
type Cat = { id: string; label: string; vehicles: string[]; maxKg: number; baseFee: number; perKm: number; minFee: number; platformPct: number; fuelType: "petrol" | "diesel";
  litresPer100Km: number; maintenancePerKm: number; tyresPerKm: number; depreciationPerKm: number; otherPerKm: number; labourPerHour: number; avgSpeedKmh: number; active: boolean };
const c = (id: string, label: string, vehicles: string[], maxKg: number, baseFee: number, perKm: number, minFee: number, fuelType: "petrol" | "diesel", l: number, m: number, t: number, d: number, lab: number, sp: number): Cat =>
  ({ id, label, vehicles, maxKg, baseFee, perKm, minFee, platformPct: 8, fuelType, litresPer100Km: l, maintenancePerKm: m, tyresPerKm: t, depreciationPerKm: d, otherPerKm: 0, labourPerHour: lab, avgSpeedKmh: sp, active: true });
const proposed = () => ({ scope: { marketplace: true, parcels: true }, returnTripFactor: 0.5,
  surcharges: { extendedFromKm: 0, extendedPerKm: 0, difficultAccessFee: 0, difficultAccessZoneIds: [] as string[], heavyFromKg: 5, heavyPerKg: 0, additionalStopFee: 0, waitingFreeMin: 10, waitingPerMin: 0, loadingFee: 0 },
  categories: [c("motorbike", "Motorbike", ["Motorbike", "Bicycle", "On foot"], 15, 10, 3.5, 20, "petrol", 3, .3, .1, .4, 25, 25), c("car", "Car / sedan", ["Car"], 30, 20, 6.5, 35, "petrol", 7.5, .8, .3, 1.2, 30, 30),
    c("suv", "SUV / crossover", ["SUV"], 60, 25, 7.5, 40, "petrol", 10, 1, .4, 1.6, 30, 30), c("pickup", "Pickup truck", ["Pickup"], 1000, 35, 9, 50, "diesel", 11, 1.2, .5, 1.8, 35, 30),
    c("van", "Delivery van", ["Van"], 1200, 40, 10, 60, "diesel", 12, 1.3, .5, 2, 35, 30), c("small_truck", "Small truck", ["Small truck"], 3500, 65, 14, 90, "diesel", 16, 2, .8, 3, 40, 28),
    c("medium_truck", "Medium truck", ["Medium truck"], 8000, 90, 17, 120, "diesel", 25, 3, 1.2, 4.5, 45, 25), c("heavy_truck", "Heavy truck", ["Heavy truck"], 30000, 120, 22, 160, "diesel", 35, 4.5, 2, 6, 50, 22)] });

const st: { draft: ReturnType<typeof proposed>; proposal: boolean; published: any; fuel: { petrol: number; diesel: number; updatedBy: string | null; updatedAt: number | null }; history: any[]; fuelHistory: any[] } =
  { draft: proposed(), proposal: true, published: null, fuel: { petrol: 34.63, diesel: 38.18, updatedBy: null, updatedAt: null }, history: [], fuelHistory: [] };
const legacy = { deliveryBaseFee: 15, deliveryFeePerKm: 4, riderPlatformFeePct: 8, parcelBaseFee: 30, parcelPerKmRate: 4.5, parcelMinFee: 30, parcelPlatformFeePct: 10, socialFundPct: 5 };

function assess(k: Cat, km: number, rf: number) {
  const op = km * (1 + rf), fee = Math.max(Math.round(k.minFee * 100), Math.round((k.baseFee + km * k.perKm) * 100));
  const platform = Math.round(fee * k.platformPct / 100), fund = Math.round(fee * 5 / 100), payout = fee - platform - fund;
  const fuel = Math.round(op * k.litresPer100Km / 100 * st.fuel[k.fuelType] * 100), vehicle = Math.round(op * (k.maintenancePerKm + k.tyresPerKm + k.depreciationPerKm + k.otherPerKm) * 100);
  const labour = Math.round((op / Math.max(1, k.avgSpeedKmh) + 1 / 6) * k.labourPerHour * 100), cost = fuel + vehicle + labour;
  return { km, operatingKm: Math.round(op * 10) / 10, feeNgwee: fee, riderPayoutNgwee: payout, platformNgwee: platform, socialFundNgwee: fund, fuelNgwee: fuel, vehicleCostNgwee: vehicle, labourNgwee: labour,
    operatingCostNgwee: cost, riderMarginNgwee: payout - cost, sustainable: payout >= cost, costCoverPct: cost ? Math.round(payout / cost * 100) : 100 };
}
const table = (s: ReturnType<typeof proposed>) => s.categories.map((k) => { const rows = [3, 8, 15, 30].map((km) => assess(k, km, s.returnTripFactor));
  return { id: k.id, label: k.label, active: k.active, fuelPerKmNgwee: Math.round(k.litresPer100Km / 100 * st.fuel[k.fuelType] * 100), runningPerKmNgwee: 0, rows, insufficientAt: rows.filter((r) => !r.sustainable).map((r) => r.km) }; });
function problems(s: ReturnType<typeof proposed>) {
  const p: string[] = [];
  for (const k of s.categories) {
    if (!/^[a-z][a-z0-9_]{1,30}$/.test(k.id)) p.push(`${k.label || k.id}: id must be lower-case letters, digits or _.`);
    for (const f of ["baseFee", "perKm", "minFee", "platformPct"] as const) if (!(Number(k[f]) >= 0)) p.push(`${k.label}: ${f} must be a number ≥ 0.`);
    if (k.platformPct > 50) p.push(`${k.label}: platform share above 50% isn't allowed.`);
    if (k.minFee > 0 && k.minFee < k.baseFee) p.push(`${k.label}: the minimum fee is below the base fee, so it never applies.`);
  }
  if (!s.categories.some((k) => k.active)) p.push("At least one category must stay active, or checkout would have no delivery price.");
  return p;
}

export const tariffDemoFns: Record<string, (d: any) => unknown> = {
  admin_tariffs: () => ({ canPublish: true, draft: st.draft, draftIsProposal: st.proposal, draftMeta: {}, problems: problems(st.draft), published: st.published, scheduled: null, legacy,
    fuel: { ...st.fuel, isDefault: !st.fuel.updatedBy }, assessment: table(st.draft), publishedAssessment: st.published ? table(st.published) : null,
    comparison: st.draft.categories.map((k) => { const live = st.published?.categories.find((x: Cat) => x.id === k.id);
      return { id: k.id, label: k.label, legacy: !live, current: live ? { baseFee: live.baseFee, perKm: live.perKm, minFee: live.minFee, platformPct: live.platformPct, source: "vehicle tariff" }
        : { baseFee: legacy.deliveryBaseFee, perKm: legacy.deliveryFeePerKm, minFee: 0, platformPct: legacy.riderPlatformFeePct, source: "current platform fee (all vehicles)" },
        proposed: { baseFee: k.baseFee, perKm: k.perKm, minFee: k.minFee, platformPct: k.platformPct },
        at10km: { currentNgwee: live ? Math.max(live.minFee * 100, (live.baseFee + 10 * live.perKm) * 100) : (legacy.deliveryBaseFee + 40) * 100, proposedNgwee: Math.max(k.minFee * 100, (k.baseFee + 10 * k.perKm) * 100) } }; }),
    history: st.history, fuelHistory: st.fuelHistory, weightBands: ["Under 1 kg", "1–2 kg", "2–3 kg", "3–4 kg", "4–5 kg", "5–10 kg", "10–15 kg", "15–20 kg", "20–30 kg"] }),
  admin_tariffs_saveDraft: (d) => { st.draft = d.draft; st.proposal = false; return { ok: true, problems: problems(st.draft) }; },
  admin_tariffs_preview: (d) => { const km = Number(d.km); if (!(km >= 0 && km <= 1000)) throw new Error("Enter a distance between 0 and 1,000 km.");
    const s = d.draft ?? st.draft;
    return { km, weightBand: d.weightBand ?? null, rows: s.categories.map((k: Cat) => { const a = assess(k, km, s.returnTripFactor);
      return { id: k.id, label: k.label, active: k.active, km, marketplace: { deliveryNgwee: a.feeNgwee, riderPayoutNgwee: a.riderPayoutNgwee, platformNgwee: a.platformNgwee, socialFundNgwee: a.socialFundNgwee, surcharges: [] },
        parcel: { deliveryNgwee: a.feeNgwee, serviceFeeNgwee: Math.max(1000, Math.round(a.feeNgwee * .15)), totalNgwee: a.feeNgwee + Math.max(1000, Math.round(a.feeNgwee * .15)), riderPayoutNgwee: a.riderPayoutNgwee, platformNgwee: a.platformNgwee, socialFundNgwee: a.socialFundNgwee },
        estimate: a }; }) }; },
  admin_tariffs_publish: (d) => { if (String(d.reason ?? "").trim().length < 5) throw new Error("Say why the tariffs are changing (at least 5 characters).");
    const p = problems(st.draft); if (p.length) throw new Error(`Fix these first: ${p.slice(0, 3).join(" ")}`);
    const version = (st.published?.version ?? 0) + 1; const prev = st.published;
    st.published = { ...structuredClone(st.draft), version, effectiveFromMs: Date.now(), publishedAt: Date.now(), publishedBy: "you (demo)", reason: d.reason };
    st.history = [{ id: `v${version}`, version, status: "published", publishedBy: "you (demo)", publishedAt: Date.now(), effectiveFromMs: Date.now(), reason: d.reason, scope: st.draft.scope,
      categories: st.draft.categories, previous: prev ? { kind: "vehicle_tariffs", version: prev.version } : { kind: "legacy", ...legacy } }, ...st.history.map((h) => h.status === "published" ? { ...h, status: "superseded" } : h)];
    return { ok: true, version, scheduled: false }; },
  admin_tariffs_disable: (d) => { if (String(d.reason ?? "").trim().length < 5) throw new Error("Say why (at least 5 characters).");
    const version = (st.history[0]?.version ?? 0) + 1;
    st.history = [{ id: `v${version}`, version, status: "disabled", publishedBy: "you (demo)", publishedAt: Date.now(), reason: d.reason, categories: [], previous: null }, ...st.history.map((h) => h.status === "published" ? { ...h, status: "superseded" } : h)];
    st.published = null; return { ok: true }; },
  admin_fuelPrices_update: (d) => { const petrol = Number(d.petrol), diesel = Number(d.diesel);
    if (!(petrol > 0 && petrol < 200 && diesel > 0 && diesel < 200)) throw new Error("Enter fuel prices per litre between K0 and K200.");
    st.fuelHistory = [{ id: `f${Date.now()}`, petrol, diesel, previous: { petrol: st.fuel.petrol, diesel: st.fuel.diesel }, by: "you (demo)", at: Date.now(), reason: d.reason ?? "" }, ...st.fuelHistory];
    st.fuel = { petrol, diesel, updatedBy: "you (demo)", updatedAt: Date.now() }; return { ok: true }; },
  admin_deliveryEconomics: (d) => {
    const cats = proposed().categories; const rows = [["motorbike", 412, 2840, 5.6, 2290, 9], ["car", 96, 6650, 7.1, 5520, 3], ["van", 14, 15200, 11.2, 12600, 1], ["legacy", 830, 3410, 6.4, 2900, 22]] as const;
    const byCategory = rows.filter((r) => !d.categoryId || r[0] === d.categoryId).map(([id, n, avg, km, pay, canc]) => { const k = cats.find((x) => x.id === id);
      const est = k ? assess(k, km, .5) : null;
      return { id, label: k?.label ?? "Before vehicle tariffs", deliveries: n, completed: n - canc, cancelled: canc, avgChargeNgwee: avg, avgKm: km, avgPayoutNgwee: pay, platformRevenueNgwee: Math.round(n * avg * .08),
        chargesNgwee: n * avg, payoutsNgwee: n * pay, estFuelNgwee: est?.fuelNgwee ?? 0, estOperatingNgwee: est?.operatingCostNgwee ?? 0, estimated: !!est, payoutBelowEstimate: !!est && pay < est.operatingCostNgwee,
        deliveryPctOfGoods: id === "van" ? 9.5 : 14.2, unpaidCancelled: Math.round(canc / 2), unpaidDeliveryPctOfGoods: 21.3 }; });
    const sum = (k: "deliveries" | "chargesNgwee" | "payoutsNgwee" | "platformRevenueNgwee" | "completed" | "cancelled") => byCategory.reduce((a, r) => a + r[k], 0);
    return { fromMs: d.fromMs ?? Date.now() - 30 * 864e5, toMs: d.toMs ?? Date.now(), truncated: false, fuel: st.fuel, categories: cats.map((k) => ({ id: k.id, label: k.label })), cities: ["lusaka", "ndola", "kitwe"],
      totals: { deliveries: sum("deliveries"), chargesNgwee: sum("chargesNgwee"), payoutsNgwee: sum("payoutsNgwee"), platformRevenueNgwee: sum("platformRevenueNgwee"), completed: sum("completed"), cancelled: sum("cancelled") },
      byCategory, riders: [{ uid: "r1", name: "Mwila Banda", vehicle: "Motorbike", deliveries: 96, earningsNgwee: 219_800, perDay: 3.2, avgKm: 5.1 }, { uid: "r2", name: "Chanda Phiri", vehicle: "Car", deliveries: 41, earningsNgwee: 226_300, perDay: 1.4, avgKm: 7.4 }] };
  },
};
