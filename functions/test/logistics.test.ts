/** Logistics Phases 3–4: roles and scope, approvals, applications, postpaid arithmetic, billing periods, courier pricing, bulk CSV, fleet dispatch. */
import { describe, expect, it } from "vitest";
import { fleetAllows } from "../src/parcels";
import { availableCredit, billingPeriod, canApprove, canAssignLg, canSeeShipment, cleanLogisticsApplication, courierPrice, duplicateLines, invoiceStatus, lgCan, needsApproval, owedDelta, parseBulkCsv,
  type LgMember } from "../src/logistics/model";

const m = (role: any, extra: Partial<LgMember> = {}): LgMember => ({ orgId: "o", uid: `u_${role}`, kind: "corporate", role, status: "active", siteIds: [], departmentIds: [], ...extra });

describe("roles and scope", () => {
  it("permissions follow the role; suspended members have none; API keys only for owners unless granted", () => {
    expect(lgCan(m("booking_officer"), "shipments.book")).toBe(true);
    expect(lgCan(m("booking_officer"), "billing.view")).toBe(false);
    expect(lgCan(m("auditor"), "shipments.book")).toBe(false);
    expect(lgCan(m("finance_officer"), "billing.pay")).toBe(true);
    expect(lgCan(m("account_admin"), "api.manage")).toBe(false);
    expect(lgCan(m("account_admin", { grants: ["api.manage"] }), "api.manage")).toBe(true);
    expect(lgCan(m("account_owner", { status: "suspended" }), "shipments.book")).toBe(false);
  });
  it("shipment visibility: own always; site managers only their sites; org-wide roles everything", () => {
    const s = { bookedBy: "x", siteId: "lsk", departmentId: null };
    expect(canSeeShipment(m("booking_officer", { uid: "x" }), s)).toBe(true);
    expect(canSeeShipment(m("booking_officer"), s)).toBe(false);
    expect(canSeeShipment(m("site_manager", { siteIds: ["lsk"] }), s)).toBe(true);
    expect(canSeeShipment(m("site_manager", { siteIds: ["ndl"] }), s)).toBe(false);
    expect(canSeeShipment(m("auditor"), s)).toBe(true);
  });
  it("approvals: needed above the limit; never self-approved; managers within scope and their own limit", () => {
    expect(needsApproval(m("booking_officer", { limitNgwee: 10_000 }), 12_000)).toBe(true);
    expect(needsApproval(m("booking_officer", { limitNgwee: 10_000 }), 9_000)).toBe(false);
    expect(needsApproval(m("account_admin", { requiresApproval: true }), 1)).toBe(false);
    const r = { bookedBy: "x", siteId: "lsk", departmentId: null, totalNgwee: 50_000 };
    expect(canApprove(m("site_manager", { siteIds: ["lsk"] }), r)).toBe(true);
    expect(canApprove(m("site_manager", { siteIds: ["lsk"], limitNgwee: 20_000 }), r)).toBe(false);
    expect(canApprove(m("site_manager", { siteIds: ["ndl"] }), r)).toBe(false);
    expect(canApprove(m("site_manager", { uid: "x", siteIds: ["lsk"] }), r)).toBe(false);
  });
  it("who can give which role", () => {
    expect(canAssignLg(m("account_admin"), "account_owner", "corporate", { siteIds: [], departmentIds: [] })).toBe(false);
    expect(canAssignLg(m("account_admin"), "finance_officer", "corporate", { siteIds: [], departmentIds: [] })).toBe(true);
    expect(canAssignLg(m("account_admin"), "fleet_manager", "corporate", { siteIds: [], departmentIds: [] })).toBe(false); // courier-only role
    expect(canAssignLg(m("site_manager", { siteIds: ["lsk"], grants: ["members.manage"] }), "booking_officer", "corporate", { siteIds: ["lsk"], departmentIds: [] })).toBe(true);
    expect(canAssignLg(m("site_manager", { siteIds: ["lsk"], grants: ["members.manage"] }), "booking_officer", "corporate", { siteIds: ["ndl"], departmentIds: [] })).toBe(false);
  });
  it("applications are validated", () => {
    expect(cleanLogisticsApplication("bank", {}).problem).toMatch(/corporate account or courier/);
    expect(cleanLogisticsApplication("corporate", { name: "Zed Bank", phone: "0977000000", contactName: "Chanda" }).app).toMatchObject({ kind: "corporate", orgType: "other" });
    expect(cleanLogisticsApplication("courier", { name: "Fast Couriers", phone: "0977000000", contactName: "Bwalya", services: ["express", "nope"] }).app).toMatchObject({ courier: { services: ["express"] } });
  });
});

