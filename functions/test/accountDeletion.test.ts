import { describe, expect, it } from "vitest";
import { DAY, OPEN_WORK, authAction, deletionConfig, filePrefix, isOpen, moneyBlocker, moneyState, tombstone } from "../src/accountDeletion-rules";

const now = Date.UTC(2027, 0, 15);
const work = (coll: string) => OPEN_WORK.find((w) => w.coll === coll)!;

describe("open work", () => {
  it("finished orders don't block; running ones and unknown states do", () => {
    const o = work("orders");
    for (const s of ["COMPLETED", "REFUNDED", "CANCELLED"]) expect(isOpen(o, { state: s }, now)).toBe(false);
    for (const s of ["INITIATED", "ESCROW_LOCKED", "DISPUTED", "SOMETHING_NEW", undefined]) expect(isOpen(o, { state: s }, now)).toBe(true);
  });
  it("a delivered order blocks while a problem can still be reported", () => {
    const o = work("orders"), at = (days: number) => ({ state: "DELIVERED", timeline: { DELIVERED: { toMillis: () => now - days * DAY } } });
    expect(isOpen(o, at(1), now)).toBe(true);
    expect(isOpen(o, at(15), now)).toBe(false);
    expect(isOpen(o, { state: "DELIVERED" }, now)).toBe(true);
  });
  it("collections with an open list block only on it", () => {
    expect(isOpen(work("promotions"), { status: "PENDING_PAYMENT" }, now)).toBe(true);
    expect(isOpen(work("promotions"), { status: "ACTIVE" }, now)).toBe(false);
  });
});

describe("money", () => {
  const b = { availableNgwee: 0, lockedNgwee: 0, minWithdrawalNgwee: 2000, withdrawalActive: false };
  it("is never deleted silently", () => {
    expect(moneyState(b)).toBe("clear");
    expect(moneyState({ ...b, availableNgwee: 2000 })).toBe("withdraw_first");
    expect(moneyState({ ...b, availableNgwee: 1999 })).toBe("small_balance");
    expect(moneyState({ ...b, lockedNgwee: 1 })).toBe("locked");
    expect(moneyState({ ...b, withdrawalActive: true })).toBe("locked");
    expect(moneyBlocker({ ...b, availableNgwee: 123_45 })?.title).toContain("K 123.45");
    expect(moneyBlocker({ ...b, availableNgwee: 5 })).toBeNull();
  });
});

describe("shared sign-in with Mabala", () => {
  it("deletes only a record that is certainly ours", () => {
    expect(authAction({ providerData: [], customClaims: { role: "BUYER", sid: "x" } })).toEqual({ action: "delete" });
    expect(authAction({ providerData: [] })).toEqual({ action: "delete" });
  });
  it("never deletes a Mabala login or changes a Mabala role", () => {
    expect(authAction({ email: "a@example.com", providerData: [{}], customClaims: { role: "owner", tenantId: "t" } })).toEqual({ action: "leave" });
    expect(authAction({ email: "a@example.com", providerData: [{}] })).toEqual({ action: "leave" });
    expect(authAction({ providerData: [], customClaims: { role: "superAdmin" } })).toEqual({ action: "leave" });
    expect(authAction({ providerData: [], customClaims: { role: "BUYER", tenantId: "t" } })).toEqual({ action: "claims", claims: { tenantId: "t" } });
    expect(authAction({ email: "a@example.com", customClaims: { role: "SELLER", admin: "support" } })).toEqual({ action: "claims", claims: { admin: "support" } });
  });
});

describe("files in the shared bucket", () => {
  it("only a full plain ID makes a delete prefix", () => {
    expect(filePrefix("kyc", "0193f0a2-7b1c-4def")).toBe("kyc/0193f0a2-7b1c-4def/");
    for (const id of ["", "a", "../farm-drive", "abcdefgh/..", "undefined?", " abcdefghij"]) expect(() => filePrefix("kyc", id)).toThrow();
    for (const f of ["", "/", "kyc/", "../x"]) expect(() => filePrefix(f, "0193f0a2-7b1c-4def")).toThrow();
  });
});

describe("settings and what is left", () => {
  it("uses the privacy policy's year unless a valid number is set", () => {
    expect(deletionConfig(undefined)).toEqual({ retainDays: 365, coolingDays: 14 });
    expect(deletionConfig({ retainDays: 30, coolingDays: 0 })).toEqual({ retainDays: 30, coolingDays: 14 });
    expect(deletionConfig({ retainDays: -1 })).toEqual({ retainDays: 365, coolingDays: 14 });
    expect(deletionConfig({ retainDays: 0 }).retainDays).toBe(0);
  });
  it("the marker holds nothing about the person", () => {
    const t = tombstone({ role: "SELLER", fullName: "Test Person", msisdn: "+260971234567", countryCode: "ZM", currency: "ZMW", geo: { lat: 1 } }, now);
    expect(JSON.stringify(t)).not.toMatch(/Test Person|260971234567|geo/);
    expect(t).toMatchObject({ accountStatus: "DELETED", role: null, formerRole: "SELLER" });
  });
});
