/**
 * Franchise Phase 7 — Controlled Succession and Platform Takeover (spec §6).
 *
 * Collections (server-only; Firestore rules deny every client read and write):
 *   successionCases/{id}        one case per handover: trigger, snapshot, assessment, candidates, decision, handover, execution, history
 *   territoryAssignments/{id}   (Phase 4, append-only) — a handover adds a new record with fromMs = the approved effective time and
 *                               closes the previous one at the same instant. Succession metadata lives on the new record.
 *
 * How the cut-off works: who operates a territory, whether a partner has operating access, and who earns commission are all
 * read from the assignment *in force at that moment* (admin.ts assignmentInForce), not from the territory's pointer. So a
 * handover approved for 08:00 cuts off at exactly 08:00, whenever the scheduled job next runs. The job then flips the
 * territory's pointer and operating mode, notifies both sides and records the financial position at the cut-off.
 *
 * Nothing is copied, moved or rewritten: users, merchants, restaurants, riders, couriers, orders, parcels, escrow, revenue
 * records and commission lines keep their ids, owners and amounts. Historical attribution stays on the records that carry
 * it (franchiseRevenueEvents.operatorOrgId, franchiseCommissions.orgId), which is also what separates what the former and
 * the new partner can see (spec §6.5–6.7).
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { db } from "../config";
import { audit } from "../util";
import { geoData, resolveZoneAt } from "../geozones/store";
import { areaChain, requireScopedAdmin } from "./scope";
import { PARTNER_KIND, territoryAssignments, territoryVisible } from "./admin";
import { currentSchedule, notifyOrg } from "./commissions";
import { territoryFor } from "./partnerModel";
import {
  assignmentAt, candidateSuitable, CRITERIA, handoverProblems, OPEN_STATUSES, ORG_STATUSES, OUTCOMES, riskLevel, TRIGGERS,
  type CaseStatus, type Continuity, type Criterion, type CriterionResult, type Outcome, type Trigger,
} from "./successionModel";

const DAY = 86_400_000;
const str = (v: unknown, max = 300) => String(v ?? "").trim().slice(0, max);
const ip = (r: CallableRequest) => r.rawRequest?.ip;
const CASES = () => db.collection("successionCases");
const superOnly = (req: CallableRequest) => requireScopedAdmin(req, "super_admin" as any);
const READ_ROLES = ["operations", "finance", "analyst", "compliance"] as const;
/** Order states / parcel statuses with nothing left to serve (unpaid ones never started). Delivered-but-unsettled is counted separately. */
const ORDER_DONE = ["COMPLETED", "CANCELLED", "REFUNDED", "DELIVERED", "PAYOUT_PENDING_RETRY", "INITIATED"];
const PARCEL_DONE = ["COMPLETED", "CANCELLED", "DELIVERED", "PENDING_PAYMENT"];
type Actor = { uid: string; email: string; role?: string };
const SYSTEM: Actor = { uid: "system", email: "system", role: "system" };

/* ------------------------------------------------------------------ helpers */

async function globalOrSuper(req: CallableRequest, ...roles: string[]) {
  const a = await requireScopedAdmin(req, ...(roles as any));
  if (a.scope !== null) throw new HttpsError("permission-denied", "Area-limited admins can't change succession cases.");
  return a;
}

const evidenceList = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => str(x, 300)).filter(Boolean).slice(0, 20);

function entry(by: string, stage: number, action: string, note = "") {
  return { stage, action, by, atMs: Date.now(), note: note.slice(0, 500) };
}

async function territoryLocator() {
  const [h, ts] = await Promise.all([geoData(), db.collection("territories").where("status", "==", "active").get()]);
  const all = ts.docs.map((d) => ({ id: d.id, ...d.data() }) as any);
  return async (p: any): Promise<string | null> => {
    if (!p || !Number.isFinite(Number(p.lat)) || !Number.isFinite(Number(p.lng))) return null;
    const r = await resolveZoneAt(Number(p.lat), Number(p.lng)).catch(() => null);
    if (!r) return null;
    return territoryFor(areaChain(h as any, { zoneId: r.zoneId, cityId: r.cityId }), all)?.id ?? null;
  };
}

