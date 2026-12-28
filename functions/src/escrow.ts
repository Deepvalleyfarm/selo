import { pickupDescription } from "./shop-location";
import { randomInt } from "node:crypto";
import { cleanShareId } from "./buyNow";
import { normaliseCode, pickupSmsLines, previewCoupon, redeemCouponTx, sendPickupSms } from "./pickupSms";
import { FieldValue, Timestamp, Transaction } from "firebase-admin/firestore";
import { HttpsError, onRequest } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { logger } from "firebase-functions/v2";
import { getDatabase } from "firebase-admin/database";
import { DB_ID, LIPILA_API_KEY, LIPILA_WEBHOOK_SECRET, MAPS_API_KEY, PlatformConfig, db, loadConfig, SMS_SECRETS } from "./config";
import { acceptanceRate, haversineKm, withinWorkingHours, canTransition, collectionFailureReason, network, nextRetryMinutes, normaliseMsisdn, operatorLabel, OrderState, quote, split, deliveryFee } from "./domain";
import { onPromoCollection } from "./promotions";
import { chooseVariant, variantLabel } from "./fashion/variants";
import { creditSellerInTx, postJournal, releaseGuard, writeLedger, type Leg } from "./ledger";
import { HANDOVER_PLACE, UPDATE_NEEDED, handoverOf, legsFor, planPreview, refundByWallet } from "./payments/partPay";
import { sellerCutInTx, sellerFeeMode } from "./payouts/withdrawalFees";
import { sellerCut } from "./deliveryConfirmation";
import { isFailed, isSuccessful, lipila } from "./lipila";
import { recordNotificationChargeInTx } from "./franchise/buyerFees";
import { DEFAULT_TOLERANCE_SECONDS, isSuccessStatus, parseSecrets, toPayload, verifyLipilaSignature } from "./payments/lipila-webhook";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { notify, requireUser, str } from "./util";
import { sendTemplate } from "./sms";
import { routeDistance } from "./geo";
import { offerInWaves } from "./dispatch";
import { priceCart } from "./pricing";
import { recordCampaignSales, sellerCampaigns } from "./marketing";
import { assertTransition, confirmPlan, isSellerConfirmed, riderMaySee, shouldAutoCancel, DEFAULT_UNCONFIRMED_CANCEL_MIN } from "./order-lifecycle";

/** Money text for messages in the order's own currency ("K12.50", "MWK 1,250.00"). */
const fm = (minor: number, currency?: string) => {
  if (!currency || currency === "ZMW") return `K${(minor / 100).toFixed(2)}`;
  let digits = 2; try { digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { /* unknown */ }
  return `${currency} ${(minor / 10 ** digits).toFixed(digits)}`;
};
const ledger = (orderId: string) => db.collection(`escrowLedger/${orderId}/entries`);
const orderRef = (id: string) => db.doc(`orders/${id}`);
const shortId = (p: string) => `${p}-${randomInt(10_000, 99_999)}${randomInt(10, 99)}`;

/**
 * Local-currency commerce (country/commerce.ts): the seller's country sets the currency and fees. Buyer, seller and the
 * paying wallet must be in the same country; every listing must be priced in that currency. Zambia → existing pricing.
 */
async function commerceFor(seller: Record<string, any>, buyer: Record<string, any>, wallet: string | null, listings: FirebaseFirestore.DocumentSnapshot[]) {
  const C = await import("./country/commerce");
  const { parseInternationalMobile, LAUNCH_COUNTRIES } = await import("./phone");
  const sc = C.countryOf(seller);
  const name = sc === "ZM" ? "Zambia" : LAUNCH_COUNTRIES.find((c) => c.code === sc)?.name ?? sc;
  const wc = wallet ? (wallet.startsWith("+260") ? "ZM" : parseInternationalMobile(wallet)?.country ?? null) : null;
  const problem = C.tradeProblem(C.countryOf(buyer), sc, wc, name);
  if (problem) throw new HttpsError("failed-precondition", problem, { reason: "cross_border" });
  const ctx = await C.commerceContext(sc);
  if (listings.some((l) => String(l.get("currency") ?? "ZMW") !== ctx.currency)) throw new HttpsError("failed-precondition", "This item's price is in another currency. Ask the seller to update it.");
  return ctx;
}
/** The tariff set in force for a country's deliveries: Zambia's platform config, or the country's own published set. */
async function tariffSetFor(cfg: PlatformConfig, cc: string | null | undefined) {
  const T = await import("./tariffs");
  if (!cc || cc === "ZM") return T.activeSet(cfg as any);
  const ctx = await (await import("./country/local")).localContext(cc);
  return ctx ? T.activeSet({ ...ctx.tariffs } as any) : null;
}

/** Outside Zambia: the country's fees, with its own vehicle tariffs when it has published some (else its base/per-km fees). */
async function countryPricing(cfg: PlatformConfig, com: { home: boolean; feeCfg: unknown; country?: string; countryCode?: string }, cc: string, km: number, drop: { lat: number; lng: number } | null, vehicleCategory: unknown, collection: boolean) {
  const base = localPricing(cfg, com);
  if (collection) return base;
  const ctx = await (await import("./country/local")).localContext(cc);
  if (!ctx?.tariffs.vehicleTariffs) return base;
  return deliveryPricing({ ...base.feeCfg, ...ctx.tariffs } as PlatformConfig, km, drop, vehicleCategory);
}

/** Pickup SMS (and its fee), SMS coupons and Growth credits for orders in a country: all on in Zambia. */
async function extrasFor(cc: string, cfg: PlatformConfig) {
  if (cc === "ZM") return { pickupSms: true, coupons: true, growth: true, pickupSmsFee: await (await import("./franchise/buyerFees")).notificationFeeNgwee("pickup_sms", cfg as any) };
  const ctx = await (await import("./country/local")).localContext(cc);
  const e = ctx?.extras;
  return { pickupSms: !!e?.pickupSms, coupons: !!e?.coupons, growth: !!e?.growth, pickupSmsFee: e?.pickupSms ? Math.max(0, e.pickupSmsFeeMinor) : 0 };
}

const localPricing = (cfg: PlatformConfig, ctx: { home: boolean; feeCfg: unknown }) =>
  ({ feeCfg: { ...cfg, ...(ctx.feeCfg as object), agentPlatformCutPct: cfg.agentPlatformCutPct } as PlatformConfig, tariff: null, options: [] as { categoryId: string; label: string; deliveryNgwee: number }[], invalidChoice: false });

function feeSnapshot(c: PlatformConfig) {
  const { flatPlatformFeeKwacha, buyerServiceFeePct, riderPlatformFeePct, socialFundPct, deliveryFeePerKm, deliveryBaseFee,
    insurancePremiumPct, insuranceMaxDeclaredValue, agentPlatformCutPct, socialFundMilestoneDeliveries, paymentProcessingPct, heroBonusPct } = c;
  return { flatPlatformFeeKwacha, buyerServiceFeePct, riderPlatformFeePct, socialFundPct, deliveryFeePerKm, deliveryBaseFee,
    insurancePremiumPct, insuranceMaxDeclaredValue, agentPlatformCutPct, socialFundMilestoneDeliveries, paymentProcessingPct, heroBonusPct,
    sellerReleaseOn: c.sellerReleaseOn };
}

/**
 * Vehicle tariff for a marketplace delivery (tariffs.ts). Returns the FeeConfig the existing quote()/split() read — the
 * category's base, per-km, minimum and platform share plus pre-payment surcharges — or the platform config unchanged when
 * no tariff set is published (legacy fees).
 */
async function deliveryPricing(cfg: PlatformConfig, km: number, drop: { lat: number; lng: number } | null, vehicleCategory: unknown) {
  const T = await import("./tariffs");
  const set = T.activeSet(cfg as any);
  if (!set || !set.scope?.marketplace) return { feeCfg: cfg, tariff: null as null | ReturnType<typeof T.snapshotOf>, options: [] as { categoryId: string; label: string; deliveryNgwee: number }[], invalidChoice: false };
  const needZones = drop && (set.surcharges?.difficultAccessZoneIds ?? []).length;
  const dropZoneIds = needZones ? (await (await import("./geozones/store")).zonesContaining(drop!).catch(() => [])).map((z) => z.id) : [];
  const r = T.resolveDelivery(cfg as any, "marketplace", km, { vehicleCategory: typeof vehicleCategory === "string" ? vehicleCategory : null, dropZoneIds });
  if (!r) return { feeCfg: cfg, tariff: null, options: [], invalidChoice: false };
  const feeCfg = T.feeConfigFor(cfg, r.category, r.surcharges);
  const options = r.eligible.map((c) => { const lines = T.surchargeLines(r.set.surcharges, km, { difficultAccess: r.surcharges.some((x) => x.code === "difficult_access") });
    return { categoryId: c.id, label: c.label, deliveryNgwee: deliveryFee(km, T.feeConfigFor(cfg, c, lines)) }; });
  return { feeCfg, tariff: T.snapshotOf(r.set, r.category, r.surcharges), options, invalidChoice: r.invalidChoice };
}

/**
 * Guarded state change: `current` is the state read in the same transaction, so a stale read (e.g. a background job that
 * loaded the order before the seller confirmed it) aborts instead of overwriting the newer state.
 */
function moveFrom(tx: Transaction, id: string, current: string | undefined, from: OrderState, to: OrderState, extra: Record<string, unknown> = {}) {
  try { assertTransition(current, from, to); } catch (e) { throw new HttpsError("failed-precondition", (e as Error).message); }
  move(tx, id, from, to, extra);
}

function move(tx: Transaction, id: string, from: OrderState, to: OrderState, extra: Record<string, unknown> = {}) {
  if (!canTransition(from, to)) throw new HttpsError("failed-precondition", `Order can't move from ${from} to ${to}.`);
  tx.update(orderRef(id), { state: to, [`timeline.${to}`]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), ...extra });
}

/** Sends the mobile money prompt. Attempt 0 uses SELO-COL-{id}; retries with another number use SELO-COL-{id}-R{n}. */
async function createCollection(orderId: string, totalNgwee: number, msisdn: string, narration: string, attempt = 0, currency = "ZMW") {
  const ref = `SELO-COL-${orderId}${attempt > 0 ? `-R${attempt}` : ""}`;
  const res = await lipila.collect(ref, totalNgwee, msisdn, narration, currency).catch(() => ({ ok: false, status: 0 }));
  await orderRef(orderId).update({ lipilaCollectionRef: ref, lipilaRef: ref, collectionRequestStatus: res.ok ? "SENT" : `FAILED_${res.status}`,
    walletMsisdn: msisdn, [`attemptWallets.${ref}`]: msisdn, collectionAttempt: attempt, paymentStatus: res.ok ? "PENDING" : "FAILED",
    paymentFailure: res.ok ? null : `${operatorLabel(msisdn)} couldn't start the payment. Try again or pay with another number.` });
}


/* ------------------------------------------------------------------ create */

