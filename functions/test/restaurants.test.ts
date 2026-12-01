/** Restaurant enterprise Phase 2: subdomain names, host resolution, edge signatures, roles, contracts, applications. */
import { describe, expect, it } from "vitest";
import {
  can, canAssign, canMove, cleanApplication, cleanContract, contractOn, edgeSignature, hostSlug, permissions, slugProblem,
  slugSuggestions, slugify, verifyEdge, type Membership,
} from "../src/restaurants/model";

describe("headquarters subdomain names", () => {
  it("makes a clean name from the brand", () => {
    expect(slugify("Crunchy King Ltd.")).toBe("crunchyking");
    expect(slugify("Hungry Lion Zambia Limited")).toBe("hungrylion");
    expect(slugify("Café Délice")).toBe("cafedelice");
  });
  it("refuses reserved, protected and malformed names", () => {
    expect(slugProblem("crunchyking")).toBeNull();
    expect(slugProblem("kfc-lusaka")).toBeNull();
    for (const bad of ["www", "admin", "merchant", "api", "selonachipa", "mabala"]) expect(slugProblem(bad)).toMatch(/reserved/);
    for (const bad of ["ab", "-kfc", "kfc-", "KFC", "k f c", "xn--abc", "a".repeat(41)]) expect(slugProblem(bad)).not.toBeNull();
    expect(slugProblem("kfc", ["KFC"])).toMatch(/protected/);
  });
  it("suggests valid alternatives", () => {
    const s = slugSuggestions("crunchyking", "Lusaka");
    expect(s).toContain("crunchyking-lusaka"); expect(s.every((x) => slugProblem(x) === null)).toBe(true);
  });
});

describe("host → tenant", () => {
  const base = "selonachipa.com";
  it("takes exactly one label under the base domain", () => {
    expect(hostSlug("crunchyking.selonachipa.com", base)).toBe("crunchyking");
    expect(hostSlug("CrunchyKing.SeloNaChipa.com:443", base)).toBe("crunchyking");
    expect(hostSlug("crunchyking.selonachipa.com.", base)).toBe("crunchyking");
  });
  it("never resolves the bare domain, platform hosts, deeper names or look-alikes", () => {
    for (const h of ["selonachipa.com", "www.selonachipa.com", "merchant.selonachipa.com", "a.b.selonachipa.com",
      "crunchyking.selonachipa.com.evil.io", "crunchykingselonachipa.com", "evilselonachipa.com", "10.0.0.1", "", null, undefined])
      expect(hostSlug(h as any, base)).toBeNull();
  });
});

describe("signed edge header from the Cloudflare Worker", () => {
  const secret = "s3cret", now = 1_800_000_000_000;
  it("accepts a fresh, correct signature", () => {
    expect(verifyEdge("kfc.selonachipa.com", now, edgeSignature("kfc.selonachipa.com", now, secret), secret, now + 1000)).toBe(true);
  });
  it("refuses forged, swapped-host, stale or missing signatures", () => {
    const sig = edgeSignature("kfc.selonachipa.com", now, secret);
    expect(verifyEdge("crunchyking.selonachipa.com", now, sig, secret, now)).toBe(false);
    expect(verifyEdge("kfc.selonachipa.com", now, edgeSignature("kfc.selonachipa.com", now, "other"), secret, now)).toBe(false);
    expect(verifyEdge("kfc.selonachipa.com", now, sig, secret, now + 6 * 60_000)).toBe(false);
    expect(verifyEdge("kfc.selonachipa.com", now, undefined, secret, now)).toBe(false);
    expect(verifyEdge("kfc.selonachipa.com", now, sig, "", now)).toBe(false);
  });
});

describe("roles and permissions", () => {
  const m = (role: any, extra: Partial<Membership> = {}): Membership => ({ orgId: "o", uid: "u", role, status: "active", ...extra });
  it("follows the brief's examples", () => {
    expect(can(m("cashier", { branchIds: ["b1"] }), "orders.process", "b1")).toBe(true);
    expect(can(m("cashier", { branchIds: ["b1"] }), "settlement.details")).toBe(false);
    expect(can(m("kitchen", { branchIds: ["b1"] }), "kitchen.update", "b1")).toBe(true);
    expect(can(m("kitchen", { branchIds: ["b1"] }), "finance.view")).toBe(false);
    expect(can(m("accountant", { branchIds: ["b1"] }), "finance.reconcile", "b1")).toBe(true);
    expect(can(m("accountant", { branchIds: ["b1"] }), "menu.price")).toBe(false);
    expect(can(m("corporate_admin"), "menu.price", "any-branch")).toBe(true);
  });
  it("keeps branch staff inside their branches", () => {
    expect(can(m("branch_manager", { branchIds: ["b1"] }), "orders.process", "b2")).toBe(false);
    expect(can(m("branch_manager", { branchIds: ["b1"] }), "orders.process", "b1")).toBe(true);
  });
  it("applies grants and revokes, but only the owner holds settlement details unless granted", () => {
    expect(permissions(m("cashier", { grants: ["reports.view"] })).has("reports.view")).toBe(true);
    expect(permissions(m("branch_manager", { revokes: ["staff.manage"] })).has("staff.manage")).toBe(false);
    expect(permissions(m("corporate_admin")).has("settlement.details")).toBe(false);
    expect(permissions(m("finance_admin")).has("settlement.details")).toBe(false);
    expect(permissions(m("finance_admin", { grants: ["settlement.details"] })).has("settlement.details")).toBe(true);
    expect(permissions(m("owner")).has("settlement.details")).toBe(true);
    expect(permissions(m("owner", { status: "suspended" })).size).toBe(0);
  });
  it("limits who can give which role", () => {
    expect(canAssign(m("owner"), "owner", [])).toBe(true);
    expect(canAssign(m("corporate_admin"), "owner", [])).toBe(false);
    expect(canAssign(m("corporate_admin"), "finance_admin", [])).toBe(true);
    const bm = m("branch_manager", { branchIds: ["b1"] });
    expect(canAssign(bm, "cashier", ["b1"])).toBe(true);
    expect(canAssign(bm, "cashier", ["b2"])).toBe(false);
    expect(canAssign(bm, "branch_manager", ["b1"])).toBe(false);
    expect(canAssign(bm, "finance_admin", [])).toBe(false);
    expect(canAssign(m("cashier", { branchIds: ["b1"] }), "kitchen", ["b1"])).toBe(false);
  });
});

