/**
 * Back office: parcel prices and the optional extras for a country outside Zambia (stored on countryCommerce/{cc}), and
 * the app's list of service cities for the signed-in user's country. Only a Super Admin changes settings; every change
 * is audited, and turning parcels or an extra on needs the explicit production-change confirmation, because it starts
 * taking real money in that country.
 */
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { requireScopedAdmin } from "../franchise/scope";
import { audit, requireUser } from "../util";
import { _clearLocalCache, NO_EXTRAS, PARCEL_DEFAULT_PCTS, parcelProblems, serviceCities, type CountryExtras, type CountryParcels } from "./local";
import { HOME_COUNTRY } from "./routing";

const ccOf = (v: unknown) => { const c = String(v ?? "").trim().toUpperCase(); if (!/^[A-Z]{2}$/.test(c)) throw new HttpsError("invalid-argument", "Use the 2-letter country code."); return c; };
const reasonOf = (v: unknown) => { const r = String(v ?? "").trim().slice(0, 500); if (r.length < 5) throw new HttpsError("invalid-argument", "Give a reason (kept in the audit log)."); return r; };

async function countryFor(req: CallableRequest) {
  const a = await requireScopedAdmin(req, "super_admin" as any);
  const cc = ccOf(req.data?.code);
  if (cc === HOME_COUNTRY) throw new HttpsError("failed-precondition", "Zambia's parcel prices and options are set under Fees & config.");
  const country = (await db.doc(`countries/${cc}`).get()).data();
  if (!country) throw new HttpsError("not-found", `Country ${cc} isn't set up.`);
  const ref = db.doc(`countryCommerce/${cc}`), before = (await ref.get()).data() ?? null;
  if (before?.currency && before.currency !== country.currency)
    throw new HttpsError("failed-precondition", `This country's prices are in ${before.currency} but its currency is now ${country.currency}. Save the selling prices again in ${country.currency} first.`);
  return { a, cc, country, ref, before };
}

/** Parcel prices (minor units of the country's currency) and whether parcels are open there. */
export const admin_countryParcels_save = onCall(async (req) => {
  const { a, cc, country, ref, before } = await countryFor(req);
  const d = req.data ?? {};
  const whole = (v: unknown) => (v === "" || v === null || v === undefined ? 0 : Number(v));
  const pct = (v: unknown, k: keyof typeof PARCEL_DEFAULT_PCTS) => (v === "" || v === null || v === undefined ? PARCEL_DEFAULT_PCTS[k] : Number(v));
  const parcels: CountryParcels = {
    enabled: d.enabled === true,
    baseMinor: whole(d.baseMinor), perKmMinor: whole(d.perKmMinor), minMinor: whole(d.minMinor),
    sendingFeePct: pct(d.sendingFeePct, "sendingFeePct"), sendingFeeCapPct: pct(d.sendingFeeCapPct, "sendingFeeCapPct"), minSendingMinor: whole(d.minSendingMinor),
    riderPlatformFeePct: pct(d.riderPlatformFeePct, "riderPlatformFeePct"), socialFundPct: pct(d.socialFundPct, "socialFundPct"), heavyPerKgMinor: whole(d.heavyPerKgMinor),
    insurancePct: pct(d.insurancePct, "insurancePct"), insuranceMaxDeclaredMinor: whole(d.insuranceMaxDeclaredMinor), insuranceMinMinor: whole(d.insuranceMinMinor),
  };
  const problems = parcelProblems(parcels);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const reason = reasonOf(d.reason);
  if (!!before?.parcels?.enabled !== parcels.enabled && d.confirmProductionChange !== true)
    throw new HttpsError("failed-precondition", "Opening or closing parcels changes real payments in this country. Confirm the production change to continue.");
  await ref.set({ parcels, currency: String(country.currency), country: cc, updatedBy: a.email, updatedAtMs: Date.now() }, { merge: true });
  _clearLocalCache();
  await audit(a, "country.parcels_save", ref.path, before?.parcels ?? null, { ...parcels, reason }, req.rawRequest?.ip);
  return { ok: true };
});