export const order_create = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY, MAPS_API_KEY] }, async (req) => {
  const { uid } = requireUser(req, "BUYER");
  (await import("./franchise/buyerFees")).assertNoBuyerAccessFee(req.data); // buyers never pay subscription/membership/access fees
  const items = (req.data?.items ?? []) as { listingId: string; qty: number; mods?: Record<string, string[]> }[];
  if (!items.length || items.length > 20) throw new HttpsError("invalid-argument", "Your cart is empty.");
  const wallet = normaliseMsisdn(req.data?.walletMsisdn);
  if (!wallet) throw new HttpsError("invalid-argument", "Choose a mobile money wallet.");
  const cfg = await loadConfig();
  const listings = await Promise.all(items.map((i) => db.doc(`listings/${i.listingId}`).get()));
  if (listings.some((l) => !l.exists || l.get("status") !== "live")) throw new HttpsError("failed-precondition", "An item is no longer available.");
  // Open Network: products from other platforms are bought on that platform's own checkout (SeloNachipa only lists them).
  const ext = listings.find((l) => l.get("origin"));
  if (ext) throw new HttpsError("failed-precondition", `${ext.get("title")} is sold on ${ext.get("origin.partnerName") ?? "another platform"}. Open it there to buy.`);
  // A whole car or a property, by any route: handed over in person. No delivery fee, address or rider, whatever the client sent.
  const handover = handoverFor(items, listings);
  const collection = !!handover || req.data?.fulfilment === "collection";
  const dropoff = handover ? HANDOVER_PLACE[handover] : collection ? "Collection at the restaurant" : str(req.data?.dropoff, "delivery address");
  const sellerUid = listings[0].get("sellerUid") as string;
  if (listings.some((l) => l.get("sellerUid") !== sellerUid)) throw new HttpsError("invalid-argument", "One seller per order.");
  const seller = (await db.doc(`users/${sellerUid}`).get()).data() ?? {};
  const buyer = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const com = await commerceFor(seller, buyer, wallet, listings);
  const choices = variantChoices(items as any, listings); // sizes and colours: chosen, in stock, priced per variant
  // Listing discounts and Marketing Centre deals (pricing.ts) — the same numbers the checkout quote showed.
  const priced = priceCart(items.map((i, k) => cartLine(i, listings[k], choices[k].unitNgwee)), await sellerCampaigns(sellerUid));
  const { handoverGate, limitFor, newPlan, holdStockInTx, startPayment } = await import("./payments/orderPlan");
  const gate = await handoverGate(handover, com.countryCode);
  if (gate) throw new HttpsError("failed-precondition", gate, { reason: "property_payments_closed" });
  const buyerPoint = buyer.location && Number.isFinite(buyer.location.latitude) ? { lat: buyer.location.latitude, lng: buyer.location.longitude } : buyer.geo ?? null;
  const dropGeo = handover ? null : isGeo(req.data?.dropoffGeo) ? { lat: Number(req.data.dropoffGeo.lat), lng: Number(req.data.dropoffGeo.lng) } : buyerPoint;
  // Restaurants (Phases 3–4): availability, server-priced options, delivery or collection, and the branch that makes it.
  const { restaurantCheckout, newPickupCode, initialKitchen } = await import("./restaurants/orders");
  const rest = handover ? null : await restaurantCheckout(sellerUid, listings, items, { mode: req.data?.fulfilment, branchId: req.data?.branchId, point: dropGeo });
  if (rest && !(await (await import("./country/local")).extraOn(String(seller.countryCode ?? "ZM"), "restaurants")))
    throw new HttpsError("failed-precondition", "Restaurant ordering isn't open in this country yet.");
  const lines = priced.lines.map((l, k) => {
    const modsNgwee = rest?.extras[k] ?? 0;
    return { listingId: l.listingId, title: l.title, qty: l.qty, unitNgwee: l.unitNgwee, listNgwee: l.listNgwee, freeQty: l.freeQty,
      category: String(listings.find((x) => x.id === l.listingId)?.get("category") ?? "") || null,
      lineNgwee: l.lineNgwee + modsNgwee * Math.max(0, l.qty - (l.freeQty ?? 0)), promo: l.promo,
      ...(choices[k].variant ? { variantId: choices[k].variant!.id, variantLabel: variantLabel(choices[k].variant!), sku: choices[k].variant!.sku } : {}),
      ...(rest ? { mods: rest.modLabels[k], modPicks: rest.picks[k], modsNgwee } : {}) };
  });
  const goods = lines.reduce((a, l) => a + l.lineNgwee, 0) - (priced.lines.reduce((a, l) => a + l.lineNgwee, 0) - priced.goodsNgwee);
  const pickGeo = rest?.branchGeo ?? sellerPoint(seller);
  const route = !collection && pickGeo && dropGeo ? await routeDistance(pickGeo, dropGeo) : null; // Routes API matrix, cached
  const distanceKm = collection ? 0 : route?.distanceKm ?? 6;
  // Restaurant contract (Phase 5): who pays the processing fee; commission is taken at release via the fee snapshot.
  const pricing = !com.home ? await countryPricing(cfg, com, String(seller.countryCode ?? "ZM"), distanceKm, dropGeo, req.data?.vehicleCategory, collection) : collection ? { feeCfg: cfg, tariff: null, options: [], invalidChoice: false } : await deliveryPricing(cfg, distanceKm, dropGeo, req.data?.vehicleCategory);
  if (goods < com.minOrderMinor) throw new HttpsError("failed-precondition", `The minimum order is ${(await import("./country/commerce")).formatMoney(com.minOrderMinor, com.currency)}.`);
  if (pricing.invalidChoice) throw new HttpsError("invalid-argument", "That delivery vehicle isn't available for this order. Choose another.");
  const contracted = rest?.contract ? (await import("./restaurants/finance-rules")).applyContract(quote(goods, distanceKm, pricing.feeCfg, 0, !collection), rest.contract) : null;
  const q0 = contracted?.quote ?? quote(goods, distanceKm, pricing.feeCfg, 0, !collection);
  // Delivery promotion code (e.g. SELOTEST1): checked here on the server; counted inside the order transaction below.
  const promoCode = req.data?.promoCode ? (await import("./deliveryPromo-rules")).normalisePromoCode(req.data.promoCode) : null;
  if (req.data?.promoCode && !promoCode) { await (await import("./deliveryPromos")).failDeliveryPromo(String(req.data.promoCode).slice(0, 30), uid, "order", "bad format"); throw new HttpsError("invalid-argument", "That promotion code isn't valid."); }
  const promoCtx = { uid, currency: com.currency, countryCode: com.countryCode, collection };
  const promoPre = promoCode ? await (await import("./deliveryPromos")).previewDeliveryPromo(promoCode, promoCtx) : null;
  if (promoPre?.problem) throw new HttpsError("failed-precondition", `${promoPre.problem} The normal delivery fee applies; review your order before paying.`);
  const PR = await import("./deliveryPromo-rules");
  const q = promoPre?.promo ? PR.applyFixedDelivery(q0, promoPre.promo.customerDeliveryNgwee, Number((pricing.feeCfg as any).paymentProcessingPct ?? 0)) : q0;
  // Stale checkout guard: a client that shows a delivery price sends it; if the authoritative price moved, re-quote first.
  if (typeof req.data?.expectedDeliveryNgwee === "number" && req.data.expectedDeliveryNgwee !== q.deliveryNgwee)
    throw new HttpsError("failed-precondition", `The delivery price is now ${(await import("./country/commerce")).formatMoney(q.deliveryNgwee, com.currency)}. Please review your order before paying.`);
  const id = shortId("SNC");
  const pickup = rest?.mode === "collection" ? newPickupCode(id) : null;
  // WhatsApp "Buy now" attribution: only a share of one of these listings counts.
  const sid = cleanShareId(req.data?.shareId);
  const share = sid ? (await db.doc(`shareLinks/${sid}`).get()).data() : null;
  const shareRef = share && items.some((i) => i.listingId === share.listingId) ? sid : null;
  // Opt-in pickup SMS (K1.50 line); an SMS coupon implies opting in and adds a matching discount line.
  // Outside Zambia pickup SMS, SMS coupons and Growth credits follow the country's switches (all off until turned on).
  const ex = await extrasFor(String(seller.countryCode ?? "ZM"), cfg);
  if (!ex.coupons && req.data?.smsCouponCode) throw new HttpsError("failed-precondition", "SMS coupons aren't available in this country yet.");
  const couponCode = ex.pickupSms && ex.coupons && req.data?.smsCouponCode ? normaliseCode(req.data.smsCouponCode) : null;
  const sms = pickupSmsLines(!handover && ex.pickupSms && (req.data?.pickupSms === true || !!couponCode), ex.pickupSmsFee, !handover && !!couponCode); // no rider pickup to text about
  const grossNgwee = q.totalNgwee + sms.netNgwee;
  // Above the per-payment limit: paid in parts. An app that can't do that is told so before anything is reserved or charged.
  const limit = await limitFor(com.countryCode, wallet, cfg), baseLimit = await limitFor(com.countryCode, null, cfg);
  // Growth Rewards: credits reserved server-side (capped share of the order); the buyer pays the rest by mobile money.
  let growthCredit = 0;
  if (req.data?.useGrowthCredits === true && ex.growth) {
    const { reserveCredits } = await import("./growth/store");
    growthCredit = await reserveCredits(uid, "order", id, rest ? "restaurant" : "product", grossNgwee, undefined, com.currency).catch((e) => { logger.warn("growth reserve failed", id, String(e)); return 0; });
  }
  const totalNgwee = grossNgwee - growthCredit;
  const parts = limit !== null && totalNgwee > limit;
  if (parts && req.data?.partPay !== true) {
    if (growthCredit) await (await import("./growth/store")).releaseRedemption("order", id, "order not created").catch(() => undefined);
    throw new HttpsError("failed-precondition", UPDATE_NEEDED(fm(totalNgwee, com.currency), fm(limit!, com.currency)), { reason: "part_payment_needs_update" });
  }
  const plan = totalNgwee > 0 && (parts || !!handover) ? newPlan(totalNgwee, limit, Math.max(1, Number(cfg.partPayHours ?? 72))) : null;
  // Large orders and handovers: the seller is credited only when the buyer's code is verified, never at pickup.
  const buyerCode = parts || !!handover || (baseLimit !== null && grossNgwee > baseLimit);
  // Agency: the listing's agent, the agreement in force and the commissionable value, fixed at purchase. The buyer still pays the seller.
  const agency = await (await import("./agency/engine")).agencyForCheckout(listings, sellerUid, lines, q.goodsNgwee, seller);
  const orderDoc = {
    buyerUid: uid, buyerName: buyer.fullName ?? "", buyerMsisdn: buyer.msisdn ?? "", sellerUid, countryCode: com.countryCode, currency: com.currency, sellerName: seller.storeName ?? seller.fullName ?? "",
    agentUid: listings[0].get("agentUid") ?? null, ...(agency ? { agency } : {}), items: lines, goodsNgwee: q.goodsNgwee,
    pricing: { fullNgwee: priced.fullNgwee, savingsNgwee: priced.savingsNgwee, applied: priced.applied }, deliveryNgwee: q.deliveryNgwee,
    serviceFeeNgwee: q.serviceFeeNgwee, processingFeeNgwee: q.processingFeeNgwee, totalNgwee, grossTotalNgwee: grossNgwee, growthCreditNgwee: growthCredit, distanceKm, paymentStatus: "PENDING", pickup: shopPickupLine(seller, !!rest?.branchGeo) || (seller.landmark ?? seller.area ?? ""),
    pickupSmsFeeNgwee: sms.feeNgwee, smsCouponDiscountNgwee: sms.discountNgwee,
    pickupSms: sms.optIn ? { optIn: true, feeNgwee: sms.feeNgwee, discountNgwee: sms.discountNgwee, couponCode, status: "PENDING" } : { optIn: false, feeNgwee: 0, discountNgwee: 0, couponCode: null, status: null },
    pickupGeo: pickGeo, dropoff, dropoffGeo: dropGeo,
    pickupLocation: pickGeo ? { address: seller.location?.address ?? seller.landmark ?? seller.area ?? "", latitude: pickGeo.lat, longitude: pickGeo.lng,
      road: rest?.branchGeo ? null : seller.storeLocation?.road ?? null, landmark: rest?.branchGeo ? null : seller.storeLocation?.landmark ?? seller.landmark ?? null,
      area: rest?.branchGeo ? null : seller.storeLocation?.area ?? null, standNo: rest?.branchGeo ? null : seller.storeLocation?.standNo ?? null } : null,
    deliveryLocation: dropGeo ? { address: dropoff, latitude: dropGeo.lat, longitude: dropGeo.lng } : null,
    dropoffLandmark: typeof req.data?.dropoffLandmark === "string" ? req.data.dropoffLandmark.slice(0, 80) : null,
    etaMinutes: (route?.durationMin ?? 20) + 10, deliveryFee: q.deliveryNgwee / 100, distanceApproximate: route?.approximate ?? true, addressId: req.data?.addressId ?? null, zoneName: seller.area ?? "", walletMsisdn: wallet,
    state: "INITIATED", isParcel: false, riderUid: null, notifiedRiders: [],
    deliveryTariff: pricing.tariff, deliveryVehicleCategory: pricing.tariff?.categoryId ?? null,
    ...(promoPre?.promo ? { deliveryPromo: { code: promoPre.promo.code, name: promoPre.promo.name, type: promoPre.promo.type, normalDeliveryNgwee: q0.deliveryNgwee,
      deliveryNgwee: promoPre.promo.customerDeliveryNgwee, riderCreditNgwee: promoPre.promo.riderCreditNgwee } } : {}),
    feeSnapshot: ((snap: Record<string, unknown>) => (promoPre?.promo ? PR.promoFeeSnapshot(snap) : snap))({ ...feeSnapshot(pricing.feeCfg as PlatformConfig), deliveryMinFee: (pricing.feeCfg as any).deliveryMinFee ?? 0, deliverySurchargeNgwee: (pricing.feeCfg as any).deliverySurchargeNgwee ?? 0, ...(contracted ? { restaurant: { commissionPct: contracted.finance.commissionPct, restaurantProcessingNgwee: contracted.finance.restaurantProcessingNgwee } } : {}) }),
    finance: contracted?.finance ?? null,
    shareId: shareRef,
    ...(rest ? { orgId: rest.orgId, branchId: rest.branchId, branchName: rest.branchName, fulfilment: rest.mode, kitchen: initialKitchen(rest, pickup?.hash ?? null),
      instructions: typeof req.data?.instructions === "string" ? req.data.instructions.trim().slice(0, 200) || null : null } : {}),
    ...(plan ? { payPlan: plan } : {}), ...(plan || handover ? { stockHeld: true } : {}), ...(buyerCode ? { releaseRule: "BUYER_CODE" } : {}),
    ...(handover ? { fulfilment: "handover", handover: { kind: handover, startedAtMs: null, code: null } } : {}),
    sellerPayoutStatus: "HELD", riderPayoutStatus: handover ? "NONE" : "HELD", timeline: { INITIATED: FieldValue.serverTimestamp() },
    createdAt: FieldValue.serverTimestamp(),
  };
  try {
    await db.runTransaction(async (tx) => {
      const hold = plan || handover ? await holdStockInTx(tx, id, lines, !!handover) : null; // reads first
      if (couponCode) await redeemCouponTx(tx, couponCode, { uid, msisdn: buyer.msisdn }, "order", id);
      if (promoPre?.promo) await (await import("./deliveryPromos")).redeemDeliveryPromoTx(tx, promoPre.promo.code, promoCtx, id, q0.deliveryNgwee);
      if (sms.optIn && sms.feeNgwee > 0) recordNotificationChargeInTx(tx, "pickup_sms", id, { payerUid: uid, feeNgwee: sms.feeNgwee, discountNgwee: sms.discountNgwee, kind: "order" });
      hold?.();
      tx.set(orderRef(id), orderDoc);
      if (pickup) tx.set(orderRef(id).collection("buyerOnly").doc("pickup"), { code: pickup.code, createdAt: FieldValue.serverTimestamp() });
      if (shareRef) tx.update(db.doc(`shareLinks/${shareRef}`), { orders: FieldValue.increment(1), lastOrderAt: FieldValue.serverTimestamp() });
    });
  } catch (e) {
    if (growthCredit) await (await import("./growth/store")).releaseRedemption("order", id, "order not created").catch(() => undefined);
    throw e;
  }
  // Fully paid with reward credits: no mobile money prompt — the order is paid straight away.
  if (totalNgwee <= 0) await onCollection(`SELO-GRC-${id}`, true, "Successful", "Paid with Growth Rewards");
  else if (plan) {
    const asked = Number(req.data?.firstPaymentNgwee);
    const p = await startPayment(id, uid, wallet, asked > 0 ? Math.max(plan.minMinor, Math.round(asked)) : null, cfg);
    return { orderId: id, totalNgwee, currency: com.currency, growthCreditNgwee: growthCredit, paid: false, partPay: plan.payments > 1, payingNowNgwee: p.amountMinor, handover };
  } else await createCollection(id, totalNgwee, wallet, `SeloNaChipa order ${id}`, 0, com.currency);
  return { orderId: id, totalNgwee, currency: com.currency, growthCreditNgwee: growthCredit, paid: totalNgwee <= 0 };
});

