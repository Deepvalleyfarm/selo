import { describe, expect, it } from "vitest";
import {
  applyPrecedence, codeProblem, decideAttribution, DEFAULT_PROGRAMME, formatPartnerCode, isPartnerCode, lateClaimProblem, maskPhone, moduleComponents, moduleProblems,
  modulesFromLineIds, newPartnerCode, newStaffSuffix, parsePartnerCode, payerOf, programmeProblems, readProgramme, referralLines,
  type CodeRecord, type Customer, type PartnerState, type ReferralPartner,
} from "../src/franchise/modules";
import { commissionLines, DEFAULT_SCHEDULE, legacyStreams, rateFor, revenueStreams, scheduleProblems, type CommissionSchedule } from "../src/franchise/partnerModel";
import { ruleProblems } from "../src/franchise/model";

const NOW = Date.UTC(2026, 11, 18);
const DAY = 86_400_000;
const SCHED: CommissionSchedule = { ...DEFAULT_SCHEDULE, id: "ZM_c1", effectiveFromMs: 0, countryCode: "ZM" };

describe("business modules", () => {
  it("1 to 5 known modules; Restaurant Operations needs Restaurants", () => {
    expect(moduleProblems([])).toEqual(["Choose at least one business module."]);
    expect(moduleProblems(["logistics"])).toEqual([]);
    expect(moduleProblems(["restaurants", "restaurant_ops", "logistics", "automotive", "real_estate"])).toEqual([]);
    expect(moduleProblems(["restaurant_ops"])[0]).toMatch(/needs the Restaurants module/);
    expect(moduleProblems(["boats"])[0]).toMatch(/Unknown/);
  });
  it("modules come from granted component lines", () => {
    expect(modulesFromLineIds(["t1", "t1~logistics", "t2~automotive", "t2~custom"])).toEqual(["logistics", "automotive"]);
  });
  it("the fee rule preset carries every module with its exact streams; a module with the wrong streams is refused", () => {
    const base = { countryCode: "ZM", currency: "ZMW", effectiveFromMs: NOW, fixedByType: { city: 100 }, byMarketCategory: {}, territoryOverrides: {}, bundles: [], renewalDiscountPct: 0, promo: null } as any;
    expect(ruleProblems({ ...base, components: moduleComponents() })).toEqual([]);
    const wrong = moduleComponents().map((c) => c.id === "automotive" ? { ...c, streams: ["automotive", "marketplace"] } : c) as any;
    expect(ruleProblems({ ...base, components: wrong }).join()).toMatch(/Automotive module must cover exactly/);
    expect(ruleProblems({ ...base, components: moduleComponents().filter((c) => c.id !== "restaurants") }).join()).toMatch(/sold with the Restaurants module/);
  });
});

