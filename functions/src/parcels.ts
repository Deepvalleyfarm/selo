/**
 * Parcels Module v2: same-city parcels ≤ 5 kg sent by buyers, sellers and agents, carried by riders.
 * Money: sender pays delivery fee + sending (service) fee (+ insurance) into escrow; the rider's share is released only by
 * a verified 5-digit delivery code (deliveryConfirmation.ts). Only Cloud Functions change `status`.
 */
import { wordmarkSvg } from "./brand";
import { pickupDescription, roadFromAddress } from "./shop-location";
import { normaliseCode, pickupSmsLines, previewCoupon, redeemCouponTx, releaseCoupon, sendPickupSms } from "./pickupSms";
import { createHash, randomBytes } from "node:crypto";
import { FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";
import { HttpsError, onRequest } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { LIPILA_API_KEY, MAPS_API_KEY, SMS_API_KEY, TRACKING_BASE_URL, db, loadConfig, type PlatformConfig, SMS_SECRETS } from "./config";
import { collectionFailureReason, normaliseMsisdn, operatorLabel, withinWorkingHours } from "./domain";
import { disburse } from "./escrow";
import { nearestNeighbourhood, routeDistance } from "./geo";
import { writeLedger } from "./ledger";
import { lipila } from "./lipila";
import {
  batchProblem, canMoveParcel, cityById, cityOf, generatePickupPin, INTERCITY_MESSAGE, quoteParcel, receiverLocked, sameCityProblem, suggestCategory,
  weightOk, PARCEL_CATEGORIES, bandMaxKg, vehicleCanCarry, isCargoBand, heavySurchargeNgwee, haversineKm, type LL, type ParcelStatus,
} from "./parcel-rules";
import { logger } from "firebase-functions/v2";
import { offerInWaves } from "./dispatch";
import { chargedApproachKm, inReach } from "./mobility/reach";
import { audit, notify, requireAdmin, requireUser, str } from "./util";
import { formatMoney } from "./country/commerce";
import { localContext, msisdnIn, parcelContext, serviceCityAt, type LocalContext } from "./country/local";

const ref = (id: string) => db.doc(`parcels/${id}`);
const isLL = (v: any): boolean => !!v && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lng));
const ACTIVE: ParcelStatus[] = ["PENDING_PAYMENT", "AWAITING_RIDER", "RIDER_ASSIGNED", "AWAITING_PAYMENT", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"];
/** A rider's parcels in hand or on the way (counts toward their batch and live position). */
const RIDER_ACTIVE: ParcelStatus[] = ["RIDER_ASSIGNED", "AWAITING_PAYMENT", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"];
/** Pay at pickup and not paid yet: nothing has been collected, so cancelling never needs a refund. */
export const unpaidAtPickup = (p: any) => p?.payAt === "PICKUP" && p?.paymentStatus !== "PAID";
const shortId = () => `PCL-${randomBytes(4).readUInt32BE(0).toString(36).toUpperCase().padStart(7, "0").slice(0, 7)}`;

function move(tx: Transaction, id: string, from: ParcelStatus, to: ParcelStatus, extra: Record<string, unknown> = {}, event?: string) {
  if (!canMoveParcel(from, to)) throw new HttpsError("failed-precondition", `Parcel can't move from ${from} to ${to}.`);
  tx.update(ref(id), { status: to, [`timeline.${to}`]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), ...extra });
  tx.set(db.collection(`parcels/${id}/timeline`).doc(), { event: event ?? to, from, to, at: FieldValue.serverTimestamp() });
}

interface Stop { label: string; address: string; lat: number; lng: number; neighbourhood: string; addressId?: string | null; landmark?: string | null;
  unit?: string | null; road?: string | null; directions?: string; cityId?: string; cityName?: string }
function stop(v: any, field: string, local?: { cityId: string; cityName: string; neighbourhoods: string[]; nearest: string }): Stop {
  if (!v || !isLL(v)) throw new HttpsError("invalid-argument", `Choose the ${field} on the map or from the suggestions.`);
  const at = { lat: Number(v.lat), lng: Number(v.lng) };
  // Zambia: the platform's city gazetteer. Elsewhere: the country's cities and zones from Zones & cities (stopIn).
  const city = local ? { id: local.cityId, name: local.cityName, neighbourhoods: local.neighbourhoods } : cityOf(at);
  if (!city) throw new HttpsError("failed-precondition", `That ${field} is outside the cities we serve.`);
  const nb = typeof v.neighbourhood === "string" && city.neighbourhoods.includes(v.neighbourhood) ? v.neighbourhood : null;
  const label = String(v.label ?? "").slice(0, 80), address = String(v.address ?? v.label ?? "").slice(0, 200);
  const landmark = typeof v.landmark === "string" && v.landmark.trim() ? v.landmark.trim().slice(0, 80) : null;
  const unit = typeof v.unit === "string" && v.unit.trim() ? v.unit.trim().slice(0, 30) : null;   // house / plot / shop / stand number
  const road = (typeof v.road === "string" && v.road.trim() ? v.road.trim().slice(0, 80) : null) ?? (roadFromAddress(address) || null);
  const neighbourhood = nb ?? (local ? local.nearest : nearestNb(at));
  // The words a rider follows to the exact door: "Kabwata Market, Stand 14 · on Burma Road · near Shoprite".
  const place = label && label !== road && !/^pinned location/i.test(label) && !/^-?\d/.test(label) ? label : neighbourhood;
  const directions = pickupDescription({ area: place, standNo: unit, road, landmark }) || address;
  return { label, address, ...at, neighbourhood, addressId: typeof v.addressId === "string" ? v.addressId : null, landmark, unit, road, directions, cityId: city.id, cityName: city.name };
}

/** A stop in the sender's country: Zambia uses the gazetteer; other countries their own service cities. */
async function stopIn(v: any, field: string, ctx: LocalContext): Promise<Stop> {
  if (ctx.home) return stop(v, field);
  if (!v || !isLL(v)) throw new HttpsError("invalid-argument", `Choose the ${field} on the map or from the suggestions.`);
  const hit = await serviceCityAt({ lat: Number(v.lat), lng: Number(v.lng) }, ctx.countryCode);
  if (!hit) throw new HttpsError("failed-precondition", `That ${field} is outside the cities we serve in ${ctx.name}.`);
  return stop(v, field, { cityId: hit.city.id, cityName: hit.city.name, neighbourhoods: hit.city.neighbourhoods, nearest: hit.neighbourhood });
}

/** The sender's country context for parcels (Zambia, or a country whose parcel prices are set and on). */
async function senderContext(uid: string | null | undefined): Promise<LocalContext> {
  const cc = uid ? String((await db.doc(`users/${uid}`).get()).get("countryCode") ?? "ZM") : "ZM";
  return parcelContext(cc);
}
function nearestNb(at: LL) { return nearestNeighbourhood(at)?.name ?? cityOf(at)!.name; }

/* ------------------------------------------------------------------ quote (§4 step 3) */

const cargoMax = (cfg: PlatformConfig) => Math.max(0, Number((cfg as any).parcelCargoMaxKg ?? 8000));
const weightProblem = (cfg: PlatformConfig) => cargoMax(cfg) > 30
  ? `Choose a weight: small parcels up to ${Math.max(5, cfg.parcelMaxWeightKg)} kg, or cargo up to ${cargoMax(cfg) >= 1000 ? `${cargoMax(cfg) / 1000} t` : `${cargoMax(cfg)} kg`}.`
  : `Parcels must be ${Math.max(5, cfg.parcelMaxWeightKg)} kg or less.`;

async function quote(pickup: Stop, dropoff: Stop, declaredNgwee: number, cfg0: PlatformConfig, weightBand?: string, ctx?: LocalContext, vehicleCategory?: unknown) {
  const local = !!ctx && !ctx.home;
  const problem = local
    ? (pickup.cityId !== dropoff.cityId ? `SeloNaChipa only supports same-city deliveries. Please enter a ${pickup.cityName} address.` : null)
    : sameCityProblem(pickup, dropoff);
  if (problem) throw new HttpsError("failed-precondition", problem);
  // Outside Zambia: the country's parcel prices and its own vehicle tariffs (never Zambia's).
  const cfg = local ? { ...cfg0, ...ctx!.parcels, vehicleTariffs: ctx!.tariffs.vehicleTariffs, vehicleTariffsNext: ctx!.tariffs.vehicleTariffsNext } as PlatformConfig : cfg0;
  const r = await routeDistance(pickup, dropoff);
  // Vehicle tariff (tariffs.ts): the smallest suitable category for the weight feeds the same quoteParcel; legacy if none published.
  const T = await import("./tariffs");
  const set = T.activeSet(cfg as any);
  const dropZoneIds = set && (set.surcharges?.difficultAccessZoneIds ?? []).length
    ? (await (await import("./geozones/store")).zonesContaining(dropoff).catch(() => [])).map((z) => z.id) : [];
  // The sender may choose any parcel category that can carry the weight (motorbike, van, trucks); default the smallest.
  const choice = typeof vehicleCategory === "string" && vehicleCategory ? vehicleCategory : null;
  // Small parcel (motorbike) or cargo (van, trucks): the weight band decides which.
  const size = isCargoBand(weightBand) ? "cargo" as const : "small" as const;
  const t = T.resolveDelivery(cfg as any, "parcels", r.distanceKm, { loadKg: weightBand ? bandMaxKg(weightBand) : 0, dropZoneIds, vehicleCategory: choice, size });
  if (size === "cargo" && (!t || T.sizeOf(t.category) !== "cargo"))
    throw new HttpsError("failed-precondition", "Cargo delivery by van or truck isn't priced here yet. Choose a small parcel (up to 30 kg) or try again later.");
  const pcfg = t ? T.parcelConfigFor(cfg, t.set, t.category, t.surcharges) : cfg;
  // Mobility load ranges: a category is offered only if one of its vehicles takes this weight (no truck for a 1 kg parcel).
  const mob = await (await import("./mobility")).loadMobility();
  const Mo = await import("./mobility/model");
  const takes = (c: { vehicles?: string[] }) => Mo.categoryTakes(mob, c.vehicles ?? [], weightBand);
  const choiceBad = !!t && !!choice && t.category.id === choice && !takes(t.category);
  // Pickup reach: the nearest suitable rider's distance to the pickup (up to the cap; the cap when nobody is placed nearby)
  // is part of the delivery price. Only riders within the reach are offered the job and may accept it.
  const reach = mob.pickupReach;
  const cityId = local ? pickup.cityId! : cityOf(pickup)!.id;
  const offered = t ? t.eligible.filter(takes) : [];
  // Without a published vehicle tariff (older pricing) any parcel rider counts ("_any").
  const nearest = reach.on ? await nearestParcelRiderKm(pickup, cityId, t ? [...new Set([t.category.id, ...offered.map((c) => c.id)])] : ["_any"], t?.set ?? null)
    .catch(() => ({} as Record<string, number | null>)) : {};
  const approach = (catId: string | null) => chargedApproachKm(nearest[catId ?? "_any"] ?? null, reach);
  const priced = (c: PlatformConfig | Record<string, any>, catId: string | null) =>
    ({ ...quoteParcel(r.distanceKm + approach(catId), r.durationMin, declaredNgwee, c as any, weightBand), distanceKm: Math.round(r.distanceKm * 10) / 10 });
  const vehicleOptions = t ? offered.map((c) => { const q = priced(T.parcelConfigFor(cfg, t.set, c, t.surcharges), c.id);
    return { categoryId: c.id, label: c.label, deliveryNgwee: q.deliveryNgwee, totalNgwee: q.totalNgwee, size: T.sizeOf(c), maxKg: c.maxKg, pickupKm: approach(c.id) }; }) : [];
  const chosenId = t?.category.id ?? null;
  return { ...priced(pcfg, chosenId), approximate: r.approximate,
    vehicleOptions, vehicleCategory: t?.category.id ?? null, vehicleLabel: t?.category.label ?? null, vehicleChoiceInvalid: !!t?.invalidChoice || choiceBad, size,
    surchargeLines: t?.surcharges ?? [], pickupKm: approach(chosenId), tripKm: Math.round(r.distanceKm * 10) / 10, reach,
    cityId, cityName: local ? pickup.cityName! : cityOf(pickup)!.name,
    pcfg, tariff: t ? T.snapshotOf(t.set, t.category, t.surcharges) : null, countryCode: ctx?.countryCode ?? "ZM", currency: ctx?.currency ?? "ZMW" };
}

/**
 * Nearest online rider per parcel category (km to the pickup, straight line), from positions in the last 15 minutes in
 * the same city, for pricing the approach. Null when nobody suitable is placed.
 */
async function nearestParcelRiderKm(pickup: LL, cityId: string, categoryIds: string[], tset: any): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = Object.fromEntries(categoryIds.map((c) => [c, null]));
  if (!categoryIds.length) return out;
  const { parcelRiderEligible } = await import("./tariffs");
  const online = await db.collection("riderPresence").where("isOnline", "==", true).limit(300).get();
  const now = Date.now();
  const fresh = online.docs.filter((d) => (d.get("activeCount") ?? 0) === 0 && d.get("geo") && isLL(d.get("geo")) && now - Number(d.get("lastPingAt")?.toMillis?.() ?? 0) <= 15 * 60_000);
  if (!fresh.length) return out;
  const [users, areas] = await Promise.all([db.getAll(...fresh.map((d) => db.doc(`users/${d.id}`))), db.getAll(...fresh.map((d) => db.doc(`riderAreas/${d.id}`)))]);
  fresh.forEach((d, i) => {
    const u = users[i]?.data();
    if (!u || u.role !== "RIDER" || u.accountStatus !== "ACTIVE" || (areas[i]?.get("cityId") && areas[i]?.get("cityId") !== cityId)) return;
    const km = haversineKm(pickup, d.get("geo"));
    for (const c of categoryIds) if (parcelRiderEligible(tset, u.vehicle, c) && (out[c] === null || km < out[c]!)) out[c] = Math.round(km * 10) / 10;
  });
  return out;
}

