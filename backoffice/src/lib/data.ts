import { useEffect, useState, useSyncExternalStore } from "react";
import { collection, doc, onSnapshot, query, setDoc, serverTimestamp, type QueryConstraint } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { auth, autoFns, db, fns, isDemo } from "./firebase";
import { demo, demoAudit, demoChanged, demoPatch, demoSubscribe } from "./demo";
import { liveMapDemoFns } from "../pages/livemap/demo";
import { tariffDemoFns } from "../pages/tariffs/demo";
import { franchiseDemoFns } from "../pages/franchise/demo";
import { carHireDemoFns } from "../pages/carhire/demo";
import { dashboardDemoFns } from "../pages/dashboardDemo";
import { partnerDemoFns } from "../pages/franchise/partnerDemo";
import { successionDemoFns } from "../pages/franchise/successionDemo";
import { countryDemoFns } from "../pages/franchise/countryDemo";
import { bannerDemoFns } from "../pages/bannerDemo";
import { providersDemoFns } from "../pages/providersDemo";
import { promoSmsDemoFns } from "../pages/promoSmsDemo";

export type Row = Record<string, any> & { id: string };

/**
 * Live Firestore listener. Every table in the back office uses this, so anything the Android app
 * writes (orders, listings, KYC submissions, rider presence) appears here within seconds.
 */