describe("postpaid", () => {
  it("available credit, signs, invoice status", () => {
    expect(availableCredit({ status: "active", creditLimitNgwee: 100_000, outstandingNgwee: 30_000 })).toBe(70_000);
    expect(availableCredit({ status: "active", creditLimitNgwee: 100_000, outstandingNgwee: 30_000, overdue: true })).toBe(0);
    expect(availableCredit({ status: "suspended", creditLimitNgwee: 100_000, outstandingNgwee: 0 })).toBe(0);
    expect([owedDelta("CHARGE", 500), owedDelta("REVERSAL", 500), owedDelta("PAYMENT", 500), owedDelta("ADJUSTMENT", -200)]).toEqual([500, -500, -500, -200]);
    expect(invoiceStatus({ totalNgwee: 1000, paidNgwee: 0, dueAt: 10 }, 5)).toBe("open");
    expect(invoiceStatus({ totalNgwee: 1000, paidNgwee: 400, dueAt: 10 }, 5)).toBe("partially_paid");
    expect(invoiceStatus({ totalNgwee: 1000, paidNgwee: 400, dueAt: 10 }, 11)).toBe("overdue_partial");
    expect(invoiceStatus({ totalNgwee: 1000, paidNgwee: 1000, dueAt: 10 }, 11)).toBe("paid");
  });
  it("billing periods (Lusaka): months and Monday–Sunday weeks", () => {
    expect(billingPeriod(Date.parse("2026-12-31T23:30:00+02:00"), "monthly")).toEqual({ key: "M2026-12", from: "2026-12-01", to: "2026-12-31" });
    expect(billingPeriod(Date.parse("2026-12-03T10:00:00+02:00"), "weekly")).toEqual({ key: "W2026-11-30", from: "2026-11-30", to: "2026-12-06" });
  });
});

describe("courier pricing and fleets", () => {
  it("customer price never below SeloNaChipa's charge; margins, discounts and fixed prices", () => {
    expect(courierPrice(10_000, { markupPct: 20, minMarginNgwee: 500 })).toEqual({ priceNgwee: 12_000, marginNgwee: 2_000, standardNgwee: 12_000 });
    expect(courierPrice(1_000, { markupPct: 20, minMarginNgwee: 500 }).priceNgwee).toBe(1_500);
    expect(courierPrice(10_000, { markupPct: 20, minMarginNgwee: 0 }, { mode: "discount_pct", value: 10 }).priceNgwee).toBe(10_800);
    expect(courierPrice(10_000, { markupPct: 20, minMarginNgwee: 0 }, { mode: "fixed", value: 8_000 })).toMatchObject({ priceNgwee: 10_000, marginNgwee: 0 });
  });
  it("fleet riders only take their courier's jobs; own-fleet jobs only go to that fleet", () => {
    const fleetRider = { fleetOrgId: "c1" }, publicRider = {};
    expect(fleetAllows(publicRider, {})).toBe(true);
    expect(fleetAllows(fleetRider, {})).toBe(false);
    expect(fleetAllows(fleetRider, { courier: { orgId: "c1", fleetMode: "shared" } })).toBe(true);
    expect(fleetAllows(fleetRider, { courier: { orgId: "c2", fleetMode: "shared" } })).toBe(false);
    expect(fleetAllows(publicRider, { courier: { orgId: "c1", fleetMode: "own" } })).toBe(false);
    expect(fleetAllows(fleetRider, { courier: { orgId: "c1", fleetMode: "own" } })).toBe(true);
    expect(fleetAllows({ fleetOrgId: "c1", fleetExclusive: false }, {})).toBe(true);
  });
});

describe("bulk CSV", () => {
  it("template columns, quoting, limits and duplicates", () => {
    const csv = 'receiver_name,receiver_phone,address,neighbourhood,city,lat,lng,weight_band,description,reference\nMutale,0955123456,"Plot 1, Rd",Kabulonga,Lusaka,,,1–2 kg,Docs,A1\nMutale,0955123456,"Plot 1, Rd",Kabulonga,Lusaka,,,1–2 kg,Docs,A1\nBupe,0966000000,,,,-15.4,28.3,Under 1 kg,Card,B2';
    const r = parseBulkCsv(csv);
    expect(r.rows).toHaveLength(3); expect(r.rows[0]).toMatchObject({ line: 2, address: "Plot 1, Rd", lat: null }); expect(r.rows[2]).toMatchObject({ lat: -15.4, lng: 28.3 });
    expect(duplicateLines(r.rows)).toEqual([{ line: 3, sameAs: 2 }]);
    expect(parseBulkCsv("name,phone\nx,y").problems[0]).toMatch(/receiver_name/);
    expect(parseBulkCsv("receiver_name,receiver_phone,weight_band,description\n" + "a,b,c,d\n".repeat(501)).problems[0]).toMatch(/500/);
  });
});
