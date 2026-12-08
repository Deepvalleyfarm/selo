/**
 * Franchise Phase 7 on the Firestore emulator — controlled succession and platform takeover, acceptance tests 21–40.
 * Uses its own test country (XS) so it can run alongside the Phase 4–6 suites.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let F: typeof import("../src/franchise/admin");
let PT: typeof import("../src/franchise/partners");
let C: typeof import("../src/franchise/commissions");
let SU: typeof import("../src/franchise/succession");
const T = Date.now().toString(36);
const HOUR = 3_600_000;
const CC = "XS";
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const as = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const SA = (data: Record<string, unknown> = {}) => as("super_admin", data);
const user = (uid: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid, token: { auth_time: Math.floor(Date.now() / 1000) - 10 } }, rawRequest: { ip: "10.0.0.2", headers: {} } });
const geo = { A: { lat: -11.5, lng: 26.5 }, B: { lat: -12.5, lng: 27.5 }, C: { lat: -13.5, lng: 28.5 } } as const;
const tid = (k: string) => `ter_s${k.toLowerCase()}-${T}`;
const P = { p1: `sp1_${T}`, p2: `sp2_${T}`, p3: `sp3_${T}` };
const O = { p1: `so1_${T}`, p2: `so2_${T}`, p3: `so3_${T}` };
const S: Record<string, any> = {};
const good = { kyc: { result: "pass" }, financial: { result: "pass" }, operational: { result: "pass" }, experience: { result: "pass" }, staffing: { result: "pass" },
  compliance: { result: "pass" }, history: { result: "pass" }, subscription: { result: "pending" }, agreement: { result: "pending" } };
const handover = (extra: Record<string, unknown> = {}) => ({ plan: "Joint merchant visits in week one; rider briefing at the depot; support line forwarded.",
  obligationsConfirmed: true, obligationsNote: "Outgoing partner has no unpaid subscription; two refunds pending on the platform.", handoverNotes: "Keys and contact lists handed over.",
  evidence: ["handover-plan.pdf"], ...extra });
const caseDoc = async (id: string) => (await db.doc(`successionCases/${id}`).get()).data()!;
const rev = async (id: string, orderId: string, amount: number) => { await db.doc(`platformRevenue/${id}`).set({ source: "order_fees", orderId, amountNgwee: amount }); return (await db.doc(`platformRevenue/${id}`).get()).data()!; };
const order = (id: string, at: { lat: number; lng: number }, state = "COMPLETED") => db.doc(`orders/${id}`).set({ state, pickupGeo: at, totalNgwee: 50_000 });

async function partner(key: keyof typeof P, territories: string[], agreementStatus = "ACTIVE") {
  await db.doc(`users/${O[key]}`).set({ fullName: `Owner ${key}`, msisdn: `+26096${String(Date.now() % 1e6).padStart(6, "0")}${key.slice(1)}`, role: "BUYER" });
  await db.doc(`orgs/${P[key]}`).set({ kind: "territory_partner", name: `Partner ${key.toUpperCase()} ${T}`, legalName: `Partner ${key} Ltd`, countryCode: CC, ownerUid: O[key], status: "active" });
  await db.doc(`orgMembers/${P[key]}_${O[key]}`).set({ orgId: P[key], uid: O[key], kind: "territory_partner", role: "owner", territoryIds: [], status: "active" });
  await db.doc(`franchiseAgreements/agr_${key}_${T}`).set({ partnerOrgId: P[key], territoryIds: territories, status: agreementStatus, issuedAtMs: Date.now() });
}
const sub = (key: keyof typeof P, territories: string[], extra: Record<string, unknown> = {}) =>
  db.doc(`franchiseSubscriptions/sub_${key}_${T}`).set({ partnerOrgId: P[key], territoryIds: territories, countryCode: CC, status: "ACTIVE", annualNgwee: 1_000_000, paidNgwee: 1_000_000, ...extra });

beforeAll(async () => {
  db = (await import("../src/config")).db;
  F = await import("../src/franchise/admin");
  PT = await import("../src/franchise/partners");
  C = await import("../src/franchise/commissions");
  SU = await import("../src/franchise/succession");
  const prov = `sprov${T}`;
  await db.doc(`geoProvinces/${prov}`).set({ name: "Succession Province", slug: prov, countryCode: CC, centroid: geo.A, isActive: true });
  for (const k of ["A", "B", "C"] as const) {
    await db.doc(`geoCities/scity${k}${T}`).set({ provinceId: prov, name: `S City ${k}`, slug: `scity${k}${T}`, centroid: geo[k], radiusM: 15000, defaultZoom: 12, isActive: true });
    await db.doc(`zones/szone${k}${T}`).set({ cityId: `scity${k}${T}`, name: `S Zone ${k}`, slug: `szone${k}${T}`, type: "suburb", centroid: geo[k], radiusM: 2000, isActive: true });
  }
  await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
  await call(F.admin_country_save, SA({ code: CC, name: "Successland", currency: "ZMW", timezone: "Africa/Lusaka", tax: { mode: "none", ratePct: 0 },
    policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [30, 7] } }));
  for (const k of ["A", "B", "C"]) await call(F.admin_territory_save, SA({ name: `S${k}-${T}`, slug: `s${k.toLowerCase()}-${T}`, type: "city", countryCode: CC, areaIds: [`city:scity${k}${T}`], marketCategory: "M", exclusive: true }));
  await call(C.admin_commissionSchedule_save, SA({ countryCode: CC, useRecommended: true }));
  await partner("p1", [tid("A"), tid("B"), tid("C")]);
  await sub("p1", [tid("A"), tid("B"), tid("C")]);
  for (const k of ["A", "B", "C"]) await F.assignTerritory("test", tid(k), "partner", P.p1, "Original partner");
  await partner("p2", [tid("A")]);
  await sub("p2", [tid("A")]);
  await partner("p3", [tid("B")], "ACCEPTED");
});

describe("21–22. succession trigger and case record", () => {
  it("a partner-run territory can't be reassigned directly", async () => {
    expect((await F.partnerOperatingAccess(P.p1, tid("A"))).allowed).toBe(true);
    const e = await errOf(call(F.admin_territory_assign, SA({ territoryId: tid("A"), operatorType: "partner", orgId: P.p2, reason: "Quick swap" })));
    expect(e?.message).toMatch(/Controlled Succession/);
  });
  it("opens a case with evidence and an automatic snapshot; only a Super Admin can open one", async () => {
    await order(`live_${T}`, geo.A, "IN_TRANSIT");
    await db.doc(`disputes/sd_${T}`).set({ kind: "order", orderId: `live_${T}`, status: "OPEN" });
    expect((await errOf(call(SU.admin_succession_open, as("operations", { territoryIds: [tid("A")], trigger: "performance", reason: "Missed targets two quarters" }))))?.code).toBe("permission-denied");
    expect((await errOf(call(SU.admin_succession_open, SA({ territoryIds: [tid("A")], trigger: "appoint_successor", reason: "Not platform-managed though" }))))?.code).toBe("invalid-argument");
    expect((await errOf(call(SU.admin_succession_open, SA({ territoryIds: [tid("A")], trigger: "nonsense", reason: "Missed targets two quarters" }))))?.code).toBe("invalid-argument");
    const r = await call(SU.admin_succession_open, SA({ territoryIds: [tid("A")], trigger: "voluntary_exit", reason: "Partner is relocating and asked to exit.", evidence: ["exit-letter.pdf"] }));
    S.caseA = r.caseId;
    const c = await caseDoc(S.caseA);
    expect(c).toMatchObject({ status: "OPEN", stage: 1, initiatedBy: "super_admin@test", evidence: ["exit-letter.pdf"], outgoing: { orgId: P.p1, operatorType: "partner" },
      trigger: { type: "voluntary_exit", voluntary: true } });
    expect(c.snapshot.continuity).toMatchObject({ activeOrders: 1, openDisputes: 1 });
    expect(c.snapshot.subscriptionStatus).toBe("ACTIVE");
    expect(c.snapshot.risk.level).toBe("medium");
    expect((await db.doc(`territories/${tid("A")}`).get()).get("openSuccessionCaseId")).toBe(S.caseA);
    expect((await errOf(call(SU.admin_succession_open, SA({ territoryIds: [tid("A")], trigger: "performance", reason: "A second case for the same territory" }))))?.code).toBe("already-exists");
  });
});

describe("23–25. assessment, successor suitability and the central decision", () => {
  it("no decision before the risk assessment; no successor without a passed assessment", async () => {
    expect((await errOf(call(SU.admin_succession_decide, SA({ caseId: S.caseA, outcome: "existing_partner", successorOrgId: P.p2, reason: "Best local partner" }))))?.code).toBe("failed-precondition");
    const a = await call(SU.admin_succession_assess, as("operations", { caseId: S.caseA, notes: { capacity: "Partner still staffed until exit", serviceContinuity: "Riders stay, merchants informed" } }));
    expect(a.continuity.activeOrders).toBe(1);
    expect((await errOf(call(SU.admin_succession_decide, SA({ caseId: S.caseA, outcome: "existing_partner", successorOrgId: P.p2, reason: "Best local partner" }))))?.message).toMatch(/Assess the successor/);
    expect((await errOf(call(SU.admin_succession_candidate, as("compliance", { caseId: S.caseA, orgId: P.p1, checks: good }))))?.message).toMatch(/own successor/);
  });
  it("assesses the successor on every criterion", async () => {
    const weak = await call(SU.admin_succession_candidate, as("compliance", { caseId: S.caseA, orgId: P.p2, kind: "existing_partner", checks: { ...good, financial: { result: "fail", note: "Bank letter missing" } } }));
    expect(weak).toMatchObject({ suitablePermanent: false, missing: ["financial"] });
    expect((await errOf(call(SU.admin_succession_decide, SA({ caseId: S.caseA, outcome: "existing_partner", successorOrgId: P.p2, reason: "Best local partner" }))))?.message).toMatch(/Financial capacity/);
    const ok = await call(SU.admin_succession_candidate, as("compliance", { caseId: S.caseA, orgId: P.p2, checks: { financial: { result: "pass", note: "Bank letter received" } } }));
    expect(ok.suitablePermanent).toBe(true);
  });
  it("only a Super Admin decides", async () => {
    expect((await errOf(call(SU.admin_succession_decide, as("operations", { caseId: S.caseA, outcome: "existing_partner", successorOrgId: P.p2, reason: "Best local partner" }))))?.code).toBe("permission-denied");
    await call(SU.admin_succession_decide, SA({ caseId: S.caseA, outcome: "existing_partner", successorOrgId: P.p2, reason: "Best local partner, already operating in the country." }));
    expect((await caseDoc(S.caseA)).decision).toMatchObject({ outcome: "existing_partner", successorOrgId: P.p2 });
  });
});

describe("29–31, 37. future-dated handover, access and commission cut-off", () => {
  it("handover approval lists what is missing, then schedules the handover", async () => {
    const e = await errOf(call(SU.admin_succession_approveHandover, SA({ caseId: S.caseA, effectiveAtMs: Date.now() + HOUR, plan: "x" })));
    expect(e?.message).toMatch(/handover plan/);
    expect(e?.message).toMatch(/obligations/);
    S.eff = Date.now() + HOUR;
    const r = await call(SU.admin_succession_approveHandover, SA({ caseId: S.caseA, effectiveAtMs: S.eff, ...handover() }));
    expect(r.executed).toBe(false);
    const asg = (await db.doc(`territoryAssignments/${r.newAssignmentIds[0]}`).get()).data()!;
    expect(asg).toMatchObject({ territoryId: tid("A"), orgId: P.p2, fromMs: S.eff, status: "scheduled", successionCaseId: S.caseA, previousOrgId: P.p1,
      agreementId: `agr_p2_${T}`, subscriptionStatus: "ACTIVE", approvedBy: "super_admin@test", handoverNotes: "Keys and contact lists handed over." });
    expect(asg.commissionScheduleId).toBeTruthy();
    expect((await errOf(call(F.admin_territory_assign, SA({ territoryId: tid("A"), operatorType: "platform", reason: "Override attempt" }))))?.message).toMatch(/open succession case/);
  });
  it("30. the former partner operates until the cut-off; 29. the successor only from it", async () => {
    expect((await F.partnerOperatingAccess(P.p1, tid("A"))).allowed).toBe(true);
    expect((await F.partnerOperatingAccess(P.p2, tid("A"))).allowed).toBe(false);
    expect((await F.partnerOperatingAccess(P.p1, tid("A"), S.eff + 1000)).allowed).toBe(false);
    expect((await F.partnerOperatingAccess(P.p2, tid("A"), S.eff + 1000)).allowed).toBe(true);
  });
  it("37. revenue before the cut-off earns for the former partner, after it for the successor", async () => {
    await order(`sa1_${T}`, geo.A);
    await order(`sa2_${T}`, geo.A);
    expect(await C.processRevenue(`rev_sa1_${T}`, await rev(`rev_sa1_${T}`, `sa1_${T}`, 10_000))).toBe("earned");
    expect(await C.processRevenue(`rev_sa2_${T}`, await rev(`rev_sa2_${T}`, `sa2_${T}`, 5_000), S.eff + 60_000)).toBe("earned");
    const l1 = (await db.doc(`franchiseCommissions/rev_sa1_${T}_t_restaurant`).get()).data() ?? (await db.doc(`franchiseCommissions/rev_sa1_${T}_t_marketplace`).get()).data();
    const l2 = (await db.doc(`franchiseCommissions/rev_sa2_${T}_t_restaurant`).get()).data() ?? (await db.doc(`franchiseCommissions/rev_sa2_${T}_t_marketplace`).get()).data();
    expect([l1?.orgId, l1?.amountNgwee]).toEqual([P.p1, 2000]);
    expect([l2?.orgId, l2?.amountNgwee]).toEqual([P.p2, 1000]);
  });
  it("the scheduled job runs the handover only when it is due", async () => {
    expect((await SU.runSuccessionHandovers(Date.now())).executed).toBe(0);
    const before = (await db.doc(`orders/live_${T}`).get()).data();
    const r = await SU.runSuccessionHandovers(S.eff + 120_000);
    expect(r.executed).toBeGreaterThanOrEqual(1);
    expect(await SU.executeSuccession(S.caseA, S.eff + 180_000)).toBe("skipped"); // idempotent
    const c = await caseDoc(S.caseA);
    expect(c.status).toBe("COMPLETED");
    expect(c.execution.financial.outgoing).toMatchObject({ orgId: P.p1, earnedBeforeCutoffNgwee: 2000, linesAfterCutoff: 0 });
    expect(c.execution.financial.outgoingSubscriptions[0].note).toMatch(/Not refunded or forfeited/);
    const t = (await db.doc(`territories/${tid("A")}`).get()).data()!;
    expect(t).toMatchObject({ operatingMode: "partner", openSuccessionCaseId: null, status: "active" });
    expect((await db.doc(`territoryAssignments/${t.currentAssignmentId}`).get()).get("orgId")).toBe(P.p2);
    // 38. active orders and disputes survive untouched
    expect((await db.doc(`orders/live_${T}`).get()).data()).toEqual(before);
    expect((await db.doc(`disputes/sd_${T}`).get()).get("status")).toBe("OPEN");
  });
  it("31. history is never rewritten: the old revenue stamp and commission stay with the former partner", async () => {
    expect((await db.doc(`franchiseRevenueEvents/rev_sa1_${T}`).get()).get("operatorOrgId")).toBe(P.p1);
    const old = (await db.collection("territoryAssignments").where("territoryId", "==", tid("A")).get()).docs.map((d) => d.data());
    expect(old.filter((a) => a.orgId === P.p1)).toHaveLength(1);
    expect(old.find((a) => a.orgId === P.p1)).toMatchObject({ toMs: S.eff, endReason: `Succession ${S.caseA}` });
  });
  it("32. no accounts are duplicated", async () => {
    expect((await db.collection("orgs").where("ownerUid", "==", O.p2).get()).size).toBe(1);
    expect((await db.collection("orgMembers").where("uid", "==", O.p2).get()).size).toBe(1);
  });
});

describe("33–36. historical access separation", () => {
  it("33. the successor can't see the former partner's records; 34. nor the other way round", async () => {
    const o2 = await call(PT.partner_overview, user(O.p2, { orgId: P.p2 }));
    const o1 = await call(PT.partner_overview, user(O.p1, { orgId: P.p1 }));
    expect(o2.performance.transactions).toBe(1);
    expect(o2.performance.qualifyingRevenueNgwee).toBe(5_000);
    expect(o1.performance.qualifyingRevenueNgwee).toBe(10_000);
    const month = new Date().toISOString().slice(0, 7);
    const s2 = await call(C.partner_statement, user(O.p2, { orgId: P.p2, month }));
    expect(s2.lines.every((l: any) => l.orgId === P.p2)).toBe(true);
    const s1 = await call(C.partner_statement, user(O.p1, { orgId: P.p1, month }));
    expect(s1.lines.some((l: any) => l.orgId === P.p2)).toBe(false);
    expect((await errOf(call(C.partner_earnings, user(O.p2, { orgId: P.p1 }))))?.code).toBe("permission-denied");
    expect((await errOf(call(C.partner_statement, user(O.p1, { orgId: P.p2, month }))))?.code).toBe("permission-denied");
  });
  it("an exited partner keeps its own statements and earned commission, nothing operational", async () => {
    await call(SU.admin_partnerOrg_setStatus, SA({ orgId: P.p1, status: "exited", reason: "Exit completed after handover." }));
    expect((await errOf(call(PT.partner_overview, user(O.p1, { orgId: P.p1 }))))?.code).toBe("permission-denied");
    const e = await call(C.partner_earnings, user(O.p1, { orgId: P.p1 }));
    expect(e.earnings.accruedNgwee).toBeGreaterThanOrEqual(2000);
    expect((await F.partnerOperatingAccess(P.p1, tid("B"))).reason).toBe("org_exited");
  });
  it("35. reactivation restores only its own history; 36. it can't regain a territory another operator runs", async () => {
    const r = await call(SU.admin_partnerOrg_setStatus, SA({ orgId: P.p1, status: "active", reason: "Partner returns for its other territories." }));
    expect(r.note).toMatch(/stay with that operator/);
    expect(r.stillOperates).toEqual(expect.arrayContaining([tid("B"), tid("C")]));
    // (the handover in this suite is dated an hour ahead, so "after the cut-off" is checked at that time)
    expect((await F.partnerOperatingAccess(P.p1, tid("A"), S.eff + 1000)).allowed).toBe(false);
    expect((await F.partnerOperatingAccess(P.p2, tid("A"), S.eff + 1000)).allowed).toBe(true);
    const o1 = await call(PT.partner_overview, user(O.p1, { orgId: P.p1 }));
    expect(o1.performance.qualifyingRevenueNgwee).toBe(10_000);
    expect((await errOf(call(F.admin_territory_assign, SA({ territoryId: tid("A"), operatorType: "partner", orgId: P.p1, reason: "Give it back" }))))?.message).toMatch(/Controlled Succession/);
  });
});

describe("26–28, 39. platform takeover and temporary operator", () => {
  it("27–28. Super Admin takes a territory over directly and it stays operational", async () => {
    const { caseId } = await call(SU.admin_succession_open, SA({ territoryIds: [tid("B")], trigger: "security_fraud_compliance", reason: "Fraud investigation into the partner's agents." }));
    S.caseB = caseId;
    await call(SU.admin_succession_assess, SA({ caseId, notes: { capacity: "Partner suspended pending investigation", disruption: "Central ops ready today" } }));
    await call(SU.admin_succession_decide, SA({ caseId, outcome: "platform_takeover", reason: "No suitable successor; protect merchants now." }));
    const r = await call(SU.admin_succession_approveHandover, SA({ caseId, effectiveAtMs: Date.now(), ...handover() }));
    expect(r.executed).toBe(true);
    const t = (await db.doc(`territories/${tid("B")}`).get()).data()!;
    expect(t).toMatchObject({ operatingMode: "platform", status: "active" });
    expect((await F.partnerOperatingAccess(P.p1, tid("B"))).allowed).toBe(false);
  });
  it("39. platform-managed revenue is stamped and earns no partner commission", async () => {
    await order(`sb1_${T}`, geo.B);
    expect(await C.processRevenue(`rev_sb1_${T}`, await rev(`rev_sb1_${T}`, `sb1_${T}`, 8_000))).toBe("stamped");
    expect((await db.doc(`franchiseRevenueEvents/rev_sb1_${T}`).get()).data()).toMatchObject({ territoryId: tid("B"), reason: "platform_managed", lines: 0 });
  });
  it("26. a temporary operator can be appointed to a platform-managed territory", async () => {
    const { caseId } = await call(SU.admin_succession_open, SA({ territoryIds: [tid("B")], trigger: "appoint_successor", reason: "Temporary cover while recruiting a partner." }));
    S.caseB2 = caseId;
    await call(SU.admin_succession_assess, SA({ caseId, notes: { capacity: "Central ops stretched", supportCoverage: "Needs local support desk" } }));
    const r = await call(SU.admin_succession_candidate, SA({ caseId, orgId: P.p3, kind: "temporary", checks: { kyc: { result: "pass" }, operational: { result: "pass" }, compliance: { result: "pass" } } }));
    expect(r).toMatchObject({ suitablePermanent: false, suitableTemporary: true });
    expect((await errOf(call(SU.admin_succession_decide, SA({ caseId, outcome: "new_partner", successorOrgId: P.p3, reason: "Try as a full partner" }))))?.code).toBe("failed-precondition");
    await call(SU.admin_succession_decide, SA({ caseId, outcome: "temporary_operator", successorOrgId: P.p3, reason: "Temporary cover for six months." }));
    const e = await errOf(call(SU.admin_succession_approveHandover, SA({ caseId, effectiveAtMs: Date.now(), ...handover() })));
    expect(e?.message).toMatch(/payment arrangement/);
    const ok = await call(SU.admin_succession_approveHandover, SA({ caseId, effectiveAtMs: Date.now(), ...handover({ paymentArrangement: "Fee waived for the temporary period by Super Admin." }) }));
    expect(ok.executed).toBe(true);
    expect((await db.doc(`territories/${tid("B")}`).get()).get("operatingMode")).toBe("temporary");
  });
});

describe("central supervision, cancellation and automatic cases", () => {
  it("a scheduled handover can be cancelled before it takes effect, restoring the current operator", async () => {
    const { caseId } = await call(SU.admin_succession_open, SA({ territoryIds: [tid("C")], trigger: "standards", reason: "Repeated support complaints this quarter." }));
    await call(SU.admin_succession_assess, SA({ caseId, notes: { capacity: "Short-staffed", supportCoverage: "Support line unanswered" } }));
    await call(SU.admin_succession_decide, SA({ caseId, outcome: "central_supervision", reason: "Supervise centrally while searching." }));
    const eff = Date.now() + 2 * HOUR;
    const r = await call(SU.admin_succession_approveHandover, SA({ caseId, effectiveAtMs: eff, ...handover() }));
    expect((await F.partnerOperatingAccess(P.p1, tid("C"), eff + 1000)).allowed).toBe(false);
    await call(SU.admin_succession_cancel, SA({ caseId, reason: "Partner fixed the support desk in time." }));
    expect((await db.doc(`territoryAssignments/${r.newAssignmentIds[0]}`).get()).get("status")).toBe("cancelled");
    expect((await F.partnerOperatingAccess(P.p1, tid("C"), eff + 1000)).allowed).toBe(true);
    expect((await db.doc(`territories/${tid("C")}`).get()).get("openSuccessionCaseId")).toBeNull();
  });
  it("central supervision keeps the territory running under SeloNaChipa and flags the search", async () => {
    const { caseId } = await call(SU.admin_succession_open, SA({ territoryIds: [tid("C")], trigger: "insolvency", reason: "Partner entered liquidation this week." }));
    await call(SU.admin_succession_assess, SA({ caseId, notes: { capacity: "No staff left", disruption: "High without central cover" } }));
    await call(SU.admin_succession_decide, SA({ caseId, outcome: "central_supervision", reason: "Central cover while a successor is found." }));
    await call(SU.admin_succession_approveHandover, SA({ caseId, effectiveAtMs: Date.now(), ...handover() }));
    expect((await db.doc(`territories/${tid("C")}`).get()).data()).toMatchObject({ operatingMode: "platform", status: "active", centralSupervision: { caseId, seekingSuccessor: true } });
  });
  it("an expired subscription opens a case automatically, once", async () => {
    await sub("p2", [tid("A")], { status: "EXPIRED" });
    const id = await SU.autoOpenForExpired(`sub_p2_${T}`, S.eff + 5000);
    expect(id).toBeTruthy();
    expect((await caseDoc(id!)).trigger).toMatchObject({ type: "subscription_expired", voluntary: false });
    expect(await SU.autoOpenForExpired(`sub_p2_${T}`, S.eff + 5000)).toBeNull();
    await call(SU.admin_succession_cancel, SA({ caseId: id, reason: "Renewal paid the same day." }));
  });
});

describe("40. immutable audit history", () => {
  it("every stage is in the case history and the audit log", async () => {
    const c = await caseDoc(S.caseA);
    expect(c.history.map((h: any) => h.action)).toEqual(["opened", "assessed", "candidate_assessed", "candidate_assessed", "decided", "handover_approved", "effective"]);
    const logs = await db.collection("auditLogs").where("target", "==", `successionCases/${S.caseA}`).get();
    expect(new Set(logs.docs.map((d) => d.get("action")))).toEqual(new Set(["franchise.succession_open", "franchise.succession_assess", "franchise.succession_candidate",
      "franchise.succession_decide", "franchise.succession_handover", "franchise.succession_effective"]));
    const r = await call(SU.admin_successionCases, as("analyst"));
    expect(r.cases.find((x: any) => x.id === S.caseA)).toMatchObject({ status: "COMPLETED" });
    expect((await errOf(call(SU.admin_succession_cancel, SA({ caseId: S.caseA, reason: "Try to undo a completed one" }))))?.code).toBe("failed-precondition");
  });
});