/** Whole car / property in the cart → handover in person ("car" | "property"), or a clear refusal for a mixed cart. */
function handoverFor(items: { listingId: string; qty: number }[], listings: FirebaseFirestore.DocumentSnapshot[]) {
  const h = handoverOf(listings.map((l) => ({ id: l.id, title: String(l.get("title") ?? ""), description: String(l.get("description") ?? ""), category: String(l.get("category") ?? ""),
    subcategory: String(l.get("subcategory") ?? ""), priceNgwee: Number(l.get("priceNgwee") ?? 0) })), items.map((i) => i.qty));
  if (h.problem) throw new HttpsError("failed-precondition", h.problem, { reason: "handover_alone" });
  return h.kind;
}

/** Fashion variants: every line with sizes must name an in-stock variant; its price replaces the product price. */
function variantChoices(items: { listingId: string; qty: number; variantId?: unknown }[], listings: FirebaseFirestore.DocumentSnapshot[]) {
  return items.map((i, k) => {
    const c = chooseVariant((listings[k].data() ?? {}) as any, i.variantId, Math.max(1, Math.floor(Number(i.qty) || 1)));
    if (!c.ok) throw new HttpsError("failed-precondition", c.problem);
    return c;
  });
}
const cartLine = (i: { listingId: string; qty: number }, l: FirebaseFirestore.DocumentSnapshot, unitNgwee?: number) => ({ listingId: i.listingId, title: String(l.get("title") ?? ""),
  qty: i.qty, priceNgwee: unitNgwee ?? Number(l.get("priceNgwee") ?? 0), discountPct: Number(l.get("discountPct") ?? 0), discountNgwee: Number(l.get("discountNgwee") ?? 0) });
const isGeo = (v: any) => v && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lng));
/** Seller pickup point: the saved store location (users.location) first, the legacy geo field second. */
/** Rider's pickup line from the shop's saved spot ("Kabwata Market, Stand 14 · on Burma Road · near Shoprite"). */
function shopPickupLine(seller: any, isBranch: boolean): string {
  if (isBranch || !seller?.storeLocation) return "";
  return pickupDescription(seller.storeLocation, seller.storeName ?? seller.fullName);
}
// The shop's confirmed spot (Use where I am now) is the pickup point when present.
const sellerPoint = (s: any) => s?.storeLocation?.geo && Number.isFinite(s.storeLocation.geo.lat) ? { lat: Number(s.storeLocation.geo.lat), lng: Number(s.storeLocation.geo.lng) } : s?.location && Number.isFinite(s.location.latitude) ? { lat: s.location.latitude, lng: s.location.longitude } : isGeo(s?.geo) ? { lat: Number(s.geo.lat), lng: Number(s.geo.lng) } : null;

/** Checkout preview: delivery fee from the road distance between the seller and the chosen drop-off (§ address system). */
export const order_quote = onCall({ secrets: [...SMS_SECRETS, MAPS_API_KEY] }, async (req) => {
  requireUser(req);
  (await import("./franchise/buyerFees")).assertNoBuyerAccessFee(req.data); // buyers never pay subscription/membership/access fees
  const items = (req.data?.items ?? []) as { listingId: string; qty: number; mods?: Record<string, string[]> }[];
  if (!items.length) throw new HttpsError("invalid-argument", "Your cart is empty.");
  const cfg = await loadConfig();
  const listings = await Promise.all(items.map((i) => db.doc(`listings/${i.listingId}`).get()));
  const handover = handoverFor(items, listings); // cars and property: no delivery, no address needed
  const collection = !!handover || req.data?.fulfilment === "collection";
  if (!collection && !isGeo(req.data?.dropoffGeo)) throw new HttpsError("invalid-argument", "Choose a delivery address.");
  const drop = collection ? null : { lat: Number(req.data.dropoffGeo.lat), lng: Number(req.data.dropoffGeo.lng) };
  const unavailable = listings.filter((l) => !l.exists || (!!handover && !!l.get("escrowHold.orderId")) || l.get("status") !== "live" || (l.get("stock") ?? 1) <= 0 || !!l.get("origin")).map((l) => l.id);
  const choices = variantChoices(items as any, listings);
  const priced = priceCart(items.map((i, k) => cartLine(i, listings[k], choices[k].unitNgwee)), await sellerCampaigns(String(listings[0].get("sellerUid") ?? "")));
  const { restaurantCheckout } = await import("./restaurants/orders");
  const rest = handover ? null : await restaurantCheckout(String(listings[0].get("sellerUid") ?? ""), listings, items, { mode: req.data?.fulfilment, branchId: req.data?.branchId, point: drop });
  const modsNgwee = rest ? priced.lines.reduce((a, l, k) => a + rest.extras[k] * Math.max(0, l.qty - (l.freeQty ?? 0)), 0) : 0;
  const goods = priced.goodsNgwee + modsNgwee;
  const seller = (await db.doc(`users/${listings[0].get("sellerUid")}`).get()).data() ?? {};
  const me0 = (await db.doc(`users/${req.auth!.uid}`).get()).data() ?? {};
  const com = await commerceFor(seller, me0, null, listings);
  if (rest && !(await (await import("./country/local")).extraOn(String(seller.countryCode ?? "ZM"), "restaurants")))
    throw new HttpsError("failed-precondition", "Restaurant ordering isn't open in this country yet.");
  const from = rest?.branchGeo ?? sellerPoint(seller);
  const route = collection ? { distanceKm: 0, durationMin: 0, approximate: false } : from && drop ? await routeDistance(from, drop) : { distanceKm: 6, durationMin: 20, approximate: true };
  const pricing = !com.home ? await countryPricing(cfg, com, String(seller.countryCode ?? "ZM"), route.distanceKm, drop, req.data?.vehicleCategory, collection) : collection ? { feeCfg: cfg, tariff: null, options: [], invalidChoice: false } : await deliveryPricing(cfg, route.distanceKm, drop, req.data?.vehicleCategory);
  const q0 = rest?.contract ? (await import("./restaurants/finance-rules")).applyContract(quote(goods, route.distanceKm, pricing.feeCfg, 0, !collection), rest.contract).quote
    : quote(goods, route.distanceKm, pricing.feeCfg, 0, !collection);
  // Pickup SMS lines as order_create will charge them; a coupon is checked here so checkout can show why it can't be used.
  const me = (await db.doc(`users/${req.auth!.uid}`).get()).data() ?? {};
  const code = req.data?.smsCouponCode ? normaliseCode(req.data.smsCouponCode) : null;
  const ex = await extrasFor(String(seller.countryCode ?? "ZM"), cfg);
  const couponIssue = code ? (!(ex.coupons && ex.pickupSms) ? "SMS coupons aren't available in this country yet." : (await previewCoupon(code, { uid: req.auth!.uid, msisdn: me.msisdn })).problem) : null;
  const sms = pickupSmsLines(!handover && ex.pickupSms && (req.data?.pickupSms === true || (!!code && !couponIssue)), ex.pickupSmsFee, !handover && !!code && !couponIssue);
  // Delivery promotion code: the same server check order_create runs; the quote shows the promotional fee or why not.
  const promo = req.data?.promoCode ? await (await import("./deliveryPromos")).previewDeliveryPromo(req.data.promoCode,
    { uid: req.auth!.uid, currency: com.currency, countryCode: com.countryCode, collection }) : null;
  const PR = await import("./deliveryPromo-rules");
  const qp = promo?.promo ? PR.applyFixedDelivery(q0, promo.promo.customerDeliveryNgwee, Number((pricing.feeCfg as any).paymentProcessingPct ?? 0)) : q0;
  const q = { ...qp, pickupSmsFeeNgwee: sms.feeNgwee, smsCouponDiscountNgwee: sms.discountNgwee, totalNgwee: qp.totalNgwee + sms.netNgwee };
  const promoOut = promo?.promo ? { code: promo.promo.code, name: promo.promo.name, deliveryNgwee: promo.promo.customerDeliveryNgwee, normalDeliveryNgwee: q0.deliveryNgwee,
    message: PR.PROMO_SUCCESS((await import("./country/commerce")).formatMoney(promo.promo.customerDeliveryNgwee, com.currency)) } : null;
  // How it will be paid: one payment up to the limit, or several (the server decides each amount when it is made).
  const PO = await import("./payments/orderPlan");
  const payFrom = req.data?.walletMsisdn ? normaliseMsisdn(req.data.walletMsisdn) : null;
  const payment = { ...planPreview(q.totalNgwee, await PO.limitFor(com.countryCode, payFrom, cfg)), hours: Math.max(1, Number(cfg.partPayHours ?? 72)) };
  return { ...q, handover, handoverProblem: await PO.handoverGate(handover, com.countryCode), payment, currency: com.currency, countryCode: com.countryCode, minOrderNgwee: com.minOrderMinor, localExtras: com.home, extras: { pickupSms: ex.pickupSms, coupons: ex.coupons, growth: ex.growth },
    pickupSmsAvailableFeeNgwee: ex.pickupSms ? ex.pickupSmsFee : 0, smsCouponProblem: couponIssue, promo: promoOut, promoProblem: promo?.problem ?? null, fullGoodsNgwee: priced.fullNgwee, savingsNgwee: priced.savingsNgwee, deals: priced.applied.map((a) => ({ title: a.title, type: a.type, savingNgwee: a.savingNgwee })),
    restaurant: rest ? { branchId: rest.branchId, branchName: rest.branchName, mode: rest.mode, modsNgwee, modLabels: rest.modLabels } : null,
    freeItems: priced.lines.filter((l) => l.freeQty > 0).map((l) => ({ title: l.title, qty: l.freeQty })), distanceKm: route.distanceKm, approximate: route.approximate || !from, etaMin: route.durationMin + 10, unavailable,
    feeBreakdown: { baseFee: pricing.feeCfg.deliveryBaseFee, perKm: pricing.feeCfg.deliveryFeePerKm, km: route.distanceKm, minFee: (pricing.feeCfg as any).deliveryMinFee ?? 0,
      vehicle: pricing.tariff?.label ?? null, surcharges: pricing.tariff?.surcharges ?? [] },
    vehicleCategory: pricing.tariff?.categoryId ?? null, vehicleOptions: pricing.options, vehicleChoiceInvalid: pricing.invalidChoice };
});

