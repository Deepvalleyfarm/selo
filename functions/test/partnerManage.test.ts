import { describe, expect, it } from "vitest";
import { manageDecision, moduleForRole, segmentOfRole, shareSummary, type ManageInput } from "../src/franchise/partnerManage";

const base = (o: Partial<ManageInput> = {}, c: Partial<ManageInput["customer"]> = {}): ManageInput => ({
  staffRole: "owner", programmeOn: true, operating: true, heldModules: ["logistics"], self: false, orgId: "org1",
  ...o, customer: { role: "RIDER", kycStatus: "SUBMITTED", accountStatus: "ACTIVE", ...c } });

describe("partners managing their customers", () => {
  it("files customers by role and knows which module covers them", () => {
    expect(segmentOfRole("RIDER")).toBe("rider");
    expect(segmentOfRole("seller")).toBe("seller");
    expect(segmentOfRole(undefined)).toBe("buyer");
    expect(moduleForRole("RIDER")).toBe("logistics");
    expect(moduleForRole("RESTAURANT")).toBe("restaurants");
    expect(moduleForRole("SELLER")).toBeNull();
  });
  it("owner can verify, reject, ask for documents and suspend a rider in the Logistics module", () => {
    expect(manageDecision(base()).actions.sort()).toEqual(["kyc_approve", "kyc_reject", "kyc_request_documents", "suspend"]);
  });
  it("nothing while the country switch is off, without operating access, or for the wrong module", () => {
    expect(manageDecision(base({ programmeOn: false })).actions).toEqual([]);
    expect(manageDecision(base({ operating: false })).reason).toMatch(/subscription/);
    const r = manageDecision(base({ heldModules: ["automotive"] }));
    expect(r.actions).toEqual([]); expect(r.reason).toMatch(/Logistics module/);
    expect(manageDecision(base({ heldModules: null })).actions.length).toBeGreaterThan(0);
  });
  it("support only asks for documents; field agents and finance only view", () => {
    expect(manageDecision(base({ staffRole: "support" })).actions).toEqual(["kyc_request_documents"]);
    expect(manageDecision(base({ staffRole: "field_agent" })).actions).toEqual([]);
    expect(manageDecision(base({ staffRole: "finance" })).actions).toEqual([]);
  });
  it("never overrides SeloNaChipa compliance, and only reactivates its own suspensions", () => {
    const platform = manageDecision(base({}, { kycStatus: "REJECTED", kycDecidedBy: "compliance@selonachipa.com" }));
    expect(platform.actions).toEqual(["suspend"]);
    expect(manageDecision(base({}, { kycStatus: "REJECTED", kycDecidedBy: "partner:X", kycDecidedByPartnerOrgId: "org1" })).actions).toContain("kyc_approve");
    expect(manageDecision(base({}, { accountStatus: "SUSPENDED", suspendedByPartnerOrgId: "org1" })).actions).toContain("reactivate");
    expect(manageDecision(base({}, { accountStatus: "SUSPENDED", suspendedByPartnerOrgId: null })).actions).not.toContain("reactivate");
  });
  it("buyers need no KYC but can be suspended; nobody changes their own account", () => {
    expect(manageDecision(base({}, { role: "BUYER", kycStatus: "NOT_REQUIRED" })).actions).toEqual(["suspend"]);
    expect(manageDecision(base({ self: true })).actions).toEqual([]);
  });
  it("splits revenue between the partner and the platform", () => {
    const s = shareSummary([
      { kind: "territory", revenueId: "r1", qualifyingNgwee: 10_000, amountNgwee: 2_000 },
      { kind: "referral", revenueId: "r1", qualifyingNgwee: 10_000, amountNgwee: 500 },
      { kind: "territory", revenueId: "r2", qualifyingNgwee: 5_000, amountNgwee: 1_000 },
      { kind: "reversal", revenueId: "r2", amountNgwee: -1_000 },
    ]);
    expect(s).toEqual({ transactions: 2, platformRevenueNgwee: 15_000, partnerShareNgwee: 3_500, platformShareNgwee: 11_500, reversedNgwee: 1_000 });
  });
});