/** A chosen vehicle must be one that can carry the parcel, at the price the sender saw. */
function vehicleGuard(q: { vehicleChoiceInvalid?: boolean; vehicleLabel?: string | null; deliveryNgwee: number }, d: { vehicleCategory?: unknown; expectedDeliveryNgwee?: unknown }) {
  if (q.vehicleChoiceInvalid) throw new HttpsError("invalid-argument", "That vehicle can't carry this parcel. Choose one of the options shown.");
  const exp = d.expectedDeliveryNgwee;
  // Never more than the price the sender saw (a lower one — e.g. a rider came closer — is kept).
  if (exp != null && exp !== "" && Number.isFinite(Number(exp)) && q.deliveryNgwee > Number(exp))
    throw new HttpsError("aborted", "The delivery price has changed. Check the new price and confirm again.");
}

/** What the sender sees: delivery fee, service fee, insurance, total, ETA. Never a per-km rate or percentages (§3.4). */
/** Pickup-SMS fee: Zambia's notification fee table; elsewhere the country's own (when pickup SMS is on there). */
async function pickupSmsFee(ctx: LocalContext, cfg: PlatformConfig) {
  if (ctx.home) return (await import("./franchise/buyerFees")).notificationFeeNgwee("pickup_sms", cfg as any);
  return ctx.extras.pickupSms ? ctx.extras.pickupSmsFeeMinor : 0;
}

export const parcel_quote = onCall({ secrets: [...SMS_SECRETS, MAPS_API_KEY] }, async (req) => {
  requireUser(req); // every registered user may send parcels (buyers, sellers, agents, riders, restaurant and corporate staff)
  const ctx = await senderContext(req.auth?.uid);
  (await import("./franchise/buyerFees")).assertNoBuyerAccessFee(req.data); // buyers never pay subscription/membership/access fees
  const cfg = await loadConfig();
  const declared = Math.max(0, Math.round(Number(req.data?.declaredValueNgwee) || 0));
  const band = weightOk(req.data?.weightBand, cfg.parcelMaxWeightKg, cargoMax(cfg)) ? String(req.data.weightBand) : undefined;
  const q = await quote(await stopIn(req.data?.pickup, "pickup", ctx), await stopIn(req.data?.dropoff, "delivery address", ctx), req.data?.insured ? declared : 0, cfg, band, ctx, req.data?.vehicleCategory);
  const me = (await db.doc(`users/${req.auth!.uid}`).get()).data() ?? {};
  const couponsOn = ctx.home || ctx.extras.coupons;
  const code = couponsOn && req.data?.smsCouponCode ? normaliseCode(req.data.smsCouponCode) : null;
  const couponIssue = code ? (await previewCoupon(code, { uid: req.auth!.uid, msisdn: me.msisdn })).problem : null;
  const smsFee = await pickupSmsFee(ctx, cfg);
  const smsOn = ctx.home || ctx.extras.pickupSms;
  const sms = pickupSmsLines(smsOn && (req.data?.pickupSms === true || (!!code && !couponIssue)), smsFee, !!code && !couponIssue);
  return { distanceKm: q.distanceKm, approximate: q.approximate, deliveryFeeNgwee: q.deliveryNgwee, serviceFeeNgwee: q.sendingNgwee, insuranceNgwee: q.insuranceNgwee,
    pickupSmsFeeNgwee: sms.feeNgwee, smsCouponDiscountNgwee: sms.discountNgwee, pickupSmsAvailableFeeNgwee: smsOn ? smsFee : null, smsCouponProblem: couponIssue,
    totalNgwee: q.totalNgwee + sms.netNgwee, etaMin: q.etaMin, cityName: q.cityName, countryCode: ctx.countryCode, currency: ctx.currency,
    vehicleCategory: q.vehicleCategory, vehicleLabel: q.vehicleLabel, vehicleOptions: q.vehicleOptions, vehicleChoiceInvalid: q.vehicleChoiceInvalid,
    tripKm: q.tripKm, pickupKm: q.pickupKm, pickupReach: q.reach,
    size: q.size, surcharges: q.surchargeLines.map((x) => ({ label: x.label, ngwee: x.ngwee })), heavyNgwee: heavySurchargeNgwee(band, q.pcfg),
    extras: { pickupSms: smsOn, coupons: couponsOn, growth: ctx.home || ctx.extras.growth },
    payAtPickup: cfg.parcelPayAtPickup !== false, payWindowMin: Math.max(3, Number(cfg.parcelPayWindowMin) || 10) };
});

/* ------------------------------------------------------------------ create + pay */

