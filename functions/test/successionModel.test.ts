import { describe, expect, it } from "vitest";
import { assignmentAt, candidateSuitable, CRITERIA, handoverProblems, OUTCOMES, riskLevel, TRIGGERS, visibleTo, type HandoverFacts } from "../src/franchise/successionModel";

describe("triggers and outcomes (tests 21, 24–28)", () => {
  it("covers every configured trigger, voluntary and involuntary", () => {
    for (const k of ["non_renewal", "subscription_expired", "voluntary_exit", "breach_termination", "insolvency", "performance", "standards", "authorisation_lost",
      "unable_to_service", "security_fraud_compliance", "central_intervention"]) expect(TRIGGERS).toHaveProperty(k);
    expect(Object.values(TRIGGERS).some((t) => t.voluntary)).toBe(true);
    expect(Object.values(TRIGGERS).some((t) => !t.voluntary)).toBe(true);
  });
  it("has the five central decisions; takeover and supervision need no successor", () => {
    expect(Object.keys(OUTCOMES)).toEqual(["new_partner", "existing_partner", "temporary_operator", "platform_takeover", "central_supervision"]);
    expect(OUTCOMES.platform_takeover).toMatchObject({ operatorType: "platform", needsSuccessor: false });
    expect(OUTCOMES.temporary_operator.operatorType).toBe("temporary");
  });
});

describe("successor suitability (test 23)", () => {
  const pass = (ks: string[]) => Object.fromEntries(ks.map((k) => [k, { result: "pass" as const }]));
  it("a permanent successor must pass every operational criterion", () => {
    const all = pass(Object.keys(CRITERIA));
    expect(candidateSuitable(all, "new_partner").suitable).toBe(true);
    const r = candidateSuitable({ ...all, financial: { result: "fail" } }, "existing_partner");
    expect(r).toEqual({ suitable: false, missing: ["financial"] });
  });
  it("a temporary operator needs KYC, operational capability and compliance", () => {
    expect(candidateSuitable(pass(["kyc", "operational", "compliance"]), "temporary_operator").suitable).toBe(true);
    expect(candidateSuitable(pass(["kyc", "operational", "compliance"]), "new_partner").suitable).toBe(false);
    expect(candidateSuitable(pass(["kyc", "operational"]), "temporary_operator").missing).toEqual(["compliance"]);
  });
});

describe("risk and continuity (stage 2)", () => {
  it("is low when nothing is live, higher with active work and disputes", () => {
    expect(riskLevel({ activeOrders: 0, activeParcels: 0, awaitingSettlement: 0, openDisputes: 0 }).level).toBe("low");
    const m = riskLevel({ activeOrders: 3, activeParcels: 1, awaitingSettlement: 2, openDisputes: 1, subscriptionOutstandingNgwee: 500 });
    expect(m.level).toBe("medium");
    expect(m.reasons.join(" ")).toMatch(/4 active/);
    expect(riskLevel({ activeOrders: 60, activeParcels: 0, awaitingSettlement: 0, openDisputes: 0 }).level).toBe("high");
  });
});

describe("handover approval (stage 5)", () => {
  const now = 1_000_000_000;
  const ok: HandoverFacts = { outcome: "existing_partner", outgoingOrgId: "p1", successorOrgId: "p2", nowMs: now, effectiveAtMs: now + 3_600_000, successorActive: true,
    agreementTerritories: ["t1"], paidOrArrangedTerritories: ["t1"], territoryIds: ["t1"], candidateSuitable: true, plan: "Joint visits to all merchants in week one.",
    obligationsConfirmed: true, obligationsNote: "Two refunds open; outgoing partner owes nothing." };
  it("passes when every check is met", () => expect(handoverProblems(ok)).toEqual([]));
  it("lists every unmet check", () => {
    const p = handoverProblems({ ...ok, effectiveAtMs: now - 3_600_000, successorActive: false, agreementTerritories: [], paidOrArrangedTerritories: [], candidateSuitable: false, plan: "x", obligationsConfirmed: false });
    expect(p.join(" ")).toMatch(/not in the past/);
    expect(p.join(" ")).toMatch(/handover plan/);
    expect(p.join(" ")).toMatch(/obligations/);
    expect(p.join(" ")).toMatch(/suitability/);
    expect(p.join(" ")).toMatch(/approved and active/);
    expect(p.join(" ")).toMatch(/agreement/);
    expect(p.join(" ")).toMatch(/payment arrangement/);
  });
  it("the outgoing partner can't succeed itself", () => expect(handoverProblems({ ...ok, successorOrgId: "p1" }).join(" ")).toMatch(/outgoing/));
  it("platform takeover needs no successor checks", () => expect(handoverProblems({ ...ok, outcome: "platform_takeover", successorOrgId: null, successorActive: false })).toEqual([]));
});

describe("assignment in force and the cut-off (tests 29–30, 37)", () => {
  const a = [
    { id: "a0", territoryId: "t", orgId: null, operatorType: "platform", fromMs: 0, toMs: 100 },
    { id: "a1", territoryId: "t", orgId: "p1", operatorType: "partner", fromMs: 100, toMs: 500 },
    { id: "a2", territoryId: "t", orgId: "p2", operatorType: "partner", fromMs: 500, toMs: null, status: "scheduled" },
    { id: "ax", territoryId: "t", orgId: "p3", operatorType: "partner", fromMs: 300, toMs: null, status: "cancelled" },
  ];
  it("the former operator runs it up to the cut-off and the successor from it", () => {
    expect(assignmentAt(a, 50)?.id).toBe("a0");
    expect(assignmentAt(a, 499)?.id).toBe("a1");
    expect(assignmentAt(a, 500)?.id).toBe("a2");
    expect(assignmentAt(a, 10_000)?.id).toBe("a2");
  });
  it("a cancelled handover never counts", () => expect(assignmentAt(a, 350)?.id).toBe("a1"));
});

describe("record visibility (tests 33–34)", () => {
  it("each partner sees only records stamped with itself", () => {
    expect(visibleTo("p1", { operatorOrgId: "p1" })).toBe(true);
    expect(visibleTo("p2", { operatorOrgId: "p1" })).toBe(false);
    expect(visibleTo("p2", { orgId: "p2" })).toBe(true);
    expect(visibleTo("p1", { operatorOrgId: null })).toBe(false);
  });
});