/** Default number had no funds (or was declined): pay the same order, same amount, from another number. */
export const order_retryPayment = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const { uid } = requireUser(req, "BUYER", "SELLER");
  const id = String(req.data?.orderId ?? "");
  const wallet = normaliseMsisdn(req.data?.walletMsisdn);
  if (!wallet) throw new HttpsError("invalid-argument", "Enter an Airtel Money, MTN Money or Zamtel Money number.");
  const o = (await orderRef(id).get()).data();
  if (!o || o.buyerUid !== uid) throw new HttpsError("not-found", "Order not found.");
  if (o.state !== "INITIATED") throw new HttpsError("failed-precondition", "This order is already paid.");
  if (o.payPlan) { // paid in parts: the next part, worked out by the server (also what older apps call after a failed payment)
    const p = await (await import("./payments/orderPlan")).startPayment(id, uid, wallet, null);
    if (!p.started) throw new HttpsError("unavailable", p.message);
    return { ok: true, payingNowNgwee: p.amountMinor };
  }
  if (o.paymentStatus !== "FAILED") throw new HttpsError("failed-precondition", "We're still waiting for the last payment prompt.");
  const limit = await (await import("./payments/orderPlan")).limitFor(String(o.countryCode ?? "ZM"), wallet);
  if (limit !== null && o.totalNgwee > limit) throw new HttpsError("failed-precondition", `This number can pay up to ${fm(limit, o.currency)} at a time. Use another number, or place the order again in an up-to-date app to pay in parts.`);
  const attempt = (o.collectionAttempt ?? 0) + 1;
  if (attempt > 5) throw new HttpsError("resource-exhausted", "Too many attempts. Please place the order again.");
  const { parseInternationalMobile } = await import("./phone");
  const wc = wallet.startsWith("+260") ? "ZM" : parseInternationalMobile(wallet)?.country ?? null;
  if (wc !== (o.countryCode ?? "ZM")) throw new HttpsError("failed-precondition", "Pay with a mobile money number from the seller's country.");
  await createCollection(id, o.totalNgwee, wallet, `SeloNaChipa order ${id}`, attempt, o.currency ?? "ZMW");
  return { ok: true };
});


/* --------------------------------------------------------------- broadcast */

/**
 * Riders who may see an order: online, free capacity, inside their own working hours, not in an exclusive courier fleet.
 * Pool: riders who activated any zone containing the pickup; when that is empty (or from wave 3) also online riders whose
 * last GPS ping is within nearbyRiderKm of the pickup; when both are empty, every online rider (so a paid order is never
 * left unseen because nobody happened to activate the right zone). Counts are kept on the order (dispatchDiag).
 */
async function eligibleRiders(o: Record<string, any>, round = 0) {
  // Every active zone containing the pickup (boundary or radius), nearest first. Zones overlap (Longacres / Rhodes Park /
  // Villa Elizabetha…), so riders who activated any of them see the order; the nearest is recorded on the order.
  const { zonesContaining, geoData } = await import("./geozones/store");
  const containing = o.pickupGeo ? await zonesContaining(o.pickupGeo) : (await geoData()).zones.filter((z) => z.isActive && z.name === o.zoneName);
  const zone = containing[0] ?? null;
  const cfg = await loadConfig();
  const free = (d: FirebaseFirestore.QueryDocumentSnapshot) => (d.get("activeCount") ?? 0) < cfg.maxConcurrentDeliveries && !(o.declinedBy ?? []).includes(d.id);
  const online = db.collection("riderPresence").where("isOnline", "==", true);
  const zoneIds = containing.slice(0, 30).map((z) => z.id);
  const inZone = zoneIds.length ? (await online.where("zoneIds", "array-contains-any", zoneIds).limit(50).get()).docs.filter(free).map((d) => d.id) : [];
  let nearby: string[] = [], anyOnline: string[] = [], onlineCount: number | null = null;
  if (!inZone.length || round >= 2) {
    const all = (await online.limit(300).get()).docs;
    onlineCount = all.length;
    const pickup = o.pickupGeo && Number.isFinite(Number(o.pickupGeo.lat)) ? { lat: Number(o.pickupGeo.lat), lng: Number(o.pickupGeo.lng) } : null;
    const recent = Date.now() - 30 * 60_000;
    nearby = pickup ? all.filter((d) => {
      const g = d.get("geo"), at = d.get("lastPingAt")?.toMillis?.() ?? 0;
      return free(d) && g && Number.isFinite(Number(g.lat)) && at >= recent && haversineKm(pickup, { lat: Number(g.lat), lng: Number(g.lng) }) <= cfg.nearbyRiderKm;
    }).map((d) => d.id) : [];
    if (!inZone.length && !nearby.length) anyOnline = all.filter(free).map((d) => d.id).slice(0, 50);
  }
  const candidates = [...new Set([...inZone, ...nearby, ...anyOnline])];
  const tariffs = await import("./tariffs");
  const tset = await tariffSetFor(cfg, o.countryCode); // a buyer who booked a car is only offered car-or-larger riders
  const [hours, users] = candidates.length ? await Promise.all([db.getAll(...candidates.map((id) => db.doc(`riderZones/${id}`))), db.getAll(...candidates.map((id) => db.doc(`users/${id}`)))]) : [[], []];
  // Riders in a courier company's own fleet only take that company's shipments (Logistics Phase 4).
  const riders = candidates.filter((_, i) => withinWorkingHours(hours[i]?.get("workingHours")) && !(users[i]?.get("fleetOrgId") && users[i]?.get("fleetExclusive") !== false)
    && users[i]?.get("accountStatus") === "ACTIVE" && String(users[i]?.get("countryCode") ?? "ZM") === String(o.countryCode ?? "ZM") && tariffs.riderEligible(tset, users[i]?.get("vehicle"), o.deliveryVehicleCategory));
  const diag = { round, zoneId: zone?.id ?? null, zonesAtPickup: zoneIds.length, inZone: inZone.length, nearby: nearby.length, anyOnline: anyOnline.length,
    online: onlineCount, eligible: riders.length, at: Timestamp.now() };
  return { zone, cfg, riders, diag };
}

/** Smart dispatch (dispatch.ts): the best-scoring riders are offered the order first, more riders each wave. */
export async function broadcast(orderId: string, round = 0) {
  const o = (await orderRef(orderId).get()).data();
  if (!o || o.state !== "BROADCASTING" || o.riderUid) return;
  const { zone, cfg, riders, diag } = await eligibleRiders(o, round);
  await orderRef(orderId).update({ ...(round === 0 || !o.zoneId ? { zoneId: zone?.id ?? null } : {}), dispatchDiag: diag });
  if (!riders.length) logger.warn("dispatch: no eligible riders", orderId, diag);
  const { fresh } = await offerInWaves(`orders/${orderId}`, riders, { pickup: o.pickupGeo ?? null, dropoff: o.dropoffGeo ?? null }, cfg.maxConcurrentDeliveries, round, o.notifiedRiders ?? []);
  const net = split(o.goodsNgwee, o.deliveryNgwee, o.feeSnapshot).riderNetNgwee;
  const { formatMoney: money } = await import("./country/commerce");
  await Promise.all(fresh.map((r) => notify(r, "New delivery request", `${money(net, o.currency ?? "ZMW")} net · ${o.pickup} → ${o.dropoff} · ~${o.distanceKm} km${o.packedAt ? " · packed and ready" : ""}`,
    "NEW_ORDER_AVAILABLE", `selo://rider/jobs/${orderId}`)));
}

/** Wave used when a packed order is released: every eligible rider in the area (zone riders + nearby riders), at once. */
export const PACKED_ROUND = 2;

/**
 * Seller tapped Confirm & pack: confirmation, packedAt and ESCROW_LOCKED → BROADCASTING are written in ONE transaction
 * (no separate packedAt write that a concurrent job could interleave with), then every available rider in the area is
 * offered the order.
 */
export async function releaseForPickup(orderId: string, by?: string): Promise<boolean> {
  const cancelMin = (await loadConfig()).unconfirmedCancelMin ?? DEFAULT_UNCONFIRMED_CANCEL_MIN;
  const moved = await db.runTransaction(async (tx) => {
    const s = await tx.get(orderRef(orderId));
    if (s.get("state") !== "ESCROW_LOCKED" || s.get("orgId") || s.get("fulfilment") === "handover") return false;
    if (shouldAutoCancel(s.data()!, Date.now(), cancelMin)) return false; // past the 60-minute deadline: it is cancelled, not confirmed
    moveFrom(tx, orderId, s.get("state"), "ESCROW_LOCKED", "BROADCASTING", { awaitingPack: false, packedAt: s.get("packedAt") ?? FieldValue.serverTimestamp(),
      sellerConfirmedAt: s.get("sellerConfirmedAt") ?? FieldValue.serverTimestamp(), ...(by ? { packedBy: by } : {}) });
    return true;
  });
  if (moved) await broadcast(orderId, PACKED_ROUND);
  return moved;
}

/**
 * Riders who come online (or open the app) after an order was broadcast: every unassigned ready order in their area is
 * added to their offer list (the rider app lists BROADCASTING orders that contain them in notifiedRiders), so they see
 * it even though they missed the live push. Orders another rider accepted are no longer BROADCASTING and never match.
 */
export async function offerOpenOrdersTo(uid: string, opts: { notifyRider?: boolean } = {}) {
  const [presence, zonesDoc, user, wallet] = await Promise.all([db.doc(`riderPresence/${uid}`).get(), db.doc(`riderZones/${uid}`).get(),
    db.doc(`users/${uid}`).get(), db.doc(`riderWallets/${uid}`).get()]);
  const p = presence.data() ?? {}, u = user.data() ?? {};
  const cfg = await loadConfig();
  const rider = { uid, countryCode: String(u.countryCode ?? "ZM"), online: p.isOnline === true, accountActive: u.accountStatus === "ACTIVE", fleetExclusive: Boolean(u.fleetOrgId && u.fleetExclusive !== false),
    withinHours: withinWorkingHours(zonesDoc.get("workingHours")), activeCount: Number(wallet.get("activeCount") ?? p.activeCount ?? 0),
    zoneIds: (zonesDoc.get("activeZoneIds") ?? p.zoneIds ?? []) as string[], geo: p.geo ? { lat: Number(p.geo.lat), lng: Number(p.geo.lng) } : null };
  if (!rider.online || !rider.accountActive || rider.fleetExclusive) return { orderIds: [] as string[], added: [] as string[] };
  const open = await db.collection("orders").where("state", "==", "BROADCASTING").limit(200).get();
  const T = await import("./tariffs");
  const tset = await tariffSetFor(cfg, rider.countryCode); // riders take jobs in their own country only
  const { zonesContaining } = await import("./geozones/store");
  const orderIds: string[] = [], added: string[] = [];
  for (const d of open.docs) {
    const o = d.data();
    if (o.riderUid || !T.riderEligible(tset, u.vehicle, o.deliveryVehicleCategory)) continue;
    const pickupZoneIds = o.pickupGeo ? (await zonesContaining(o.pickupGeo).catch(() => [])).map((z: { id: string }) => z.id) : [];
    if (!riderMaySee(o, rider, { maxConcurrent: cfg.maxConcurrentDeliveries, nearbyKm: cfg.nearbyRiderKm ?? 10, pickupZoneIds })) continue;
    orderIds.push(d.id);
    if (!(o.notifiedRiders ?? []).includes(uid)) { await d.ref.update({ notifiedRiders: FieldValue.arrayUnion(uid) }); added.push(d.id); }
  }
  if (opts.notifyRider && added.length) await notify(uid, added.length === 1 ? "Delivery request waiting" : `${added.length} delivery requests waiting`,
    "Packed orders near you still need a rider. Open Jobs to accept.", "NEW_ORDER_AVAILABLE", added.length === 1 ? `selo://rider/jobs/${added[0]}` : "selo://rider/jobs");
  return { orderIds, added };
}

/** Rider pull list: every unassigned, ready order in the rider's area (called when the Jobs screen opens). */
export const rider_openOrders = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const { orderIds } = await offerOpenOrdersTo(uid);
  return { orderIds };
});

/* ----------------------------------------------------------------- webhook */

/**
 * Lipila webhook (Standard Webhooks signing, HMAC-SHA256 — see payments/lipila-webhook.ts).
 * 1) Verify on the raw bytes: headers → timestamp within 300 s → signature (constant time). Failure → 401.
 * 2) Idempotency: webhook_idempotency_log/{webhook-id} and lipila_webhook_events/{webhook-id} are created together;
 *    a repeat delivery is acknowledged with 200 and ignored.
 * 3) Every field is stored verbatim for the Super Admin Transaction Monitor; processing runs asynchronously
 *    (onLipilaWebhookEvent) so Lipila always gets a fast 200. Only a failure to *store* the event returns 503, so
 *    Lipila retries instead of the payment being lost.
 */