export const parcel_create = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY, MAPS_API_KEY] }, async (req) => {
  const { uid, role } = requireUser(req); // any registered user
  (await import("./franchise/buyerFees")).assertNoBuyerAccessFee(req.data); // buyers never pay subscription/membership/access fees
  const d = req.data ?? {};
  const ctx = await senderContext(uid);
  if (d.intertown?.routeId && !ctx.home) throw new HttpsError("failed-precondition", "Inter-town delivery is available in Zambia only for now.");
  if (d.intertown?.routeId && isCargoBand(d.weightBand)) throw new HttpsError("failed-precondition", "Inter-town delivery takes parcels up to 30 kg. Book cargo within one city.");
  if (d.intertown?.routeId) {
    // Inter-town (Logistics Phase 6): one booking for first mile + line-haul + last mile, through the shared booking core.
    const me = (await db.doc(`users/${uid}`).get()).data() ?? {};
    const r = await createParcelFor({ sender: { uid, name: me.fullName ?? "", msisdn: me.msisdn ?? null, role }, pickup: d.pickup, dropoff: d.dropoff, weightBand: d.weightBand,
      description: d.description, category: d.category, handlingNotes: d.handlingNotes, instructions: d.deliveryInstructions, receiver: d.receiver, scheduledFor: d.scheduledFor,
      declaredValueNgwee: d.insured ? d.declaredValueNgwee : 0, intertown: { routeId: String(d.intertown.routeId), mode: d.intertown.mode === "hub_collect" ? "hub_collect" : "door" },
      payment: d.payment === "account" ? { mode: "account", accountId: `u_${uid}` } : { mode: "mobile_money", wallet: d.walletMsisdn } });
    return { parcelId: r.parcelId, totalNgwee: r.payableNgwee, onAccount: d.payment === "account" };
  }
  if (d.payment === "account") {
    // Personal postpaid account (approved by SeloNaChipa finance): booked on account, same parcel engine.
    const me = (await db.doc(`users/${uid}`).get()).data() ?? {};
    const r = await createParcelFor({ sender: { uid, name: me.fullName ?? "", msisdn: me.msisdn ?? null, role }, pickup: d.pickup, dropoff: d.dropoff, weightBand: d.weightBand,
      description: d.description, category: d.category, handlingNotes: d.handlingNotes, instructions: d.deliveryInstructions, receiver: d.receiver, scheduledFor: d.scheduledFor,
      declaredValueNgwee: d.insured ? d.declaredValueNgwee : 0, payment: { mode: "account", accountId: `u_${uid}` }, vehicleCategory: d.vehicleCategory, expectedDeliveryNgwee: d.expectedDeliveryNgwee });
    return { parcelId: r.parcelId, totalNgwee: r.payableNgwee, onAccount: true };
  }
  const cfg = await loadConfig();
  if (!weightOk(d.weightBand, cfg.parcelMaxWeightKg, cargoMax(cfg))) throw new HttpsError("invalid-argument", weightProblem(cfg));
  const description = str(d.description, "description", 200);
  const category = (PARCEL_CATEGORIES as readonly string[]).includes(d.category) ? d.category : suggestCategory(description);
  const receiverMsisdn = await msisdnIn(d.receiver?.msisdn, ctx.countryCode);
  if (!receiverMsisdn) throw new HttpsError("invalid-argument", ctx.home ? "Enter the receiver's Airtel, MTN or Zamtel number — the delivery code is sent to it."
    : `Enter the receiver's ${ctx.name} mobile number — the delivery code is sent to it.`);
  const receiverName = str(d.receiver?.name, "receiver name", 60);
  const wallet = await msisdnIn(d.walletMsisdn, ctx.countryCode);
  if (!wallet) throw new HttpsError("invalid-argument", ctx.home ? "Choose a mobile money number to pay with." : `Pay with a mobile money number from ${ctx.name}.`);
  const pickup = await stopIn(d.pickup, "pickup", ctx), dropoff = await stopIn(d.dropoff, "delivery address", ctx);
  const active = await db.collection("parcels").where("senderUid", "==", uid).where("status", "in", ACTIVE).count().get();
  if (active.data().count >= cfg.maxActiveOrdersPerUser) throw new HttpsError("resource-exhausted", `You can have up to ${cfg.maxActiveOrdersPerUser} active parcels at a time.`);
  const declared = d.insured ? Math.max(0, Math.round(Number(d.declaredValueNgwee) || 0)) : 0;
  const q = await quote(pickup, dropoff, declared, cfg, d.weightBand, ctx, d.vehicleCategory);
  vehicleGuard(q, d);
  // Optional dimensions (cm): dispatch then only offers it to vehicles it fits in.
  const MoM = await import("./mobility/model");
  const dims = MoM.cleanDims(d.dims);
  if (dims && !MoM.categoryTakes(await (await import("./mobility")).loadMobility(), Object.keys(MoM.DEFAULT_VEHICLE_LIMITS), d.weightBand, dims))
    throw new HttpsError("invalid-argument", "That parcel is too big for our vehicles. Check the size.");
  const scheduledFor = d.scheduledFor ? Number(d.scheduledFor) : null;
  if (scheduledFor && (scheduledFor < Date.now() + 30 * 60_000 || scheduledFor > Date.now() + 7 * 86_400_000))
    throw new HttpsError("invalid-argument", "Schedule between 30 minutes and 7 days from now.");
  const [sender, receiverIdx] = await Promise.all([db.doc(`users/${uid}`).get(), db.doc(`msisdnIndex/${receiverMsisdn}`).get()]);
  const s = sender.data() ?? {};
  // Referral parcel credit is kwacha: Zambia only.
  const credit = ctx.home ? Math.min(s.parcelCreditNgwee ?? 0, q.sendingNgwee) : 0;
  // Opt-in "text the receiver when it's picked up"; an SMS coupon implies opting in and waives it. Per country (extras).
  const smsOn = ctx.home || ctx.extras.pickupSms, couponsOn = ctx.home || ctx.extras.coupons;
  const couponCode = couponsOn && d.smsCouponCode ? normaliseCode(d.smsCouponCode) : null;
  const sms = pickupSmsLines(smsOn && (d.notifyReceiverOnPickup === true || !!couponCode), await pickupSmsFee(ctx, cfg), !!couponCode);
  const total = q.totalNgwee - credit + sms.netNgwee;
  const id = shortId();
  const pin = generatePickupPin();
  const trackingToken = randomBytes(12).toString("base64url");
  // Growth Rewards (server-side reservation, capped share of the parcel charge).
  let growthCredit = 0;
  if (d.useGrowthCredits === true && (ctx.home || ctx.extras.growth)) growthCredit = await (await import("./growth/store")).reserveCredits(uid, "parcel", id, "parcel", total, undefined, ctx.currency).catch(() => 0);
  const pay = total - growthCredit;
  // Pay at pickup (like rides): nothing is charged now. Riders are offered the job straight away; the sender approves the
  // payment when the rider collects (after the pickup PIN), and that payment starts the delivery. No rider → nothing to refund.
  const atPickup = cfg.parcelPayAtPickup !== false && pay > 0;
  try { await db.runTransaction(async (tx) => {
    if (couponCode) await redeemCouponTx(tx, couponCode, { uid, msisdn: s.msisdn }, "parcel", id);
    if (sms.optIn && sms.feeNgwee > 0) (await import("./franchise/buyerFees")).recordNotificationChargeInTx(tx, "pickup_sms", id, { payerUid: uid, feeNgwee: sms.feeNgwee, discountNgwee: sms.discountNgwee, kind: "parcel" });
    tx.create(ref(id), {
      senderUid: uid, senderRole: role, senderName: s.fullName ?? "", senderMsisdn: s.msisdn ?? null, cityId: q.cityId, cityName: q.cityName, countryCode: ctx.countryCode, currency: ctx.currency,
      pickup, dropoff, weightBand: d.weightBand, dims, description, category, handlingNotes: String(d.handlingNotes ?? "").slice(0, 200),
      // Cargo: the body the load needs (normal, container or refrigerated); only vans/trucks with that body are offered it.
      bodyType: isCargoBand(d.weightBand) ? (MoM.cleanBodyType(d.bodyType) ?? "OPEN") : null,
      receiver: { name: receiverName, msisdn: receiverMsisdn, uid: receiverIdx.get("uid") ?? null }, deliveryInstructions: String(d.deliveryInstructions ?? "").slice(0, 300),
      distanceKm: q.distanceKm, distanceApproximate: q.approximate, etaMin: q.etaMin, declaredValueNgwee: declared, creditAppliedNgwee: credit, growthCreditNgwee: growthCredit,
      approachKmCharged: (q as any).pickupKm ?? 0,
      pickupSms: sms.optIn ? { optIn: true, feeNgwee: sms.feeNgwee, discountNgwee: sms.discountNgwee, couponCode, status: "PENDING" } : { optIn: false, feeNgwee: 0, discountNgwee: 0, couponCode: null, status: null },
      fees: { deliveryNgwee: q.deliveryNgwee, sendingNgwee: q.sendingNgwee, insuranceNgwee: q.insuranceNgwee, pickupSmsNgwee: sms.feeNgwee, smsCouponDiscountNgwee: sms.discountNgwee, totalNgwee: pay, grossTotalNgwee: total,
        riderEarningsNgwee: q.riderEarningsNgwee, platformFeeNgwee: q.platformFeeNgwee, socialFundNgwee: q.socialFundNgwee,
        tariff: (q as any).tariff ?? null, rates: { base: ((q as any).pcfg ?? cfg).parcelBaseFee, perKm: ((q as any).pcfg ?? cfg).parcelPerKmRate, sendingPct: cfg.sendingFeeRate, platformPct: ((q as any).pcfg ?? cfg).parcelPlatformFeePct, fundPct: cfg.parcelSocialFundPct } },
      status: atPickup ? "AWAITING_RIDER" : "PENDING_PAYMENT", paymentStatus: atPickup ? "NOT_DUE" : "PENDING", payAt: atPickup ? "PICKUP" : "BOOKING",
      walletMsisdn: wallet, riderUid: null, notifiedRiders: [], broadcastRound: 0, scheduledFor: scheduledFor ? Timestamp.fromMillis(scheduledFor) : null,
      trackingToken, codeSummary: null, timeline: { [atPickup ? "AWAITING_RIDER" : "PENDING_PAYMENT"]: FieldValue.serverTimestamp() }, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    // the 4-digit pickup PIN is for the sender only (rules: readable by senderUid, never by riders)
    tx.set(db.doc(`parcels/${id}/private/pickup`), { senderUid: uid, pin, attempts: 0 });
    tx.set(db.collection(`parcels/${id}/timeline`).doc(), { event: "CREATED", at: FieldValue.serverTimestamp() });
    if (credit > 0) tx.update(sender.ref, { parcelCreditNgwee: FieldValue.increment(-credit) });
  }); } catch (e) {
    if (growthCredit) await (await import("./growth/store")).releaseRedemption("parcel", id, "parcel not created").catch(() => undefined);
    throw e;
  }
  if (pay <= 0) await markParcelPaid(id, `SELO-GRC-${id}`, true); // fully paid with reward credits
  else if (atPickup) {
    await notify(uid, scheduledFor ? "Parcel booked" : "Finding a rider", `Nothing is charged now. You'll pay ${formatMoney(pay, ctx.currency)} when the rider collects your parcel, ` +
      `after you give them the pickup PIN. ${scheduledFor ? "We'll find a rider 30 minutes before your scheduled time." : "We're finding a rider now."}`, "PARCEL_BOOKED", `selo://parcels/${id}`).catch(() => undefined);
    if (!scheduledFor) await broadcastParcel(id);
  } else await collect(id, pay, wallet, 0, ctx.currency);
  return { parcelId: id, totalNgwee: pay, growthCreditNgwee: growthCredit, paid: pay <= 0, payAt: atPickup ? "PICKUP" : "BOOKING" };
});

/**
 * One way to create a parcel for organisations, courier companies and their customers (Logistics Phases 3–4), on the
 * same parcel record, lifecycle, dispatch and confirmation as app parcels:
 *   payment "mobile_money" — waits for the payer's Lipila approval (like parcel_create)
 *   payment "account"      — charged to an approved postpaid account at booking, escrow recorded as held against
 *                            the account, goes straight to dispatch (like partner deliveries)
 *   payment "batch"        — waits for one Lipila payment covering a bulk batch (SELO-BULK-…)
 * `id` makes it idempotent: the same id never creates a second shipment.
 */
export interface ParcelFor {
  id?: string;
  sender: { uid: string; name: string; msisdn: string | null; role: string };
  pickup: any; dropoff: any; weightBand: string; description: string; category?: string; handlingNotes?: string; instructions?: string;
  receiver: { name: string; msisdn: unknown };
  scheduledFor?: number | null; declaredValueNgwee?: number;
  payment: { mode: "mobile_money"; wallet: unknown } | { mode: "account"; accountId: string } | { mode: "batch"; batchId: string };
  org?: { orgId: string; kind: string; siteId?: string | null; departmentId?: string | null; bookedBy: string; reference?: string | null; batchId?: string | null; requestId?: string | null };
  courier?: { orgId: string; name: string; customerId?: string | null; fleetMode: "shared" | "own"; marginNgwee: number; customerPriceNgwee?: number | null };
  /** Country of the shipment (default: the sender's account country). Sets cities, prices, currency and riders. */
  countryCode?: string | null;
  /** Vehicle category the sender chose (car, SUV, van…); default the smallest that carries the weight. */
  vehicleCategory?: unknown; expectedDeliveryNgwee?: unknown;
  /** Cargo body needed: OPEN (normal), CONTAINER or REFRIGERATED. */
  bodyType?: unknown;
  /** Inter-town (Logistics Phase 6): sender → origin hub → line-haul → destination hub → receiver (or hub collection). */
  intertown?: { routeId: string; mode: "door" | "hub_collect" } | null;
}
export async function createParcelFor(d: ParcelFor): Promise<{ parcelId: string; payableNgwee: number; status: string; duplicate: boolean; currency?: string }> {
  const cfg = await loadConfig();
  if (d.id) { const ex = (await ref(d.id).get()).data(); if (ex) return { parcelId: d.id, payableNgwee: payable(ex), status: ex.status, duplicate: true, currency: ex.currency ?? "ZMW" }; }
  const ctx = d.countryCode ? await parcelContext(d.countryCode) : await senderContext(d.sender.uid);
  if (d.intertown?.routeId && !ctx.home) throw new HttpsError("failed-precondition", "Inter-town delivery is available in Zambia only for now.");
  if (d.intertown?.routeId && isCargoBand(d.weightBand)) throw new HttpsError("failed-precondition", "Inter-town delivery takes parcels up to 30 kg. Book cargo within one city.");
  if (!weightOk(d.weightBand, cfg.parcelMaxWeightKg, cargoMax(cfg))) throw new HttpsError("invalid-argument", weightProblem(cfg));
  const description = String(d.description ?? "").trim().slice(0, 200);
  if (description.length < 2) throw new HttpsError("invalid-argument", "Describe what's being sent.");
  const receiverMsisdn = await msisdnIn(d.receiver?.msisdn, ctx.countryCode);
  if (!receiverMsisdn) throw new HttpsError("invalid-argument", ctx.home ? "Enter the receiver's Airtel, MTN or Zamtel number — the delivery code is sent to it."
    : `Enter the receiver's ${ctx.name} mobile number — the delivery code is sent to it.`);
  const receiverName = String(d.receiver?.name ?? "").trim().slice(0, 60);
  if (receiverName.length < 2) throw new HttpsError("invalid-argument", "Enter the receiver's name.");
  const wallet = d.payment.mode === "mobile_money" ? await msisdnIn(d.payment.wallet, ctx.countryCode) : null;
  if (d.payment.mode === "mobile_money" && !wallet) throw new HttpsError("invalid-argument", ctx.home ? "Choose a mobile money number to pay with." : `Pay with a mobile money number from ${ctx.name}.`);
  // Hub collection needs no delivery address (the receiver collects at the destination hub).
  const pickup = await stopIn(d.pickup, "pickup", ctx), dropoff = await stopIn(d.intertown?.mode === "hub_collect" && !d.dropoff ? d.pickup : d.dropoff, "delivery address", ctx);
  const declared = Math.max(0, Math.round(Number(d.declaredValueNgwee) || 0));
  const itq = d.intertown?.routeId
    ? await (await import("./logistics/intertown")).intertownQuote(pickup, d.dropoff, d.weightBand, d.intertown.routeId, d.intertown.mode === "hub_collect" ? "hub_collect" : "door", declared, cfg) : null;
  const qd = itq ? null : await quote(pickup, dropoff, declared, cfg, d.weightBand, ctx, d.vehicleCategory);
  if (qd) vehicleGuard(qd, d);
  const q0 = itq ? { ...itq.first, totalNgwee: itq.totalNgwee } : qd!;
  // Logistics Phase 7: an organisation's contract lowers SeloNaChipa's service fee only (rider pay and insurance unchanged).
  const q = d.org?.orgId ? await (await import("./logistics/phase7")).withContract(d.org.orgId, q0) : { ...q0, contractSavingNgwee: 0 };
  const scheduledFor = d.scheduledFor ? Number(d.scheduledFor) : null;
  if (scheduledFor && (scheduledFor < Date.now() + 30 * 60_000 || scheduledFor > Date.now() + 30 * 86_400_000)) throw new HttpsError("invalid-argument", "Schedule between 30 minutes and 30 days from now.");
  const margin = Math.max(0, Math.round(d.courier?.marginNgwee ?? 0));
  if (margin && d.payment.mode === "account") throw new HttpsError("invalid-argument", "A courier margin is only collected when the customer pays.");
  const id = d.id ?? shortId(), pin = generatePickupPin(), trackingToken = randomBytes(12).toString("base64url");
  const receiverIdx = await db.doc(`msisdnIndex/${receiverMsisdn}`).get();
  const onAccount = d.payment.mode === "account";
  const total = q.totalNgwee;
  await db.runTransaction(async (tx) => {
    if (onAccount) await (await import("./logistics/accounts")).chargeAccountTx(tx, (d.payment as any).accountId, id, total,
      { currency: ctx.currency, siteId: d.org?.siteId ?? null, departmentId: d.org?.departmentId ?? null, reference: d.org?.reference ?? null, bookedBy: d.org?.bookedBy ?? d.sender.uid });
    tx.create(ref(id), {
      senderUid: d.sender.uid, senderRole: d.sender.role, senderName: d.sender.name, senderMsisdn: d.sender.msisdn, cityId: q.cityId, cityName: q.cityName,
      countryCode: ctx.countryCode, currency: ctx.currency,
      pickup, dropoff: itq ? itq.originStop : dropoff, weightBand: d.weightBand, bodyType: isCargoBand(d.weightBand) ? ((await import("./mobility/model")).cleanBodyType(d.bodyType) ?? "OPEN") : null, description, category: d.category && (PARCEL_CATEGORIES as readonly string[]).includes(d.category) ? d.category : suggestCategory(description),
      handlingNotes: String(d.handlingNotes ?? "").slice(0, 200), receiver: { name: receiverName, msisdn: receiverMsisdn, uid: receiverIdx.get("uid") ?? null },
      deliveryInstructions: String(d.instructions ?? "").slice(0, 300), distanceKm: q.distanceKm, distanceApproximate: q.approximate, etaMin: q.etaMin, declaredValueNgwee: declared,
      approachKmCharged: (q as any).pickupKm ?? 0,
      creditAppliedNgwee: 0, pickupSms: { optIn: false, feeNgwee: 0, discountNgwee: 0, couponCode: null, status: null },
      fees: { deliveryNgwee: q.deliveryNgwee, sendingNgwee: q.sendingNgwee, insuranceNgwee: q.insuranceNgwee, pickupSmsNgwee: 0, smsCouponDiscountNgwee: 0, totalNgwee: total,
        riderEarningsNgwee: q.riderEarningsNgwee, platformFeeNgwee: q.platformFeeNgwee, socialFundNgwee: q.socialFundNgwee, courierMarginNgwee: margin, contractSavingNgwee: q.contractSavingNgwee,
        ...(itq ? { intertown: { linehaulNgwee: itq.linehaulNgwee, operatorNgwee: itq.operatorNgwee, linehaulMarginNgwee: itq.marginNgwee, firstMileNgwee: itq.firstMileNgwee,
          lastMile: itq.last ? { deliveryNgwee: itq.last.deliveryNgwee, riderEarningsNgwee: itq.last.riderEarningsNgwee, platformFeeNgwee: itq.last.platformFeeNgwee,
            socialFundNgwee: itq.last.socialFundNgwee, distanceKm: itq.last.distanceKm, etaMin: itq.last.etaMin } : null } } : {}),
        tariff: (q as any).tariff ?? null, rates: { base: ((q as any).pcfg ?? cfg).parcelBaseFee, perKm: ((q as any).pcfg ?? cfg).parcelPerKmRate, sendingPct: cfg.sendingFeeRate, platformPct: ((q as any).pcfg ?? cfg).parcelPlatformFeePct, fundPct: cfg.parcelSocialFundPct, heavyPerKg: cfg.parcelHeavyPerKgFee } },
      payment: d.payment.mode === "account" ? { mode: "account", accountId: d.payment.accountId } : d.payment.mode === "batch" ? { mode: "batch", batchId: d.payment.batchId } : { mode: "mobile_money" },
      ...(d.org ? { orgId: d.org.orgId, orgKind: d.org.kind, siteId: d.org.siteId ?? null, departmentId: d.org.departmentId ?? null, bookedBy: d.org.bookedBy, reference: d.org.reference ?? null,
        batchId: d.org.batchId ?? null, requestId: d.org.requestId ?? null } : {}),
      ...(d.courier ? { courier: { orgId: d.courier.orgId, name: d.courier.name, customerId: d.courier.customerId ?? null, fleetMode: d.courier.fleetMode, customerPriceNgwee: d.courier.customerPriceNgwee ?? null } } : {}),
      status: onAccount ? "AWAITING_RIDER" : "PENDING_PAYMENT", paymentStatus: onAccount ? "ACCOUNT" : "PENDING", escrowStatus: onAccount ? "HELD" : null,
      ...(onAccount ? { paidAt: FieldValue.serverTimestamp(), paidRef: `account:${(d.payment as any).accountId}` } : {}),
      ...(itq ? { leg: "first_mile", finalDropoff: itq.finalDropoff, manifestId: null,
        intertown: { ...itq.route, mode: d.intertown!.mode === "hub_collect" ? "hub_collect" : "door", exception: null, linehaulReleased: false },
        deliveryInstructions: `Inter-town: take this parcel to ${itq.route.originHubName} (${itq.originStop.address}). Hub staff scan it in — no receiver code on this leg.${d.instructions ? ` ${String(d.instructions).slice(0, 150)}` : ""}` } : {}),
      walletMsisdn: wallet, riderUid: null, notifiedRiders: [], broadcastRound: 0, scheduledFor: scheduledFor ? Timestamp.fromMillis(scheduledFor) : null, trackingToken, codeSummary: null,
      timeline: { [onAccount ? "AWAITING_RIDER" : "PENDING_PAYMENT"]: FieldValue.serverTimestamp() }, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(db.doc(`parcels/${id}/private/pickup`), { senderUid: d.sender.uid, pin, attempts: 0 });
    tx.set(db.collection(`parcels/${id}/timeline`).doc(), { event: "CREATED", by: d.org?.bookedBy ?? d.sender.uid, at: FieldValue.serverTimestamp() });
    if (onAccount) {
      const accRef = `account:${(d.payment as any).accountId}`;
      tx.set(db.collection(`parcels/${id}/timeline`).doc(), { event: "PAYMENT_CONFIRMED", note: "Booked on account", at: FieldValue.serverTimestamp() });
      const H = (leg: "delivery_fee" | "sending_fee" | "insurance", amount: number) => amount > 0 && writeLedger(tx, { kind: "parcel", orderId: id, type: "HELD", leg, party: "escrow", amountNgwee: amount, ref: accRef });
      H("delivery_fee", q.deliveryNgwee); H("sending_fee", q.sendingNgwee); H("insurance", q.insuranceNgwee);
      if (itq) (await import("./logistics/intertown")).holdIntertownLegs(tx, id, { intertown: { linehaulNgwee: itq.linehaulNgwee, lastMile: itq.last } }, accRef);
    }
  });
  if (d.payment.mode === "mobile_money") await collect(id, total + margin, wallet!, 0, ctx.currency);
  if (onAccount && !scheduledFor) await broadcastParcel(id);
  return { parcelId: id, payableNgwee: total + margin, status: onAccount ? "AWAITING_RIDER" : "PENDING_PAYMENT", duplicate: false, currency: ctx.currency };
}

/** Pickup PIN for an organisation's shipment (shown to whoever hands the parcel over at the site). */
export async function pickupPin(id: string) { return (await db.doc(`parcels/${id}/private/pickup`).get()).get("pin") as string | undefined; }
export { quote as parcelQuote, stop as parcelStop, stopIn as parcelStopIn };

async function collect(id: string, amountNgwee: number, msisdn: string, attempt: number, currency = "ZMW") {
  const reference = `SELO-COL-${id}${attempt ? `-R${attempt}` : ""}`;
  const r = await lipila.collect(reference, amountNgwee, msisdn, `SeloNaChipa parcel ${id}`, currency).catch(() => ({ ok: false, status: 0 }));
  await ref(id).update({ lipilaRef: reference, walletMsisdn: msisdn, collectionAttempt: attempt, [`attemptWallets.${reference}`]: msisdn,
    paymentStatus: r.ok ? "PENDING" : "FAILED", paymentFailure: r.ok ? null : `${operatorLabel(msisdn)} couldn't start the payment. Try again or use another number.` });
}

export const parcel_retryPayment = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.parcelId, "parcel");
  const p = (await ref(id).get()).data();
  if (!p || p.senderUid !== uid) throw new HttpsError("not-found", "Parcel not found.");
  const wallet = await msisdnIn(req.data?.walletMsisdn, p.countryCode ?? "ZM");
  if (!wallet) throw new HttpsError("invalid-argument", (p.countryCode ?? "ZM") === "ZM" ? "Enter an Airtel, MTN or Zamtel number." : "Enter a mobile money number from the parcel's country.");
  if (!["PENDING_PAYMENT", "AWAITING_PAYMENT"].includes(p.status) || p.paymentStatus !== "FAILED") throw new HttpsError("failed-precondition", "This parcel isn't waiting for a new payment.");
  const attempt = (p.collectionAttempt ?? 0) + 1;
  if (attempt > 5) throw new HttpsError("resource-exhausted", "Too many attempts. Create the parcel again.");
  await collect(id, p.fees.totalNgwee, wallet, attempt, p.currency ?? "ZMW");
  return { ok: true };
});

