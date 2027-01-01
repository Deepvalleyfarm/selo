import { describe, expect, it } from "vitest";
import {
  COUNTRY_DEFAULTS, RE_DEFAULTS, applySchedule, buildPlan, canMove, cancellationSplit, cleanSpecs, configProblems, countryCfg, depositReturn, fraudSignals, honestyProblems,
  boostLine, canBoost, listingLine, tickLine, matches, moveInCharges, offerProblems, parseQuery, partialOutcome, planProblems, releaseProblems, reWithDefaults, saleCommission, serviceProblems, settleSale,
  shareExample, toM2, txnLimit, verifiedTick, pinState, distanceText, isLatLng, renewUntil, affordability, investment, type SearchDoc,
} from "../src/realestate/core";
import { renewedUntil } from "../src/realestate/publish";
import { commissionLines, revenueStreams, type CommissionSchedule } from "../src/franchise/partnerModel";
import { distribute, contribution, GROWTH_DEFAULTS, configProblems as growthProblems } from "../src/growth/core";

const K = (n: number) => n * 100;
const DAY = 86_400_000;
const ZM = countryCfg(RE_DEFAULTS, "ZM");

describe("configuration and country isolation", () => {
  it("ships with every country switched off and payments off", () => {
    expect(ZM.enabled).toBe(false);
    expect(ZM.paymentsEnabled).toBe(false);
    expect(ZM.escrow.confirmed).toBe(false);
    expect(countryCfg(RE_DEFAULTS, "KE")).toMatchObject({ enabled: false, paymentsEnabled: false, docTypes: [] });
  });
  it("payments can't be switched on until the escrow arrangement is confirmed and the country is open", () => {
    const c = reWithDefaults({ countries: { ZM: { ...ZM, enabled: true, paymentsEnabled: true } } });
    expect(configProblems(c).join(" ")).toMatch(/escrow arrangement/);
    const c2 = reWithDefaults({ countries: { ZM: { ...ZM, enabled: false, paymentsEnabled: true, escrow: { ...ZM.escrow, confirmed: true, partnerName: "Bank X", arrangementRef: "ESC-1" } } } });
    expect(configProblems(c2).join(" ")).toMatch(/open real estate/);
    const ok = reWithDefaults({ countries: { ZM: { ...ZM, enabled: true, paymentsEnabled: true, escrow: { ...ZM.escrow, confirmed: true, partnerName: "Bank X", arrangementRef: "ESC-1" } } } });
    expect(configProblems(ok)).toEqual([]);
  });
  it("rejects shares above 80% of the commission and silly rates", () => {
    const c = reWithDefaults({ countries: { ZM: { ...ZM, share: { growthPartnerPct: 60, buyerReferrerPct: 30 }, commission: { ...ZM.commission, salePct: 15 } } } });
    const p = configProblems(c).join(" ");
    expect(p).toMatch(/80%/);
    expect(p).toMatch(/0–10%/);
  });
  it("a second country keeps its own currency-free settings (no Zambia defaults leak into its document registry)", () => {
    const c = reWithDefaults({ countries: { ZM: ZM, MW: { enabled: true, listingFee: { saleDays: 30 } } } });
    expect(c.countries.MW.listingFee.saleDays).toBe(30);
    expect(c.countries.MW.listingFee.rentDays).toBe(COUNTRY_DEFAULTS.listingFee.rentDays);
    expect(c.countries.MW.docTypes).toEqual([]);
    expect(c.countries.ZM.docTypes.some((d) => d.issuer === "PACRA")).toBe(true);
  });
});