/** Stage 2: what is live in these territories now — computed from the records, never typed in. */
export async function continuity(territoryIds: string[], outgoingOrgId: string | null): Promise<Continuity> {
  const where = await territoryLocator();
  const ids = new Set(territoryIds);
  const orderPt = (o: any) => [o.branchGeo, o.pickupGeo, o.dropoffGeo].find((g) => g && Number.isFinite(Number(g.lat))) ?? null;
  const inT = async (pt: any) => { const t = await where(pt); return !!t && ids.has(t); };
  const [ordersLive, parcelsLive, ordersDelivered, parcelsDelivered, disputes] = await Promise.all([
    db.collection("orders").where("state", "not-in", ORDER_DONE).limit(2000).get(), db.collection("parcels").where("status", "not-in", PARCEL_DONE).limit(2000).get(),
    db.collection("orders").where("state", "in", ["DELIVERED", "PAYOUT_PENDING_RETRY"]).limit(2000).get(), db.collection("parcels").where("status", "==", "DELIVERED").limit(2000).get(),
    db.collection("disputes").where("status", "==", "OPEN").limit(1000).get(),
  ]);
  let activeOrders = 0, activeParcels = 0, awaitingSettlement = 0, openDisputes = 0;
  for (const d of ordersLive.docs) if (await inT(orderPt(d.data()))) activeOrders++;
  for (const d of parcelsLive.docs) if (await inT(d.get("pickup"))) activeParcels++;
  for (const d of ordersDelivered.docs) if (await inT(orderPt(d.data()))) awaitingSettlement++;
  for (const d of parcelsDelivered.docs) if (await inT(d.get("pickup"))) awaitingSettlement++;
  for (const d of disputes.docs) {
    const id = d.get("orderId");
    if (!id) continue;
    const p = (await db.doc(`parcels/${id}`).get()).data();
    const pt = p ? p.pickup : orderPt((await db.doc(`orders/${id}`).get()).data() ?? {});
    if (await inT(pt)) openDisputes++;
  }
  const out: Continuity = { activeOrders, activeParcels, awaitingSettlement, openDisputes };
  if (outgoingOrgId) {
    const [e, pays, subs, org] = await Promise.all([db.doc(`partnerEarnings/${outgoingOrgId}`).get(), db.collection("partnerPayouts").where("orgId", "==", outgoingOrgId).get(),
      db.collection("franchiseSubscriptions").where("partnerOrgId", "==", outgoingOrgId).get(), db.doc(`orgs/${outgoingOrgId}`).get()]);
    const ed = e.data() ?? {};
    out.outgoingEarnings = { pendingNgwee: ed.pendingNgwee ?? 0, heldNgwee: ed.heldNgwee ?? 0, withdrawableNgwee: ed.withdrawableNgwee ?? 0, requestedNgwee: ed.requestedNgwee ?? 0 };
    out.openPayouts = pays.docs.filter((p) => ["REQUESTED", "APPROVED", "PROCESSING"].includes(p.get("status"))).length;
    const cover = subs.docs.filter((s) => (s.get("territoryIds") ?? []).some((t: string) => ids.has(t)));
    out.subscriptionStatus = cover.map((s) => s.get("status")).join(", ") || null;
    out.subscriptionOutstandingNgwee = cover.reduce((a, s) => a + Number(s.get("outstandingNgwee") ?? 0), 0);
    out.supportContact = !!org.get("support");
  }
  return out;
}

async function performance(territoryIds: string[], orgId: string | null, nowMs: number) {
  if (!territoryIds.length) return null;
  const ev = await db.collection("franchiseRevenueEvents").where("territoryId", "in", territoryIds.slice(0, 30)).where("atMs", ">=", nowMs - 90 * DAY).get();
  const mine = ev.docs.filter((d) => Number(d.get("amountNgwee")) > 0 && (d.get("operatorOrgId") ?? null) === orgId);
  return { days: 90, transactions: new Set(mine.map((d) => d.get("sourceId"))).size, qualifyingRevenueNgwee: mine.reduce((a, d) => a + Number(d.get("qualifyingNgwee") ?? 0), 0) };
}

/* ------------------------------------------------------------------ stage 1: trigger */

