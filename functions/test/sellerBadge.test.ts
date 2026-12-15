import { describe, expect, it } from "vitest";
import * as B from "../src/sellerBadge-rules";

const NOW = Date.UTC(2026, 11, 12);
const full: B.Application = { entity: "INDIVIDUAL", legalName: "Bupe Mwanza", idNumber: "123456/10/1", physicalAddress: "Plot 4, Soweto Market", town: "Lusaka",
  docs: { idFront: "kyc/u/id.jpg", selfie: "kyc/u/s.jpg", proofOfAddress: "kyc/u/poa.jpg" }, licenceNotApplicable: true };

describe("blue tick rules", () => {
  it("never opens without a fee", () => {
    expect(B.countryBadge({ countries: { ZM: { open: true, feeMinor: 0 } } }, "ZM").open).toBe(false);
    expect(B.countryBadge({ countries: { ZM: { open: true, feeMinor: 50000 } } }, "ZM")).toMatchObject({ open: true, feeMinor: 50000, validityDays: 365, reviewDaysMin: 1, reviewDaysMax: 7 });
    expect(B.countryBadge(undefined, "ZM").open).toBe(false);
    expect(B.configProblems({ open: true, feeMinor: 0 })).not.toEqual([]);
    expect(B.configProblems({ open: true, feeMinor: 50000, validityDays: 365, reviewDaysMin: 1, reviewDaysMax: 7 })).toEqual([]);
    expect(B.configProblems({ reviewDaysMin: 8, reviewDaysMax: 7 })).not.toEqual([]);
  });
  it("shows the tick only while paid, or the old KYC tick while the programme is closed", () => {
    expect(B.tickOn({ blueTick: { untilMs: NOW + 1 } }, true, NOW)).toBe(true);
    expect(B.tickOn({ blueTick: { untilMs: NOW - 1 }, kycStatus: "VERIFIED" }, true, NOW)).toBe(false);
    expect(B.tickOn({ kycStatus: "VERIFIED" }, false, NOW)).toBe(true);
    expect(B.tickOn({ kycStatus: "VERIFIED" }, true, NOW)).toBe(false);
    expect(B.tickOn(undefined, false, NOW)).toBe(false);
  });
  it("tick state, renewal window and extension from the current expiry", () => {
    expect(B.tickState(null, NOW).state).toBe("NONE");
    expect(B.tickState(NOW + 100 * B.DAY, NOW)).toMatchObject({ state: "ACTIVE", daysLeft: 100 });
    expect(B.tickState(NOW + 10 * B.DAY, NOW).state).toBe("EXPIRING");
    expect(B.tickState(NOW - 1, NOW).state).toBe("EXPIRED");
    expect(B.extendTick(NOW + 10 * B.DAY, NOW, 365)).toBe(NOW + 375 * B.DAY);
    expect(B.extendTick(NOW - 5 * B.DAY, NOW, 365)).toBe(NOW + 365 * B.DAY);
  });
  it("who can edit and resubmit", () => {
    expect(B.canEdit(undefined, null, NOW).ok).toBe(true);
    expect(B.canEdit("IN_REVIEW", null, NOW).ok).toBe(false);
    expect(B.canEdit("PAYMENT_PENDING", null, NOW).ok).toBe(false);
    expect(B.canEdit("INFO_REQUIRED", null, NOW).ok).toBe(true);
    expect(B.canEdit("APPROVED", NOW + 100 * B.DAY, NOW).ok).toBe(false);
    expect(B.canEdit("APPROVED", NOW + 20 * B.DAY, NOW).ok).toBe(true);
    expect(B.canEdit("REJECTED", null, NOW).ok).toBe(true);
  });
  it("enhanced KYC: individuals and businesses", () => {
    expect(B.missingItems(full)).toEqual([]);
    expect(B.missingItems({ ...full, docs: { ...full.docs, proofOfAddress: undefined } }).join()).toMatch(/proof of address/);
    expect(B.missingItems({ ...full, licenceNotApplicable: false }).join()).toMatch(/licence or certification/);
    expect(B.missingItems({ ...full, licenceNotApplicable: false, docs: { ...full.docs, certificate: "kyc/u/c.pdf" } })).toEqual([]);
    const biz: B.Application = { ...full, entity: "BUSINESS" };
    const m = B.missingItems(biz).join();
    expect(m).toMatch(/registration number/); expect(m).toMatch(/certificate of registration/); expect(m).toMatch(/directors/);
    const dirs = { ...biz, registrationNumber: "120190012345", docs: { ...full.docs, registration: "kyc/u/r.pdf" }, directors: [{ name: "Bupe Mwanza", idDoc: "kyc/u/d1.jpg" }, { name: "Chanda Mwanza" }] };
    expect(B.missingItems(dirs).join()).toMatch(/each director's ID/);
    expect(B.missingItems({ ...dirs, directors: [{ name: "Bupe Mwanza", idDoc: "kyc/u/d1.jpg" }] })).toEqual([]);
  });
  it("reminders 30/7/1 days before expiry, each once", () => {
    expect(B.reminderDue(NOW + 40 * B.DAY, NOW)).toBe(null);
    expect(B.reminderDue(NOW + 25 * B.DAY, NOW)).toBe(30);
    expect(B.reminderDue(NOW + 5 * B.DAY, NOW, [30])).toBe(7);
    expect(B.reminderDue(NOW + 5 * B.DAY, NOW, [30, 7])).toBe(null);
    expect(B.reminderDue(NOW + B.DAY / 2, NOW, [30, 7])).toBe(1);
    expect(B.reminderDue(NOW - 1, NOW)).toBe(null);
  });
});

describe("conversion report (verified vs unverified)", () => {
  const r = (verified: boolean, byAgent: boolean, views: number, orders: number, carts = 0): B.ConvRow => ({ verified, byAgent, views, taps: views / 10, carts, enquiries: 0, orders });
  it("computes per-view rates and lift; null lift without data", () => {
    const rep = B.conversionReport([r(true, false, 100, 4, 8), r(true, true, 100, 2), r(false, false, 200, 3), r(false, true, 0, 0)]);
    expect(rep.verified.listings).toBe(2); expect(rep.verified.orderRate).toBe(0.03); expect(rep.unverified.orderRate).toBe(0.015);
    expect(rep.lift.order).toBe(2); expect(rep.lift.enquiry).toBe(null);
    expect(rep.agentVerified.listings).toBe(1); expect(rep.agentUnverified.views).toBe(0);
    expect(B.conversionReport([]).lift.order).toBe(null);
  });
});