describe("streams", () => {
  it("restaurant seller fees, rides and vehicle sales have their own streams", () => {
    expect(revenueStreams({ source: "order_collection_fees", amountNgwee: 500 }, true)).toEqual({ restaurant_ops: 500 });
    expect(revenueStreams({ source: "order_rider_fees", amountNgwee: 900, breakdown: { seller_platform_fee: 300 } }, true)).toEqual({ restaurant_ops: 300, delivery: 600 });
    expect(revenueStreams({ source: "order_rider_fees", amountNgwee: 900, breakdown: { seller_platform_fee: 300 } }, false)).toEqual({ marketplace: 300, delivery: 600 });
    expect(revenueStreams({ source: "trip_fees", amountNgwee: 700 }, false)).toEqual({ mobility: 700 });
    expect(revenueStreams({ source: "vehicle_sales", amountNgwee: 9000 }, false)).toEqual({ automotive: 9000 });
  });
  it("a schedule saved before the split pays restaurant_ops at its restaurant rate (no partner loses earnings)", () => {
    const old = { ...SCHED, ratesPct: { marketplace: 20, restaurant: 15, delivery: 20, parcel: 20, courier: 20, advertising: 20 } as any };
    expect(rateFor(old.ratesPct, "restaurant_ops")).toBe(15);
    expect(rateFor(old.ratesPct, "automotive")).toBe(0);
    const l = commissionLines({ restaurant_ops: 1000 }, old, { orgId: "p", territoryId: "t", hasAccess: true, streams: null }, null);
    expect(l[0].amountNgwee).toBe(150);
  });
  it("granted-stream lists saved before the split keep restaurant fees and gain the new base streams", () => {
    expect(legacyStreams(["marketplace", "restaurant"])).toEqual(["marketplace", "restaurant", "restaurant_ops", "mobility", "automotive"]);
    expect(legacyStreams(["parcel", "restaurant_ops"])).toEqual(["parcel", "restaurant_ops"]);
  });
  it("referral rates and the territory keep-share are validated", () => {
    expect(scheduleProblems({ ...SCHED, referralRatesPct: { mobility: 25 }, territoryShareWhenReferredPct: 50 })).toEqual([]);
    expect(scheduleProblems({ ...SCHED, referralRatesPct: { mobility: 55 } }).join()).toMatch(/referral rate must be 0–50/);
    expect(scheduleProblems({ ...SCHED, territoryShareWhenReferredPct: 120 }).join()).toMatch(/0–100%/);
  });
});

describe("partner codes", () => {
  const seq = (xs: number[]) => { let i = 0; return () => xs[i++ % xs.length]; };
  it("P + country + 6 characters, a 2-character staff suffix, never confusable characters", () => {
    const c = newPartnerCode("zm", seq([0, 1, 2, 3, 4, 5]));
    expect(c).toBe("PZM234567");
    expect(isPartnerCode(c)).toBe(true);
    expect(isPartnerCode(c + newStaffSuffix(seq([10, 11])))).toBe(true);
    expect(isPartnerCode("SNMW4K7P")).toBe(false); // Growth Network codes never look like partner codes
    expect(isPartnerCode("PZM0OI1L2")).toBe(false);
    expect(parsePartnerCode("pzm-7kq3xd-a4")).toEqual({ code: "PZM7KQ3XDA4", base: "PZM7KQ3XD", countryCode: "ZM", staffSuffix: "A4" });
    expect(formatPartnerCode("PZM7KQ3XDA4")).toBe("PZM-7KQ3XD-A4");
  });
});