/** Lipila webhook for SELO-COL-PCL-… — escrow HOLD ledger entries, then broadcast (or wait for the scheduled time). */
export async function onParcelCollection(reference: string, ok: boolean, status: string, message?: string) {
  const id = reference.replace(/^SELO-COL-/, "").replace(/-R\d+$/, "");
  const p = (await ref(id).get()).data();
  if (!p) return;
  if (!ok) {
    if (["PENDING_PAYMENT", "AWAITING_PAYMENT"].includes(p.status) && p.lipilaRef === reference) {
      const reason = collectionFailureReason(status, message, p.walletMsisdn);
      await ref(id).update({ paymentStatus: "FAILED", paymentFailure: reason });
      await notify(p.senderUid, "Payment didn't go through", `${reason} Open the parcel to pay with another number.`, "PAYMENT_FAILED", `selo://parcels/${id}`);
    }
    return;
  }
  if (!["PENDING_PAYMENT", "AWAITING_PAYMENT"].includes(p.status) || p.paymentStatus === "PAID") { // duplicate or late approval → give it back
    if (p.paidRef !== reference) await disburse(`SELO-REF-${reference}`, "duplicate_refund", p.senderUid, payable(p), p.attemptWallets?.[reference] ?? p.walletMsisdn, undefined, { currency: p.currency ?? "ZMW" });
    return;
  }
  await markParcelPaid(id, reference, true);
}

/** What the payer pays for a parcel: SeloNaChipa's charge plus, for a courier company's customer, the courier's margin. */
export const payable = (p: any) => (p.fees?.totalNgwee ?? 0) + (p.fees?.courierMarginNgwee ?? 0);

/** Confirmed payment → escrow held per fee leg, awaiting rider, receipt, dispatch (shared by single and bulk payments). */
export async function markParcelPaid(id: string, reference: string, single: boolean) {
  const p = (await ref(id).get()).data();
  if (!p) return;
  const IT = p.fees?.intertown ? await import("./logistics/intertown") : null;
  const fresh = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref(id))).data();
    if (cur?.status !== "PENDING_PAYMENT" && cur?.status !== "AWAITING_PAYMENT") return false;
    // Paid at booking → find a rider. Paid at pickup → the rider already has the parcel: the delivery starts now.
    if (cur.status === "AWAITING_PAYMENT") move(tx, id, "AWAITING_PAYMENT", "IN_TRANSIT", { paymentStatus: "PAID", paidRef: reference, paidAt: FieldValue.serverTimestamp(), escrowStatus: "HELD",
      pickedUpAt: FieldValue.serverTimestamp() }, "PAYMENT_CONFIRMED");
    else move(tx, id, "PENDING_PAYMENT", "AWAITING_RIDER", { paymentStatus: "PAID", paidRef: reference, paidAt: FieldValue.serverTimestamp(), escrowStatus: "HELD" }, "PAYMENT_CONFIRMED");
    const H = (leg: "delivery_fee" | "sending_fee" | "insurance" | "sms_fee", amount: number) => amount > 0 &&
      writeLedger(tx, { kind: "parcel", orderId: id, type: "HELD", leg, party: "escrow", amountNgwee: amount, ref: reference });
    H("delivery_fee", p.fees.deliveryNgwee); H("sending_fee", p.fees.sendingNgwee - (p.creditAppliedNgwee ?? 0)); H("insurance", p.fees.insuranceNgwee);
    H("sms_fee", Math.max(0, (p.fees.pickupSmsNgwee ?? 0) - (p.fees.smsCouponDiscountNgwee ?? 0)));
    if (p.fees.courierMarginNgwee > 0) writeLedger(tx, { kind: "parcel", orderId: id, type: "HELD", leg: "courier_margin", party: "escrow", amountNgwee: p.fees.courierMarginNgwee, ref: reference });
    if (IT) IT.holdIntertownLegs(tx, id, p.fees, reference);
    // Growth Rewards used: that part of the held fees is funded by the platform, not collected from the payer.
    if (p.growthCreditNgwee > 0) writeLedger(tx, { kind: "parcel", orderId: id, type: "HELD", leg: "growth_credit", party: "platform", amountNgwee: p.growthCreditNgwee, ref: `growthRedemptions/parcel_${id}`, note: "funded by reward credits" });
    return true;
  });
  if (!fresh) return; // already paid (repeated callback or batch)
  if (single) {
    const { issueReceipt } = await import("./payments/receipts");
    await issueReceipt({ reference, kind: "parcel", refId: id, payerUid: p.senderUid, payerName: p.senderName ?? "", payerMsisdn: p.senderMsisdn ?? "",
      onBehalfOf: { type: "rider", name: "your SeloNaChipa delivery rider" },
      lines: [{ label: `Parcel delivery ${p.pickup?.neighbourhood ?? ""} → ${p.dropoff?.neighbourhood ?? ""} (${p.distanceKm} km)`, amountNgwee: p.fees.deliveryNgwee, onBehalfOf: "the delivery rider" },
        { label: "Sending fee", amountNgwee: p.fees.sendingNgwee - (p.creditAppliedNgwee ?? 0), onBehalfOf: "SeloNaChipa" },
        ...(p.fees.insuranceNgwee ? [{ label: "Parcel insurance", amountNgwee: p.fees.insuranceNgwee, onBehalfOf: "SeloNaChipa" }] : []),
        ...(p.fees.pickupSmsNgwee ? [{ label: "Pickup SMS to receiver", amountNgwee: p.fees.pickupSmsNgwee, onBehalfOf: "SeloNaChipa" }] : []),
        ...(p.fees.smsCouponDiscountNgwee ? [{ label: `SMS coupon ${p.pickupSms?.couponCode ?? ""}`.trim(), amountNgwee: -p.fees.smsCouponDiscountNgwee, onBehalfOf: "SeloNaChipa" }] : []),
        ...(p.fees.courierMarginNgwee ? [{ label: `${p.courier?.name ?? "Courier"} service charge`, amountNgwee: p.fees.courierMarginNgwee, onBehalfOf: p.courier?.name ?? "the courier company" }] : []),
        ...(p.growthCreditNgwee ? [{ label: "Paid with Growth Rewards", amountNgwee: -p.growthCreditNgwee, onBehalfOf: "SeloNaChipa" }] : [])],
      totalNgwee: payable(p), walletMsisdn: p.attemptWallets?.[reference] ?? p.walletMsisdn ?? "" }).catch(() => undefined);
  }
  if (p.status === "AWAITING_PAYMENT") {
    await notify(p.senderUid, "Payment received", `${formatMoney(p.fees.totalNgwee, p.currency ?? "ZMW")} is held safely in escrow until your parcel is delivered. ${p.riderName ?? "Your rider"} is on the way to the receiver.`,
      "PAYMENT_CONFIRMED", `selo://parcels/${id}`);
    if (p.riderUid) await notify(p.riderUid, "Paid · start the delivery", `The sender has paid. Take parcel ${id} to ${p.dropoff?.neighbourhood ?? "the receiver"}.`, "PAYMENT_CONFIRMED", `selo://rider/jobs/parcel/${id}`);
    await afterPickup(id, p);
    return;
  }
  await notify(p.senderUid, "Payment received", `${formatMoney(p.fees.totalNgwee, p.currency ?? "ZMW")} is held safely in escrow. ${p.scheduledFor ? "We'll find a rider 30 minutes before your scheduled time." : "Finding a rider now."}`,
    "PAYMENT_CONFIRMED", `selo://parcels/${id}`);
  if (!p.scheduledFor) await broadcastParcel(id);
}

/* ------------------------------------------------------------------ broadcast (§6) */

/**
 * Courier fleets (Logistics Phase 4): a rider in a courier company's own fleet only takes that company's shipments;
 * a courier shipment marked "own fleet" only goes to its riders; everything else uses the shared SeloNaChipa network.
 */
export function fleetAllows(rider: Record<string, any> | undefined, job: { courier?: { orgId: string; fleetMode?: string } | null }) {
  const fleet = rider?.fleetOrgId && rider?.fleetExclusive !== false ? String(rider.fleetOrgId) : null;
  if (job.courier?.fleetMode === "own") return !!rider?.fleetOrgId && rider.fleetOrgId === job.courier.orgId;
  return !fleet || fleet === job.courier?.orgId;
}

export async function broadcastParcel(id: string) {
  const p = (await ref(id).get()).data();
  if (!p || p.status !== "AWAITING_RIDER" || p.env === "sandbox") return; // sandbox deliveries are simulated, never offered to real riders
  const cfg = await loadConfig();
  const online = await db.collection("riderPresence").where("isOnline", "==", true).limit(300).get();
  const ids = online.docs.filter((r) => (r.get("activeCount") ?? 0) < cfg.maxConcurrentDeliveries).map((r) => r.id);
  const [areas, zones] = ids.length ? await Promise.all([db.getAll(...ids.map((u) => db.doc(`riderAreas/${u}`))), db.getAll(...ids.map((u) => db.doc(`riderZones/${u}`)))]) : [[], []];
  // Heavier parcels only go to riders whose vehicle can carry them (≤ 5 kg: every rider, exactly as before).
  const heavy = bandMaxKg(p.weightBand ?? "") > 5;
  const { activeSet, parcelRiderEligible } = await import("./tariffs");
  const pcc = String(p.countryCode ?? "ZM");
  const tset = activeSet(pcc === "ZM" ? cfg as any : ((await localContext(pcc))?.tariffs ?? {}));
  const users = ids.length ? await db.getAll(...ids.map((u) => db.doc(`users/${u}`))) : [];
  const Mo = await import("./mobility/model");
  const mob = await (await import("./mobility")).loadMobility();
  const now = Date.now();
  const widen = (p.broadcastRound ?? 0) >= 2; // after the neighbourhood waves, any rider in the city may see it
  const riders = ids.filter((_, i) => {
    const a = areas[i]?.data();
    if (!a || a.cityId !== p.cityId) return false; // hard city lock (§11)
    if (String(users[i]?.get("countryCode") ?? "ZM") !== pcc) return false; // riders work in their own country only
    if (!widen && !a.wholeCity && !(a.neighbourhoods ?? []).includes(p.pickup.neighbourhood)) return false;
    if (heavy && !vehicleCanCarry(users[i]?.get("vehicle"), p.weightBand)) return false;
    if (!parcelRiderEligible(tset, users[i]?.get("vehicle"), p.fees?.tariff?.categoryId)) return false; // the vehicle the sender chose (bicycle or motorbike), or a van/truck for cargo for
    // Mobility rules: the vehicle's load range (no 1 kg parcel to a truck), dimensions, the parcels / cargo service approved, no restriction.
    if (Mo.parcelJobProblem(users[i]?.data() as any, { weightBand: p.weightBand, dims: p.dims ?? null, cargo: isCargoBand(p.weightBand), bodyType: p.bodyType ?? null }, mob, now)) return false;
    if (!fleetAllows(users[i]?.data(), p)) return false;
    if (ids[i] === p.senderUid) return false; // never offer riders their own parcel
    return withinWorkingHours(zones[i]?.get("workingHours"));
  });
  // Smart dispatch: best-scoring riders first (dispatch.ts); the wave grows each round.
  const round = p.broadcastRound ?? 0;
  const { fresh } = await offerInWaves(`parcels/${id}`, riders.filter((u) => !(p.declinedBy ?? []).includes(u)),
    { pickup: { lat: p.pickup.lat, lng: p.pickup.lng }, dropoff: { lat: p.dropoff.lat, lng: p.dropoff.lng } }, cfg.maxConcurrentDeliveries, round, p.notifiedRiders ?? [], {},
    mob.pickupReach.on ? mob.pickupReach.maxKm : null); // pickup reach: only riders within it (e.g. 2 km) are offered the job
  await ref(id).update({ broadcastAt: FieldValue.serverTimestamp(), broadcastRound: FieldValue.increment(1) });
  const earnings = formatMoney(p.fees.riderEarningsNgwee, p.currency ?? "ZMW");
  await Promise.all(fresh.map((r) => notify(r, "New parcel job", `Your Earnings: ${earnings} · ${p.pickup.neighbourhood} → ${p.dropoff.neighbourhood} · ${p.weightBand}`,
    "NEW_ORDER_AVAILABLE", `selo://rider/jobs/parcel/${id}`)));
  if (!riders.length) await ref(id).update({ noRidersAt: FieldValue.serverTimestamp() });
}