export async function openSuccessionCase(by: Actor, d: { territoryIds: string[]; trigger: Trigger; reason: string; triggerDateMs?: number; evidence?: string[]; notes?: string }, nowMs = Date.now()) {
  const territoryIds = [...new Set(d.territoryIds.map((t) => str(t, 60)).filter(Boolean))].slice(0, 20);
  if (!territoryIds.length) throw new HttpsError("invalid-argument", "Choose at least one territory.");
  if (!(d.trigger in TRIGGERS)) throw new HttpsError("invalid-argument", "Choose a succession trigger.");
  if (d.reason.length < 10) throw new HttpsError("invalid-argument", "Describe the reason (at least 10 characters).");
  const ts = await Promise.all(territoryIds.map((t) => db.doc(`territories/${t}`).get()));
  const missing = ts.filter((t) => !t.exists).map((t) => t.id);
  if (missing.length) throw new HttpsError("not-found", `Territory not found: ${missing.join(", ")}.`);
  const busy = ts.filter((t) => t.get("openSuccessionCaseId"));
  if (busy.length) throw new HttpsError("already-exists", `${busy.map((t) => t.get("name") ?? t.id).join(", ")} already has an open succession case.`);
  const current = await Promise.all(territoryIds.map(async (t) => assignmentAt(await territoryAssignments(t), nowMs)));
  const ops = new Set(current.map((a) => `${a?.operatorType ?? "none"}:${a?.orgId ?? ""}`));
  if (ops.size > 1) throw new HttpsError("failed-precondition", "These territories have different operators. Open one case per operator.");
  const outgoing = current[0];
  const outgoingOrgId = outgoing && outgoing.operatorType !== "platform" ? outgoing.orgId : null;
  if (d.trigger === "appoint_successor" && outgoingOrgId) throw new HttpsError("invalid-argument", "\"Appoint a partner\" is for platform-managed territories. Choose the reason the current partner is leaving.");
  const org = outgoingOrgId ? (await db.doc(`orgs/${outgoingOrgId}`).get()).data() : null;
  const [cont, perf] = await Promise.all([continuity(territoryIds, outgoingOrgId), performance(territoryIds, outgoingOrgId, nowMs)]);
  const ref = CASES().doc();
  await db.runTransaction(async (tx) => {
    const fresh = await Promise.all(territoryIds.map((t) => tx.get(db.doc(`territories/${t}`))));
    if (fresh.some((t) => t.get("openSuccessionCaseId"))) throw new HttpsError("already-exists", "A succession case was opened for one of these territories just now.");
    tx.create(ref, {
      status: "OPEN" as CaseStatus, stage: 1, territoryIds, territoryNames: ts.map((t) => t.get("name") ?? t.id), countryCode: ts[0].get("countryCode") ?? "ZM",
      outgoing: { operatorType: outgoing?.operatorType ?? "platform", orgId: outgoingOrgId, name: org?.name ?? outgoing?.operatorName ?? "SeloNaChipa (platform-managed)",
        assignmentIds: current.map((a) => a?.id ?? null) },
      trigger: { type: d.trigger, label: TRIGGERS[d.trigger].label, voluntary: TRIGGERS[d.trigger].voluntary, reason: d.reason, triggerDateMs: d.triggerDateMs ?? nowMs },
      snapshot: { atMs: nowMs, subscriptionStatus: cont.subscriptionStatus ?? null, subscriptionOutstandingNgwee: cont.subscriptionOutstandingNgwee ?? 0, performance: perf,
        continuity: cont, risk: riskLevel(cont) },
      evidence: d.evidence ?? [], notes: d.notes ?? "", candidates: {}, decision: null, handover: null, execution: null,
      initiatedBy: by.email, createdAtMs: nowMs, updatedAtMs: nowMs, history: [entry(by.email, 1, "opened", `${TRIGGERS[d.trigger].label}: ${d.reason}`)],
    });
    for (const t of fresh) tx.update(t.ref, { openSuccessionCaseId: ref.id });
  });
  await audit(by, "franchise.succession_open", `successionCases/${ref.id}`, null, { territoryIds, trigger: d.trigger, outgoingOrgId }, undefined);
  return { id: ref.id, outgoingOrgId };
}

export const admin_succession_open = onCall(async (req) => {
  const a = await superOnly(req);
  const d = req.data ?? {};
  const r = await openSuccessionCase(a, { territoryIds: Array.isArray(d.territoryIds) ? d.territoryIds : [d.territoryId], trigger: d.trigger, reason: str(d.reason, 1000),
    triggerDateMs: Number.isFinite(Number(d.triggerDateMs)) ? Number(d.triggerDateMs) : undefined, evidence: evidenceList(d.evidence), notes: str(d.notes, 2000) });
  return { ok: true, caseId: r.id };
});

/* ------------------------------------------------------------------ reads */

const caseView = (id: string, c: Record<string, any>) => ({ id, ...c });

export const admin_successionCases = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...READ_ROLES);
  const s = await CASES().orderBy("createdAtMs", "desc").limit(200).get();
  const out = [];
  for (const d of s.docs) {
    if (scope !== null) {
      const ts = await Promise.all((d.get("territoryIds") as string[]).map((t) => db.doc(`territories/${t}`).get()));
      if (!(await Promise.all(ts.map((t) => territoryVisible(scope, t.data() ?? {})))).some(Boolean)) continue;
    }
    const c = d.data();
    out.push({ id: d.id, status: c.status, stage: c.stage, territoryIds: c.territoryIds, territoryNames: c.territoryNames, outgoing: c.outgoing, trigger: c.trigger,
      risk: c.snapshot?.risk ?? null, decision: c.decision ? { outcome: c.decision.outcome, successorName: c.decision.successorName ?? null } : null,
      effectiveAtMs: c.handover?.effectiveAtMs ?? null, createdAtMs: c.createdAtMs, updatedAtMs: c.updatedAtMs });
  }
  return { cases: out, catalog: { triggers: TRIGGERS, outcomes: OUTCOMES, criteria: CRITERIA } };
});

export const admin_successionCase = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...READ_ROLES);
  const d = await CASES().doc(str(req.data?.caseId, 60)).get();
  if (!d.exists) throw new HttpsError("not-found", "Succession case not found.");
  const c = d.data()!;
  if (scope !== null) {
    const ts = await Promise.all((c.territoryIds as string[]).map((t) => db.doc(`territories/${t}`).get()));
    if (!(await Promise.all(ts.map((t) => territoryVisible(scope, t.data() ?? {})))).some(Boolean)) throw new HttpsError("not-found", "Succession case not found.");
  }
  const assignments = (await Promise.all((c.territoryIds as string[]).map((t) => territoryAssignments(t)))).flat().sort((a, b) => b.fromMs - a.fromMs);
  return { case: caseView(d.id, c), assignments, catalog: { triggers: TRIGGERS, outcomes: OUTCOMES, criteria: CRITERIA } };
});