describe("attribution at sign-up (first touch, then permanent)", () => {
  const partner = (orgId: string, x: Partial<PartnerState> = {}): PartnerState => ({ orgId, status: "active", countryCode: "ZM", name: orgId, memberUids: [`${orgId}-owner`], ownerMsisdn: "+260970000001", ...x });
  const codes: Record<string, { code: CodeRecord; partner: PartnerState }> = {
    PZMAAAAAA: { code: { code: "PZMAAAAAA", orgId: "A", staffUid: null, status: "active" }, partner: partner("A") },
    PZMBBBBBB: { code: { code: "PZMBBBBBB", orgId: "B", staffUid: "agent1", status: "active" }, partner: partner("B") },
    PZMSSSSSS: { code: { code: "PZMSSSSSS", orgId: "S", staffUid: null, status: "active" }, partner: partner("S", { status: "suspended" }) },
    PZMOLDOLD: { code: { code: "PZMOLDOLD", orgId: "A", staffUid: null, status: "retiring", validUntilMs: NOW - 1 }, partner: partner("A") },
    PMWCCCCCC: { code: { code: "PMWCCCCCC", orgId: "C", staffUid: null, status: "active" }, partner: partner("C", { countryCode: "MW" }) },
  };
  const look = (c: string) => codes[c] ?? { code: null, partner: null };
  const me: Customer = { uid: "u1", countryCode: "ZM", msisdn: "+260971111111", idNumber: "111111/11/1", wallet: null };

  it("a code typed at sign-up beats a link opened earlier from another partner", () => {
    const d = decideAttribution([{ kind: "link", code: "PZMBBBBBB", atMs: NOW - DAY }, { kind: "code", code: "PZMAAAAAA", atMs: NOW }], look, me, NOW, 7);
    expect(d).toMatchObject({ linked: true, orgId: "A", method: "code", status: "active" });
  });
  it("the latest link inside the window counts; an older one is ignored; the staff member is recorded", () => {
    const d = decideAttribution([{ kind: "link", code: "PZMAAAAAA", atMs: NOW - 9 * DAY }, { kind: "link", code: "PZMBBBBBB", atMs: NOW - 2 * DAY }], look, me, NOW, 7);
    expect(d).toMatchObject({ linked: true, orgId: "B", method: "link", staffUid: "agent1" });
  });
  it("suspended partner, other country, rotated code past grace, self-referral and unknown codes never link", () => {
    for (const code of ["PZMSSSSSS", "PMWCCCCCC", "PZMOLDOLD", "PZMZZZZZZ"]) expect(decideAttribution([{ kind: "code", code, atMs: NOW }], look, me, NOW, 7).linked).toBe(false);
    expect(codeProblem(codes.PZMAAAAAA.code, codes.PZMAAAAAA.partner, { ...me, uid: "A-owner" }, NOW)).toBe("self_referral");
    expect(codeProblem(codes.PZMAAAAAA.code, codes.PZMAAAAAA.partner, { ...me, msisdn: "+260970000001" }, NOW)).toBe("self_referral");
    const d = decideAttribution([{ kind: "code", code: "PZMSSSSSS", atMs: NOW }, { kind: "link", code: "PZMAAAAAA", atMs: NOW - DAY }], look, me, NOW, 7);
    expect(d).toMatchObject({ linked: true, orgId: "A", ignored: [{ code: "PZMSSSSSS", reason: "partner_not_active" }] });
  });
  it("a wallet shared with the partner links for review, not for commission", () => {
    const cs = { ...codes, PZMAAAAAA: { ...codes.PZMAAAAAA, partner: partner("A", { wallet: "+260975555555" }) } };
    const d = decideAttribution([{ kind: "code", code: "PZMAAAAAA", atMs: NOW }], (c) => cs[c] ?? { code: null, partner: null }, { ...me, wallet: "+260975555555" }, NOW, 7);
    expect(d).toMatchObject({ linked: true, status: "review", reviewReason: "shared_wallet_with_partner" });
  });
  it("a late code is allowed only within the window, before a first transaction, and never on a linked account", () => {
    const base = { createdMs: NOW - 10 * 3_600_000, nowMs: NOW, hours: 72, alreadyLinked: false, hasTransaction: false };
    expect(lateClaimProblem(base)).toBeNull();
    expect(lateClaimProblem({ ...base, hasTransaction: true })).toMatch(/first transaction/);
    expect(lateClaimProblem({ ...base, createdMs: NOW - 73 * 3_600_000 })).toMatch(/72 hours/);
    expect(lateClaimProblem({ ...base, alreadyLinked: true })).toMatch(/already connected/);
  });
  it("programme switches default off; commission needs attribution", () => {
    expect(readProgramme(undefined)).toEqual(DEFAULT_PROGRAMME);
    expect(programmeProblems({ ...DEFAULT_PROGRAMME, commissionEnabled: true })).toEqual(["Switch on attribution before referral commission."]);
  });
});