export const lipila_webhook = onRequest({ secrets: [...SMS_SECRETS, LIPILA_WEBHOOK_SECRET] }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("method"); return; }
  let webhookId: string;
  try {
    ({ webhookId } = verifyLipilaSignature(req.rawBody, req.headers as Record<string, unknown>, parseSecrets(LIPILA_WEBHOOK_SECRET.value()),
      { toleranceSeconds: Number(process.env.LIPILA_WEBHOOK_TOLERANCE_SECONDS) || DEFAULT_TOLERANCE_SECONDS }));
  } catch (e) {
    logger.warn("lipila webhook rejected", { reason: (e as Error).message, ip: req.ip });
    res.status(401).send("unauthorized"); return;
  }
  let raw: unknown; try { raw = JSON.parse(req.rawBody.toString("utf8")); } catch { raw = null; }
  const p = toPayload(raw);
  logger.info("lipila webhook", { webhookId, status: p.status, paymentType: p.paymentType, amount: p.amount, identifier: p.identifier, type: p.type });
  const batch = db.batch();
  batch.create(db.doc(`webhook_idempotency_log/${webhookId}`), { webhook_id: webhookId, received_at: FieldValue.serverTimestamp(), expires_at: Timestamp.fromMillis(Date.now() + 86_400_000) });
  batch.create(db.doc(`lipila_webhook_events/${webhookId}`), { webhookId, ...p, merchantId: process.env.LIPILA_MERCHANT_ID ?? null, tenantId: null,
    rawPayload: raw ?? null, processedAt: FieldValue.serverTimestamp(), source: "webhook", processed: false });
  try { await batch.commit(); }
  catch (e) {
    if (/already exists|ALREADY_EXISTS|code 6/i.test(String((e as Error).message ?? e)) || (e as { code?: number }).code === 6) { res.status(200).send("duplicate"); return; }
    logger.error("lipila webhook store failed", { webhookId, error: String(e) });
    res.status(503).send("retry"); return;
  }
  await recordTxStats(p).catch(() => undefined);
  res.status(200).send("ok");
});

/** Day counters for the transaction monitor's stat cards (sharded; summed per date range). */
async function recordTxStats(p: ReturnType<typeof toPayload>) {
  const day = new Date().toISOString().slice(0, 10);
  const key = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "_").slice(0, 40) || "Unknown";
  const inc = FieldValue.increment(1);
  const upd: Record<string, unknown> = { total: inc, [`status_${key(p.status)}`]: inc, [`type_${key(p.type)}`]: inc, [`pt_${key(p.paymentType)}`]: inc };
  if (isSuccessStatus(p.status) && /^collection$/i.test(p.type)) { upd.volumeNgwee = FieldValue.increment(Math.round(p.amount * 100)); upd[`ptvol_${key(p.paymentType)}`] = FieldValue.increment(Math.round(p.amount * 100)); }
  await db.doc(`lipila_tx_stats/${day}/shards/${Math.floor(Math.random() * 5)}`).set(upd, { merge: true });
  await db.doc(`lipila_tx_stats/${day}`).set({ day }, { merge: true });
}

/** Processes each stored webhook event once. Errors are logged; Lipila already has its 200. */
export const onLipilaWebhookEvent = onDocumentCreated({ document: "lipila_webhook_events/{id}", database: DB_ID, secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (e) => {
  const ev = e.data?.data(); if (!ev) return;
  const ours = [ev.identifier, ev.referenceId].map(String).find((s) => s.startsWith("SELO-")) ?? String(ev.referenceId);
  try {
    await processLipilaEvent(ours, String(ev.status), ev.message || undefined, ev.rawPayload, ev.referenceId);
    await e.data!.ref.update({ processed: true, handledAt: FieldValue.serverTimestamp() });
  } catch (err) {
    logger.error("lipila event processing failed", { webhookId: e.params.id, error: String(err) });
    await e.data!.ref.update({ processed: false, processingError: String(err).slice(0, 300) });
  }
});

export async function processLipilaEvent(referenceId: string, status: string, message: string | undefined, body: unknown, lipilaRef?: string) {
  const ok = isSuccessful(status);
  if (!ok && !isFailed(status)) return; // Pending, Timeout, Network/System Error, Unknown: not final — reconciliation decides
  if (referenceId.startsWith("SELO-TEST-")) { logger.info("provider test payment", { referenceId, status }); return; } // back-office provider tests
  try {
    if (referenceId.startsWith("SELO-WD-")) { const { applyLipilaStatus } = await import("./payments/withdrawals"); await applyLipilaStatus(referenceId, status, message, body, "lipila", lipilaRef); }
    else if (referenceId.startsWith("SELO-VBG-")) { const { onBadgePayment } = await import("./sellerBadge"); await onBadgePayment(referenceId, ok, status, message); }
    else if (referenceId.startsWith("SELO-PRF-")) { const { onChargePayment } = await import("./realestate/seller"); await onChargePayment(referenceId, ok, status); }
    else if (referenceId.startsWith("SELO-RE-")) { const { onPropertyPayment } = await import("./realestate/deals"); await onPropertyPayment(referenceId, ok, status, message); }
    else if (referenceId.startsWith("SELO-PSB-")) { const { onSvcSubPayment } = await import("./svc"); await onSvcSubPayment(referenceId, ok); }
    else if (referenceId.startsWith("SELO-SVP-")) { const { onSvcPayment } = await import("./svc"); await onSvcPayment(referenceId, ok, status); }
    else if (referenceId.startsWith("SELO-HSB-")) { const { onHireSubscriptionPayment } = await import("./hire/market"); await onHireSubscriptionPayment(referenceId, ok, status); }
    else if (referenceId.startsWith("SELO-HRP-")) { const { onHireBookingPayment } = await import("./hire/bookings"); await onHireBookingPayment(referenceId, ok, status, message); }
    else if (referenceId.startsWith("SELO-VEH-")) { const { onVehiclePayment } = await import("./auto/commerce"); await onVehiclePayment(referenceId, ok, status, message); }
    else if (referenceId.startsWith("SELO-COL-CPL-")) { const { onCarpoolCollection } = await import("./trips/carpool"); await onCarpoolCollection(referenceId, ok, status, message); }
    else if (referenceId.startsWith("SELO-COL-TRIP-")) { const { onTripCollection } = await import("./trips"); await onTripCollection(referenceId, ok, status, message); }
    else if (referenceId.startsWith("SELO-COL-PCL-")) { const { onParcelCollection } = await import("./parcels"); await onParcelCollection(referenceId, ok, status, message); }
    else if (referenceId.startsWith("SELO-BULK-")) { const { onBulkCollection } = await import("./logistics/shipments"); await onBulkCollection(referenceId, ok, message); }
    else if (referenceId.startsWith("SELO-WAP-")) { const { onWebApplicationPayment } = await import("./site/partnerFlow"); await onWebApplicationPayment(referenceId, ok); }
    else if (referenceId.startsWith("SELO-FAP-")) { const { onApplicationPayment } = await import("./franchise/quotes"); await onApplicationPayment(referenceId, ok); }
    else if (referenceId.startsWith("SELO-FRS-")) { const { onFranchisePayment } = await import("./franchise/admin"); await onFranchisePayment(referenceId, ok); }
    else if (referenceId.startsWith("SELO-FPO-")) { const { onPartnerPayout } = await import("./franchise/commissions"); await onPartnerPayout(referenceId, ok); }
    else if (referenceId.startsWith("SELO-TPR-")) { const { onTpPayout } = await import("./growth/tpReferral"); await onTpPayout(referenceId, ok); }
    else if (referenceId.startsWith("SELO-INV-")) { const { onInvoicePayment } = await import("./logistics/accounts"); await onInvoicePayment(referenceId, ok); }
    else if (referenceId.startsWith("SELO-ORP-")) { const { onOrderPayment } = await import("./payments/orderPlan"); await onOrderPayment(referenceId, ok, status, message); }
    else if (referenceId.startsWith("SELO-COL-")) await onCollection(referenceId, ok, status, message);
    else if (referenceId.startsWith("SELO-BST-") || referenceId.startsWith("SELO-STY-")) await onPromoCollection(referenceId, ok, status, message);
    else if (referenceId.startsWith("SELO-REG-reg_")) { const { onRegistrationPayment } = await import("./auth"); await onRegistrationPayment(referenceId, ok, status, message); }
    else if (referenceId.startsWith("SELO-REG-")) {
      await db.doc(`registrationFees/${referenceId}`).update({ status: ok ? "PAID" : "FAILED" });
      if (ok) {
        const f = (await db.doc(`registrationFees/${referenceId}`).get()).data();
        const u = f ? (await db.doc(`users/${f.uid}`).get()).data() ?? {} : {};
        if (f) await (await import("./payments/receipts")).issueReceipt({ reference: referenceId, kind: "registration", refId: referenceId, payerUid: f.uid,
          payerName: u.storeName ?? u.fullName ?? "", payerMsisdn: u.msisdn ?? "", onBehalfOf: { type: "selonachipa", name: "SeloNaChipa" },
          lines: [{ label: `${String(u.role ?? "").toLowerCase() === "agent" ? "Agent" : "Seller"} registration fee (one-time)`, amountNgwee: f.amountNgwee }],
          totalNgwee: f.amountNgwee, walletMsisdn: u.payoutWallet ?? "" }).catch(() => undefined);
      }
    }
    else {
      // Callback carrying only Lipila's own references: try withdrawals by Lipila identifier, then legacy payouts.
      const { applyLipilaStatus } = await import("./payments/withdrawals");
      const r = await applyLipilaStatus(referenceId, status, message, body, "lipila", lipilaRef ?? referenceId);
      if (r === "not_found") await onDisbursement(referenceId, ok);
    }
  } catch (err) {
    logger.error("lipila event failed", referenceId, err);
    throw err; // let the trigger retry
  }
}

async function onCollection(reference: string, ok: boolean, status: string, message?: string) {
  const orderId = reference.replace(/^SELO-(COL|GRC)-/, "").replace(/-R\d+$/, "");
  const o = (await orderRef(orderId).get()).data();
  if (!o) return;
  const current = (o.lipilaCollectionRef ?? `SELO-COL-${orderId}`) === reference;
  if (!ok) {
    // Keep the order open: the buyer can pay from another number (order_retryPayment). Unpaid orders expire after unpaidOrderCancelMin.
    if (o.state === "INITIATED" && current) {
      const reason = collectionFailureReason(status, message, o.walletMsisdn);
      await orderRef(orderId).update({ paymentStatus: "FAILED", paymentFailure: reason, updatedAt: FieldValue.serverTimestamp() });
      await notify(o.buyerUid, "Payment didn't go through", `${reason} Open the order to pay with another number.`, "PAYMENT_FAILED", `selo://orders/${orderId}`);
    }
    return;
  }
  if (o.state !== "INITIATED") {
    // An earlier attempt was approved after a later one already paid: return the duplicate.
    // An approval for an expired/cancelled order is returned too.
    if (o.paidRef !== reference) await disburse(`SELO-REF-${reference}`, "duplicate_refund", o.buyerUid, o.totalNgwee,
      o.attemptWallets?.[reference] ?? o.walletMsisdn, orderId);
    return;
  }
  const locked = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(orderRef(orderId))).get("state");
    if (cur !== "INITIATED") return false; // a concurrent delivery of the same approval already locked it
    lockPaidInTx(tx, orderId, { ...o, state: cur }, reference);
    return true;
  });
  if (!locked) return;
  await afterPaid(orderId, o, reference);
}

/**
 * INITIATED → ESCROW_LOCKED with everything the payment records. Part-paid orders (`plan`) reach this once, with the
 * payment that completes the total: their money was already HELD payment by payment, so only what mobile money didn't
 * pay (Growth Rewards) is held here.
 */