async function loadCase(id: unknown, allowed: CaseStatus[]) {
  const ref = CASES().doc(str(id, 60));
  const c = (await ref.get()).data();
  if (!c) throw new HttpsError("not-found", "Succession case not found.");
  if (!allowed.includes(c.status)) throw new HttpsError("failed-precondition", `This case is ${String(c.status).toLowerCase()}; that step isn't available now.`);
  return { ref, c };
}

/* ------------------------------------------------------------------ stage 2: risk and continuity */

const ASSESS_KEYS = ["capacity", "serviceContinuity", "compliance", "supportCoverage", "disruption"] as const;

export const admin_succession_assess = onCall(async (req) => {
  const a = await globalOrSuper(req, "operations", "compliance");
  const { ref, c } = await loadCase(req.data?.caseId, ["OPEN", "ASSESSED", "DECIDED"]);
  const notes = Object.fromEntries(ASSESS_KEYS.map((k) => [k, str(req.data?.notes?.[k], 1000)]));
  if (Object.values(notes).filter((v) => v.length >= 5).length < 2) throw new HttpsError("invalid-argument", "Write the assessment notes (at least two areas).");
  const cont = await continuity(c.territoryIds, c.outgoing?.orgId ?? null);
  const risk = riskLevel(cont);
  await ref.update({ status: c.status === "OPEN" ? "ASSESSED" : c.status, stage: Math.max(c.stage ?? 1, 2),
    assessment: { continuity: cont, risk, notes, by: a.email, atMs: Date.now() }, updatedAtMs: Date.now(),
    history: FieldValue.arrayUnion(entry(a.email, 2, "assessed", `Risk ${risk.level}${risk.reasons.length ? ": " + risk.reasons.join("; ") : ""}`)) });
  await audit(a, "franchise.succession_assess", ref.path, null, { risk, continuity: cont }, ip(req));
  return { ok: true, continuity: cont, risk };
});

/* ------------------------------------------------------------------ stage 3: successor assessment */

export const admin_succession_candidate = onCall(async (req) => {
  const a = await globalOrSuper(req, "operations", "compliance");
  const { ref, c } = await loadCase(req.data?.caseId, ["ASSESSED", "DECIDED"]);
  const orgId = str(req.data?.orgId, 80);
  const org = (await db.doc(`orgs/${orgId}`).get()).data();
  if (!org || org.kind !== PARTNER_KIND) throw new HttpsError("not-found", "Choose a Territory Partner organisation (approve the application first, or create one).");
  if (orgId === c.outgoing?.orgId) throw new HttpsError("invalid-argument", "The outgoing partner can't be assessed as its own successor.");
  const kind = ["new_applicant", "existing_partner", "temporary"].includes(req.data?.kind) ? req.data.kind : "existing_partner";
  const checks: Partial<Record<Criterion, CriterionResult>> = {};
  for (const k of Object.keys(CRITERIA) as Criterion[]) {
    const v = req.data?.checks?.[k];
    if (!v) continue;
    if (!["pass", "fail", "pending"].includes(v.result)) throw new HttpsError("invalid-argument", `Choose pass, fail or pending for ${CRITERIA[k]}.`);
    checks[k] = { result: v.result, note: str(v.note, 500) };
  }
  const prev = c.candidates?.[orgId] ?? null;
  const cand = { orgId, name: org.name, kind, orgStatus: org.status, checks: { ...(prev?.checks ?? {}), ...checks }, notes: str(req.data?.notes, 2000),
    assessedBy: a.email, assessedAtMs: Date.now() };
  const perm = candidateSuitable(cand.checks, "existing_partner"), temp = candidateSuitable(cand.checks, "temporary_operator");
  await ref.update({ [`candidates.${orgId}`]: { ...cand, suitablePermanent: perm.suitable, suitableTemporary: temp.suitable }, stage: Math.max(c.stage ?? 1, 3), updatedAtMs: Date.now(),
    history: FieldValue.arrayUnion(entry(a.email, 3, "candidate_assessed", `${org.name}: ${perm.suitable ? "suitable" : temp.suitable ? "suitable as temporary operator only" : "not yet suitable"}`)) });
  await audit(a, "franchise.succession_candidate", ref.path, prev, cand, ip(req));
  return { ok: true, suitablePermanent: perm.suitable, suitableTemporary: temp.suitable, missing: perm.missing };
});

/* ------------------------------------------------------------------ stage 4: central decision */