/** Every minute: scheduled parcels go out 30 min ahead; unaccepted jobs are re-broadcast every 5 min, refunded after the max wait. */
export const scheduled_parcelDispatch = onSchedule({ schedule: "every 1 minutes", secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async () => {
  await parcelDispatchTick(Date.now());
  await autoOffline(Date.now());
});

/** Dispatch waves, no-rider release/refund and the pay-at-pickup window. `only` limits it to some parcels (tests). */
export async function parcelDispatchTick(nowMs: number, only?: string[]) {
  const cfg = await loadConfig();
  const mine = (d: { id: string }) => !only || only.includes(d.id);
  const waiting = await db.collection("parcels").where("status", "==", "AWAITING_RIDER").limit(300).get();
  for (const d of waiting.docs.filter(mine)) {
    const p = d.data();
    if (p.env === "sandbox") continue;
    const sched = (p.scheduledFor as Timestamp | null)?.toMillis();
    if (sched && !p.broadcastAt) { if (sched - nowMs <= 30 * 60_000) await broadcastParcel(d.id); continue; }
    const since = (p.broadcastAt as Timestamp | undefined)?.toMillis() ?? nowMs;
    const first = (p.paidAt as Timestamp | undefined)?.toMillis() ?? (sched ? since : (p.createdAt as Timestamp | undefined)?.toMillis() ?? since);
    if (nowMs - first >= cfg.parcelMaxBroadcastMin * 60_000) { await refundParcel(d.id, "No rider was available", "system"); continue; } // unpaid: released, nothing charged
    const waveMin = (p.broadcastRound ?? 0) < 3 ? 1 : cfg.parcelBroadcastMin; // smart-dispatch waves go out a minute apart
    if (nowMs - since >= waveMin * 60_000) {
      await broadcastParcel(d.id);
      if ((p.broadcastRound ?? 0) >= 3) await notify(p.senderUid, "Still looking for a rider", "No rider has accepted yet. We've widened the search.", "REBROADCAST", `selo://parcels/${d.id}`);
    }
  }
  // Pay at pickup: no payment within the window → the booking is released, nothing charged, the rider is free again.
  // (A payment still being approved gets 2 more minutes; one that lands later is refunded automatically.)
  const unpaid = await db.collection("parcels").where("status", "==", "AWAITING_PAYMENT").limit(200).get();
  for (const d of unpaid.docs.filter(mine)) {
    const p = d.data();
    if (!p.payDueByMs || p.payDueByMs > nowMs) continue;
    if (p.paymentStatus === "PENDING" && nowMs - p.payDueByMs < 120_000) continue;
    await refundParcel(d.id, "The payment wasn't approved in time", "system");
  }
}

/**
 * A rider or driver stays online until they tap Go offline themselves (moving between screens, closing the app or
 * losing signal never takes them offline). When no location has come in for a while they get one reminder to open
 * the app, so jobs near them are matched on a fresh position; they stay online either way.
 */
export async function autoOffline(nowMs: number) {
  const cfg = await loadConfig();
  const stale = await db.collection("riderPresence").where("isOnline", "==", true).where("lastPingAt", "<", Timestamp.fromMillis(nowMs - cfg.riderAutoOfflineMin * 60_000)).limit(200).get();
  for (const r of stale.docs) {
    const last = (r.get("lastPingAt") as Timestamp | undefined)?.toMillis?.() ?? 0;
    if (((r.get("gpsReminderAt") as Timestamp | undefined)?.toMillis?.() ?? 0) > last) continue; // one reminder per silence
    await r.ref.set({ gpsReminderAt: Timestamp.fromMillis(nowMs) }, { merge: true });
    await notify(r.id, "You're still online", `We haven't had your location for ${cfg.riderAutoOfflineMin} minutes. Open SeloNaChipa and turn on location so nearby jobs reach you. To stop receiving jobs, tap Go offline.`, "GPS_REMINDER");
  }
}

/* ------------------------------------------------------------------ rider side */

/** Operating area: city plus 1–10 neighbourhoods (§11). */
export const rider_setAreas = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const cc = String((await db.doc(`users/${uid}`).get()).get("countryCode") ?? "ZM");
  // Zambia: the gazetteer. Elsewhere: the country's service cities (Zones & cities), zones as neighbourhoods.
  const city = cc === "ZM" ? cityById(String(req.data?.cityId ?? ""))
    : (await (await import("./country/local")).serviceCities(cc)).find((c) => c.id === String(req.data?.cityId ?? "")) ?? null;
  if (!city) throw new HttpsError("invalid-argument", "Choose your city.");
  // "Whole city": the rider takes jobs from every neighbourhood in the chosen city.
  const wholeCity = req.data?.wholeCity === true;
  const nbs = wholeCity ? [] : [...new Set((Array.isArray(req.data?.neighbourhoods) ? req.data.neighbourhoods : []).filter((n: unknown) => typeof n === "string" && city.neighbourhoods.includes(n as string)))];
  if (!wholeCity && (nbs.length < 1 || nbs.length > 10)) throw new HttpsError("invalid-argument", "Choose between 1 and 10 neighbourhoods, or the whole city.");
  await db.doc(`riderAreas/${uid}`).set({ cityId: city.id, cityName: city.name, wholeCity, neighbourhoods: nbs, updatedAt: FieldValue.serverTimestamp() });
  return { ok: true };
});

export const rider_acceptParcel = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.parcelId, "parcel");
  const cfg = await loadConfig();
  const rider = (await db.doc(`users/${uid}`).get()).data();
  if (!rider || rider.accountStatus !== "ACTIVE") throw new HttpsError("permission-denied", "Your account isn't verified yet.");
  const area = (await db.doc(`riderAreas/${uid}`).get()).data();
  const mine = await db.collection("parcels").where("riderUid", "==", uid).where("status", "in", RIDER_ACTIVE).get();
  const tariffs = await import("./tariffs");
  const riderCc = String(rider.countryCode ?? "ZM");
  const riderSet = tariffs.activeSet(riderCc === "ZM" ? cfg as any : ((await localContext(riderCc))?.tariffs ?? {}));
  const Mo = await import("./mobility/model");
  const mob = await (await import("./mobility")).loadMobility();
  const shown = await import("./riderPhoto");
  const photo = await shown.ensureRiderPhoto(uid);
  // Pickup reach: the rider's position in the last 15 minutes must be within the limit (e.g. 2 km) of the pickup.
  const pres = (await db.doc(`riderPresence/${uid}`).get()).data();
  const posFresh = pres?.geo && isLL(pres.geo) && Date.now() - Number(pres.lastPingAt?.toMillis?.() ?? 0) <= 15 * 60_000;
  const p = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref(id));
    const p = snap.data();
    if (!p || p.status !== "AWAITING_RIDER" || p.riderUid) throw new HttpsError("already-exists", "This job was taken by another rider.");
    if (p.senderUid === uid) throw new HttpsError("failed-precondition", "You can't deliver your own parcel.");
    if (p.env !== "sandbox" && mob.pickupReach.on) {
      const km = posFresh ? haversineKm(pres!.geo, p.pickup) : null;
      if (!inReach(km, mob.pickupReach)) throw new HttpsError("failed-precondition", km == null
        ? `We can't see your location. Turn on location and go online near the pickup (within ${mob.pickupReach.maxKm} km).`
        : `You're ${km.toFixed(1)} km from the pickup. Parcel jobs go to riders within ${mob.pickupReach.maxKm} km.`);
    }
    if (String(p.countryCode ?? "ZM") !== riderCc) throw new HttpsError("failed-precondition", "This job is in another country.");
    if (!fleetAllows(rider, p)) throw new HttpsError("failed-precondition", "This job isn't available to your fleet.");
    if (!vehicleCanCarry(rider.vehicle, p.weightBand ?? "Under 1 kg") && bandMaxKg(p.weightBand ?? "") > 5)
      throw new HttpsError("failed-precondition", `This parcel is ${p.weightBand}; your vehicle (${rider.vehicle ?? "not set"}) can't carry it.`);
    const job = Mo.parcelJobProblem(rider as any, { weightBand: p.weightBand, dims: p.dims ?? null, cargo: isCargoBand(p.weightBand), bodyType: p.bodyType ?? null }, mob, Date.now());
    if (job) throw new HttpsError("failed-precondition", job);
    if (!tariffs.PARCEL_VEHICLES.includes(String(rider.vehicle ?? "") || "Motorbike"))
      throw new HttpsError("failed-precondition", `Parcels go by bicycle, motorbike, van or truck; your vehicle (${rider.vehicle ?? "not set"}) carries passengers or marketplace orders only.`);
    if (!tariffs.parcelRiderEligible(riderSet, rider.vehicle, p.fees?.tariff?.categoryId))
      throw new HttpsError("failed-precondition", `The sender chose ${p.fees?.tariff?.label ?? "another vehicle"} delivery; your vehicle (${rider.vehicle ?? "not set"}) can't take it.`);
    if (area?.cityId && area.cityId !== p.cityId) throw new HttpsError("failed-precondition", INTERCITY_MESSAGE);
    const problem = batchProblem(mine.docs.map((m) => m.get("pickup")), p.pickup, cfg);
    if (problem) throw new HttpsError("failed-precondition", problem);
    move(tx, id, "AWAITING_RIDER", "RIDER_ASSIGNED", { riderUid: uid, ...shown.riderShown(rider, photo),
      riderPhotoPath: rider.photoPath ?? null, riderMsisdn: rider.msisdn ?? null, assignedAt: FieldValue.serverTimestamp(), batchSize: mine.size + 1 }, "RIDER_ACCEPTED");
    tx.set(db.doc(`riderWallets/${uid}`), { activeCount: FieldValue.increment(1), pendingNgwee: FieldValue.increment(p.fees.riderEarningsNgwee),
      jobsOffered: FieldValue.increment(1), jobsAccepted: FieldValue.increment(1) }, { merge: true });
    tx.set(db.doc(`riderPresence/${uid}`), { activeCount: FieldValue.increment(1) }, { merge: true });
    // order-scoped sender ↔ rider chat; closes an hour after delivery
    tx.set(db.doc(`chats/${id}_rs`), { participants: [uid, p.senderUid], kind: "rider_sender", orderId: id, riderUid: uid, senderUid: p.senderUid,
      lastMessage: "", lastAt: FieldValue.serverTimestamp(), unread: {}, closesAt: null }, { merge: true });
    return p;
  });
  const eta = p.etaMin ? ` ETA about ${p.etaMin} min.` : "";
  await (await import("./payments/receipts")).setReceiptParty(id, { type: "rider", name: `rider ${rider.fullName ?? ""}`.trim(), uid }).catch(() => undefined);
  await notify(p.senderUid, "Rider on the way", `${rider.fullName} (${rider.vehicleDetails?.plate ?? "plate pending"}) is coming to collect your parcel.${eta}`, "RIDER_ASSIGNED", `selo://parcels/${id}`);
  return { ok: true };
});

export const rider_declineParcel = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.parcelId, "parcel");
  await ref(id).update({ notifiedRiders: FieldValue.arrayRemove(uid), declinedBy: FieldValue.arrayUnion(uid) }).catch(() => undefined);
  await db.doc(`riderWallets/${uid}`).set({ jobsOffered: FieldValue.increment(1), jobsDeclined: FieldValue.increment(1) }, { merge: true });
  return { ok: true };
});