export function lockPaidInTx(tx: Transaction, orderId: string, o: Record<string, any>, reference: string, plan?: Record<string, unknown>) {
    moveFrom(tx, orderId, o.state, "INITIATED", "ESCROW_LOCKED", { escrowLockedAt: FieldValue.serverTimestamp(), paymentStatus: "PAID", paymentFailure: null, paidRef: reference, ...(plan ?? {}) });
    if (o.totalNgwee > 0 && !plan) tx.set(ledger(orderId).doc(), { type: "credit", leg: "collection", party: "escrow", amountNgwee: o.totalNgwee, lipilaRef: reference, at: FieldValue.serverTimestamp() });
    // Growth Rewards used at checkout: the platform funds that part of escrow (it settles the rewards liability).
    if (o.growthCreditNgwee > 0) tx.set(ledger(orderId).doc(), { type: "credit", leg: "growth_credit", party: "platform", amountNgwee: o.growthCreditNgwee, ref: `growthRedemptions/order_${orderId}`, at: FieldValue.serverTimestamp() });
    const H = (leg: Leg, amountNgwee: number) => amountNgwee > 0 && writeLedger(tx, { kind: "order", orderId, type: "HELD", leg, party: "escrow", amountNgwee, ref: reference });
    const smsNet = Math.max(0, (o.pickupSmsFeeNgwee ?? 0) - (o.smsCouponDiscountNgwee ?? 0));
    if (plan) {
      if (o.growthCreditNgwee > 0) {
        for (const [leg, a] of legsFor(o, o.totalNgwee, o.growthCreditNgwee)) H(leg, a);
        postJournal(tx, { key: `ogrc_${orderId}`, category: "order_payment", currency: o.currency ?? "ZMW", ref: orderId, lines: [{ account: "liability:growth_rewards", debitMinor: o.growthCreditNgwee }, { account: "liability:escrow:order", creditMinor: o.growthCreditNgwee }] });
      }
    } else { H("goods", o.goodsNgwee); H("delivery_fee", o.deliveryNgwee); H("service_fee", o.serviceFeeNgwee ?? 0); H("processing_fee", o.processingFeeNgwee ?? 0); H("sms_fee", smsNet); }
    if ((o.serviceFeeNgwee ?? 0) + (o.processingFeeNgwee ?? 0) + smsNet > 0) tx.set(db.doc(`platformRevenue/rev_${reference}`), { source: "order_fees", orderId,
      countryCode: o.countryCode ?? "ZM", currency: o.currency ?? "ZMW", amountNgwee: (o.serviceFeeNgwee ?? 0) + (o.processingFeeNgwee ?? 0) + smsNet, serviceFeeNgwee: o.serviceFeeNgwee ?? 0, processingFeeNgwee: o.processingFeeNgwee ?? 0, smsFeeNgwee: smsNet,
      operator: operatorLabel(o.walletMsisdn), lipilaRef: reference, at: FieldValue.serverTimestamp() });
}

/** Everything that follows full payment: receipt, stock, notices, and the kitchen, packing, rider or handover step. */
export async function afterPaid(orderId: string, o: Record<string, any>, reference: string, opt: { plan?: boolean } = {}) {
  const handover = o.fulfilment === "handover";
  await notify(o.buyerUid, opt.plan && o.payPlan?.confirmed > 1 ? "Fully paid" : "Payment successful", `Funds secured in escrow.${handover ? " Meet the seller, check everything, then give them your release code." : ""}`, "PAYMENT_CONFIRMED", `selo://orders/${orderId}`);
  if (!opt.plan) { // part payments each have their own receipt
    const { issueReceipt } = await import("./payments/receipts");
    const agent = o.agentUid ? (await db.doc(`users/${o.agentUid}`).get()).get("fullName") as string | undefined : undefined;
    const seller = o.sellerName || "the seller";
    await issueReceipt({ reference, kind: "order", refId: orderId, payerUid: o.buyerUid, payerName: o.buyerName ?? "", payerMsisdn: o.buyerMsisdn ?? "",
      onBehalfOf: { type: o.agentUid ? "agent" : "seller", name: seller, uid: o.sellerUid, via: agent ? `agent ${agent}` : null },
      lines: [...(o.items ?? []).map((i: { title: string; qty: number; unitNgwee: number; freeQty?: number; lineNgwee?: number }) => ({
          label: `${i.title} × ${i.qty}${i.freeQty ? ` (${i.freeQty} free)` : ""}`, amountNgwee: i.lineNgwee ?? i.qty * i.unitNgwee, onBehalfOf: seller })),
        ...(o.deliveryNgwee ? [{ label: o.deliveryPromo ? `Delivery (${o.distanceKm ?? "—"} km) · promotion ${o.deliveryPromo.code}` : `Delivery (${o.distanceKm ?? "—"} km)`, amountNgwee: o.deliveryNgwee, onBehalfOf: "the delivery rider" }] : []),
        ...(o.serviceFeeNgwee ? [{ label: "Service fee", amountNgwee: o.serviceFeeNgwee, onBehalfOf: "SeloNaChipa" }] : []),
        ...(o.processingFeeNgwee ? [{ label: "Transaction fee", amountNgwee: o.processingFeeNgwee, onBehalfOf: "SeloNaChipa" }] : []),
        ...(o.pickupSmsFeeNgwee ? [{ label: "Pickup SMS notification", amountNgwee: o.pickupSmsFeeNgwee, onBehalfOf: "SeloNaChipa" }] : []),
        ...(o.smsCouponDiscountNgwee ? [{ label: `SMS coupon ${o.pickupSms?.couponCode ?? ""}`.trim(), amountNgwee: -o.smsCouponDiscountNgwee, onBehalfOf: "SeloNaChipa" }] : []),
        ...(o.growthCreditNgwee ? [{ label: "Paid with Growth Rewards", amountNgwee: -o.growthCreditNgwee, onBehalfOf: "SeloNaChipa" }] : [])],
      totalNgwee: o.totalNgwee, walletMsisdn: o.attemptWallets?.[reference] ?? o.walletMsisdn ?? "" }).catch((e) => logger.warn("receipt failed", orderId, String(e)));
  }
  await recordCampaignSales(o.items ?? [], orderId);
  // Sellers who track a quantity: it goes down with each paid order (already held since checkout for part-paid orders).
  if (o.stockHeld) await Promise.all((o.items ?? []).map((i: { listingId: string }) => db.doc(`listings/${i.listingId}`).update({ "stats.orders": FieldValue.increment(1) }).catch(() => undefined)));
  else await (await import("./listings")).adjustStock((o.items ?? []).map((i: { listingId: string; qty: number; variantId?: string }) => ({ listingId: i.listingId, qty: i.qty, variantId: i.variantId })), -1, orderId);
  await sendTemplate("ORDER_CONFIRMED", o.buyerMsisdn, [orderId, o.sellerName ?? "your seller"], orderId);
  if (!o.isParcel) await notify(o.sellerUid, "New order", `${o.items.map((i: { title: string; qty: number }) => `${i.title} × ${i.qty}`).join(", ")} · escrow held`, "NEW_ORDER", `selo://seller/orders/${orderId}`);
  if (opt.plan) await orderRef(orderId).update({ afterPaidAtMs: Date.now() });
  if (handover) { // no rider and nothing to pack: the seller starts the handover when they are with the buyer
    await notify(o.sellerUid, "Fully paid: arrange the handover", `Order ${orderId} is fully paid and the money is in escrow. Meet the buyer, tap Start handover, then enter the buyer's release code to be paid.`, "NEW_ORDER", `selo://seller/orders/${orderId}`);
    return;
  }
  // Restaurant orders wait for the kitchen to accept; a rider is called on acceptance (delivery) or never (collection).
  if (o.orgId) { const { kitchenOnPaid } = await import("./restaurants/orders"); await kitchenOnPaid(orderId); return; }
  // Seller orders wait for Confirm & pack; riders are called when the parcel is ready (broadcastOnPack, back office config).
  const cfg = await loadConfig();
  if (cfg.broadcastOnPack !== false && !o.isParcel) {
    // The seller may already have tapped Confirm & pack (they get the "New order" push above): only flag the order as
    // waiting if it is still unconfirmed, inside a transaction, so this late write can't make a packed order look unpacked.
    const flagged = await db.runTransaction(async (tx) => {
      const cur = (await tx.get(orderRef(orderId))).data();
      if (!cur || cur.state !== "ESCROW_LOCKED" || isSellerConfirmed(cur)) return false;
      tx.update(orderRef(orderId), { awaitingPack: true, awaitingPackSince: Timestamp.now() });
      return true;
    });
    if (!flagged) return;
    await notify(o.sellerUid, "Confirm & pack to call a rider", `Order ${orderId} is paid. Pack it, then tap Confirm & pack within ${cfg.unconfirmedCancelMin ?? DEFAULT_UNCONFIRMED_CANCEL_MIN} minutes: nearby riders get the delivery request straight away.`,
      "NEW_ORDER", `selo://seller/orders/${orderId}`);
    return;
  }
  await db.runTransaction(async (tx) => moveFrom(tx, orderId, (await tx.get(orderRef(orderId))).get("state"), "ESCROW_LOCKED", "BROADCASTING"));
  await broadcast(orderId);
}

async function onDisbursement(ref: string, ok: boolean) {
  const pRef = db.doc(`payouts/${ref}`);
  const p = (await pRef.get()).data();
  if (!p) return;
  if (ok) {
    await pRef.update({ status: "DISBURSED", completedAt: FieldValue.serverTimestamp() });
    if (p.orderId) {
      await orderRef(p.orderId).update({ [`${p.leg}PayoutStatus`]: p.leg === "refund" ? "REFUNDED" : "DISBURSED" });
      await ledger(p.orderId).add({ type: "debit", leg: p.leg, party: p.leg, amountNgwee: p.amountNgwee, lipilaRef: ref, at: FieldValue.serverTimestamp() });
      const o = (await orderRef(p.orderId).get()).data();
      if (o?.state === "PAYOUT_PENDING_RETRY") await orderRef(p.orderId).update({ state: "DELIVERED" });
    }
    if (p.withdrawalOf) await settleWithdrawal(p.withdrawalOf, p.grossNgwee, ref);
    if (p.leg !== "withdrawal" && p.uid) await notify(p.uid, "Payment released", `${fm(p.amountNgwee, p.currency)} sent to ${p.msisdn}`, "PAYOUT_SETTLED");
  } else {
    await failPayout(ref, p.attempts ?? 0);
  }
}

async function failPayout(ref: string, attempts: number) {
  const pRef = db.doc(`payouts/${ref}`);
  const p = (await pRef.get()).data()!;
  const wait = nextRetryMinutes(attempts);
  await pRef.update({ status: wait === null ? "ESCALATED" : "FAILED_RETRY", attempts: attempts + 1,
    nextAttemptAt: wait === null ? null : Timestamp.fromMillis(Date.now() + wait * 60_000), lastFailureAt: FieldValue.serverTimestamp() });
  if (p.orderId) await orderRef(p.orderId).update({ [`${p.leg}PayoutStatus`]: "FAILED_RETRY", ...(p.leg === "rider" ? { state: "PAYOUT_PENDING_RETRY" } : {}) });
  if (p.leg === "withdrawal" && wait === null && p.withdrawalOf) {
    await restoreWithdrawal(p.withdrawalOf);
    await notify(p.uid, "Payout failed", "Your withdrawal could not be processed. The full amount is back in your balance.", "WITHDRAWAL_FAILED");
  } else if (p.leg === "withdrawal") await notify(p.uid, "Payout delayed", "Your withdrawal didn't go through yet. We'll retry automatically.", "WITHDRAWAL_RETRY");
}

/** Creates a payout record then calls Lipila; failures go to the retry queue, never dropped. */
export async function disburse(ref: string, leg: string, uid: string, amountNgwee: number, msisdn: string, orderId?: string, extra: Record<string, unknown> = {}) {
  // Amounts are in the order's currency when the payout belongs to an order (local-currency commerce); kwacha otherwise.
  const currency = String(extra.currency ?? (orderId ? (await orderRef(orderId).get()).get("currency") : null) ?? "ZMW");
  await db.doc(`payouts/${ref}`).set({ ref, leg, uid, amountNgwee, msisdn, orderId: orderId ?? null, status: "PENDING", attempts: 0,
    createdAt: FieldValue.serverTimestamp(), ...extra, currency }, { merge: true });
  const r = await lipila.disburse(ref, amountNgwee, msisdn, `SeloNaChipa ${leg}`, currency).catch(() => ({ ok: false, status: 0 }));
  if (!r.ok) await failPayout(ref, 0);
}

export async function retryPayout(ref: string) {
  const p = (await db.doc(`payouts/${ref}`).get()).data();
  if (!p || p.status === "DISBURSED") return;
  await db.doc(`payouts/${ref}`).update({ status: "PENDING" });
  const r = await lipila.disburse(ref, p.amountNgwee, p.msisdn, `SeloNaChipa ${p.leg} retry`, p.currency ?? "ZMW").catch(() => ({ ok: false, status: 0 }));
  if (!r.ok) await failPayout(ref, p.attempts ?? 0);
}

/**
 * Full refund. The state is read and changed in the same transaction, so a refund can never overwrite a newer state
 * (e.g. confirmed by the seller a moment earlier) and running it twice refunds once: the second run finds REFUNDED.
 * `onlyIfUnconfirmed` (60-minute auto-cancel) additionally aborts if the seller confirmed in the meantime.
 */