export const admin_succession_decide = onCall(async (req) => {
  const a = await superOnly(req);
  const { ref, c } = await loadCase(req.data?.caseId, ["ASSESSED", "DECIDED"]);
  const outcome = req.data?.outcome as Outcome;
  if (!(outcome in OUTCOMES)) throw new HttpsError("invalid-argument", "Choose one of the five outcomes.");
  const reason = str(req.data?.reason, 1000);
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Explain the decision (at least 10 characters).");
  let successorOrgId: string | null = null, successorName: string | null = null;
  if (OUTCOMES[outcome].needsSuccessor) {
    successorOrgId = str(req.data?.successorOrgId, 80);
    const cand = c.candidates?.[successorOrgId];
    if (!cand) throw new HttpsError("failed-precondition", "Assess the successor first (stage 3). No successor receives authority until it is assessed and approved.");
    const s = candidateSuitable(cand.checks ?? {}, outcome);
    if (!s.suitable) throw new HttpsError("failed-precondition", `The successor hasn't passed: ${s.missing.map((m) => CRITERIA[m]).join(", ")}.`);
    if (outcome === "existing_partner" && cand.orgStatus !== "active") throw new HttpsError("failed-precondition", "\"Existing partner\" needs an active partner. Choose \"new partner\" for one still onboarding.");
    successorName = cand.name;
  } else if (c.outgoing?.operatorType === "platform") {
    throw new HttpsError("failed-precondition", "This territory is already platform-managed. Choose a successor, or cancel the case.");
  }
  const decision = { outcome, label: OUTCOMES[outcome].label, operatorType: OUTCOMES[outcome].operatorType, successorOrgId, successorName, reason, decidedBy: a.email, decidedAtMs: Date.now() };
  await ref.update({ status: "DECIDED", stage: 4, decision, updatedAtMs: Date.now(), history: FieldValue.arrayUnion(entry(a.email, 4, "decided", `${decision.label}${successorName ? ` — ${successorName}` : ""}: ${reason}`)) });
  await audit(a, "franchise.succession_decide", ref.path, c.decision ?? null, decision, ip(req));
  return { ok: true };
});

/* ------------------------------------------------------------------ stage 5: handover approval */

async function successorFacts(orgId: string, territoryIds: string[], arrangement: string) {
  const [org, agr, subs] = await Promise.all([db.doc(`orgs/${orgId}`).get(), db.collection("franchiseAgreements").where("partnerOrgId", "==", orgId).get(),
    db.collection("franchiseSubscriptions").where("partnerOrgId", "==", orgId).get()]);
  const agreements = agr.docs.filter((d) => ["ACCEPTED", "ACTIVE"].includes(d.get("status")));
  const agreementTerritories = territoryIds.filter((t) => agreements.some((d) => (d.get("territoryIds") ?? []).includes(t)));
  const paidSubs = subs.docs.filter((s) => (Number(s.get("annualNgwee")) > 0 && Number(s.get("paidNgwee") ?? 0) >= Number(s.get("annualNgwee"))) || ["ACTIVE", "RENEWAL_DUE"].includes(s.get("status")));
  const paidOrArrangedTerritories = arrangement.length >= 10 ? territoryIds : territoryIds.filter((t) => paidSubs.some((s) => (s.get("territoryIds") ?? []).includes(t)));
  const agreementFor = (t: string) => agreements.find((d) => (d.get("territoryIds") ?? []).includes(t))?.id ?? null;
  const subFor = (t: string) => subs.docs.find((s) => (s.get("territoryIds") ?? []).includes(t));
  return { active: org.get("status") === "active", name: org.get("name"), agreementTerritories, paidOrArrangedTerritories, agreementFor, subFor };
}