describe("seller charges: listing is free, boosting and the Verified tick are separate", () => {
  it("listing and renewing cost nothing for sale or rent, and keep their days live (90 / 60)", () => {
    for (const renewal of [false, true]) {
      expect(listingLine(ZM, "SALE", renewal)).toEqual({ kind: renewal ? "renewal" : "listing", label: `Free ${renewal ? "renewal" : "listing"} · sale · live for 90 days`, amountMinor: 0 });
      expect(listingLine(ZM, "RENT", renewal)).toEqual({ kind: renewal ? "renewal" : "listing", label: `Free ${renewal ? "renewal" : "listing"} · rental · live for 60 days`, amountMinor: 0 });
    }
  });
  it("fees left in saved settings are dropped in every country; the days live are kept", () => {
    const saved = { saleMinor: K(350), rentMinor: K(150), renewalSaleMinor: K(350), renewalRentMinor: K(150), promoPct: 10, byCategory: { COMMERCIAL: { saleMinor: K(500) } }, saleDays: 45, rentDays: 30 };
    const c = reWithDefaults({ countries: { ZM: { ...ZM, listingFee: saved }, MW: { enabled: true, listingFee: saved }, KE: { enabled: true } } });
    expect(c.countries.ZM.listingFee).toEqual({ saleDays: 45, rentDays: 30 });
    expect(c.countries.MW.listingFee).toEqual({ saleDays: 45, rentDays: 30 });
    expect(c.countries.KE.listingFee).toEqual({ saleDays: 90, rentDays: 60 });
    for (const x of Object.values(c.countries)) for (const p of ["SALE", "RENT"] as const) expect(listingLine(x, p).amountMinor + listingLine(x, p, true).amountMinor).toBe(0);
  });
  it("boost K200 / 14 days, only for a live listing; verified K2,400 individual and K6,000 company", () => {
    expect(boostLine(ZM)).toMatchObject({ kind: "featured", amountMinor: K(200) });
    expect(boostLine(ZM).label).toMatch(/14 days/);
    expect(canBoost({ status: "ACTIVE", expiresAtMs: Date.now() + DAY })).toBe(true);
    expect(canBoost({ status: "ACTIVE", expiresAtMs: Date.now() - 1 })).toBe(false);
    for (const status of ["DRAFT", "PENDING_PAYMENT", "PENDING_REVIEW", "PAUSED", "EXPIRED", "REJECTED", "SOLD", undefined]) expect(canBoost({ status })).toBe(false);
    expect(tickLine(ZM, "INDIVIDUAL")).toMatchObject({ kind: "verified", amountMinor: K(2_400) });
    expect(tickLine(ZM, "COMPANY").amountMinor).toBe(K(6_000));
  });
  it("renewing again doesn't add up, and never shortens a period already given", () => {
    const t = Date.now();
    const once = renewedUntil(t + 5 * DAY, 90, t);
    expect(once).toBe(t + 90 * DAY);
    expect(renewedUntil(once, 90, t)).toBe(once);
    expect(renewedUntil(t + 120 * DAY, 90, t)).toBe(t + 120 * DAY);
  });
  it("commission bands by price, else the country rate", () => {
    const c = { ...ZM.commission, bands: [{ upToMinor: K(1_000_000), pct: 3 }] };
    expect(saleCommission(c, K(800_000))).toMatchObject({ pct: 3, amountMinor: K(24_000) });
    expect(saleCommission(c, K(2_500_000))).toMatchObject({ pct: 2, amountMinor: K(50_000) });
  });
});

describe("verified tick (separate from property documents)", () => {
  const now = Date.UTC(2026, 5, 1);
  it("needs approval and a paid subscription; grace keeps it, then it's removed", () => {
    expect(verifiedTick("PENDING", { status: "ACTIVE", paidUntilMs: now + DAY }, 14, now)).toMatchObject({ tick: false, state: "NOT_APPROVED" });
    expect(verifiedTick("APPROVED", null, 14, now)).toMatchObject({ tick: false, state: "NO_SUBSCRIPTION" });
    expect(verifiedTick("APPROVED", { status: "ACTIVE", paidUntilMs: now + 30 * DAY }, 14, now)).toMatchObject({ tick: true, state: "ACTIVE", daysLeft: 30 });
    expect(verifiedTick("APPROVED", { status: "ACTIVE", paidUntilMs: now - 3 * DAY }, 14, now)).toMatchObject({ tick: true, state: "GRACE" });
    expect(verifiedTick("APPROVED", { status: "ACTIVE", paidUntilMs: now - 20 * DAY }, 14, now)).toMatchObject({ tick: false, state: "EXPIRED" });
  });
  it("renewing early never loses days", () => {
    expect(renewUntil(now + 10 * DAY, 365, now)).toBe(now + 375 * DAY);
    expect(renewUntil(now - 10 * DAY, 365, now)).toBe(now + 365 * DAY);
  });
});