export function useCollection(path: string, constraints: QueryConstraint[] = [], key = ""): { rows: Row[]; loading: boolean; error?: string } {
  const demoRows = useSyncExternalStore(demoSubscribe, () => demo[path] ?? EMPTY);
  const [state, set] = useState<{ rows: Row[]; loading: boolean; error?: string }>({ rows: [], loading: !isDemo });
  useEffect(() => {
    if (isDemo || !db) return;
    return onSnapshot(query(collection(db, path), ...constraints),
      (s) => set({ rows: s.docs.map((d) => ({ id: d.id, ...d.data() })), loading: false }),
      (e) => set({ rows: [], loading: false, error: e.message }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, key]);
  return isDemo ? { rows: demoRows, loading: false } : state;
}
const EMPTY: Row[] = [];

export function useDoc(path: string): Row | null {
  const [coll, id] = [path.split("/").slice(0, -1).join("/"), path.split("/").pop()!];
  const demoRow = useSyncExternalStore(demoSubscribe, () => demo[coll]?.find((r) => r.id === id) ?? null);
  const [row, setRow] = useState<Row | null>(null);
  useEffect(() => {
    if (isDemo || !db) return;
    return onSnapshot(doc(db, path), (s) => setRow(s.exists() ? { id: s.id, ...s.data() } : null));
  }, [path]);
  return isDemo ? demoRow : row;
}

/** Demo-mode stand-ins for the admin callables, so every button works without a backend. */
const growthDemoCfg = { enabled: true, accrualEnabled: true, campaignsEnabled: true, roles: { BUYER: true, SELLER: true, RIDER: true, RESTAURANT: true }, maxDepth: 2, level2Enabled: false,
  legalReview: { level2Approved: false, level3Approved: false, note: "" }, allocationCapPct: 20,
  categories: { product: { enabled: true, l1Pct: 5, l2Pct: 2, actors: ["customer", "merchant"] }, restaurant: { enabled: true, l1Pct: 5, l2Pct: 2, actors: ["customer", "merchant"] },
    delivery: { enabled: true, l1Pct: 3, l2Pct: 1, actors: ["rider"] }, parcel: { enabled: true, l1Pct: 5, l2Pct: 2, actors: ["customer", "rider"] },
    promotion: { enabled: true, l1Pct: 5, l2Pct: 2, actors: ["merchant"] }, subscription: { enabled: false, l1Pct: 0, l2Pct: 0, actors: ["merchant"] } },
  costs: { vatPct: 16, vatInclusive: true, collectionCostPct: 2.5, variableCostNgwee: 50 }, settlementDelayHours: 72, minRewardNgwee: 10, maxRewardPerTxNgwee: 5000,
  maxRewardPerUserMonthNgwee: 50000, monthlyBudgetNgwee: 500000, totalBudgetNgwee: 5000000, rewardExpiryDays: 180, autoApprove: true, manualReviewAboveNgwee: 2000,
  qualification: { BUYER: 1, SELLER: 1, RIDER: 5, RESTAURANT: 1, inactiveDays: 60 },
  redemption: { enabled: true, maxPctOfOrder: 50, categories: { product: true, restaurant: true, parcel: true, delivery: true, promotion: true, subscription: false } },
  risk: { maxSignupsPerSponsorPerDay: 10, pairTxPerWeek: 5, holdLevels: ["high", "suspicious", "under_investigation"] },
  tiers: [{ name: "Starter", minRevenueClients: 0, minContributionNgwee: 0 }, { name: "Bronze", minRevenueClients: 1, minContributionNgwee: 10000 }, { name: "Silver", minRevenueClients: 5, minContributionNgwee: 100000 },
    { name: "Gold", minRevenueClients: 15, minContributionNgwee: 500000 }, { name: "Platinum", minRevenueClients: 40, minContributionNgwee: 2000000 }, { name: "Enterprise Growth Partner", minRevenueClients: 100, minContributionNgwee: 10000000 }],
  termsVersion: "2026-12-v1", notifySms: false };
const mobilityDemoCfg: any = { passengerVehicles: {}, carParcels: {}, carpool: {}, requirements: {}, licenceClasses: {}, paymentTimeoutMin: 10,
  booking: { offers: {}, offerMinPct: 80, offerMaxPct: 150, offerTtlSec: 180, scheduled: {}, scheduleMinLeadMin: 30, scheduleMaxDays: 7, dispatchLeadMin: 15, bookForOther: {}, maxStops: 2,
    preferences: { ZM: ["AC", "QUIET"] }, corporate: {} },
  carpoolRules: { maxDetourKm: 3, maxDetourPct: 25, maxSeatPct: 60, holdMin: 10, searchHours: 24 },
  reliability: { windowDays: 7, warnCancels: 2, restrictCancels: 4, restrictHours: 12, reviewCancels: 7, fakeArrivalLimit: 3 },
  vehicleLimits: { "On foot": { minKg: 0, maxKg: 5, maxLengthCm: 45, maxWidthCm: 35, maxHeightCm: 30 }, Bicycle: { minKg: 0, maxKg: 5, maxLengthCm: 50, maxWidthCm: 40, maxHeightCm: 40 },
    Motorbike: { minKg: 0, maxKg: 15, maxLengthCm: 60, maxWidthCm: 50, maxHeightCm: 50 }, Car: { minKg: 0, maxKg: 30, maxLengthCm: 100, maxWidthCm: 80, maxHeightCm: 60 },
    SUV: { minKg: 0, maxKg: 30, maxLengthCm: 120, maxWidthCm: 100, maxHeightCm: 80 }, Pickup: { minKg: 5, maxKg: 1000, maxLengthCm: 180, maxWidthCm: 150, maxHeightCm: 150 },
    Van: { minKg: 5, maxKg: 1000, maxLengthCm: 300, maxWidthCm: 170, maxHeightCm: 170 }, "Small truck": { minKg: 100, maxKg: 3000, maxLengthCm: 420, maxWidthCm: 200, maxHeightCm: 200 },
    "Medium truck": { minKg: 500, maxKg: 8000, maxLengthCm: 650, maxWidthCm: 240, maxHeightCm: 250 }, "Heavy truck": { minKg: 1000, maxKg: 8000, maxLengthCm: 1200, maxWidthCm: 250, maxHeightCm: 270 } } };
const demoDay = 86_400_000;
const tripDemoCfg: any = { enabled: false, countries: {}, areas: {}, maxSearchMin: 10, arriveRadiusM: 300, endRadiusM: 400, confirmHours: 2, overdueFactor: 2, overdueExtraMin: 20,
  rides: { ZM: [{ id: "ordinary", label: "Ordinary", seats: 4, baseFee: 20, perKm: 7, minFee: 30, platformPct: 8, active: true },
    { id: "luxury", label: "Luxury", seats: 4, baseFee: 50, perKm: 14, minFee: 80, platformPct: 10, active: false }] },
  vehiclePricePct: { ZM: { Car: 100, SUV: 120, Van: 135 } } };
const mobilityDemoDrivers: any[] = [
  { uid: "rid-demo-1", name: "Mwila Banda", msisdn: "+260971000101", countryCode: "ZM", vehicle: "Car", plate: "ABC 1234", operatorType: "CAR", accountStatus: "ACTIVE", kycStatus: "VERIFIED",
    services: { parcels: { status: "APPROVED", problem: null }, food: { status: "APPROVED", problem: null }, passenger: { status: "PENDING", problem: "Waiting for staff to check your documents." } },
    operator: { licenceClass: "B", licenceExpiryMs: Date.now() + 400 * demoDay, insuranceExpiryMs: Date.now() + 20 * demoDay }, operatorPending: null,
    nextExpiry: { doc: "insurance", days: 20 }, reliabilityScore: 92, restrictedUntilMs: null, cancels7d: 0 },
  { uid: "rid-demo-2", name: "Chanda Phiri", msisdn: "+260971000102", countryCode: "ZM", vehicle: "Bicycle", plate: null, operatorType: "CYCLIST", accountStatus: "ACTIVE", kycStatus: "VERIFIED",
    services: { parcels: { status: "PENDING", problem: "Waiting for staff to check your documents." }, food: { status: "NOT_REQUESTED", problem: "Ask for this service first." } },
    operator: null, operatorPending: null, nextExpiry: null, reliabilityScore: 80, restrictedUntilMs: null, cancels7d: 0 },
  { uid: "rid-demo-3", name: "Joseph Tembo", msisdn: "+260971000103", countryCode: "ZM", vehicle: "Motorbike", plate: "BAZ 77", operatorType: "MOTORCYCLIST", accountStatus: "ACTIVE", kycStatus: "VERIFIED",
    services: { parcels: { status: "APPROVED", problem: "New requests are paused after repeated cancellations." }, food: { status: "APPROVED", problem: "New requests are paused after repeated cancellations." } },
    operator: { licenceClass: "A", licenceExpiryMs: Date.now() + 90 * demoDay }, operatorPending: null, nextExpiry: { doc: "licence", days: 90 }, reliabilityScore: 41, restrictedUntilMs: Date.now() + 6 * 3_600_000, cancels7d: 4 },
];
const mobilityDemoFns: Record<string, (d: any) => unknown> = {
  admin_mobility_config: (d) => { if (d?.set) { Object.assign(mobilityDemoCfg, d.set); return { config: mobilityDemoCfg }; }
    return { config: mobilityDemoCfg, defaults: { passengerVehicles: ["Car", "SUV"], authorisable: ["Car", "SUV", "Van", "Pickup", "Small truck", "Medium truck", "Heavy truck"] } }; },
  // Demo ride settings (example prices to show the page; production comes from config/trips).
  admin_trip_config: (d) => { if (d?.set) Object.assign(tripDemoCfg, d.set); return { config: tripDemoCfg, defaults: { ZM: [{ id: "ordinary", label: "Ordinary", seats: 4, baseFee: 20, perKm: 6.5, minFee: 35, platformPct: 8, active: true }, { id: "comfort", label: "Comfort", seats: 6, baseFee: 25, perKm: 7.5, minFee: 40, platformPct: 8, active: true }] } }; },
  admin_mobilityDrivers: (d) => { const now = Date.now(); const f = d?.filter ?? "all";
    return { drivers: mobilityDemoDrivers.filter((x) => f === "pending" ? Object.values(x.services).some((s: any) => s.status === "PENDING") : f === "restricted" ? (x.restrictedUntilMs ?? 0) > now
      : f === "expiring" ? x.nextExpiry && x.nextExpiry.days <= 30 : true) }; },
  admin_riderServiceCheck: (d) => ({ files: d.uid === "rid-demo-1" ? ["licenceFront", "licenceBack", "insurance", "vehicle", "blueBook"] : ["selfie"], licenceNumber: null, operator: {}, checks: {} }),
  admin_riderService: (d) => { const r = mobilityDemoDrivers.find((x) => x.uid === d.uid); const st = { approve: "APPROVED", reinstate: "APPROVED", reject: "REJECTED", suspend: "SUSPENDED" }[d.action as string];
    if (r && st) r.services[d.service] = { status: st, problem: null, reason: d.reason || null, atMs: Date.now(), by: "demo" }; return { ok: true }; },
  admin_carpools: () => ({ journeys: [{ id: "cpj-demo-1", status: "DEPARTED", driverName: "Mwila Banda", plate: "ABC 1234", origin: "Town centre", destination: "East Park Mall",
    departAtMs: Date.now() - 20 * 60_000, seatsTotal: 3, seatsLeft: 1, pricePerSeatNgwee: 2500, currency: "ZMW",
    seats: [{ id: "cps-demo-1", status: "COMPLETED", passengerName: "Grace M.", seats: 1, fareNgwee: 2500, escrowStatus: "RELEASED", issue: null },
      { id: "cps-demo-2", status: "DROP_PENDING", passengerName: "Peter K.", seats: 1, fareNgwee: 2500, escrowStatus: "HELD", issue: "Dropped 2 km short" }] }] }),
  admin_carpoolSettle: () => ({ ok: true }),
  admin_riderReliability: (d) => { const r = mobilityDemoDrivers.find((x) => x.uid === d.uid); if (r) { r.restrictedUntilMs = null; Object.values(r.services).forEach((s: any) => { s.problem = null; }); } return { ok: true }; },
};
const demoFns: Record<string, (d: any) => unknown> = {
  ...promoSmsDemoFns, ...providersDemoFns,
  admin_fashionOverview: () => ({ config: { enabled: true, aiDailyLimit: 30, maxPhotos: 8, extraTypes: { clothing: ["Chitenge dresses"], footwear: [], accessories: [] }, disabledTemplates: ["fx_luxury"],
      customSystems: [{ id: "brand_jeans", label: "Brand X jeans", kind: "numeric", sizes: ["28", "30", "32", "34"] }],
      builtInSystems: [{ id: "alpha", label: "International (XXS–8XL)", kind: "alpha", sizes: 18 }, { id: "women_uk", label: "Women · UK", kind: "numeric", sizes: 15 }, { id: "shoe_uk_adult", label: "Shoes · UK (adult)", kind: "shoe", sizes: 27 }] },
    listings: { live: 128, withSizes: 96, unitsInStock: 1432, aiApproved: 41 }, sales30d: { orders: 212, units: 268, salesNgwee: 6_480_000 },
    ai30d: { analyse: { total: 184, failed: 3 }, enhance: { total: 97, failed: 5 } },
    failures: [{ id: "f1", kind: "enhance", uid: "seller-12", listingId: "lst_dress_01", error: "Cloudinary upload: timeout", at: Date.now() - 3_600_000 }],
    shortfalls: [{ id: "s1", orderId: "SNC-2041771", listingId: "lst_sneaker_7", variantId: "any_shoe-uk-adult_8", shortBy: 1, at: Date.now() - 7_200_000 }],
    recent: [{ id: "l9", title: "Men's linen shirt", sellerName: "Comesa Fashions", priceNgwee: 25_000, audience: "men", productType: "Shirts & blouses", sizes: 8, stock: 32, aiApproved: true, status: "live" },
      { id: "l21", title: "Floral summer dress", sellerName: "Style Hub", priceNgwee: 32_000, audience: "women", productType: "Dresses", sizes: 6, stock: 14, aiApproved: false, status: "live" }] }),
  admin_deliveryPromos: () => ({ preset: null, promos: [{ code: "SELOTEST1", name: "Permanent K1 Delivery Test Promotion", customerDeliveryNgwee: 100, riderCreditNgwee: 100, active: true,
    expiresAt: null, maxRedemptions: null, maxPerBuyer: null, redemptions: 3, lastRedeemedAt: Date.now() - 3_600_000 }],
    failures: [{ id: "f1", code: "SELOTEST1", stage: "quote", reason: "This promotion is for delivery orders.", uid: "buyer-demo", at: Date.now() - 7_200_000 }] }),
  admin_deliveryPromo_report: () => ({ code: "SELOTEST1", totals: { orders: 3, delivered: 2, deliveryPaidNgwee: 300, riderCreditedNgwee: 200, mismatches: 0 }, csv: "orderId\n",
    rows: [["SNC-1042233", "COMPLETED", 3.2, 1_150, 100, 100, "BALANCED"], ["SNC-1042871", "DELIVERED", 14.8, 4_400, 100, 100, "BALANCED"], ["SNC-1043310", "IN_TRANSIT", 7.1, 2_300, 100, 0, "OPEN"]].map(([orderId, state, distanceKm, normal, paid, credited, status], i) =>
      ({ orderId, state, distanceKm, normalDeliveryNgwee: normal, deliveryPaidNgwee: paid, riderCreditedNgwee: credited, differenceNgwee: (paid as number) - (credited as number), status,
        riderCredits: credited ? 1 : 0, paymentRef: `SELO-COL-${orderId}`, ledgerEntryIds: credited ? [`led${i}a9f`] : [], at: Date.now() - (i + 1) * 3_600_000 })) }),
  ...liveMapDemoFns,
  ...bannerDemoFns,
  // Demo only: illustrative counts so the panel renders. Production numbers come from live listing counters.
  admin_badge_conversion: () => {
    const g = (listings: number, views: number, taps: number, carts: number, enquiries: number, orders: number) =>
      ({ listings, views, taps, carts, enquiries, orders, tapRate: taps / views, cartRate: carts / views, enquiryRate: enquiries / views, orderRate: orders / views });
    const verified = g(40, 10_000, 1_400, 420, 300, 150), unverified = g(260, 52_000, 5_200, 1_300, 1_040, 520);
    return { verified, unverified, agentVerified: g(6, 1_500, 200, 60, 45, 21), agentUnverified: g(30, 6_000, 540, 140, 110, 54),
      lift: { tap: 1.4, cart: 1.68, enquiry: 1.5, order: 1.5 }, sample: 300, countryCode: "ZM", verifiedRankBoost: 0.15,
      note: "Demo data. Observed rates per view on live listings." };
  },
  admin_badge_stamp_agents: () => ({ ok: true, scanned: 36, stamped: 12 }),
  ...dashboardDemoFns,
  ...tariffDemoFns,
  ...franchiseDemoFns,
  ...carHireDemoFns,
  ...partnerDemoFns,
  ...successionDemoFns,
  ...countryDemoFns,
  ...mobilityDemoFns,
  // Agency commissions (demo): the spec's worked example: K10,000 sale, 5% commission, 10% platform fee on the commission.
  agency_feeConfigs: () => ({ platformDefaultPct: 10, delegations: [],
    configs: [{ id: "demo_global", type: "PERCENT", pct: 10, countryCode: null, category: null, sellerCategory: null, minMinor: null, maxMinor: null, effectiveFromMs: Date.now() - 864e5, expiresAtMs: null, enabled: true }],
    history: [{ id: "h1", atMs: Date.now() - 864e5, adminEmail: "demo admin", countryCode: null, category: null, sellerCategory: null, previous: null,
      next: { type: "PERCENT", pct: 10 }, effectiveFromMs: Date.now() - 864e5, reason: "Demo starting fee" }] }),
  agency_reconciliation: (d) => {
    const row = { transactionRef: "demo-order-1", sellerName: "Demo seller", agentUid: "demo-agent", currency: "ZMW", purchaseMinor: 1000000, sellerProceedsMinor: 1000000,
      rate: "5%", grossCommissionMinor: 50000, platformFeeMinor: 5000, netCommissionMinor: 45000, status: "CREDITED", statusLabel: "Credited to Agent Ledger", issues: [] };
    return { groupBy: d.groupBy ?? "status", totals: { issues: 0 }, issues: [], rows: [row],
      groups: [{ key: "CREDITED", count: 1, purchaseMinor: 1000000, sellerProceedsMinor: 1000000, grossCommissionMinor: 50000, platformFeeMinor: 5000, netCommissionMinor: 45000, paidOutMinor: 0, issues: 0 }] };
  },
  // Seller withdrawal fees (demo, illustrative values): switch off, a 1% withdrawal fee rule, no gateway fee configured.
  wfees_config: () => ({ settings: { enabled: false }, labels: {},
    rules: [{ id: "demo_wfee", component: "WITHDRAWAL_FEE", type: "PERCENT", pct: 1, enabled: true, effectiveFromMs: Date.now() - 864e5, expiresAtMs: null, countryCode: null }],
    history: [{ id: "h1", ruleId: "demo_wfee", atMs: Date.now() - 864e5, adminEmail: "demo admin", previous: null, next: { component: "WITHDRAWAL_FEE", type: "PERCENT", pct: 1 }, reason: "Demo rule" }] }),
  wfees_ruleSave: () => ({ id: "demo" }),
  wfees_settingsSave: (d) => ({ enabled: !!d.enabled }),
  wfees_dryRun: () => ({ note: "Dry run", rows: [
    { sellerUid: "demo-seller-1", name: "Demo grocer", sellerCategory: "RETAIL", territoryId: null, countryCode: "ZM", balanceMinor: 120000, lockedMinor: 0, legacyMinor: 80000, commissionableMinor: 40000,
      commissionMinor: 1000, withdrawalFeeMinor: 1200, gatewayFeeMinor: 0, netMinor: 117800, basis: "ACCRUED" },
    { sellerUid: "demo-seller-2", name: "Demo restaurant", sellerCategory: "RESTAURANT", territoryId: null, countryCode: "ZM", balanceMinor: 54000, lockedMinor: 0, legacyMinor: 54000, commissionableMinor: 0,
      commissionMinor: 0, withdrawalFeeMinor: 540, gatewayFeeMinor: 0, netMinor: 53460, basis: "ACCRUED" }] }),
  wfees_report: (d) => {
    const row = { id: "wd_demo", sellerUid: "demo-seller-1", role: "SELLER", status: "COMPLETED", reference: "SELO-WD-DEMO", atMs: Date.now() - 864e5, grossMinor: 75000, commissionMinor: 1000,
      withdrawalFeeMinor: 750, gatewayFeeMinor: 0, netMinor: 73250, category: "RETAIL", territoryId: null, countryCode: "ZM", gateway: "lipila", basis: "ACCRUED" };
    return { groupBy: d.groupBy ?? "status", rows: [row], issues: [],
      groups: [{ key: "COMPLETED", count: 1, grossMinor: 75000, commissionMinor: 1000, withdrawalFeeMinor: 750, gatewayFeeMinor: 0, netMinor: 73250, pending: 0, failed: 0 }],
      totals: { proceedsCreditedMinor: 87000, requests: 1, grossMinor: 75000, commissionMinor: 1000, withdrawalFeeMinor: 750, gatewayFeeMinor: 0, netMinor: 73250, pending: 0, failed: 0 } };
  },
  admin_growthConfig: () => ({ config: growthDemoCfg, updatedAt: null }),
  admin_growthOverview: () => ({ config: { enabled: true, accrualEnabled: true, campaignsEnabled: true, level2Enabled: false },
    liabilities: { availableNgwee: 1842050, reservedNgwee: 12000, pendingNgwee: 431200, outstandingNgwee: 2285250, debtNgwee: 3400 },
    lifetime: { accruedNgwee: 3120400, reversedNgwee: 88200, approvedNgwee: 2601000, redeemedNgwee: 690150, expiredNgwee: 12400, campaignNgwee: 150000, adjustmentsNgwee: 5000, contributionNgwee: 41250000, transactions: 6184, contributionAfterRewardsNgwee: 38067800 },
    budget: { totalNgwee: 5000000, usedNgwee: 3032200, monthlyNgwee: 500000 },
    months: [{ month: "2026-12", transactions: 1406, contributionNgwee: 9810000, accruedNgwee: 702300, reversedNgwee: 21000, approvedNgwee: 512000, redeemedNgwee: 210400, expiredNgwee: 0, campaignNgwee: 50000 },
      { month: "2026-11", transactions: 2210, contributionNgwee: 14640000, accruedNgwee: 1101200, reversedNgwee: 40100, approvedNgwee: 1040000, redeemedNgwee: 301000, expiredNgwee: 4400, campaignNgwee: 60000 }],
    byCategory: { product: { contributionNgwee: 21000000, paidNgwee: 1470000, count: 3010 }, restaurant: { contributionNgwee: 9200000, paidNgwee: 640000, count: 1520 }, parcel: { contributionNgwee: 7300000, paidNgwee: 510000, count: 1100 }, delivery: { contributionNgwee: 3750000, paidNgwee: 150000, count: 554 } },
    byActor: { customer: 1800000, merchant: 820000, rider: 150000 },
    campaigns: [{ id: "c1", name: "Bring 3 approved sellers", status: "active", spentNgwee: 50000, budgetNgwee: 200000, grants: 10 }],
    counts: { members: 18420, enrolled: 4310, attributions: 7262, heldForReview: 7, openAppeals: 2, highRisk: 3 }, reconciliation: { day: "2026-12-02", ok: true, exceptionCount: 0 } }),
  admin_endPromotion: (d) => { const p = demo.promotions.find((x) => x.id === d.promoId); if (!p) throw new Error("Promotion not found.");
    demoPatch("promotions", d.promoId, { status: "ENDED", endReason: d.reason }); demoAudit("promotion.end", `promotions/${d.promoId}`, { status: "ACTIVE" }, { status: "ENDED", reason: d.reason });
    return { ok: true }; },
  admin_updateConfig: (d) => { const cur = demo.platformConfig[0]; demoAudit("config.update", "platformConfig/default",
    Object.fromEntries(Object.keys(d.changes).map((k) => [k, cur[k]])), d.changes);
    demoPatch("platformConfig", "default", { ...d.changes, version: (cur.version as number) + 1, updatedBy: "you (demo)", updatedAt: new Date() }); },
  admin_setKyc: (d) => { demoPatch("users", d.uid, { accountStatus: d.approve ? "ACTIVE" : "PENDING_KYC", kycStatus: d.approve ? "VERIFIED" : "REJECTED" });
    demo.kycQueue = demo.kycQueue.filter((r) => r.id !== d.uid); demoAudit(d.approve ? "kyc.approve" : "kyc.reject", `users/${d.uid}`, null, { reason: d.reason ?? null }); demoChanged(); },
  admin_suspendUser: (d) => { demoPatch("users", d.uid, { accountStatus: d.suspend === false ? "ACTIVE" : "SUSPENDED" }); demoAudit("user.suspend", `users/${d.uid}`, null, { suspend: d.suspend }); },
  admin_retryPayout: (d) => { demoPatch("payouts", d.ref, { status: "DISBURSED", attempts: 0 }); demoAudit(d.markPaid ? "payout.mark_paid" : "payout.retry", `payouts/${d.ref}`, null, null); },
  admin_resolveDispute: (d) => { demoPatch("disputes", d.disputeId, { status: "RESOLVED", resolution: d.outcome }); demoAudit(`dispute.${d.outcome}`, `disputes/${d.disputeId}`, null, null); },
  admin_decideClaim: (d) => { demoPatch("socialFundClaims", d.claimId, { status: d.approve ? "APPROVED" : "REJECTED" }); demoAudit("claim", `socialFundClaims/${d.claimId}`, null, { approve: d.approve }); },
  admin_moderateListing: (d) => { demoPatch("listings", d.listingId, { status: d.status }); demoAudit("listing.moderate", `listings/${d.listingId}`, null, { status: d.status }); },
  admin_issueResetToken: (d) => ({ resetToken: `${d.uid}.demo-token` }),
  admin_markPremiumsRemitted: (d) => { const rows = demo.riderCoverPremiums.filter((r) => d.ids.includes(r.id));
    const total = rows.reduce((s, r) => s + (r.amountNgwee as number), 0);
    if (rows.some((r) => r.remitted)) throw new Error("Some selected premiums are already marked as paid. Refresh and try again.");
    if (Math.round(d.amountNgwee) !== total) throw new Error(`The amount paid doesn't match the selected premiums (K ${(total / 100).toFixed(2)}).`);
    const id = `rem${Date.now()}`; rows.forEach((r) => demoPatch("riderCoverPremiums", r.id, { remitted: true, remittanceId: id }));
    demo.coverRemittances = [{ id, insurer: rows[0].insurer, reference: d.reference, amountNgwee: total, count: rows.length, by: "you (demo)", note: d.note || null, at: new Date() }, ...demo.coverRemittances];
    demoAudit("riderCover.remit", `coverRemittances/${id}`, null, { amountNgwee: total, reference: d.reference }); demoChanged(); return { ok: true }; },
  admin_setRiderCover: (d) => { demoPatch("riderCover", "active", { ...d, updatedAt: new Date() }); demoAudit(d.enabled ? "riderCover.enable" : "riderCover.disable", "riderCover/active", null, d); },
  admin_sendNotification: (d: any) => { demoAudit("notification.send", "users", null, null);
    demoBroadcasts.unshift({ id: `bc${demoBroadcasts.length + 1}`, title: d.title, body: d.body, audienceLabel: d.audience?.uid ? `user ${d.audience.uid}` : [d.audience?.role ? `${String(d.audience.role).toLowerCase()}s` : "everyone", d.audience?.city ? `in ${d.audience.city}` : ""].filter(Boolean).join(" "),
      status: "SENT", users: 1240, usersWithDevice: 1103, devices: 1188, delivered: 1161, failed: 27, by: "demo@selo", createdAt: Date.now(), finishedAt: Date.now() + 9000, error: null });
    return { ok: true, broadcastId: demoBroadcasts[0].id }; },
  admin_broadcasts: () => ({ broadcasts: demoBroadcasts }),
  admin_demandIntelligence: (d: any) => demoDemand(String(d.filter ?? "all"), Number(d.hours ?? 24)),
  admin_updateGuardrails: (d) => { const cur = demo.platformConfig.find((r) => r.id === "guardrails")!;
    if (d.changes.enabled === false) throw new Error("Turning guardrails off needs a CEO-level override.");
    if (Number(d.changes.sessionCapMinutes ?? 0) > 145) throw new Error("A cap above 145 minutes needs a CEO-level override.");
    demoAudit("guardrails.update", "platformConfig/guardrails", cur, d.changes); demoPatch("platformConfig", "guardrails", { ...d.changes, updatedBy: "you (demo)", updatedAt: new Date() }); },
  admin_market_config: (d: any) => { const defaults = { affinity: 0.45, quality: 0.2, engagement: 0.15, freshness: 0.12, featured: 0.06, explore: 0.08, seenPenalty: 0.6,
      freshnessDays: 14, halfLifeDays: 30, sameSegmentRun: 2, sellerGap: 3, exploreEvery: 5 };
    if (d.weights === undefined) return { weights: { ...defaults, ...demoMarketWeights }, defaults };
    Object.assign(demoMarketWeights, d.weights); demoAudit("market_feed_weights_changed", "discoverConfig/market", null, d.weights); return { weights: { ...defaults, ...demoMarketWeights } }; },
  admin_rollbackAlgorithm: (d) => { const old = demo.algorithmState.find((r) => r.id === d.versionId)!; const cur = demo.algorithmState.find((r) => r.id === "current")!;
    const version = (cur.version as number) + 1; demo.algorithmState = [{ ...cur, ...old, id: "current", version, reason: `rollback to ${d.versionId}` },
      { id: `v${String(version).padStart(6, "0")}`, version, reason: `rollback to ${d.versionId}`, createdBy: "you (demo)", createdAt: new Date(), changes: [{ rule: "rollback", detail: `replayed ${d.versionId}` }] },
      ...demo.algorithmState.filter((r) => r.id !== "current")]; demoAudit("algorithm.rollback", "algorithmState/current", null, { version }); demoChanged(); return { version }; },
  admin_exportLeads: () => ({ rows: demo.leads, shareable: demo.leads.filter((r) => r.consent) }),
  admin_overrideDelivery: (d) => { const coll = d.kind === "parcel" ? "parcels" : "orders"; const p = demo[coll].find((x) => x.id === d.orderId);
    if (!p) throw new Error("Not found."); if (p.escrowStatus === "RELEASED") throw new Error("Escrow was already released.");
    const f: any = p.fees ?? {}; const statusKey = d.kind === "parcel" ? "status" : "state";
    demoPatch(coll, d.orderId, { [statusKey]: "DELIVERED", escrowStatus: "RELEASED", deliveryOverride: true, codeSummary: { ...(p.codeSummary ?? {}), state: "overridden" },
      verification: { override: true, by: "you (demo)", reason: d.reason } });
    demo.escrow_ledger = [...[["delivery_fee", "rider", f.riderEarningsNgwee], ["delivery_fee", "platform", f.platformFeeNgwee], ["delivery_fee", "rider_social_fund", f.socialFundNgwee], ["sending_fee", "platform", f.sendingNgwee]]
      .filter(([, , a]) => a).map(([leg, party, a], i) => ({ id: `lo${Date.now()}${i}`, kind: d.kind, orderId: d.orderId, type: "RELEASED", leg, party, amountNgwee: a, override: true, by: "you (demo)", at: new Date() })), ...demo.escrow_ledger];
    demo.admin_audit_log = [{ id: `al${Date.now()}`, action: "delivery.override", kind: d.kind, orderId: d.orderId, actorEmail: "you (demo)", reason: d.reason, evidence: d.evidence, riderEarningsNgwee: f.riderEarningsNgwee, at: new Date() }, ...demo.admin_audit_log];
    demoChanged(); return { ok: true }; },
  admin_refundParcel: (d) => { const p: any = demo.parcels.find((x) => x.id === d.parcelId)!; const amt = d.amountNgwee ?? p.fees.totalNgwee;
    if (amt > p.fees.totalNgwee) throw new Error("Refund is more than the sender paid.");
    demoPatch("parcels", d.parcelId, { escrowStatus: "REFUNDED", status: p.status === "DELIVERY_FAILED" || p.status === "DISPUTED" ? p.status : "CANCELLED" });
    demo.escrow_ledger = [{ id: `lr${Date.now()}`, kind: "parcel", orderId: d.parcelId, type: "REFUNDED", leg: "delivery_fee", party: "payer", amountNgwee: amt, override: true, by: "you (demo)", at: new Date() }, ...demo.escrow_ledger];
    demo.admin_audit_log = [{ id: `al${Date.now()}`, action: "parcel.refund", kind: "parcel", orderId: d.parcelId, actorEmail: "you (demo)", reason: d.reason, amountNgwee: amt, at: new Date() }, ...demo.admin_audit_log];
    demoChanged(); return { refundedNgwee: amt }; },
  admin_editReceiver: (d) => { if (!/^(\+?260|0)?(95|96|97|76|77)\d{7}$/.test(String(d.msisdn).replace(/\s/g, ""))) throw new Error("Enter a valid Zambian mobile number.");
    const p: any = demo.parcels.find((x) => x.id === d.parcelId)!; demoPatch("parcels", d.parcelId, { receiver: { ...p.receiver, msisdn: d.msisdn } });
    demo.admin_audit_log = [{ id: `al${Date.now()}`, action: "parcel.edit_receiver", kind: "parcel", orderId: d.parcelId, actorEmail: "you (demo)", reason: d.reason, at: new Date() }, ...demo.admin_audit_log]; demoChanged(); },
  admin_replyTicket: (d) => { const path = `supportTickets/${d.ticketId}/messages`;
    demo[path] = [...(demo[path] ?? []), { id: `m${Date.now()}`, from: "support", agent: "you (demo)", text: d.text, at: new Date() }];
    demoPatch("supportTickets", d.ticketId, { status: d.close ? "RESOLVED" : "AWAITING_USER", lastMessage: d.text.slice(0, 140), lastFrom: "support", updatedAt: new Date() }); },
  admin_beemHealth: () => { demoPatch("beem_health", "current", { checkedAt: Date.now(), state: "LIVE" }); return demo.beem_health[0]; },
  admin_resolveWithdrawal: (d) => { const w = demo.withdrawal_requests.find((x) => x.id === d.withdrawalId);
    if (!w || w.status !== "MANUAL_REVIEW") throw new Error("Only withdrawals in manual review can be resolved.");
    if (String(d.note ?? "").trim().length < 10) throw new Error("Explain what you checked on the Lipila dashboard (min. 10 characters).");
    demoPatch("withdrawal_requests", d.withdrawalId, { status: d.outcome === "completed" ? "COMPLETED" : "FAILED", error_message: d.outcome === "failed" ? "Your mobile money provider did not complete this withdrawal." : null });
    demo.withdrawal_audit_log = [...demo.withdrawal_audit_log, { id: `wa${Date.now()}`, withdrawal_request_id: d.withdrawalId, from_status: "MANUAL_REVIEW", to_status: d.outcome === "completed" ? "COMPLETED" : "FAILED",
      actor: "admin", metadata: { by: "you (demo)", note: d.note }, timestamp: new Date() }]; demoChanged(); return { ok: true }; },
  admin_txSearch: (d) => { const q = String(d.q ?? "").toLowerCase();
    const all = (demo.lipila_txs as any[]).filter((t) => (!d.status || t.status === d.status) && (!d.paymentType || t.paymentType === d.paymentType) && (!d.type || t.type === d.type)
      && (!d.dateFrom || t.processedAt >= `${d.dateFrom}T00:00:00`) && (!d.dateTo || t.processedAt <= `${d.dateTo}T23:59:59.999Z`)
      && (!q || [t.referenceId, t.identifier, t.accountNumber, t.externalId, t.message].some((v) => String(v ?? "").toLowerCase().includes(q.replace(/^0/, "260")) || String(v ?? "").toLowerCase().includes(q))));
    const start = d.cursor ? all.findIndex((t) => t.id === d.cursor) + 1 : 0; const page = all.slice(start, start + (d.pageSize ?? 50));
    return { data: page.map(({ rawPayload, ...r }) => r), total: all.length, nextCursor: start + page.length < all.length ? page[page.length - 1].id : null }; },
  admin_txGet: (d) => { const t = (demo.lipila_txs as any[]).find((x) => x.id === d.id); if (!t) throw new Error("Transaction not found."); const { rawPayload: _r, id: _i, processed: _p, source: _s, merchantId: _m, webhookId: _w, ...payload } = t; return { ...t, rawPayload: payload }; },
  admin_txStats: (d) => { const rows = (demo.lipila_txs as any[]).filter((t) => (!d.dateFrom || t.processedAt >= `${d.dateFrom}T00:00:00`) && (!d.dateTo || t.processedAt <= `${d.dateTo}T23:59:59.999Z`));
    const by = (k: string) => Object.entries(rows.reduce<Record<string, number>>((m, t: any) => { m[t[k]] = (m[t[k]] ?? 0) + 1; return m; }, {}));
    const failRe = /^(Failed|Wrong PIN|Wrong Number|Insufficient Funds|Transaction Limit Exceeded|Cancelled|Timeout|Network Error|System Error)$/;
    return { totalCount: rows.length, successCount: rows.filter((t) => t.status === "Successful").length, pendingCount: rows.filter((t) => t.status === "Pending").length,
      failedCount: rows.filter((t) => failRe.test(t.status)).length, totalVolumeNgwee: Math.round(rows.filter((t) => t.status === "Successful" && t.type === "Collection").reduce((s, t) => s + t.amount, 0) * 100),
      byStatus: by("status").map(([status, count]) => ({ status, count })).sort((a, b) => b.count - a.count),
      byPaymentType: by("paymentType").map(([paymentType, count]) => ({ paymentType, count, volumeNgwee: 0 })).sort((a, b) => b.count - a.count) }; },
  admin_txExport: (d) => { const rows = (demoFns.admin_txSearch({ ...d, pageSize: 10_000 }) as { data: any[] }).data;
    const cell = (v: unknown) => { const s = v == null ? "" : typeof v === "number" ? v.toFixed(2) : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const cols = [["Date/Time", "processedAt"], ["Reference ID", "referenceId"], ["Internal ID", "identifier"], ["External ID (MNO)", "externalId"], ["Mobile Number", "accountNumber"], ["Amount", "amount"],
      ["Currency", "currency"], ["Status", "status"], ["Payment Type", "paymentType"], ["Transaction Type", "type"], ["Message", "message"], ["Narration", "referenceData"]];
    return { filename: `selonachipa-transactions-${new Date().toISOString().slice(0, 10)}.csv`, csv: "\uFEFF" + [cols.map((c) => c[0]).join(","), ...rows.map((r) => cols.map(([, k]) => cell(r[k])).join(","))].join("\r\n"), rows: rows.length }; },
  admin_auto_commission: () => ({ countryCode: "ZM", countries: ["ZM"], currency: "ZMW", countryReady: true, canEdit: true, defaultPct: 0, rates: [
    { kind: "sales", pct: 3, feeMinor: 10_000, source: "saved", text: "3% + K 100.00", extras: true, pending: null, exceptions: [], maxPct: 20, base: "the agreed car price", exampleMinor: 18_500_000, needsApproval: false },
    { kind: "hire", pct: 0, feeMinor: null, source: "default", text: "0% (default)", extras: false, pending: null, exceptions: [], maxPct: 30, base: "the hire charges, including any tax the operator adds (not the deposit or booking fee)", exampleMinor: 300_000, needsApproval: true },
    { kind: "services", pct: 8, feeMinor: null, source: "saved", text: "8%", extras: false, exceptions: [], maxPct: 30, base: "the price before tax", exampleMinor: 100_000, needsApproval: true,
      pending: { id: "p1", text: "10%", by: "demo.super@example.com", mine: false, atMs: Date.now() - 3_600_000, note: "One rate for all cars" } }],
    otherFees: [{ id: "f1", label: "Vehicle subscription", text: "0% + K 250.00", categoryId: null, period: "MONTHLY" }],
    history: [{ atMs: Date.now() - 3_600_000, kind: "services", before: "8%", after: "10%", by: "demo.super@example.com", approvedBy: null, reason: "One rate for all cars", status: "PENDING_APPROVAL" }] }),
  admin_setRole: (d) => { demoPatch("admins", d.email, { email: d.email, role: d.role, scope: d.scope ?? null }); demoAudit("admin.set_role", "admins", null, d); },
};

const demoBroadcasts: any[] = [];
const demoMarketWeights: Record<string, number> = {};

export async function callAdmin<T = any>(name: string, data: Record<string, unknown>): Promise<T> {
  if (isDemo) { await new Promise((r) => setTimeout(r, 350)); return (demoFns[name]?.(data) ?? { ok: true }) as T; } // demo stand-ins may throw like the real API
  // Automotive admin calls go through one deployed function (admin_auto_api) on the server.
  const routed = /^admin_(hire|svc|ev)_|^admin_auto_(reconcileAll|commission|commissionSave)$/.test(name);
  // Website partner applications (selonachipa.com form) go through site_api, also in europe-west1.
  const site = /^admin_webApplication_|^site_landing$/.test(name);
  // Promotional SMS goes through one deployed function (admin_sms_api), also in europe-west1.
  const sms = /^admin_sms_/.test(name);
  const res = sms ? await httpsCallable(autoFns!, "admin_sms_api")({ fn: name, data }) : routed ? await httpsCallable(autoFns!, "admin_auto_api")({ fn: name, data }) : site ? await httpsCallable(autoFns!, "site_api")({ fn: name, data }) : await httpsCallable(fns!, name)(data);
  return res.data as T;
}

/** Direct writes are only used for content/zones; rules restrict them to the right admin roles. */
export async function writeDoc(path: string, data: Record<string, unknown>) {
  const [coll, id] = [path.split("/").slice(0, -1).join("/"), path.split("/").pop()!];
  if (isDemo) { demoPatch(coll, id, data); demoAudit("content.write", path, null, data); return; }
  await setDoc(doc(db!, path), { ...data, updatedBy: auth?.currentUser?.uid ?? null, updatedAt: serverTimestamp() }, { merge: true });
}

/** Demo Demand Intelligence (illustrative numbers; production figures come from live orders and parcels). */
function demoDemand(filter: string, hours: number) {
  const groups: [string, string][] = [["food", "Food"], ["groceries", "Groceries"], ["retail", "Retail"], ["electronics", "Electronics"], ["household", "Household goods"], ["general", "General merchandise"], ["parcels", "Parcels"], ["other", "Other eligible deliveries"]];
  const z = [["cbd", "Lusaka CBD", { food: 12, groceries: 8, retail: 7, parcels: 9, other: 2 }, 5, 2], ["woodlands", "Woodlands", { parcels: 9, food: 3 }, 2, 1],
    ["kabulonga", "Kabulonga", { groceries: 5, retail: 4 }, 3, 0], ["chilenje", "Chilenje", { food: 12, parcels: 1 }, 4, 1]] as [string, string, Record<string, number>, number, number][];
  const pick = (c: Record<string, number>) => filter === "all" ? Object.values(c).reduce((a, b) => a + b, 0) : c[filter] ?? 0;
  const lvl = (n: number) => n >= 15 ? "very_high" : n >= 8 ? "high" : n >= 3 ? "moderate" : "low";
  const zones = z.map(([id, name, c, r, inc]) => { const n = pick(c); return { zoneId: id, name, cityId: "lusaka", level: lvl(n), active: n + 3, unassigned: n, ready: n, new15: Math.round(n / 3), new30: Math.round(n / 2), new60: n,
    availableRiders: r, incomingRiders: inc, score: Math.min(100, Math.round(n * 9 / (r + 1)) + 20), usual: Math.round(n * .8), demandPerRider: Math.round(n / Math.max(1, r) * 10) / 10,
    breakdown: groups.filter(([g]) => c[g]).map(([g, l]) => ({ id: g, label: l, unassigned: c[g], active: c[g] + 1 })) }; }).sort((a, b) => b.unassigned - a.unassigned);
  const sum = (k: "active" | "unassigned" | "new15" | "new30" | "new60" | "availableRiders" | "incomingRiders") => zones.reduce((a, x) => a + (x as any)[k], 0);
  const now = Date.now();
  return { generatedAtMs: now, filter, filters: [{ id: "all", label: "All categories" }, ...groups.map(([id, label]) => ({ id, label }))], cities: ["lusaka"], cityId: "lusaka", hours,
    totals: { active: sum("active"), unassigned: sum("unassigned"), ready: sum("unassigned"), new15: sum("new15"), new30: sum("new30"), new60: sum("new60"), availableRiders: sum("availableRiders"), incomingRiders: sum("incomingRiders"), parcels: 22, parcelsUnassigned: 19 },
    byGroup: groups.map(([id, label]) => ({ id, label, active: z.reduce((a, x) => a + (x[2][id] ?? 0), 0) + 1, unassigned: z.reduce((a, x) => a + (x[2][id] ?? 0), 0), score: 60 })),
    byCategory: [{ name: "Fast food", active: 28, unassigned: 27, group: "food" }, { name: "Groceries", active: 14, unassigned: 13, group: "groceries" }, { name: "Parcels", active: 22, unassigned: 19, group: "parcels" }, { name: "Fashion", active: 12, unassigned: 11, group: "retail" }],
    sources: { marketplace_order: 46, restaurant_order: 12, customer_parcel: 13, merchant_parcel: 7, partner_parcel: 2 }, zones,
    trend: Array.from({ length: hours }, (_, i) => { const d = new Date(now - (hours - 1 - i) * 3600_000 + 2 * 3600_000); const h = d.getUTCHours();
      const peak = h >= 11 && h <= 14 ? 1.6 : h >= 17 && h <= 20 ? 1.9 : h < 7 ? .3 : 1;
      return { hour: d.toISOString().slice(0, 13).replace(/[-T]/g, ""), avgUnassigned: Math.round(18 * peak), avgActive: Math.round(30 * peak), newDeliveries: Math.round(25 * peak), avgRiders: Math.round(12 + 4 * peak) }; }) };
}