/** §7: rider enters the sender's 4-digit pickup PIN → IN_TRANSIT; receiver gets the "on its way" SMS + push. */
export const rider_confirmPickup = onCall({ secrets: [...SMS_SECRETS, SMS_API_KEY] }, async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.parcelId, "parcel");
  const pin = String(req.data?.pin ?? "").replace(/\D/g, "");
  const payWindowMin = Math.max(3, Number((await loadConfig()).parcelPayWindowMin ?? 10));
  const res = await db.runTransaction(async (tx) => {
    const [snap, priv] = await Promise.all([tx.get(ref(id)), tx.get(db.doc(`parcels/${id}/private/pickup`))]);
    const p = snap.data();
    if (!p || p.riderUid !== uid) throw new HttpsError("not-found", "Parcel not found.");
    if (p.status !== "RIDER_ASSIGNED") throw new HttpsError("failed-precondition", "This parcel was already collected.");
    const attempts = (priv.get("attempts") ?? 0) + 1;
    if (attempts > 5) throw new HttpsError("resource-exhausted", "Too many wrong Pickup PINs. Ask the sender to contact support.");
    if (priv.get("pin") !== pin) { tx.update(priv.ref, { attempts }); return { ok: false as const, left: 5 - attempts }; }
    tx.update(priv.ref, { attempts, usedAt: FieldValue.serverTimestamp() });
    if (unpaidAtPickup(p)) {
      // Pay at pickup: the PIN proves the rider is with the sender and the parcel; now the sender pays, and that starts the delivery.
      move(tx, id, "RIDER_ASSIGNED", "AWAITING_PAYMENT", { collectionPhoto: req.data?.photoPath ?? null, payDueByMs: Date.now() + payWindowMin * 60_000 }, "PICKUP_PIN_OK");
      return { ok: true as const, p, pay: true };
    }
    move(tx, id, "RIDER_ASSIGNED", "IN_TRANSIT", { pickedUpAt: FieldValue.serverTimestamp(), collectionPhoto: req.data?.photoPath ?? null }, "PICKED_UP");
    return { ok: true as const, p, pay: false };
  });
  if (!res.ok) throw new HttpsError("permission-denied", `That Pickup PIN doesn't match. ${res.left} attempt${res.left === 1 ? "" : "s"} left.`);
  const p = res.p;
  if (res.pay) {
    await collect(id, p.fees.totalNgwee, p.walletMsisdn, (p.collectionAttempt ?? -1) + 1, p.currency ?? "ZMW");
    const amount = formatMoney(p.fees.totalNgwee, p.currency ?? "ZMW");
    await notify(p.senderUid, "Approve the payment to send your parcel", `${p.riderName} has your parcel. Approve the ${amount} mobile money prompt on ${p.walletMsisdn} within ${payWindowMin} minutes: ` +
      "it's held safely until delivery, and the rider leaves as soon as it's paid.", "PAYMENT_DUE", `selo://parcels/${id}`).catch(() => undefined);
    return { ok: true, status: "AWAITING_PAYMENT", message: `PIN correct. The sender is approving the ${amount} payment. Start the delivery once we confirm it (we'll notify you).` };
  }
  await afterPickup(id, p);
  return { ok: true, status: "IN_TRANSIT" };
});

/** The parcel is on its way: receiver "on its way" SMS (if opted in) and push, sender push. */
async function afterPickup(id: string, p: any) {
  const track = `${TRACKING_BASE_URL.value()}${p.trackingToken}`;
  const text = `Hi ${p.receiver.name}, your parcel from ${p.senderName} has been picked up by ${p.riderName} (Plate: ${p.riderPlate || "n/a"}) and is on its way. ` +
    `Track: ${track}. You will receive a 5-digit delivery code when the rider arrives. Only share it with the rider once you have your parcel.`;
  // Receiver SMS only when the sender opted in (K1.50 or coupon); sent once per pickup, never blocks it.
  await sendPickupSms("parcel", id).catch((e) => logger.warn("pickup sms", id, String(e)));
  if (p.receiver.uid) await notify(p.receiver.uid, "Parcel on the way", text, "IN_TRANSIT", `selo://parcels/${id}`);
  await notify(p.senderUid, "Parcel collected", `${p.riderName} collected your parcel.`, "IN_TRANSIT", `selo://parcels/${id}`);
}

/**
 * Rider GPS every 30 s while online: geofence source of truth + live tracking for senders and receivers + the admin
 * live map (zone resolution, last-online position, history; see geozones/ingest.ts). Pings are dropped (not an error)
 * when GPS accuracy is worse than 200 m, when they come faster than 10 s on a delivery / 30 s online, or when the rider
 * is off duty with no active job (their position is not stored).
 */
export const rider_ping = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  if (!isLL(req.data)) throw new HttpsError("invalid-argument", "Location required.");
  const at = { lat: Number(req.data.lat), lng: Number(req.data.lng) };
  const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const accuracy = num(req.data?.accuracy ?? req.data?.accuracyM), heading = num(req.data?.heading), speed = num(req.data?.speed);
  const nowTs = Timestamp.now();
  const [presence, mine, orders] = await Promise.all([
    db.doc(`riderPresence/${uid}`).get().then((d) => d.data()),
    db.collection("parcels").where("riderUid", "==", uid).where("status", "in", RIDER_ACTIVE).get(),
    db.collection("orders").where("riderUid", "==", uid).where("state", "in", ["RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"]).get(),
  ]);
  const onJob = mine.size + orders.size > 0;
  const { ingestPing } = await import("./geozones/ingest");
  const res = await ingestPing(uid, { ...at, accuracyM: accuracy, heading, speed }, onJob ? "on_delivery" : presence?.isOnline ? "online" : "offline", nowTs.toMillis());
  // SeloNav: while on a job, the GPS trail since the last ping teaches the platform the streets riders use (kept even when
  // this ping's position is throttled: the trail is learning data, not a stored location).
  let learned = 0;
  if (onJob && Array.isArray(req.data?.trail) && req.data.trail.length)
    learned = await (await import("./nav/selonav")).ingestTrail((req.data.trail as any[]).slice(0, 400).map((f) => ({ lat: Number(f?.lat), lng: Number(f?.lng), t: Number(f?.t), acc: f?.acc == null ? null : Number(f.acc) })))
      .catch((e) => { logger.warn("selonav ingest", String(e)); return 0; });
  if (!res.accepted) {
    // A poor fix is still a sign of life for the 30-minute auto-offline rule; its position is not used.
    if (res.reason === "low_accuracy") await db.doc(`riderPresence/${uid}`).set({ lastPingAt: nowTs }, { merge: true });
    return { ok: true, accepted: false, reason: res.reason, learned };
  }
  await db.doc(`riderPresence/${uid}`).set({ lastPingAt: nowTs, geo: at }, { merge: true });
  // Online riders moving into an area pick up packed orders still waiting for a rider (at most every 2 minutes).
  if (presence?.isOnline && !onJob && nowTs.toMillis() - (presence?.openSweepAt?.toMillis?.() ?? 0) > 120_000) {
    await db.doc(`riderPresence/${uid}`).set({ openSweepAt: nowTs }, { merge: true });
    await (await import("./escrow")).offerOpenOrdersTo(uid, { notifyRider: true }).catch((e) => logger.warn("open orders sweep", uid, String(e)));
  }
  await db.doc(`riders/${uid}`).set({ currentLatitude: at.lat, currentLongitude: at.lng, accuracy, heading, updatedAt: nowTs }, { merge: true });
  const b = db.batch();
  [...mine.docs, ...orders.docs].forEach((d) => b.update(d.ref, { riderGeo: { ...at, at: nowTs } }));
  await b.commit();
  return { ok: true, accepted: true, zoneId: res.zoneId, cityId: res.cityId, learned };
});

/* ------------------------------------------------------------------ sender actions */

export const parcel_cancel = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.parcelId, "parcel");
  const p = (await ref(id).get()).data();
  if (!p || p.senderUid !== uid) throw new HttpsError("not-found", "Parcel not found.");
  if (p.status === "CANCELLED") return { refundedNgwee: p.refundedNgwee ?? 0, alreadyCancelled: true }; // repeated tap: same answer, nothing changes
  const unpaidBeforeCollection = unpaidAtPickup(p) && p.status === "RIDER_ASSIGNED"; // nothing charged yet: the sender may still call it off
  if (!["PENDING_PAYMENT", "AWAITING_RIDER"].includes(p.status) && !unpaidBeforeCollection) throw new HttpsError("failed-precondition",
    ["DELIVERED", "COMPLETED"].includes(p.status) ? "This parcel has already been delivered." : p.status === "DELIVERY_FAILED" || p.status === "DISPUTED" ? "This parcel is with support. Contact support about it."
      : "A rider has already collected or accepted this parcel. Contact support to stop it.");
  if (p.status === "PENDING_PAYMENT") {
    await db.runTransaction(async (tx) => move(tx, id, "PENDING_PAYMENT", "CANCELLED", { cancelReason: "Cancelled by sender" }));
    await releaseCoupon(p.pickupSms?.couponCode, id);
    return { refundedNgwee: 0 };
  }
  return { refundedNgwee: await refundParcel(id, "Cancelled by sender", `sender:${uid}`) };
});

/** Full (or partial) refund from escrow, ledger REFUNDED, Lipila disbursement back to the paying wallet. */
export async function refundParcel(id: string, reason: string, by: string, amountNgwee?: number) {
  let amount = 0, p: any, released = false;
  await db.runTransaction(async (tx) => {
    p = (await tx.get(ref(id))).data();
    if (!p || p.escrowStatus === "REFUNDED" || p.escrowStatus === "RELEASED") return;
    if (unpaidAtPickup(p)) {
      // Pay at pickup, not paid: nothing was collected, so nothing is refunded. Release the booking and the rider.
      if (!["AWAITING_RIDER", "RIDER_ASSIGNED", "AWAITING_PAYMENT"].includes(p.status)) return;
      move(tx, id, p.status, "CANCELLED", { cancelReason: reason, paymentStatus: p.paymentStatus === "PENDING" ? "CANCELLED" : p.paymentStatus });
      if (p.riderUid) {
        tx.set(db.doc(`riderWallets/${p.riderUid}`), { pendingNgwee: FieldValue.increment(-p.fees.riderEarningsNgwee), activeCount: FieldValue.increment(-1) }, { merge: true });
        tx.set(db.doc(`riderPresence/${p.riderUid}`), { activeCount: FieldValue.increment(-1) }, { merge: true });
      }
      if ((p.creditAppliedNgwee ?? 0) > 0) tx.update(db.doc(`users/${p.senderUid}`), { parcelCreditNgwee: FieldValue.increment(p.creditAppliedNgwee) });
      released = true;
      return;
    }
    const full = payable(p);
    amount = Math.min(amountNgwee ?? full, full);
    const to: ParcelStatus = ["AWAITING_RIDER", "RIDER_ASSIGNED"].includes(p.status) ? "CANCELLED" : p.status;
    if (to !== p.status) move(tx, id, p.status, to, { cancelReason: reason });
    tx.update(ref(id), { escrowStatus: amount >= full ? "REFUNDED" : "PARTIALLY_REFUNDED", refundedNgwee: amount, refundReason: reason });
    writeLedger(tx, { kind: "parcel", orderId: id, type: "REFUNDED", leg: "refund", party: "payer", partyUid: p.senderUid, amountNgwee: amount, by, note: reason });
    if (p.riderUid && ["RIDER_ASSIGNED"].includes(p.status))
      tx.set(db.doc(`riderWallets/${p.riderUid}`), { pendingNgwee: FieldValue.increment(-p.fees.riderEarningsNgwee), activeCount: FieldValue.increment(-1) }, { merge: true });
  });
  if (released) {
    await releaseCoupon(p.pickupSms?.couponCode, id).catch(() => undefined);
    if (p.growthCreditNgwee > 0) await (await import("./growth/store")).releaseRedemption("parcel", id, reason).catch(() => undefined);
    await notify(p.senderUid, "Parcel booking released", `${reason}. You weren't charged.${reason.startsWith("No rider") ? " Try again in a little while, or schedule it for later." : ""}`, "PARCEL_RELEASED", `selo://parcels/${id}`).catch(() => undefined);
    if (p.riderUid && p.status !== "AWAITING_RIDER") await notify(p.riderUid, "Parcel job released", `Parcel ${id}: ${reason.toLowerCase()}. You're free for the next job.`, "JOB_RELEASED", `selo://rider/jobs`).catch(() => undefined);
    return 0;
  }
  if (amount > 0 && p.payment?.mode === "account") {
    // Booked on a postpaid account: the charge is reversed on the account; no money moves.
    const { reverseCharge } = await import("./logistics/accounts");
    await reverseCharge(p.payment.accountId, id, amount, reason);
    await notify(p.senderUid, "Shipment cancelled", `${reason}. ${formatMoney(amount, p.currency ?? "ZMW")} was taken off the account.`, "REFUND", `selo://parcels/${id}`).catch(() => undefined);
  } else if (amount > 0 && p.partnerId) {
    const { post } = await import("./open/settlement");
    await post(p.partnerId, { type: "DELIVERY_REVERSAL", amountNgwee: amount, refType: "delivery", refId: id, env: p.env ?? "production", note: reason });
  } else if (amount > 0) {
    await disburse(`SELO-REF-${id}${amountNgwee ? "-P" : ""}`, "refund", p.senderUid, amount, p.walletMsisdn, undefined, { currency: p.currency ?? "ZMW" });
    await notify(p.senderUid, "Parcel refunded", `${reason}. ${formatMoney(amount, p.currency ?? "ZMW")} is on its way back to your wallet.`, "REFUND", `selo://parcels/${id}`);
  }
  return amount;
}

/** §9.5: the sender may fix the receiver's number only before the parcel is in transit. */
export const parcel_editReceiver = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.parcelId, "parcel");
  const p = (await ref(id).get()).data();
  if (!p || p.senderUid !== uid) throw new HttpsError("not-found", "Parcel not found.");
  const m = await msisdnIn(req.data?.msisdn, p.countryCode ?? "ZM");
  if (!m) throw new HttpsError("invalid-argument", (p.countryCode ?? "ZM") === "ZM" ? "Enter a valid Airtel, MTN or Zamtel number." : "Enter a valid mobile number from the parcel's country.");
  if (receiverLocked(p.status)) throw new HttpsError("failed-precondition", "The parcel is already on its way. Contact support to change the receiver.");
  const idx = await db.doc(`msisdnIndex/${m}`).get();
  await ref(id).update({ receiver: { name: str(req.data?.name ?? p.receiver.name, "name", 60), msisdn: m, uid: idx.get("uid") ?? null } });
  await db.collection(`parcels/${id}/timeline`).add({ event: "RECEIVER_UPDATED", by: "sender", at: FieldValue.serverTimestamp() });
  return { ok: true };
});