describe("map pin (verified sellers only)", () => {
  const g = { lat: -15.41234, lng: 28.34567 };
  it("the exact pin needs the seller's choice and the Verified tick; otherwise the ~1 km area", () => {
    expect(pinState(g, true, true)).toEqual({ pinned: true, gpsPublic: g });
    expect(pinState(g, true, false)).toEqual({ pinned: false, gpsPublic: { lat: -15.41, lng: 28.35 } });
    expect(pinState(g, false, true)).toEqual({ pinned: false, gpsPublic: { lat: -15.41, lng: 28.35 } });
    expect(pinState(null, true, true)).toEqual({ pinned: false, gpsPublic: null });
  });
  it("rejects impossible coordinates", () => {
    expect(isLatLng(g)).toBe(true);
    for (const bad of [null, {}, { lat: 91, lng: 0 }, { lat: 0, lng: 181 }, { lat: 0, lng: 0 }, { lat: "x", lng: 1 }]) expect(isLatLng(bad)).toBe(false);
  });
  it("distance reads naturally", () => {
    expect(distanceText(34.2)).toBe("This property is 34 km from your current location");
    expect(distanceText(3.46)).toBe("This property is 3.5 km from your current location");
    expect(distanceText(0.456)).toBe("This property is 460 m from your current location");
  });
  it("the pinned-only filter", () => {
    const v = { countryCode: "ZM", purpose: "SALE", category: "RESIDENTIAL", priceMinor: K(300_000), specs: {}, sellerVerified: true, docsReviewed: false, status: "ACTIVE",
      facilities: [], sellerUid: "s", title: "House", gps: g } as SearchDoc;
    expect(matches({ ...v, pinned: true }, { pinnedOnly: true, category: "RESIDENTIAL", priceMax: K(400_000) })).toBe(true);
    expect(matches({ ...v, pinned: false }, { pinnedOnly: true })).toBe(false);
    expect(matches({ ...v, pinned: false }, {})).toBe(true);
  });
});