export const admin_succession_approveHandover = onCall(async (req) => {
  const a = await superOnly(req);
  const { ref, c } = await loadCase(req.data?.caseId, ["DECIDED"]);
  const d = req.data ?? {};
  const now = Date.now();
  const effectiveAtMs = Math.round(Number(d.effectiveAtMs));
  const plan = str(d.plan, 4000), obligationsNote = str(d.obligationsNote, 2000), arrangement = str(d.paymentArrangement, 500);
  const outcome = c.decision.outcome as Outcome;
  const sOrg = c.decision.successorOrgId as string | null;
  const facts = sOrg ? await successorFacts(sOrg, c.territoryIds, arrangement) : null;
  const problems = handoverProblems({ outcome, outgoingOrgId: c.outgoing?.orgId ?? null, successorOrgId: sOrg, nowMs: now, effectiveAtMs, territoryIds: c.territoryIds,
    successorActive: facts?.active, agreementTerritories: facts?.agreementTerritories, paidOrArrangedTerritories: facts?.paidOrArrangedTerritories,
    candidateSuitable: sOrg ? candidateSuitable(c.candidates?.[sOrg]?.checks ?? {}, outcome).suitable : true, plan, obligationsConfirmed: d.obligationsConfirmed === true, obligationsNote });
  if (problems.length) throw new HttpsError("failed-precondition", problems.join(" "));
  const handover = { effectiveAtMs, commissionCutoffMs: effectiveAtMs, plan, obligationsConfirmed: true, obligationsNote, paymentArrangement: arrangement || null,
    commissionAllocationNote: str(d.commissionAllocationNote, 1000) || "Revenue before the cut-off stays with the outgoing operator; revenue from the cut-off follows the new operator's schedule.",
    handoverNotes: str(d.handoverNotes, 2000), evidence: evidenceList(d.evidence), approvedBy: a.email, approvedAtMs: now };
  const opType = OUTCOMES[outcome].operatorType;
  const newIds: string[] = [];
  await db.runTransaction(async (tx) => {
    newIds.length = 0;
    const cur = (await tx.get(ref)).data()!;
    if (cur.status !== "DECIDED") throw new HttpsError("aborted", "The case changed. Reload and try again.");
    // Firestore transactions read everything before writing anything.
    const reads = [];
    for (const tid of c.territoryIds as string[]) {
      const tRef = db.doc(`territories/${tid}`);
      const [t, asgSnap] = await Promise.all([tx.get(tRef), tx.get(db.collection("territoryAssignments").where("territoryId", "==", tid))]);
      reads.push({ tid, tRef, t, all: asgSnap.docs.map((x) => ({ id: x.id, ...x.data() }) as any) });
    }
    const scheds = await Promise.all(reads.map((r) => currentSchedule(r.t.get("countryCode") ?? "ZM", effectiveAtMs)));
    for (const [i, { tid, tRef, t, all }] of reads.entries()) {
      if (all.some((x) => x.fromMs > now && x.status !== "cancelled")) throw new HttpsError("failed-precondition", `${t.get("name") ?? tid} already has a scheduled handover.`);
      const prev = assignmentAt(all, now);
      const sched = scheds[i];
      const sub = facts?.subFor(tid);
      const asg = db.collection("territoryAssignments").doc();
      newIds.push(asg.id);
      if (prev) tx.update(db.doc(`territoryAssignments/${prev.id}`), { toMs: effectiveAtMs, scheduledEndBySuccessionCaseId: ref.id });
      tx.set(asg, {
        territoryId: tid, operatorType: opType, orgId: sOrg, operatorName: sOrg ? facts!.name : "SeloNaChipa (platform-managed)", fromMs: effectiveAtMs, toMs: null,
        status: "scheduled", reason: `Succession ${ref.id}: ${c.decision.label}`, by: a.email, previousAssignmentId: prev?.id ?? null,
        successionCaseId: ref.id, previousOrgId: prev?.orgId ?? null, previousOperatorType: prev?.operatorType ?? null, agreementId: sOrg ? facts!.agreementFor(tid) : null,
        subscriptionId: sub?.id ?? null, subscriptionStatus: sub?.get("status") ?? null, paymentArrangement: arrangement || null, commissionScheduleId: sched?.id ?? null,
        handoverNotes: handover.handoverNotes, evidence: handover.evidence, approvedBy: a.email, centralSupervision: outcome === "central_supervision",
        createdAt: FieldValue.serverTimestamp(), createdAtMs: now,
      });
      tx.update(tRef, { scheduledSuccession: { caseId: ref.id, effectiveAtMs, operatorType: opType, orgId: sOrg } });
    }
    tx.update(ref, { status: "SCHEDULED", stage: 5, handover, newAssignmentIds: newIds, updatedAtMs: now,
      history: FieldValue.arrayUnion(entry(a.email, 5, "handover_approved", `Effective ${new Date(effectiveAtMs).toISOString()}`)) });
  });
  await audit(a, "franchise.succession_handover", ref.path, null, { ...handover, newAssignmentIds: newIds }, ip(req));
  const when = new Date(effectiveAtMs).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  if (c.outgoing?.orgId) await notifyOrg(c.outgoing.orgId, "Territory handover scheduled", `Operation of ${c.territoryNames.join(", ")} passes to a new operator at ${when}. Commission you earned before then is kept and paid as usual.`);
  if (sOrg) await notifyOrg(sOrg, "Territory handover approved", `You take over ${c.territoryNames.join(", ")} at ${when}. You'll see its records from that time.`);
  let executed = false;
  if (effectiveAtMs <= Date.now()) executed = (await executeSuccession(ref.id)) === "completed";
  return { ok: true, newAssignmentIds: newIds, executed };
});

/* ------------------------------------------------------------------ stage 6: effective succession */