export async function refund(orderId: string, reason: string, opts: { onlyIfUnconfirmed?: boolean; cancelCode?: string; nowMs?: number; cancelMin?: number } = {}): Promise<boolean> {
  const PO = await import("./payments/orderPlan");
  const pre = (await orderRef(orderId).get()).data();
  const limit = pre?.payPlan ? await PO.limitFor(String(pre.countryCode ?? "ZM"), pre.walletMsisdn ?? null) : null;
  const queued: Parameters<typeof PO.sendRefunds>[0] = [];
  const o = await db.runTransaction(async (tx) => {
    queued.length = 0;
    const o = (await tx.get(orderRef(orderId))).data();
    // Later states can be refunded only while the seller's money is still in escrow (orders released by the buyer's code).
    const late = o?.releaseRule === "BUYER_CODE" && o.sellerPayoutStatus === "HELD" && ["DISPUTED", "DELIVERY_FAILED"].includes(o.state);
    if (!o || (!late && !["ESCROW_LOCKED", "BROADCASTING", "RIDER_ASSIGNED"].includes(o.state))) return null;
    if (late && (await tx.get(releaseGuard("order", orderId))).exists) return null;
    if (opts.onlyIfUnconfirmed && !shouldAutoCancel(o, opts.nowMs ?? Date.now(), opts.cancelMin)) return null;
    const pays = o.payPlan ? await PO.confirmedPayments(tx, orderId) : null;
    moveFrom(tx, orderId, o.state, o.state as OrderState, "REFUNDED", { refundReason: reason, escrowStatus: "REFUNDED", refundedAt: FieldValue.serverTimestamp(),
      refundTxRef: o.totalNgwee > 0 ? `SELO-REF-${orderId}` : null, awaitingPack: false,
      ...(opts.cancelCode ? { cancelReason: opts.cancelCode, cancelledAt: FieldValue.serverTimestamp(), cancelledBy: "system" } : {}) });
    writeLedger(tx, { kind: "order", orderId, type: "REFUNDED", leg: "refund", party: "payer", partyUid: o.buyerUid, amountNgwee: o.totalNgwee, note: reason });
    if (o.fulfilment === "handover") for (const i of o.items ?? []) tx.set(db.doc(`listings/${i.listingId}`), { escrowHold: null }, { merge: true });
    if (pays) {
      if (o.growthCreditNgwee > 0) writeLedger(tx, { kind: "order", orderId, type: "REFUNDED", leg: "growth_credit", party: "platform", amountNgwee: o.growthCreditNgwee, note: "rewards returned" });
      PO.refundJournal(tx, orderId, o, o.totalNgwee, o.growthCreditNgwee ?? 0);
      queued.push(...PO.queueRefundsInTx(tx, orderId, o, `SELO-REF-${orderId}`, "refund", refundByWallet(o.totalNgwee, pays), limit));
    }
    if (o.riderUid && !o.failedAt) tx.set(db.doc(`riderWallets/${o.riderUid}`), { pendingNgwee: FieldValue.increment(-split(o.goodsNgwee, o.deliveryNgwee, o.feeSnapshot).riderNetNgwee),
      activeCount: FieldValue.increment(-1) }, { merge: true });
    return o;
  });
  if (!o) return false;
  if (o.payPlan) await PO.sendRefunds(queued);
  else if (o.totalNgwee > 0) await disburse(`SELO-REF-${orderId}`, "refund", o.buyerUid, o.totalNgwee, o.walletMsisdn, orderId, { currency: o.currency ?? "ZMW" });
  await (await import("./listings")).adjustStock((o.items ?? []).map((i: { listingId: string; qty: number; variantId?: string }) => ({ listingId: i.listingId, qty: i.qty, variantId: i.variantId })), 1);
  // Reward credits used on the order go back to the rewards wallet (never paid out as cash) — see growth/engine onGrowthOrder.
  await notify(o.buyerUid, "Order refunded", `${reason}. ${o.totalNgwee > 0 ? `${fm(o.totalNgwee, o.currency)} is on its way back to your wallet.` : ""}${o.growthCreditNgwee ? ` ${fm(o.growthCreditNgwee, o.currency)} in Growth Rewards is back in your rewards wallet.` : ""}`.trim(), "REFUND");
  return true;
}

/** 60-minute rule: cancel + full refund an order the seller never confirmed. Idempotent; never touches a confirmed order. */
export async function autoCancelUnconfirmed(orderId: string, nowMs = Date.now(), cancelMin = DEFAULT_UNCONFIRMED_CANCEL_MIN): Promise<boolean> {
  const done = await refund(orderId, `The seller didn't confirm your order within ${cancelMin} minutes`,
    { onlyIfUnconfirmed: true, cancelCode: "SELLER_NOT_CONFIRMED", nowMs, cancelMin });
  if (done) {
    const o = (await orderRef(orderId).get()).data();
    if (o?.sellerUid) await notify(o.sellerUid, "Order cancelled", `Order ${orderId} wasn't confirmed within ${cancelMin} minutes, so it was cancelled and the buyer refunded.`,
      "ORDER_CANCELLED", `selo://seller/orders/${orderId}`);
  }
  return done;
}

/* -------------------------------------------------------- seller and rider */

/**
 * Seller "Confirm & pack" — the single implementation behind the seller app (home tab, Orders tab, order notification)
 * and any web client. Never throws for the order's own seller (older apps don't catch errors from this call): the result
 * says what happened and the current state, so every client shows the same thing.
 */
export async function sellerConfirmPack(id: string, uid: string) {
  const o = (await orderRef(id).get()).data();
  if (!o) return { ok: false, state: null, message: "Order not found." };
  if (o.fulfilment === "handover" && o.state === "ESCROW_LOCKED") {
    if (!o.sellerConfirmedAt) await orderRef(id).update({ sellerConfirmedAt: FieldValue.serverTimestamp() });
    return { ok: true, state: o.state, confirmed: true, message: "This is handed over in person, so no rider is called. Update the app, tap Start handover when you're with the buyer, then enter their release code to be paid." };
  }
  const plan = confirmPlan(o);
  const cancelMin = (await loadConfig()).unconfirmedCancelMin ?? DEFAULT_UNCONFIRMED_CANCEL_MIN;
  try {
    if (plan.action === "release" && shouldAutoCancel(o, Date.now(), cancelMin)) {
      // Confirmed too late (the minute job hadn't run yet): the 60-minute rule applies, identically for every client.
      await autoCancelUnconfirmed(id, Date.now(), cancelMin);
      return { ok: false, state: "REFUNDED", confirmed: false, message: `This order wasn't confirmed within ${cancelMin} minutes, so it was cancelled and the buyer refunded.` };
    }
    if (plan.action === "release") {
      if (await releaseForPickup(id, uid)) {
        await notify(o.buyerUid, "Your order is packed", "The seller has packed your order. We're finding a rider now.", "ORDER_PACKED", `selo://orders/${id}`);
        const n = ((await orderRef(id).get()).get("notifiedRiders") ?? []).length;
        return { ok: true, state: "BROADCASTING", confirmed: true, ridersNotified: n };
      }
      // Lost a race (auto-cancel or another device): report the order as it is now.
      const now = (await orderRef(id).get()).data() ?? {};
      return { ok: isSellerConfirmed(now), state: now.state ?? null, confirmed: isSellerConfirmed(now), message: confirmPlan(now).action === "refuse" ? (confirmPlan(now) as { message: string }).message : undefined };
    }
    if (plan.action === "rebroadcast") {
      await db.runTransaction(async (tx) => { const s = await tx.get(orderRef(id)); if (!s.get("packedAt")) tx.update(orderRef(id), { packedAt: FieldValue.serverTimestamp(), sellerConfirmedAt: FieldValue.serverTimestamp(), packedBy: uid }); });
      await broadcast(id, PACKED_ROUND);
      return { ok: true, state: "BROADCASTING", confirmed: true };
    }
    if (plan.action === "mark_packed") {
      const first = await db.runTransaction(async (tx) => { const s = await tx.get(orderRef(id)); if (s.get("packedAt")) return false;
        tx.update(orderRef(id), { packedAt: FieldValue.serverTimestamp(), sellerConfirmedAt: s.get("sellerConfirmedAt") ?? FieldValue.serverTimestamp(), packedBy: uid }); return true; });
      if (first && o.riderUid) await notify(o.riderUid, "Order packed", `Order ${id} is packed and ready for pickup at ${o.pickup}.`, "ORDER_PACKED", `selo://rider/jobs/${id}`);
      return { ok: true, state: o.state, confirmed: true };
    }
    if (plan.action === "refuse") return { ok: false, state: o.state, confirmed: false, message: plan.message };
  } catch (e) {
    logger.error("confirmPack failed", id, String(e));
    const now = (await orderRef(id).get()).data() ?? {};
    return { ok: isSellerConfirmed(now), state: now.state ?? null, confirmed: isSellerConfirmed(now), message: isSellerConfirmed(now) ? undefined : "Couldn't confirm right now. Try again." };
  }
  return { ok: true, state: o.state, confirmed: true };
}

export const order_confirmPack = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const id = str(req.data?.orderId, "order");
  const o = (await orderRef(id).get()).data();
  if (!o || (o.sellerUid !== uid && o.agentUid !== uid)) throw new HttpsError("not-found", "Order not found.");
  return sellerConfirmPack(id, uid);
});

export const order_sellerReject = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const id = str(req.data?.orderId, "order");
  const o = (await orderRef(id).get()).data();
  if (!o || o.sellerUid !== uid) throw new HttpsError("not-found", "Order not found.");
  if (o.state === "INITIATED" && o.payPlan) await (await import("./payments/orderPlan")).closePlan(id, { by: uid, code: "SELLER_CANCELLED", reason: "The seller couldn't fulfil this order." });
  else await refund(id, "The seller couldn't fulfil this order");
  return { ok: true };
});

export const rider_acceptOrder = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.orderId, "order");
  const cfg = await loadConfig();
  const rider = (await db.doc(`users/${uid}`).get()).data()!;
  if (rider.accountStatus !== "ACTIVE") throw new HttpsError("permission-denied", "Your account isn't verified yet.");
  if (rider.fleetOrgId && rider.fleetExclusive !== false) throw new HttpsError("failed-precondition", "Riders in a courier company's fleet take that company's shipments only.");
  const tariffs = await import("./tariffs");
  const riderTariffs = await tariffSetFor(cfg, String(rider.countryCode ?? "ZM"));
  const shown = await import("./riderPhoto");
  const photo = await shown.ensureRiderPhoto(uid);
  const o = await db.runTransaction(async (tx) => {
    const snap = await tx.get(orderRef(id));
    const wallet = await tx.get(db.doc(`riderWallets/${uid}`));
    const o = snap.data();
    if (!o || o.state !== "BROADCASTING" || o.riderUid) throw new HttpsError("already-exists", "Order already taken.");
    if (!tariffs.riderEligible(riderTariffs, rider.vehicle, o.deliveryVehicleCategory))
      throw new HttpsError("failed-precondition", `The buyer booked a ${o.deliveryTariff?.label ?? "larger vehicle"} for this order; your vehicle (${rider.vehicle ?? "not set"}) isn't in that category.`);
    if ((wallet.get("activeCount") ?? 0) >= cfg.maxConcurrentDeliveries) throw new HttpsError("resource-exhausted", `You already have ${cfg.maxConcurrentDeliveries} active deliveries.`);
    if (o.isInsured && (wallet.get("collateralNgwee") ?? 0) < o.declaredValueNgwee * 0.1)
      throw new HttpsError("failed-precondition", "Your rider fund must exceed 10% of this parcel's declared value.");
    moveFrom(tx, id, o.state, "BROADCASTING", "RIDER_ASSIGNED", { riderUid: uid, ...shown.riderShown(rider, photo), assignedAt: FieldValue.serverTimestamp() });
    const offered = (wallet.get("jobsOffered") ?? 0) + 1, accepted = (wallet.get("jobsAccepted") ?? 0) + 1;
    tx.set(db.doc(`riderWallets/${uid}`), { activeCount: FieldValue.increment(1), jobsOffered: offered, jobsAccepted: accepted,
      acceptanceRate: acceptanceRate(accepted, offered),
      // rider's share sits in pending until the delivery code is verified (§10)
      pendingNgwee: FieldValue.increment(split(o.goodsNgwee, o.deliveryNgwee, o.feeSnapshot).riderNetNgwee) }, { merge: true });
    tx.set(db.doc(`riderPresence/${uid}`), { activeCount: FieldValue.increment(1) }, { merge: true });
    return o;
  });
  // Buyer may watch this rider's live location only while the order is active (RTDB rule orderViewers).
  await getDatabase().ref(`orderViewers/${uid}/${o.buyerUid}`).set(true);
  // Order chats: rider ↔ buyer (delivery instructions) and rider ↔ seller (packed and ready)
  const store = (await db.doc(`users/${o.sellerUid}`).get()).get("storeName") ?? o.sellerName ?? "";
  await db.doc(`chats/${id}_rb`).set({ participants: [uid, o.buyerUid], kind: "rider_buyer", orderId: id, riderUid: uid, buyerUid: o.buyerUid,
    storeName: store, lastMessage: "", lastAt: FieldValue.serverTimestamp(), unread: {} }, { merge: true });
  if (!o.isParcel) await db.doc(`chats/${id}_rs`).set({ participants: [uid, o.sellerUid], kind: "rider_seller", orderId: id, riderUid: uid,
    sellerUid: o.sellerUid, storeName: store, lastMessage: "", lastAt: FieldValue.serverTimestamp(), unread: {} }, { merge: true });
  await notify(o.sellerUid, "Rider on the way", `${rider.fullName} accepted order ${id}.`, "RIDER_ASSIGNED");
  await notify(o.buyerUid, "Rider assigned", `${rider.fullName} is collecting your order.`, "RIDER_ASSIGNED", `selo://orders/${id}`);
  await sendTemplate("RIDER_ASSIGNED", o.buyerMsisdn, [rider.fullName ?? "Your rider", String(rider.msisdn ?? "").replace(/^\+260/, "0")], id);
  return { ok: true };
});