describe("offers and payment plans", () => {
  it("20/30/30/20 adds up exactly, rounding goes to the last part", () => {
    const p = buildPlan(K(2_500_000) + 1, [20, 30, 30, 20]);
    expect(p.reduce((s, x) => s + x.amountMinor, 0)).toBe(K(2_500_000) + 1);
    expect(p.map((x) => x.label)).toEqual(["Deposit", "Payment 2", "Payment 3", "Final payment"]);
    expect(p[0].amountMinor).toBe(K(500_000));
  });
  it("parts must be positive and add to 100%", () => {
    expect(() => buildPlan(K(100), [50, 40])).toThrow();
    expect(() => buildPlan(K(100), [110, -10])).toThrow();
  });
  it("due dates must be in the future, in order, within the instalment limit", () => {
    const t = Date.now();
    expect(planProblems(buildPlan(K(1000), [50, 50], [t, t - DAY]), K(1000), ZM, t).join(" ")).toMatch(/future/);
    expect(planProblems(buildPlan(K(1000), [20, 30, 50], [t, t + 20 * DAY, t + 10 * DAY]), K(1000), ZM, t).join(" ")).toMatch(/order/);
    expect(planProblems(buildPlan(K(1000), [50, 50], [t, t + DAY]), K(1000), { maxInstalments: 1 }, t).join(" ")).toMatch(/At most 1/);
  });
  it("offer bounds: not below 40% of asking, not double, and fixed-price listings only at asking", () => {
    expect(offerProblems(K(900), K(3000), true, "BUYER")).toMatch(/40%/);
    expect(offerProblems(K(7000), K(3000), true, "BUYER")).toMatch(/far above/);
    expect(offerProblems(K(2800), K(3000), false, "BUYER")).toMatch(/isn't open to offers/);
    expect(offerProblems(K(3000), K(3000), false, "BUYER")).toBeNull();
    expect(offerProblems(K(2800), K(3000), true, "SELLER")).toBeNull();
  });
});

describe("instalments against the schedule (only confirmed money counts)", () => {
  const t = Date.UTC(2026, 0, 1);
  const plan = buildPlan(K(1_000_000), [20, 30, 30, 20], [t, t + 30 * DAY, t + 60 * DAY, t + 90 * DAY]);
  it("partial payment goes to the earliest unpaid part", () => {
    const s = applySchedule(plan, K(300_000), t + DAY, 7);
    expect(s.schedule.map((x) => x.status)).toEqual(["CONFIRMED", "IN_PROGRESS", "UPCOMING", "UPCOMING"]);
    expect(s.schedule[1].paidMinor).toBe(K(100_000));
    expect(s.balanceMinor).toBe(K(700_000));
    expect(s.nextIndex).toBe(1);
  });
  it("overdue only after the grace period; missed payments are counted", () => {
    expect(applySchedule(plan, K(200_000), t + 35 * DAY, 7).schedule[1].status).toBe("DUE");
    const late = applySchedule(plan, K(200_000), t + 70 * DAY, 7);
    expect(late.schedule.slice(1, 3).map((x) => x.status)).toEqual(["OVERDUE", "OVERDUE"]);
    expect(late.missed).toBe(2);
  });
  it("per-payment cap is the lower of the provider and the country limit", () => {
    const c = { ...ZM, maxTxnByProvider: { mtn: K(5_000) } };
    expect(ZM.maxTxnMinor).toBe(K(10_000)); // the mobile money limit
    expect(txnLimit(c, "MTN")).toBe(K(5_000));
    expect(txnLimit(c, "airtel")).toBe(ZM.maxTxnMinor);
  });
});

describe("escrow lifecycle and release", () => {
  const base = { status: "BUYER_CONFIRMED" as const, receivedMinor: K(100), priceMinor: K(100), buyerConfirmedAtMs: 1, escrowConfirmed: true, sellerStatus: "APPROVED", kind: "SALE" as const };
  it("releases only when fully paid, confirmed, undisputed, not on hold, escrow confirmed and the seller is in good standing", () => {
    expect(releaseProblems(base)).toEqual([]);
    expect(releaseProblems({ ...base, receivedMinor: K(99) })).toContain("not_fully_paid");
    expect(releaseProblems({ ...base, buyerConfirmedAtMs: null })).toContain("buyer_not_confirmed");
    expect(releaseProblems({ ...base, disputeOpen: true })).toContain("dispute_open");
    expect(releaseProblems({ ...base, hold: "fraud review" })).toContain("on_hold");
    expect(releaseProblems({ ...base, escrowConfirmed: false })).toContain("escrow_arrangement_not_confirmed");
    expect(releaseProblems({ ...base, sellerStatus: "SUSPENDED" })).toContain("seller_restricted");
    expect(releaseProblems({ ...base, status: "FULLY_PAID" })).toContain("wrong_status");
  });
  it("state machine: no skipping to settlement; closed transactions never move; a dispute can resume", () => {
    expect(canMove("PART_PAID", "SETTLED")).toBe(false);
    expect(canMove("FULLY_PAID", "SETTLED")).toBe(false);
    expect(canMove("RELEASE_ELIGIBLE", "SETTLED")).toBe(true);
    expect(canMove("SETTLED", "REFUNDED")).toBe(false);
    expect(canMove("REFUNDED", "AGREED")).toBe(false);
    expect(canMove("DISPUTED", "FULLY_PAID")).toBe(true);
    expect(canMove("ACTIVE_TENANCY", "ENDED")).toBe(true);
  });
});

describe("settlement and Growth Network split (PRD example)", () => {
  it("K2,500,000 at 2% = K50,000 → SeloNaChipa 60% K30,000, Growth Partner 25% K12,500, buyer's referrer 15% K7,500", () => {
    const s = shareExample(K(2_500_000), 2, 25, 15);
    expect(s).toMatchObject({ commissionMinor: K(50_000), growthPartnerMinor: K(12_500), buyerReferrerMinor: K(7_500), platformRetainedMinor: K(30_000), sellerNetMinor: K(2_450_000) });
  });
  it("without a partner or referrer the platform keeps that share; every unit is accounted for", () => {
    const s = settleSale(K(1_234_567) + 3, { pct: 2, fixedMinor: K(100), growthPartnerPct: 25, buyerReferrerPct: 15 }, { hasTerritoryPartner: false, hasBuyerReferrer: false });
    expect(s.growthPartnerMinor + s.buyerReferrerMinor).toBe(0);
    expect(s.platformRetainedMinor).toBe(s.commissionMinor);
    expect(s.sellerNetMinor + s.commissionMinor).toBe(s.priceMinor);
  });
  it("multi-currency: the maths is the same in any currency's minor units", () => {
    const mwk = shareExample(500_000_000, 2, 25, 15);
    expect(mwk.commissionMinor).toBe(10_000_000);
    expect(mwk.growthPartnerMinor + mwk.buyerReferrerMinor + mwk.platformRetainedMinor).toBe(mwk.commissionMinor);
  });
  it("partial outcome refunds part and releases the rest; never all or nothing", () => {
    expect(partialOutcome(K(1000), K(300))).toEqual({ refundMinor: K(300), releaseMinor: K(700) });
    expect(() => partialOutcome(K(1000), K(1000))).toThrow();
    expect(() => partialOutcome(K(1000), 0)).toThrow();
  });
  it("cancellation: seller cancels → full refund; buyer withdraws → reservation fee kept only if agreed", () => {
    expect(cancellationSplit(K(500), K(100), true, "SELLER", true)).toEqual({ toSellerMinor: 0, refundMinor: K(500) });
    expect(cancellationSplit(K(500), K(100), true, "BUYER", true)).toEqual({ toSellerMinor: K(100), refundMinor: K(400) });
    expect(cancellationSplit(K(500), K(100), true, "BUYER", false)).toEqual({ toSellerMinor: 0, refundMinor: K(500) });
  });
});

describe("Territory Partner stream for property (locked share, no parent override)", () => {
  const sched: CommissionSchedule = { id: "s", countryCode: "ZM", effectiveFromMs: 0, effectiveToMs: null, status: "active",
    ratesPct: { marketplace: 10, restaurant: 10, delivery: 10, parcel: 10, courier: 10, advertising: 10, property: 25 }, deductibleCostPct: 0,
    parentOverridePct: 5, parentOverrideEnabled: true, holdDays: 14 } as any;
  it("property_sales revenue maps to the property stream", () => {
    expect(revenueStreams({ source: "property_sales", amountNgwee: K(50_000) }, false)).toEqual({ property: K(50_000) });
    expect(revenueStreams({ source: "property_listing_fee", amountNgwee: K(350) }, false)).toEqual({});
  });
  it("partner earns exactly the locked share; no parent override comes out of property commission", () => {
    const lines = commissionLines({ property: K(50_000) }, sched, { orgId: "org1", territoryId: "t1", hasAccess: true }, { orgId: "org0", territoryId: "t0", hasAccess: true });
    expect(lines).toEqual([expect.objectContaining({ kind: "territory", stream: "property", amountNgwee: K(12_500), ratePct: 25 })]);
  });
});

describe("Growth Network: buyer's referrer share", () => {
  it("property category exists, is valid and is not redeemable on property", () => {
    expect(GROWTH_DEFAULTS.categories.property).toMatchObject({ enabled: true, actors: ["customer"] });
    expect(GROWTH_DEFAULTS.redemption.categories.property).toBe(false);
    expect(growthProblems(GROWTH_DEFAULTS)).toEqual([]);
  });
  it("with the locked override, the direct referrer gets exactly 15% of the commission (no cost deductions)", () => {
    const c = contribution({ revenueNgwee: K(50_000), collectedNgwee: K(50_000), creditFundedNgwee: 0 }, { vatPct: 0, vatInclusive: false, collectionCostPct: 0, variableCostNgwee: 0 });
    expect(c.eligibleNgwee).toBe(K(50_000));
    const rule = { ...GROWTH_DEFAULTS.categories.property, l1Pct: 15, l2Pct: 0 };
    const r = distribute(c.eligibleNgwee, [{ uid: "ref", level: 1, actor: "customer", actorUid: "buyer" }], rule,
      { ...GROWTH_DEFAULTS, allocationCapPct: 15, maxRewardPerTxNgwee: K(7_500), maxDepth: 1 }, new Set(["buyer", "seller"]));
    expect(r.allocations[0]).toMatchObject({ amountNgwee: K(7_500) });
  });
  it("self-referral: a referrer who is a party to the sale gets nothing", () => {
    const rule = { ...GROWTH_DEFAULTS.categories.property, l1Pct: 15, l2Pct: 0 };
    const r = distribute(K(50_000), [{ uid: "seller", level: 1, actor: "customer", actorUid: "buyer" }], rule,
      { ...GROWTH_DEFAULTS, allocationCapPct: 15, maxRewardPerTxNgwee: K(7_500), maxDepth: 1 }, new Set(["buyer", "seller"]));
    expect(r.allocations[0]).toMatchObject({ amountNgwee: 0, skipped: "party_to_transaction" });
  });
});

describe("rentals", () => {
  it("move-in: deposit kept apart from rent", () => {
    const m = moveInCharges(K(8_000), K(16_000), 1);
    expect(m.totalMinor).toBe(K(32_000));
    expect(m.depositMinor).toBe(K(16_000));
    expect(m.rentMinor).toBe(K(16_000));
    expect(m.lines.find((l) => l.key === "deposit")?.refundable).toBe(true);
  });
  it("deposit return: deductions capped at the deposit", () => {
    expect(depositReturn(K(16_000), K(2_000))).toEqual({ toLandlordMinor: K(2_000), toTenantMinor: K(14_000) });
    expect(depositReturn(K(16_000), K(50_000))).toEqual({ toLandlordMinor: K(16_000), toTenantMinor: 0 });
  });
});

describe("listing form, services, search and honesty", () => {
  it("specs depend on the category; other categories' fields are dropped; land units convert", () => {
    const r = cleanSpecs("LAND", { landArea: { value: 1, unit: "acre" }, landUse: "residential", tenure: "Title deed (freehold)", bedrooms: 4 });
    expect(r.problems).toEqual([]);
    expect(r.specs).toEqual({ landArea: { value: 1, unit: "acre", m2: toM2(1, "acre") }, landUse: "Residential", tenure: "Title deed (freehold)" });
    expect(toM2(1, "hectare")).toBe(10_000);
    expect(cleanSpecs("RESIDENTIAL", {}).problems.join(" ")).toMatch(/bedrooms/);
  });
  it("regulated services need a named professional and licence", () => {
    expect(serviceProblems({ kind: "title_transfer", name: "Transfer", pricing: "FIXED", priceMinor: K(1000), provider: "", licence: "", payee: "THIRD_PARTY" }).join(" ")).toMatch(/licen|professional/i);
    expect(serviceProblems({ kind: "photography", name: "Photography", pricing: "FIXED", priceMinor: K(500), provider: "", licence: "", payee: "SELLER" })).toEqual([]);
  });
  it("plain-language search", () => {
    expect(parseQuery("3-bed under K2.5m in Lusaka", ["Lusaka", "Kitwe"])).toMatchObject({ bedroomsMin: 3, priceMax: K(2_500_000), town: "Lusaka", category: "RESIDENTIAL" });
    expect(parseQuery("warehouse to rent in Kitwe", ["Lusaka", "Kitwe"])).toMatchObject({ purpose: "RENT", category: "INDUSTRIAL", town: "Kitwe" });
    expect(parseQuery("land with title deed in Ndola", ["Ndola"])).toMatchObject({ category: "LAND", docsReviewed: true, town: "Ndola" });
  });
  it("search filters and country isolation", () => {
    const v: SearchDoc = { countryCode: "ZM", town: "Lusaka", purpose: "SALE", category: "RESIDENTIAL", priceMinor: K(2_000_000), specs: { bedrooms: 3 }, sellerVerified: true,
      docsReviewed: false, status: "ACTIVE", facilities: ["Borehole"], sellerUid: "s", title: "Family home" };
    expect(matches(v, { countryCode: "ZM", bedroomsMin: 3, priceMax: K(2_500_000), town: "lusaka" })).toBe(true);
    expect(matches(v, { countryCode: "MW" })).toBe(false);
    expect(matches(v, { docsReviewed: true })).toBe(false);
    expect(matches(v, { facilities: ["borehole"] })).toBe(true);
  });
  it("fraud signals and AI honesty", () => {
    const f = fraudSignals({ priceMinor: K(100_000), medianPerM2: K(1_000), sizeM2: 500, text: "WhatsApp me on 0977 123 456", photoHashes: ["a"] },
      { duplicatePhotoOwners: 1, sameAddressOtherSellers: 0, sellerNew: true });
    expect(f.map((x) => x.type).sort()).toEqual(["off_platform_payment", "price_far_below_area", "reused_photos"]);
    expect(honestyProblems("Lovely 3 bedroom home on 1,200 m² plot, title guaranteed", [3, 1200]).join(" ")).toMatch(/guarantee/);
    expect(honestyProblems("Lovely 3 bedroom home with 5 acres", [3]).join(" ")).not.toMatch(/"5"/);
    expect(honestyProblems("Plot of 2500 m²", [1000]).join(" ")).toMatch(/2500/);
  });
  it("calculators are estimates with assumptions shown", () => {
    const i = investment({ priceMinor: K(1_000_000), transferCostPct: 5, professionalMinor: K(20_000), monthlyRentMinor: K(10_000), vacancyPct: 10, maintenancePct: 10, otherAnnualMinor: 0 });
    expect(i.acquisitionMinor).toBe(K(1_070_000));
    expect(i.note).toMatch(/Not a valuation/);
    const a = affordability(K(100_000), K(20_000), K(30_000));
    expect(a).toMatchObject({ months: 3, feasible: true });
    expect(a.parts.reduce((s, p) => s + p.amountMinor, 0)).toBe(K(100_000));
  });
});