export const admin_editReceiver = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "support");
  const id = str(req.data?.parcelId, "parcel");
  const reason = str(req.data?.reason, "reason", 300);
  const p = (await ref(id).get()).data();
  if (!p) throw new HttpsError("not-found", "Parcel not found.");
  const m = await msisdnIn(req.data?.msisdn, p.countryCode ?? "ZM");
  if (!m) throw new HttpsError("invalid-argument", "Enter a valid number.");
  const idx = await db.doc(`msisdnIndex/${m}`).get();
  const next = { name: String(req.data?.name ?? p.receiver.name).slice(0, 60), msisdn: m, uid: idx.get("uid") ?? null };
  await ref(id).update({ receiver: next, codeRecipient: null });
  await db.collection("admin_audit_log").add({ action: "parcel.edit_receiver", kind: "parcel", orderId: id, actorUid: a.uid, actorEmail: a.email, reason,
    before: { msisdn: p.receiver.msisdn }, after: { msisdn: m }, at: FieldValue.serverTimestamp() });
  await audit(a, "parcel.edit_receiver", `parcels/${id}`, { msisdn: p.receiver.msisdn }, { msisdn: m, reason });
  return { ok: true };
});

export const admin_refundParcel = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const a = requireAdmin(req, "finance", "support");
  const id = str(req.data?.parcelId, "parcel");
  const reason = str(req.data?.reason, "reason", 300);
  const amount = req.data?.amountNgwee != null ? Math.round(Number(req.data.amountNgwee)) : undefined;
  const refunded = await refundParcel(id, reason, `admin:${a.email}`, amount);
  await db.collection("admin_audit_log").add({ action: "parcel.refund", kind: "parcel", orderId: id, actorUid: a.uid, actorEmail: a.email, reason, amountNgwee: refunded, at: FieldValue.serverTimestamp() });
  return { refundedNgwee: refunded };
});

/* ------------------------------------------------------------------ ratings + disputes (§15, §16) */