/**
 * PICKED_UP. The seller leg is released here only when the admin policy is "pickup"; by default (Parcels v2 §9.4)
 * seller proceeds are released when the buyer's delivery code is verified.
 */
export const rider_markCollected = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.orderId, "order");
  // Escrow rule: the seller is paid when the rider collects the order (into the seller's Selo Ledger); the rider is paid
  // only when the delivery is confirmed with the buyer's code (deliveryConfirmation.releaseInTx → rider's Selo Ledger).
  const feeMode = await sellerFeeMode(); // seller commission at sale time (as before) or at withdrawal (payouts/withdrawalFees.ts)
  const o: Record<string, any> = await db.runTransaction(async (tx): Promise<Record<string, any>> => {
    const o = (await tx.get(orderRef(id))).data();
    if (!o || o.riderUid !== uid) throw new HttpsError("not-found", "Order not found.");
    move(tx, id, "RIDER_ASSIGNED", "PICKED_UP", { collectedAt: FieldValue.serverTimestamp(), collectionPhoto: req.data?.photoPath ?? null });
    const s = split(o.goodsNgwee, o.deliveryNgwee, o.feeSnapshot);
    // Orders above the payment limit (releaseRule BUYER_CODE): the seller is paid with the rider, when the buyer's code is verified.
    const atPickup = !o.isParcel && o.releaseRule !== "BUYER_CODE" && (o.sellerPayoutStatus ?? "HELD") === "HELD";
    let credited = 0;
    if (atPickup) {
      if (feeMode === "SALE") writeLedger(tx, { kind: "order", orderId: id, type: "RELEASED", leg: "platform_fee", party: "platform", amountNgwee: s.platformFeeNgwee, note: "seller flat fee" });
      const back = feeMode === "WITHDRAWAL" ? sellerCutInTx(tx, feeMode, sellerCut(id, o, s.sellerNetNgwee, s.platformFeeNgwee)) : 0;
      credited = s.sellerNetNgwee + back;
      creditSellerInTx(tx, id, o, credited, { note: "rider collected the order", by: uid, platformFeeNgwee: feeMode === "SALE" ? s.platformFeeNgwee : 0, commissionDeferredNgwee: back });
    }
    return { ...(o as Record<string, any>), atPickup, credited };
  });
  if (o.atPickup) await notify(o.sellerUid, "Payment released", `Rider collected ${id}. ${fm(o.credited, o.currency)} is now in your Selo Ledger.`, "PAYOUT");
  else if (o.releaseRule === "BUYER_CODE") await notify(o.sellerUid, "Order collected", `The rider has order ${id}. You're paid when the buyer receives it and gives their delivery code.`, "ORDER_COLLECTED", `selo://seller/orders/${id}`);
  await db.runTransaction(async (tx) => move(tx, id, "PICKED_UP", "IN_TRANSIT"));
  await notify(o.buyerUid, "Your order is on the way!", "You'll get a 5-digit delivery code when the rider arrives. Only share it once you have your order.", "IN_TRANSIT", `selo://orders/${id}`);
  // Pickup SMS only when the buyer opted in (and paid K1.50 or used a coupon); sent once, never blocks the pickup.
  await sendPickupSms("order", id).catch((e) => logger.warn("pickup sms", id, String(e)));
  return { ok: true };
});

/** Buyer "Confirm receipt" after a verified delivery: DELIVERED → COMPLETED (never releases money by itself). */
export const order_confirmDelivery = onCall(async (req) => {
  const { uid } = requireUser(req, "BUYER", "SELLER");
  const id = str(req.data?.orderId, "order");
  const o = (await orderRef(id).get()).data();
  if (!o || o.buyerUid !== uid) throw new HttpsError("not-found", "Order not found.");
  if (o.state !== "DELIVERED") throw new HttpsError("failed-precondition", "Your rider confirms delivery with your 5-digit code first.");
  await db.runTransaction(async (tx) => move(tx, id, "DELIVERED", "COMPLETED", { completedAt: FieldValue.serverTimestamp(), completedBy: "buyer" }));
  return { ok: true };
});

export const rider_setPresence = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const online = req.data?.online === true;
  const zones = (await db.doc(`riderZones/${uid}`).get()).data()?.activeZoneIds ?? [];
  if (online && !zones.length) throw new HttpsError("failed-precondition", "Activate at least one delivery zone to go online.");
  await db.doc(`riderPresence/${uid}`).set({ isOnline: online, zoneIds: zones, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  // Coming online: packed orders placed while this rider was offline (and still without a rider) show up straight away.
  if (online) await offerOpenOrdersTo(uid, { notifyRider: true }).catch((e) => logger.warn("open orders on online", uid, String(e)));
  // Going off duty: grey on the live map at the last online position (kept; never deleted). Not while carrying a job.
  if (!online && !((await db.doc(`riderPresence/${uid}`).get()).get("activeCount") > 0)) await (await import("./geozones/ingest")).markRiderOffline(uid, "toggle").catch(() => undefined);
  return { ok: true };
});

/* ------------------------------------------------------------------ wallets */

export const wallet_lookup = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const m = normaliseMsisdn(req.data?.msisdn);
  if (!m) throw new HttpsError("invalid-argument", "Enter a valid wallet number.");
  // Returns the account holder's name, and works before sign-up, so it is rate-limited per caller and
  // per IP address: no enumerating names by phone number at SeloNaChipa's Lipila cost (security audit M8).
  const ip = String(req.rawRequest?.headers?.["x-forwarded-for"] ?? req.rawRequest?.ip ?? "").split(",")[0].trim() || "unknown";
  const { rateLimited } = await import("./open/gateway");
  if (await rateLimited(`walletlookup_ip_${ip.replace(/[^\w.:-]/g, "_")}`, 10)
    || (req.auth?.uid && await rateLimited(`walletlookup_uid_${req.auth.uid}`, 20))) {
    throw new HttpsError("resource-exhausted", "Too many wallet checks. Wait a minute and try again.");
  }
  // Never blocks sign-up: when the name can't be checked, the app asks the person to confirm the number instead.
  const r = await lipila.lookupDetailed(m);
  if (r.status !== "found") logger.warn("wallet lookup", { status: r.status, reason: r.reason, attempts: r.attempts });
  return { holderName: r.name, status: r.status,
    message: r.status === "found" ? null : r.status === "not_found" ? "Lipila couldn't find a mobile money wallet on that number. Check the number and network."
      : "We couldn't check the name on this wallet right now. You can try again, or confirm the number and carry on." };
});

/** Rider / seller / agent withdrawal. Balance is deducted only when the Lipila webhook confirms. */
/**
 * Rider / seller / agent withdrawal (§10): PIN confirmation, minimum K20, Lipila disbursement.
 * The amount is reserved (deducted) atomically when requested and restored if the disbursement finally fails.
 */
/**
 * Full-balance withdrawal to the user's payout wallet (riders, sellers, agents). Body: { pin }.
 * See payments/withdrawals.ts for the state machine. Any amount sent by the app is ignored.
 */
export const wallet_withdraw = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const { uid, role } = requireUser(req, "RIDER", "SELLER", "AGENT");
  const { requestWithdrawal } = await import("./payments/withdrawals");
  const retryOf = typeof req.data?.retryOf === "string" ? req.data.retryOf.slice(0, 60) : null;
  return requestWithdrawal(uid, role, String(req.data?.pin ?? ""), role === "RIDER" ? "rider" : role === "SELLER" ? "seller" : "agent", retryOf,
    typeof req.data?.idempotencyKey === "string" ? req.data.idempotencyKey : null);
});

/** Wallet state for the withdraw button (balance, locked amount, in-flight withdrawal, minimum). */
export const wallet_status = onCall(async (req) => {
  const { uid, role } = requireUser(req, "RIDER", "SELLER", "AGENT");
  const { walletOf, withdrawBlock } = await import("./payments/withdrawals");
  const cfg = await loadConfig();
  const w = walletOf(role, uid);
  const s = await db.doc(w.doc).get();
  const active = s.get("activeWithdrawalId") as string | undefined;
  const req2 = active ? (await db.doc(`withdrawal_requests/${active}`).get()).data() : null;
  const available = (s.get(w.field) as number | undefined) ?? 0;
  return { availableNgwee: available, lockedNgwee: (s.get("lockedNgwee") as number | undefined) ?? 0, minNgwee: Math.round(cfg.minWithdrawal * 100),
    block: withdrawBlock({ availableNgwee: available, activeWithdrawalId: active }, Math.round(cfg.minWithdrawal * 100)),
    active: req2 ? { id: active, status: req2.status, amountNgwee: req2.amount_ngwee, message: req2.error_message ?? null } : null };
});

export async function reserveWithdrawal(wid: string, w: { uid: string; role: string; gross: number; fee: number; msisdn: string; walletDoc: string; field: string; auto?: boolean }) {
  await db.runTransaction(async (tx) => {
    const bal = (await tx.get(db.doc(w.walletDoc))).get(w.field) ?? 0;
    if (w.gross > bal) throw new HttpsError("failed-precondition", "That's more than your available balance.");
    tx.set(db.doc(w.walletDoc), { [w.field]: bal - w.gross, withdrawingNgwee: FieldValue.increment(w.gross) }, { merge: true });
    tx.set(db.doc(`withdrawals/${wid}`), { uid: w.uid, role: w.role, grossNgwee: w.gross, feeNgwee: w.fee, netNgwee: w.gross - w.fee, msisdn: w.msisdn,
      walletDoc: w.walletDoc, field: w.field, status: "PROCESSING", reserved: true, auto: !!w.auto, balanceBefore: bal, balanceAfter: bal - w.gross, createdAt: FieldValue.serverTimestamp() });
  });
}

/** A withdrawal whose disbursement finally failed gives the reserved amount back, atomically. */
export async function restoreWithdrawal(wid: string) {
  await db.runTransaction(async (tx) => {
    const w = (await tx.get(db.doc(`withdrawals/${wid}`))).data();
    if (!w || w.status !== "PROCESSING" || !w.reserved) return;
    tx.set(db.doc(w.walletDoc), { [w.field]: FieldValue.increment(w.grossNgwee), withdrawingNgwee: FieldValue.increment(-w.grossNgwee) }, { merge: true });
    tx.update(db.doc(`withdrawals/${wid}`), { status: "FAILED_RESTORED", failedAt: FieldValue.serverTimestamp() });
  });
}

async function settleWithdrawal(wid: string, gross: number, ref: string) {
  const w = (await db.doc(`withdrawals/${wid}`).get()).data();
  if (!w || w.status === "COMPLETED") return;
  // reserved withdrawals were deducted at request time; legacy ones are deducted now
  if (w.reserved) await db.doc(w.walletDoc).set({ withdrawingNgwee: FieldValue.increment(-gross) }, { merge: true });
  else await db.doc(w.walletDoc).update({ [w.field]: FieldValue.increment(-gross) });
  await db.doc(`withdrawals/${wid}`).update({ status: "COMPLETED", lipilaRef: ref, completedAt: FieldValue.serverTimestamp() });
  await db.collection(`ledgers/${w.uid}/entries`).add({ type: "withdrawal", gross, fee: w.feeNgwee, net: w.netNgwee, lipilaRef: ref, at: FieldValue.serverTimestamp() });
  const net = selo(w.msisdn);
  await notify(w.uid, "Withdrawal sent", `K${(w.netNgwee / 100).toFixed(2)} has been sent to your ${net} wallet ending ${String(w.msisdn).slice(-4)}`, "WITHDRAWAL_COMPLETED");
}
const selo = (m: string) => ({ airtel: "Airtel", mtn: "MTN", zamtel: "Zamtel" } as Record<string, string>)[network(m)] ?? "mobile money";