describe("contracts per restaurant", () => {
  it("cleans and validates rates", () => {
    const c = cleanContract({ commissionPct: 12.5, processingFeePct: 2, effectiveFrom: "2027-01-01" });
    expect(c).toMatchObject({ commissionPct: 12.5, processingFeePct: 2, processingFeeParty: "restaurant", deliveryFeeParty: "customer", settlementSchedule: "weekly" });
    expect(() => cleanContract({ commissionPct: 80, processingFeePct: 2, effectiveFrom: "2027-01-01" })).toThrow(/commissionPct/);
    expect(() => cleanContract({ commissionPct: 10, processingFeePct: 2, effectiveFrom: "soon" })).toThrow(/effectiveFrom/);
    expect(() => cleanContract({ commissionPct: 10, processingFeePct: 2, effectiveFrom: "2027-01-01", deliveryFeeParty: "rider" })).toThrow(/deliveryFeeParty/);
  });
  it("picks the version in force on a day", () => {
    const cs = [{ effectiveFrom: "2027-01-01", v: 1 }, { effectiveFrom: "2027-03-01", v: 2 }, { effectiveFrom: "2027-06-01", v: 3 }];
    expect(contractOn(cs, "2026-12-31")).toBeNull();
    expect(contractOn(cs, "2027-03-01")?.v).toBe(2);
    expect(contractOn(cs, "2027-05-31")?.v).toBe(2);
    expect(contractOn(cs, "2028-01-01")?.v).toBe(3);
  });
});

describe("restaurant application", () => {
  const good = { ownership: "independent", brandName: "Crunchy  King", registeredName: "Crunchy King Ltd", category: "Fast food",
    contactPhone: "0971234567", email: "Hello@Crunchy.ZM", address: "Cairo Road, Plot 12", city: "Lusaka", lat: -15.4, lng: 28.28,
    colours: { primary: "ff0000" }, serviceModes: ["delivery", "collection", "delivery"], hours: { mon: { open: "08:00", close: "22:00" } } };
  it("accepts a complete application and tidies it", () => {
    const r = cleanApplication(good);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.value.brandName).toBe("Crunchy King"); expect(r.value.email).toBe("hello@crunchy.zm"); expect(r.value.colours.primary).toBe("#FF0000");
      expect(r.value.serviceModes).toEqual(["delivery", "collection"]); expect(r.value.hours.tue).toBeNull(); expect(r.value.branchName).toBe("Lusaka"); }
  });
  it("explains what's missing", () => {
    const bad = (patch: Record<string, unknown>) => { const r = cleanApplication({ ...good, ...patch }); return r.ok ? null : r.error; };
    expect(bad({ brandName: "" })).toMatch(/brand name/);
    expect(bad({ ownership: "corporate" })).toMatch(/PACRA/);
    expect(bad({ ownership: "corporate", pacraNumber: "120190012345" })).toBeNull();
    expect(bad({ tpin: "123" })).toMatch(/TPIN/);
    expect(bad({ email: "nope" })).toMatch(/email/);
    expect(bad({ serviceModes: [] })).toMatch(/delivery, collection/);
    expect(bad({ hours: { mon: { open: "25:00", close: "22:00" } } })).toMatch(/hours/);
    expect(bad({ hours: {} })).toMatch(/at least one day/);
    expect(bad({ category: "Shoes" })).toMatch(/category/);
  });
  it("only allows the documented status moves", () => {
    expect(canMove("pending_review", "active")).toBe(true);
    expect(canMove("rejected", "pending_review")).toBe(true);
    expect(canMove("active", "pending_review")).toBe(false);
    expect(canMove("suspended", "active")).toBe(true);
    expect(canMove("draft", "active")).toBe(false);
  });
});