/** The optional extras: restaurants, pickup SMS (with its fee), coupons, Growth credits. All off until turned on. */
export const admin_countryExtras_save = onCall(async (req) => {
  const { a, cc, country, ref, before } = await countryFor(req);
  const d = req.data ?? {};
  const fee = d.pickupSmsFeeMinor === "" || d.pickupSmsFeeMinor == null ? 0 : Number(d.pickupSmsFeeMinor);
  if (!Number.isInteger(fee) || fee < 0) throw new HttpsError("invalid-argument", "The pickup SMS fee must be a whole number of minor units, 0 or more.");
  const whole = (k: string) => { const v = d[k] === "" || d[k] == null ? 0 : Number(d[k]); if (!Number.isInteger(v) || v < 0) throw new HttpsError("invalid-argument", `${k} must be a whole number of minor units, 0 or more.`); return v; };
  const extras: CountryExtras = { restaurants: d.restaurants === true, pickupSms: d.pickupSms === true, pickupSmsFeeMinor: fee, coupons: d.coupons === true, growth: d.growth === true,
    growthMonthlyBudgetMinor: whole("growthMonthlyBudgetMinor"), growthTotalBudgetMinor: whole("growthTotalBudgetMinor"),
    growthMaxPerUserMonthMinor: whole("growthMaxPerUserMonthMinor"), growthMinRewardMinor: whole("growthMinRewardMinor") };
  if (extras.growth && (!(extras.growthMonthlyBudgetMinor! > 0) || !(extras.growthTotalBudgetMinor! > 0)))
    throw new HttpsError("invalid-argument", `Set a monthly and a total Growth Rewards budget in ${country.currency} before turning Growth on.`);
  if ((extras.growthMonthlyBudgetMinor ?? 0) > (extras.growthTotalBudgetMinor ?? 0) && extras.growth) throw new HttpsError("invalid-argument", "The monthly Growth budget can't be more than the total budget.");
  const reason = reasonOf(d.reason);
  const prev: CountryExtras = { ...NO_EXTRAS, ...(before?.extras ?? {}) };
  const turnedOn = (["restaurants", "pickupSms", "coupons", "growth"] as const).filter((k) => extras[k] && !prev[k]);
  const budgetChanged = extras.growth && (["growthMonthlyBudgetMinor", "growthTotalBudgetMinor", "growthMaxPerUserMonthMinor"] as const).some((k) => (extras[k] ?? 0) !== (prev[k] ?? 0));
  if ((turnedOn.length || budgetChanged || (extras.pickupSms && fee !== prev.pickupSmsFeeMinor)) && d.confirmProductionChange !== true)
    throw new HttpsError("failed-precondition", `Turning on ${turnedOn.join(", ") || "a new pickup SMS fee"} changes what customers pay in this country. Confirm the production change to continue.`);
  await ref.set({ extras, currency: String(country.currency), country: cc, updatedBy: a.email, updatedAtMs: Date.now() }, { merge: true });
  _clearLocalCache();
  await audit(a, "country.extras_save", ref.path, before?.extras ?? null, { ...extras, reason }, req.rawRequest?.ip);
  return { ok: true };
});

/**
 * The app's cities for the signed-in user's country (Zones & cities set-up). Zambia returns `builtIn: true`: the app
 * keeps its own list. Also says whether parcels are open there and in which currency.
 */
export const geo_serviceCities = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cc = String((await db.doc(`users/${uid}`).get()).get("countryCode") ?? HOME_COUNTRY);
  if (cc === HOME_COUNTRY) return { countryCode: cc, builtIn: true, cities: [], parcelsOpen: true, currency: "ZMW" };
  const { localContext } = await import("./local");
  const ctx = await localContext(cc);
  const cities = await serviceCities(cc);
  return { countryCode: cc, builtIn: false, parcelsOpen: !!ctx?.parcels, currency: ctx?.currency ?? null, extras: ctx?.extras ?? NO_EXTRAS,
    cities: cities.map((c) => ({ id: c.id, name: c.name, lat: c.lat, lng: c.lng, radiusKm: c.radiusKm, neighbourhoods: c.neighbourhoods })) };
});