describe("referral commission and precedence", () => {
  const active = (orgId: string, streams: any = null): ReferralPartner => ({ orgId, active: true, countryCode: "ZM", streams });
  const base = { countryCode: "ZM", schedule: { ...SCHED, referralRatesPct: { delivery: 25 } }, atMs: NOW };
  it("each fee goes to the partner of the customer who pays it", () => {
    expect(payerOf("order_fees", "marketplace")).toBe("buyer");
    expect(payerOf("order_rider_fees", "delivery")).toBe("rider");
    expect(payerOf("order_rider_fees", "marketplace")).toBe("seller");
    expect(payerOf("trip_fees", "mobility")).toBe("driver");
    const lines = referralLines({ ...base, source: "order_rider_fees", streams: { marketplace: 1000, delivery: 2000 }, parties: { buyer: "b", seller: "s", rider: "r" },
      links: { s: { orgId: "B", status: "active", sinceMs: 0 }, r: { orgId: "A", status: "active", sinceMs: 0 } }, partners: { A: active("A"), B: active("B") } });
    expect(lines.map((l) => [l.stream, l.orgId, l.customerUid, l.ratePct, l.amountNgwee])).toEqual([["marketplace", "B", "s", 20, 200], ["delivery", "A", "r", 25, 500]]);
  });
  it("no line without the module, for a link under review, a link that starts later, an inactive partner or another country", () => {
    const run = (link: any, partner: ReferralPartner) => referralLines({ ...base, source: "trip_fees", streams: { mobility: 1000 }, parties: { driver: "d" }, links: { d: link }, partners: { A: partner } });
    expect(run({ orgId: "A", status: "active", sinceMs: 0 }, active("A", ["automotive"]))).toEqual([]);
    expect(run({ orgId: "A", status: "active", sinceMs: 0 }, active("A", ["mobility", "delivery"]))).toHaveLength(1);
    expect(run({ orgId: "A", status: "review", sinceMs: 0 }, active("A"))).toEqual([]);
    expect(run({ orgId: "A", status: "active", sinceMs: NOW + 1 }, active("A"))).toEqual([]);
    expect(run({ orgId: "A", status: "active", sinceMs: 0 }, { ...active("A"), active: false })).toEqual([]);
    expect(run({ orgId: "A", status: "active", sinceMs: 0 }, { ...active("A"), countryCode: "MW" })).toEqual([]);
  });
  it("property sales use the share locked on the sale", () => {
    const l = referralLines({ ...base, source: "property_sales", streams: { property: 10_000 }, parties: { seller: "s" }, links: { s: { orgId: "A", status: "active", sinceMs: 0 } },
      partners: { A: active("A") }, propertySharePct: 30 });
    expect(l[0]).toMatchObject({ stream: "property", ratePct: 30, amountNgwee: 3000 });
  });
  it("one share per line: referral beats territory; the territory partner keeps only its configured share; same partner is paid once", () => {
    const territory = commissionLines({ marketplace: 1000, delivery: 1000 }, SCHED, { orgId: "T", territoryId: "z", hasAccess: true, streams: null },
      { orgId: "P", territoryId: "c", hasAccess: true, streams: null });
    const referral = referralLines({ ...base, source: "order_rider_fees", streams: { marketplace: 1000 }, parties: { seller: "s" }, links: { s: { orgId: "A", status: "active", sinceMs: 0 } }, partners: { A: active("A") } });
    const none = applyPrecedence(territory, referral, 0);
    expect(none.map((l) => [l.kind, l.stream, l.orgId, l.amountNgwee])).toEqual([["parent_override", "marketplace", "P", 100], ["territory", "delivery", "T", 200], ["parent_override", "delivery", "P", 100]]);
    const half = applyPrecedence(territory, referral, 50);
    expect(half.find((l) => l.kind === "territory" && l.stream === "marketplace")).toMatchObject({ orgId: "T", amountNgwee: 100, reducedFromNgwee: 200, reducedForOrgId: "A" });
    const same = applyPrecedence(territory, referral.map((r) => ({ ...r, orgId: "T" })), 50);
    expect(same.some((l) => l.kind === "territory" && l.stream === "marketplace")).toBe(false);
  });
  it("phones are masked for partners", () => { expect(maskPhone("+260971234567")).toBe("••••••••••567"); });
});