/** Run a scheduled handover whose effective time has arrived. Idempotent. */
export async function executeSuccession(caseId: string, nowMs = Date.now(), by: Actor = SYSTEM): Promise<"completed" | "not_due" | "skipped"> {
  const ref = CASES().doc(caseId);
  const c0 = (await ref.get()).data();
  if (!c0 || c0.status !== "SCHEDULED") return "skipped";
  if (c0.handover.effectiveAtMs > nowMs) return "not_due";
  const outcome = c0.decision.outcome as Outcome;
  const res = await db.runTransaction(async (tx) => {
    const c = (await tx.get(ref)).data()!;
    if (c.status !== "SCHEDULED") return "skipped" as const;
    const asgs = await Promise.all((c.newAssignmentIds as string[]).map((id) => tx.get(db.doc(`territoryAssignments/${id}`))));
    const ts = await Promise.all((c.territoryIds as string[]).map((t) => tx.get(db.doc(`territories/${t}`))));
    for (const [i, t] of ts.entries()) {
      const asg = asgs[i];
      const prevId = asg.get("previousAssignmentId");
      if (prevId) tx.update(db.doc(`territoryAssignments/${prevId}`), { endedBy: by.email, endReason: `Succession ${caseId}`, endedAtMs: nowMs });
      tx.update(asg.ref, { status: "in_force", activatedAtMs: nowMs });
      tx.update(t.ref, { currentAssignmentId: asg.id, operatingMode: asg.get("operatorType"), openSuccessionCaseId: null, scheduledSuccession: null, status: "active",
        centralSupervision: outcome === "central_supervision" ? { caseId, sinceMs: c.handover.effectiveAtMs, seekingSuccessor: true } : null, updatedAt: FieldValue.serverTimestamp() });
    }
    tx.update(ref, { status: "COMPLETED", stage: 6, updatedAtMs: nowMs, execution: { executedAtMs: nowMs, cutoffMs: c.handover.effectiveAtMs, by: by.email },
      history: FieldValue.arrayUnion(entry(by.email, 6, "effective", `Now operated by ${c.decision.successorName ?? "SeloNaChipa (platform-managed)"}`)) });
    return "completed" as const;
  });
  if (res !== "completed") return res;
  // Financial position at the cut-off (spec §6.8): recorded, never changed. Earned commission stays with whoever earned it.
  const fin = await cutoffPosition(c0, c0.handover.effectiveAtMs);
  await ref.update({ "execution.financial": fin });
  await audit(by, "franchise.succession_effective", ref.path, { operator: c0.outgoing }, { outcome, successorOrgId: c0.decision.successorOrgId, financial: fin }, undefined);
  if (c0.outgoing?.orgId) await notifyOrg(c0.outgoing.orgId, "Territory handover complete", `You no longer operate ${c0.territoryNames.join(", ")}. Your statements and earned commission up to the handover stay available.`);
  if (c0.decision.successorOrgId) await notifyOrg(c0.decision.successorOrgId, "You now operate " + c0.territoryNames.join(", "), "The handover is complete. Your territory tools are active.");
  return "completed";
}

async function cutoffPosition(c: Record<string, any>, cutoffMs: number) {
  const out: Record<string, unknown> = { cutoffMs };
  const orgId = c.outgoing?.orgId;
  if (orgId) {
    const lines = (await db.collection("franchiseCommissions").where("orgId", "==", orgId).get()).docs.map((d) => d.data()).filter((l) => (c.territoryIds as string[]).includes(l.territoryId));
    const before = lines.filter((l) => l.createdAtMs < cutoffMs), after = lines.filter((l) => l.createdAtMs >= cutoffMs && l.kind !== "reversal");
    const sum = (xs: any[], st?: string) => xs.filter((l) => !st || l.status === st).reduce((a, l) => a + Number(l.amountNgwee ?? 0), 0);
    out.outgoing = { orgId, earnedBeforeCutoffNgwee: sum(before.filter((l) => l.kind !== "reversal")), reversedNgwee: -sum(before.filter((l) => l.kind === "reversal")),
      pendingNgwee: sum(before, "pending"), heldNgwee: sum(before, "held"), approvedNgwee: sum(before, "approved"), paidNgwee: sum(before, "paid"),
      linesAfterCutoff: after.length };
    const subs = await db.collection("franchiseSubscriptions").where("partnerOrgId", "==", orgId).get();
    out.outgoingSubscriptions = subs.docs.filter((s) => (s.get("territoryIds") ?? []).some((t: string) => c.territoryIds.includes(t)))
      .map((s) => ({ id: s.id, status: s.get("status"), outstandingNgwee: s.get("outstandingNgwee") ?? 0, note: "Not refunded or forfeited automatically — apply the signed agreement." }));
  }
  return out;
}

export async function runSuccessionHandovers(nowMs = Date.now()) {
  const due = await CASES().where("status", "==", "SCHEDULED").get();
  let done = 0;
  for (const d of due.docs) if (d.get("handover.effectiveAtMs") <= nowMs && (await executeSuccession(d.id, nowMs).catch((e) => { logger.error("succession failed", d.id, String(e)); return "skipped"; })) === "completed") done++;
  return { scheduled: due.size, executed: done };
}

export const scheduled_successionHandovers = onSchedule({ schedule: "every 5 minutes", timeZone: "Africa/Lusaka", timeoutSeconds: 300 }, async () => {
  const r = await runSuccessionHandovers();
  if (r.executed) logger.info("succession handovers", r);
});

/* ------------------------------------------------------------------ cancel */