export const delivery_rate = onCall(async (req) => {
  const { uid } = requireUser(req);
  const kind = req.data?.kind === "order" ? "order" : "parcel";
  const id = str(req.data?.orderId, "order");
  const stars = Math.round(Number(req.data?.stars));
  if (!(stars >= 1 && stars <= 5)) throw new HttpsError("invalid-argument", "Choose 1 to 5 stars.");
  const d = (await db.doc(`${kind === "parcel" ? "parcels" : "orders"}/${id}`).get()).data();
  if (!d) throw new HttpsError("not-found", "Not found.");
  const status = d.status ?? d.state;
  if (!["DELIVERED", "COMPLETED"].includes(status)) throw new HttpsError("failed-precondition", "You can rate after delivery.");
  const allowed = kind === "parcel" ? [d.senderUid, d.receiver?.uid] : [d.buyerUid];
  if (!allowed.includes(uid)) throw new HttpsError("permission-denied", "Not your delivery.");
  const rid = `${kind}_${id}_${uid}`;
  await db.runTransaction(async (tx) => {
    const r = db.doc(`reviews/${rid}`);
    if ((await tx.get(r)).exists) throw new HttpsError("already-exists", "You already rated this delivery.");
    const w = (await tx.get(db.doc(`riderWallets/${d.riderUid}`))).data() ?? {};
    const count = (w.ratingCount ?? 0) + 1, avg = ((w.rating ?? 0) * (count - 1) + stars) / count;
    tx.set(r, { kind, orderId: id, fromUid: uid, toUid: d.riderUid, role: "TO_RIDER", stars, comment: String(req.data?.comment ?? "").slice(0, 300), at: FieldValue.serverTimestamp() });
    tx.set(db.doc(`riderWallets/${d.riderUid}`), { rating: Math.round(avg * 100) / 100, ratingCount: count, ...(count >= 20 && avg < 3 ? { lowRatingFlag: true } : {}) }, { merge: true });
    if (count >= 20 && avg < 3) tx.set(db.doc(`riderFlags/${d.riderUid}`), { riderUid: d.riderUid, reason: "rating_below_3", rating: avg, status: "OPEN", flaggedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
  await notify(d.riderUid, "New rating", `${"★".repeat(stars)}${"☆".repeat(5 - stars)} for ${id}`, "RATING");
  return { ok: true };
});

const ISSUE_TYPES = ["Parcel not delivered", "Parcel damaged", "Wrong item", "Late delivery", "Rider misconduct"];
/** Within 24 h of delivery. The dispute carries the code-verification record so admins can spot "verified but not received". */
export const delivery_reportIssue = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cfg = await loadConfig();
  const kind = req.data?.kind === "order" ? "order" : "parcel";
  const id = str(req.data?.orderId, "order");
  const type = ISSUE_TYPES.includes(req.data?.type) ? req.data.type : "Parcel not delivered";
  const dref = db.doc(`${kind === "parcel" ? "parcels" : "orders"}/${id}`);
  const d = (await dref.get()).data();
  if (!d) throw new HttpsError("not-found", "Not found.");
  const parties = kind === "parcel" ? [d.senderUid, d.receiver?.uid] : [d.buyerUid];
  if (!parties.includes(uid)) throw new HttpsError("permission-denied", "Not your delivery.");
  const at = (d.deliveredAt ?? d.failedAt) as Timestamp | undefined;
  if (at && Date.now() - at.toMillis() > cfg.disputeReportHours * 3_600_000) throw new HttpsError("failed-precondition", `Issues can be reported within ${cfg.disputeReportHours} hours of delivery.`);
  const statusField = kind === "parcel" ? "status" : "state";
  // A car or property handed over in person: a problem can be reported any time after full payment, which freezes the money.
  const handover = kind === "order" && d.fulfilment === "handover" && d.state === "ESCROW_LOCKED";
  if (!handover && !["DELIVERED", "COMPLETED", "DELIVERY_FAILED", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"].includes(d[statusField])) throw new HttpsError("failed-precondition", "You can report an issue once the rider has your item.");
  const attempts = await db.collection("deliveryCodeAttempts").where("orderId", "==", id).orderBy("at", "desc").limit(20).get().catch(() => null);
  const disp = db.collection("disputes").doc();
  await disp.set({ kind, orderId: id, raisedBy: uid, parties: [...parties.filter(Boolean), d.riderUid].filter(Boolean), type, reason: type,
    description: String(req.data?.description ?? "").slice(0, 1000), photoPaths: (req.data?.photoPaths ?? []).slice(0, 4), status: "OPEN",
    verification: d.verification ?? null, codeSummary: d.codeSummary ?? null, deliveryOverride: d.deliveryOverride ?? false,
    codeAttempts: attempts?.docs.map((a) => ({ result: a.get("result"), lat: a.get("lat"), lng: a.get("lng"), at: a.get("at") })) ?? [],
    riderUid: d.riderUid ?? null, createdAt: FieldValue.serverTimestamp() });
  if (handover) await db.runTransaction(async (tx) => { // never overtakes a release happening at the same moment
    if ((await tx.get(dref)).get("state") !== "ESCROW_LOCKED") { tx.delete(disp); throw new HttpsError("failed-precondition", "This order changed. Refresh and try again."); }
    tx.update(dref, { state: "DISPUTED", "timeline.DISPUTED": FieldValue.serverTimestamp(), disputeId: disp.id });
  });
  else await dref.update({ [statusField]: "DISPUTED", [`timeline.DISPUTED`]: FieldValue.serverTimestamp(), disputeId: disp.id, completeAfter: null });
  await notify(uid, "Issue reported", "Our support team will review it and reply within 24 hours. Rider earnings are not reversed automatically.", "DISPUTE_OPENED");
  return { disputeId: disp.id };
});

/* ------------------------------------------------------------------ public read-only tracking link (§13) */

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const LABEL: Record<string, string> = { PENDING_PAYMENT: "Waiting for payment", AWAITING_RIDER: "Finding a rider", RIDER_ASSIGNED: "Rider on the way to pickup", AWAITING_PAYMENT: "Collected · waiting for the sender's payment",
  IN_TRANSIT: "On the way", AWAITING_DELIVERY_CODE: "Rider has arrived", DELIVERED: "Delivered", COMPLETED: "Delivered", CANCELLED: "Cancelled",
  DELIVERY_FAILED: "Delivery failed", DISPUTED: "Under review",
  AT_ORIGIN_HUB: "At the dispatch hub", IN_TRANSIT_INTERTOWN: "On the way to the destination town", AT_DESTINATION_HUB: "At the destination hub" };

const EVENT_LABEL: Record<string, string> = { CREATED: "Booked", PAYMENT_CONFIRMED: "Payment confirmed", RIDER_ACCEPTED: "Rider assigned", PICKED_UP: "Collected from the sender", PICKUP_PIN_OK: "Rider collected the parcel · payment requested",
  AWAITING_DELIVERY_CODE: "Rider arrived at the destination", DELIVERED: "Delivered", COMPLETED: "Delivered", CANCELLED: "Cancelled", DELIVERY_FAILED: "Delivery failed",
  DISPUTED: "Under review", AWAITING_RIDER: "Waiting for a rider", IN_TRANSIT: "On the way",
  HUB_RECEIVED: "Received at hub", LINEHAUL_DEPARTED: "Left the hub for the destination town", LAST_MILE_DISPATCHED: "Out for delivery from the hub", COLLECTED_AT_HUB: "Collected at the hub" };

/** Public timeline: event names and times only (no people, phones or notes). */
async function publicTimeline(id: string) {
  const t = await db.collection(`parcels/${id}/timeline`).orderBy("at", "asc").limit(60).get();
  return t.docs.map((d) => ({ label: EVENT_LABEL[d.get("event")] ?? EVENT_LABEL[d.get("to")] ?? null, at: d.get("at")?.toMillis?.() ?? null, place: d.get("place") ?? d.get("hubName") ?? null }))
    .filter((e) => e.label && e.at);
}
const lusakaTime = (ms: number) => new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Lusaka", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

function trackPage(id: string, p: Record<string, any>, events: { label: string | null; at: number | null; place: string | null }[], live: boolean) {
  const geo = live && p.riderGeo && RIDER_ACTIVE.includes(p.status) ? p.riderGeo : null;
  const eta = p.status === "IN_TRANSIT" && p.etaMin ? `About ${p.etaMin} min` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30"><title>Track parcel ${esc(id)}</title>${TRACK_CSS}</head><body><header>${wordmarkSvg("white")} · Parcel ${esc(id)}</header><main>
<div class="card"><div class="s">${esc(LABEL[p.status] ?? p.status)}</div><div class="m">${esc(eta)}</div></div>
<div class="card"><div class="m">From</div><b>${esc(p.pickup?.neighbourhood)}, ${esc(p.cityName)}</b><div class="m" style="margin-top:8px">To</div><b>${esc((p.finalDropoff ?? p.dropoff)?.neighbourhood)}</b></div>
${live && p.riderName ? `<div class="card"><div class="m">Rider</div><b>${esc(p.riderName)}</b> · ${esc(p.riderPlate)}</div>` : ""}
${geo ? `<div class="card"><a href="https://www.google.com/maps/search/?api=1&query=${geo.lat},${geo.lng}">See the rider's last location</a><div class="m">Updated every 30 seconds</div></div>` : ""}
${events.length ? `<div class="card"><div class="m">History</div><ol class="tl">${events.map((e) => `<li><b>${esc(e.label)}</b>${e.place ? ` · ${esc(e.place)}` : ""}<div class="m">${esc(lusakaTime(e.at!))}</div></li>`).join("")}</ol></div>` : ""}
<p class="m">This page refreshes automatically. The delivery code is only sent to the receiver's phone.</p></main></body></html>`;
}
const TRACK_CSS = `<style>body{font-family:system-ui,sans-serif;margin:0;background:#f5f5f7;color:#1b1b24}header{background:#CC0023;color:#fff;padding:18px 16px}
main{padding:16px;max-width:520px;margin:auto}.card{background:#fff;border-radius:14px;padding:16px;margin-bottom:12px}.s{font-size:22px;font-weight:800}
.m{color:#6b6b78;font-size:14px}a{color:#CC0023;font-weight:700}.tl{padding-left:18px;margin:8px 0 0}.tl li{margin-bottom:8px}
input{width:100%;box-sizing:border-box;padding:12px;border:1px solid #ccc;border-radius:10px;font-size:16px;margin:6px 0 12px}button{background:#CC0023;color:#fff;border:0;border-radius:10px;padding:12px 18px;font-size:16px;font-weight:700;width:100%}
.err{color:#CC0023;font-weight:700}</style>`;
function lookupForm(message = "", n = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Track a parcel</title>${TRACK_CSS}</head>
<body><header>${wordmarkSvg("white")} · Track a parcel</header><main><form class="card" method="get" action="">
${message ? `<p class="err">${esc(message)}</p>` : ""}<label>Tracking number<input name="n" value="${esc(n)}" placeholder="PCL-XXXXXXX" autocomplete="off" required></label>
<label>Last 4 digits of the sender's or receiver's phone<input name="p" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required></label>
<button>Track</button></form><p class="m">No account needed. You'll see the status and history, not names or phone numbers.</p></main></body></html>`;
}

/**
 * Public tracking (no account):
 *   /t/{token}                    — the secure link sent to sender and receiver (live rider details while active)
 *   /t/?n=PCL-XXXXXXX&p=1234      — tracking number + last 4 digits of the sender's or receiver's phone (status and
 *                                   history only; 20 lookups per hour per address, so numbers can't be harvested)
 */
export const parcel_track = onRequest(async (req, res) => {
  res.set("Cache-Control", "no-store").set("X-Robots-Tag", "noindex");
  const token = String(req.path.split("/").filter(Boolean).pop() ?? "");
  if (/^[A-Za-z0-9_-]{16}$/.test(token)) {
    const q = await db.collection("parcels").where("trackingToken", "==", token).limit(1).get();
    const p = q.docs[0]?.data();
    if (!p) { res.status(404).send("Not found"); return; }
    res.send(trackPage(q.docs[0].id, p, await publicTimeline(q.docs[0].id), true)); return;
  }
  const n = String(req.query.n ?? "").trim().toUpperCase(), last4 = String(req.query.p ?? "").replace(/\D/g, "");
  if (!n) { res.send(lookupForm()); return; }
  const key = createHash("sha256").update(`track:${req.ip ?? ""}`).digest("hex").slice(0, 24);
  const hour = new Date().toISOString().slice(0, 13);
  const limitRef = db.doc(`trackLookups/${key}_${hour}`);
  const used = Number((await limitRef.get()).get("n") ?? 0);
  if (used >= 20) { res.status(429).send(lookupForm("Too many lookups. Try again in an hour.", n)); return; }
  await limitRef.set({ n: FieldValue.increment(1), expireAt: Timestamp.fromMillis(Date.now() + 2 * 3_600_000) }, { merge: true });
  const p = /^PCL-[0-9A-Z]{7}$/.test(n) && /^\d{4}$/.test(last4) ? (await ref(n).get()).data() : undefined;
  const phones = [p?.senderMsisdn, p?.receiver?.msisdn].filter(Boolean).map((x: string) => x.slice(-4));
  if (!p || !phones.includes(last4)) { res.status(404).send(lookupForm("We couldn't find a parcel with that number and phone ending.", n)); return; }
  res.send(trackPage(n, p, await publicTimeline(n), false));
});

/** Parcel history for the signed-in user: parcels they sent and parcels sent to them (any role), newest first. */
export const parcel_history = onCall(async (req) => {
  const { uid } = requireUser(req);
  const me = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const [sent, received, byPhone] = await Promise.all([
    db.collection("parcels").where("senderUid", "==", uid).orderBy("createdAt", "desc").limit(100).get(),
    db.collection("parcels").where("receiver.uid", "==", uid).orderBy("createdAt", "desc").limit(100).get(),
    me.msisdn ? db.collection("parcels").where("receiver.msisdn", "==", me.msisdn).orderBy("createdAt", "desc").limit(100).get() : Promise.resolve(null),
  ]);
  const seen = new Set<string>();
  const row = (d: FirebaseFirestore.QueryDocumentSnapshot, direction: "sent" | "received") => {
    if (seen.has(d.id)) return null; seen.add(d.id);
    const p = d.data();
    return { parcelId: d.id, direction, status: p.status, statusLabel: LABEL[p.status] ?? p.status, createdAt: p.createdAt?.toMillis?.() ?? null,
      from: p.pickup?.neighbourhood ?? null, to: p.dropoff?.neighbourhood ?? null, cityName: p.cityName ?? null, weightBand: p.weightBand ?? null, description: p.description ?? "",
      // money only for the sender (who paid); receivers see the parcel, not the price
      ...(direction === "sent" ? { totalNgwee: p.fees?.totalNgwee ?? 0, paymentStatus: p.paymentStatus ?? null, receiptRef: p.paidRef ?? null, receiverName: p.receiver?.name ?? null }
        : { senderName: p.senderName ?? null }),
      trackingUrl: p.trackingToken ? `${trackBase()}${p.trackingToken}` : null };
  };
  const out = [...sent.docs.map((d) => row(d, "sent")), ...received.docs.map((d) => row(d, "received")), ...(byPhone?.docs ?? []).map((d) => row(d, "received"))]
    .filter(Boolean).sort((a, b) => (b!.createdAt ?? 0) - (a!.createdAt ?? 0));
  return { parcels: out.slice(0, 150) };
});

/* ------------------------------------------------------------------ Open Logistics Network (partner deliveries) */

const trackBase = () => { try { return TRACKING_BASE_URL.value(); } catch { return "https://selonachipa.com/t/"; } };

export interface PartnerDeliveryInput {
  partnerId: string; partnerName: string; env: "sandbox" | "production"; externalOrderRef: string; pickup: any; dropoff: any; weightBand: string;
  description: string; receiver: { name: string; msisdn: string }; instructions?: string; express?: boolean;
}
/**
 * SeloNachipa's delivery fee for an API delivery — the same configured tariff as app parcels (delivery + service fee),
 * plus the configured express premium. The platform charges this to its buyer on its own checkout and owes it in full
 * to SeloNachipa, which splits it (rider, platform fee, Social Fund) exactly as configured.
 */
export async function partnerQuote(pickupIn: any, dropoffIn: any, express: boolean) {
  const cfg = await loadConfig();
  const pickup = stop(pickupIn, "pickup"), dropoff = stop(dropoffIn, "dropoff");
  const q = await quote(pickup, dropoff, 0, cfg);
  const { seloDeliveryFee } = await import("./open/model");
  const fee = seloDeliveryFee(q, express, Number((cfg as unknown as Record<string, unknown>).openExpressPremiumPct ?? 25));
  return { pickup, dropoff, cfg: q.pcfg as typeof cfg, q, fee };
}

/**
 * Creates a delivery job for a partner inside the existing parcels engine: same rider network, smart dispatch, pickup
 * PIN, receiver delivery code, live tracking and proof of delivery. Idempotent per (partner, env, externalOrderRef).
 */
export async function createPartnerParcel(d: PartnerDeliveryInput): Promise<{ id: string; duplicate: boolean; pin: string | null; trackingUrl: string }> {
  const id = `PCL-X${createHash("sha256").update(`${d.partnerId}|${d.env}|${d.externalOrderRef}`).digest("hex").slice(0, 8).toUpperCase()}`;
  const existing = (await ref(id).get()).data();
  if (existing) return { id, duplicate: true, pin: null, trackingUrl: `${trackBase()}${existing.trackingToken}` };
  if (!weightOk(d.weightBand, 5)) throw new HttpsError("invalid-argument", "weightBand must be one of: Under 1 kg, 1–2 kg, 2–3 kg, 3–4 kg, 4–5 kg."); // API contract unchanged until v2
  const receiverMsisdn = normaliseMsisdn(d.receiver?.msisdn);
  if (!receiverMsisdn) throw new HttpsError("invalid-argument", "receiver.msisdn must be an Airtel, MTN or Zamtel number — the delivery code is sent to it.");
  const pq = await partnerQuote(d.pickup, d.dropoff, !!d.express);
  const { q, cfg, fee } = pq;
  const pin = generatePickupPin();
  const trackingToken = randomBytes(12).toString("base64url");
  const senderUid = `partner:${d.partnerId}`;
  await db.runTransaction(async (tx) => {
    tx.create(ref(id), {
      senderUid, senderRole: "PARTNER", senderName: d.partnerName, senderMsisdn: null, cityId: q.cityId, cityName: q.cityName,
      partnerId: d.partnerId, env: d.env, source: { platform: d.partnerName, partnerId: d.partnerId, externalOrderRef: d.externalOrderRef }, priority: d.express ? "EXPRESS" : "STANDARD",
      pickup: pq.pickup, dropoff: pq.dropoff, weightBand: d.weightBand, description: String(d.description ?? "").slice(0, 200), category: suggestCategory(String(d.description ?? "")),
      handlingNotes: "", receiver: { name: String(d.receiver?.name ?? "").slice(0, 60), msisdn: receiverMsisdn, uid: null },
      deliveryInstructions: String(d.instructions ?? "").slice(0, 300), distanceKm: q.distanceKm, distanceApproximate: q.approximate, etaMin: q.etaMin,
      declaredValueNgwee: 0, creditAppliedNgwee: 0,
      // SeloNachipa's own tariff and split (the platform collected this from its buyer and owes it in full)
      fees: { deliveryNgwee: fee.deliveryNgwee, sendingNgwee: fee.serviceFeeNgwee, insuranceNgwee: 0, totalNgwee: fee.totalNgwee, riderEarningsNgwee: fee.split.riderEarningsNgwee,
        platformFeeNgwee: fee.split.platformFeeNgwee, socialFundNgwee: fee.split.socialFundNgwee,
        tariff: (q as any).tariff ?? null, rates: { base: ((q as any).pcfg ?? cfg).parcelBaseFee, perKm: ((q as any).pcfg ?? cfg).parcelPerKmRate, sendingPct: cfg.sendingFeeRate, platformPct: ((q as any).pcfg ?? cfg).parcelPlatformFeePct, fundPct: cfg.parcelSocialFundPct, express: !!d.express } },
      status: "AWAITING_RIDER", paymentStatus: "PARTNER_ACCOUNT", escrowStatus: "HELD", paidAt: FieldValue.serverTimestamp(), walletMsisdn: null, riderUid: null,
      notifiedRiders: [], broadcastRound: d.express ? 2 : 0, scheduledFor: null, trackingToken, codeSummary: null,
      timeline: { AWAITING_RIDER: FieldValue.serverTimestamp() }, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(db.doc(`parcels/${id}/private/pickup`), { senderUid, pin, attempts: 0 });
    tx.set(db.collection(`parcels/${id}/timeline`).doc(), { event: "CREATED", by: `partner:${d.partnerId}`, at: FieldValue.serverTimestamp() });
    writeLedger(tx, { kind: "parcel", orderId: id, type: "HELD", leg: "delivery_fee", party: "escrow", amountNgwee: fee.deliveryNgwee, ref: `partner:${d.partnerId}` });
    if (fee.serviceFeeNgwee > 0) writeLedger(tx, { kind: "parcel", orderId: id, type: "HELD", leg: "sending_fee", party: "escrow", amountNgwee: fee.serviceFeeNgwee, ref: `partner:${d.partnerId}` });
  });
  const { post } = await import("./open/settlement");
  await post(d.partnerId, { type: "DELIVERY_CHARGE", amountNgwee: fee.totalNgwee, refType: "delivery", refId: id, env: d.env });
  await broadcastParcel(id); // no-op in sandbox
  return { id, duplicate: false, pin, trackingUrl: `${trackBase()}${trackingToken}` };
}

/** Sandbox: deliveries move through the real states every minute with a test rider, so partners can test webhooks end to end. */
export const scheduled_sandboxDeliveries = onSchedule({ schedule: "every 1 minutes" }, async () => {
  const next: Record<string, ParcelStatus> = { AWAITING_RIDER: "RIDER_ASSIGNED", RIDER_ASSIGNED: "IN_TRANSIT", IN_TRANSIT: "AWAITING_DELIVERY_CODE", AWAITING_DELIVERY_CODE: "COMPLETED" };
  const q = await db.collection("parcels").where("env", "==", "sandbox").where("status", "in", Object.keys(next)).limit(100).get();
  for (const d of q.docs) {
    const from = d.get("status") as ParcelStatus, to = next[from];
    await d.ref.update({ status: to, [`timeline.${to}`]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      ...(to === "RIDER_ASSIGNED" ? { riderUid: "sandbox-rider", riderName: "Test Rider", riderPlate: "SBX 0001" } : {}),
      ...(to === "COMPLETED" ? { escrowStatus: "RELEASED", deliveredAt: FieldValue.serverTimestamp() } : {}) });
  }
});


/**
 * Places this person can send a parcel straight from, each with the words a rider follows: a seller's pinned shop,
 * their own pinned location (buyers, agents, riders), the branches of restaurants they work for, and the sites of
 * corporate / courier accounts they belong to. Branches are limited to the ones a scoped member works at.
 */
export const parcel_myPlaces = onCall(async (req) => {
  const { uid } = requireUser(req);
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const out: Record<string, unknown>[] = [];
  const add = (id: string, kind: string, label: string, address: string, lat: unknown, lng: unknown, extra: { unit?: string | null; road?: string | null; landmark?: string | null } = {}) => {
    const at = { lat: Number(lat), lng: Number(lng) };
    if (!isLL(at) || !cityOf(at)) return;
    const road = extra.road ?? (roadFromAddress(address) || null);
    out.push({ id, kind, label: label.slice(0, 80), address: address.slice(0, 200), ...at, unit: extra.unit ?? null, road, landmark: extra.landmark ?? null,
      directions: pickupDescription({ area: label, standNo: extra.unit ?? null, road, landmark: extra.landmark ?? null }) || address });
  };
  const sl = u.storeLocation;
  if (sl?.geo) add("shop", "shop", [sl.area, sl.standNo ? (/^\d/.test(sl.standNo) ? `Stand ${sl.standNo}` : sl.standNo) : ""].filter(Boolean).join(", ") || (u.storeName ?? "My shop"),
    u.location?.address ?? sl.area ?? "", sl.geo.lat, sl.geo.lng, { unit: sl.standNo, road: sl.road, landmark: sl.landmark });
  if (u.location?.latitude != null && !(sl?.geo && Math.abs(sl.geo.lat - u.location.latitude) < 1e-5))
    add("me", u.role === "SELLER" ? "shop" : "home", u.role === "SELLER" ? (u.storeName ?? "My shop") : "My pinned location", u.location.address ?? "", u.location.latitude, u.location.longitude,
      { landmark: u.landmark ?? null });
  const ms = await db.collection("orgMembers").where("uid", "==", uid).where("status", "==", "active").limit(20).get();
  for (const m of ms.docs) {
    const mm = m.data(); const o = (await db.doc(`orgs/${mm.orgId}`).get()).data();
    if (!o || o.status !== "active") continue;
    const branches = await db.collection(`orgs/${mm.orgId}/branches`).limit(50).get();
    const scoped = (mm.branchIds ?? mm.siteIds ?? []) as string[];
    for (const b of branches.docs) {
      if (b.get("status") === "closed" || (scoped.length && !scoped.includes(b.id))) continue;
      const kind = (o.kind ?? "restaurant") === "restaurant" ? "branch" : "site";
      add(`${mm.orgId}:${b.id}`, kind, `${o.tradingName ?? o.name} · ${b.get("name") ?? "Branch"}`, b.get("address") ?? "", b.get("lat"), b.get("lng"),
        { landmark: b.get("landmark") ?? null, unit: b.get("unit") ?? null, road: b.get("road") ?? null });
    }
  }
  return { places: out.slice(0, 40) };
});