export const admin_succession_cancel = onCall(async (req) => {
  const a = await superOnly(req);
  const { ref, c } = await loadCase(req.data?.caseId, OPEN_STATUSES);
  const reason = str(req.data?.reason, 1000);
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Explain why the case is cancelled (at least 10 characters).");
  const now = Date.now();
  if (c.status === "SCHEDULED" && c.handover.effectiveAtMs <= now) throw new HttpsError("failed-precondition", "This handover has already taken effect. Open a new succession case to change the operator again.");
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data()!;
    if (!OPEN_STATUSES.includes(cur.status)) throw new HttpsError("aborted", "The case changed. Reload and try again.");
    const asgs = cur.status === "SCHEDULED" ? await Promise.all((cur.newAssignmentIds as string[]).map((id) => tx.get(db.doc(`territoryAssignments/${id}`)))) : [];
    for (const asg of asgs) {
      // The scheduled assignment never took effect: mark it cancelled (kept for the record) and re-open the one it would have ended.
      tx.update(asg.ref, { status: "cancelled", cancelledBy: a.email, cancelledAtMs: now, cancelReason: reason });
      const prevId = asg.get("previousAssignmentId");
      if (prevId) tx.update(db.doc(`territoryAssignments/${prevId}`), { toMs: null, scheduledEndBySuccessionCaseId: null });
    }
    for (const t of cur.territoryIds as string[]) tx.update(db.doc(`territories/${t}`), { openSuccessionCaseId: null, scheduledSuccession: null });
    tx.update(ref, { status: "CANCELLED", updatedAtMs: now, cancelled: { by: a.email, atMs: now, reason }, history: FieldValue.arrayUnion(entry(a.email, cur.stage ?? 1, "cancelled", reason)) });
  });
  await audit(a, "franchise.succession_cancel", ref.path, { status: c.status }, { status: "CANCELLED", reason }, ip(req));
  return { ok: true };
});

/* ------------------------------------------------------------------ partner organisation status (spec §6.5) */

/**
 * Suspend, mark exited, or reactivate a partner organisation. This never moves territories: reactivating restores the
 * organisation's own history (statements, payouts, subscription records), never a territory another operator now runs.
 */
export const admin_partnerOrg_setStatus = onCall(async (req) => {
  const a = await superOnly(req);
  const ref = db.doc(`orgs/${str(req.data?.orgId, 80)}`);
  const o = (await ref.get()).data();
  if (!o || o.kind !== PARTNER_KIND) throw new HttpsError("not-found", "Partner organisation not found.");
  const status = req.data?.status;
  if (!ORG_STATUSES.includes(status) || status === "onboarding") throw new HttpsError("invalid-argument", "Choose active, suspended or exited.");
  const reason = str(req.data?.reason, 1000);
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Give a reason (at least 10 characters).");
  if (o.status === status) throw new HttpsError("already-exists", `The organisation is already ${status}.`);
  const now = Date.now();
  await ref.update({ status, statusHistory: FieldValue.arrayUnion({ from: o.status, to: status, by: a.email, atMs: now, reason }) });
  // Territories it still runs (no handover yet) and that are now held by someone else — reported, never changed here.
  const asg = await db.collection("territoryAssignments").where("orgId", "==", ref.id).get();
  const inForce = asg.docs.filter((d) => d.get("status") !== "cancelled" && d.get("fromMs") <= now && (d.get("toMs") == null || d.get("toMs") > now)).map((d) => d.get("territoryId"));
  const former = [...new Set(asg.docs.map((d) => d.get("territoryId")))].filter((t) => !inForce.includes(t));
  // Customers of a partner that leaves: its successor, or the country's orphan policy (partner onboarding).
  const customers = status === "exited" ? await (await import("./partnerOnboarding")).partnerExited(ref.id, a.email) : null;
  await audit(a, "franchise.partner_status", ref.path, { status: o.status }, { status, reason, customers }, ip(req));
  await notifyOrg(ref.id, "Partner account " + (status === "active" ? "reactivated" : status), status === "active"
    ? "Your partner account is active again. Your own history and statements are available. Territories now run by another operator are not restored."
    : status === "exited" ? "Your partner account has been closed. You can still sign in to see your statements and request payment of commission you earned."
      : "Your partner account is suspended. Contact SeloNaChipa.");
  return { ok: true, stillOperates: inForce, formerTerritories: former,
    note: status === "active" ? "Only the organisation's own history is restored. Territories another operator now runs stay with that operator." : undefined };
});

/** Daily (called from admin.ts runFranchiseDaily): a subscription that has expired opens a succession case for the territories its partner still runs. */
export async function autoOpenForExpired(subId: string, nowMs = Date.now()) {
  const s = (await db.doc(`franchiseSubscriptions/${subId}`).get()).data();
  if (!s) return null;
  const ids: string[] = [];
  for (const t of (s.territoryIds ?? []) as string[]) {
    const td = (await db.doc(`territories/${t}`).get()).data();
    if (!td || td.openSuccessionCaseId) continue;
    const cur = assignmentAt(await territoryAssignments(t), nowMs);
    if (cur && cur.orgId === s.partnerOrgId && cur.operatorType !== "platform") ids.push(t);
  }
  if (!ids.length) return null;
  const r = await openSuccessionCase(SYSTEM, { territoryIds: ids, trigger: "subscription_expired",
    reason: `Subscription ${subId} expired after the grace period (opened automatically).`, notes: "Opened by the daily subscription check. A Super Admin decides the outcome." }, nowMs);
  return r.id;
}
