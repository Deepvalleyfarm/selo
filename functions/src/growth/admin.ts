/**
 * Growth Network Control Centre (back office). Role-based: analysts read; finance approves and adjusts money;
 * compliance handles risk and investigations; super admins change configuration and correct attributions.
 * Every change needs a reason and is written to growthAudit (and the general auditLogs).
 */
import { AggregateField, FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { normaliseMsisdn } from "../domain";
import { audit, notify, requireAdmin } from "../util";
import { configProblems, normaliseCode, RISK_LEVELS, withDefaults, type GrowthConfig } from "./core";
import { adjustInTx, approve, reconcile, reject, reverseSource, runApprovals } from "./engine";
import { campaignProblems, type Campaign } from "./campaigns";
import { C, clearGrowthCache, ensureProfile, growthAudit, growthConfig, readLots } from "./store";

const ms = (t: any) => t?.toMillis?.() ?? null;
const reasonOf = (v: unknown, min = 5) => { const r = String(v ?? "").trim(); if (r.length < min) throw new HttpsError("invalid-argument", `Give a reason (at least ${min} characters) — it's kept in the audit log.`); return r.slice(0, 500); };
const READ = ["finance", "operations", "compliance", "analyst", "support"] as const;
const sum = async (q: FirebaseFirestore.Query, f: string) => Number((await q.aggregate({ v: AggregateField.sum(f) }).get()).data().v ?? 0);

export const admin_growthOverview = onCall(async (req) => {
  requireAdmin(req, ...READ);
  const cfg = await growthConfig(true);
  const W = db.collection("growthWallets"), CM = db.collection("growthCommissions");
  // Kwacha figures only (wallets of other currencies carry `currency`; their totals live in growthTotals/main_{CUR}).
  const kwachaW = (f: string) => Promise.all([sum(W, f), sum(W.where("currency", ">", ""), f)]).then(([all, other]) => all - other);
  const [totals, available, reserved, pending, debt, redeemed, expired, members, enrolled, attributions, held, appeals, risky, recon] = await Promise.all([
    C.totals().get(), kwachaW("availableNgwee"), kwachaW("reservedNgwee"), kwachaW("pendingNgwee"), kwachaW("debtNgwee"), kwachaW("redeemedNgwee"), kwachaW("expiredNgwee"),
    db.collection("growthProfiles").count().get(), db.collection("growthProfiles").where("enrolled", "==", true).count().get(),
    db.collection("growthAttributions").count().get(), CM.where("status", "==", "HELD_REVIEW").count().get(),
    db.collection("growthAppeals").where("status", "==", "open").count().get(), db.collection("growthRisk").where("level", "in", ["high", "suspicious", "under_investigation"]).count().get(),
    db.collection("growthReconciliations").orderBy("day", "desc").limit(1).get(),
  ]);
  const months0 = await db.collection("growthTotals").where("month", ">=", "0").orderBy("month", "desc").limit(60).get();
  const months = { docs: months0.docs.filter((m) => (m.get("currency") ?? "ZMW") === "ZMW").slice(0, 12) };
  const otherCurrencies = (await db.collection("growthTotals").where("currency", ">", "").get().catch(() => null))?.docs.filter((d) => d.id.startsWith("main_"))
    .map((d) => ({ currency: d.get("currency"), accruedNgwee: d.get("accruedNgwee") ?? 0, reversedNgwee: d.get("reversedNgwee") ?? 0, redeemedNgwee: d.get("redeemedNgwee") ?? 0, contributionNgwee: d.get("contributionNgwee") ?? 0 })) ?? [];
  const t = totals.data() ?? {};
  const byCategory: Record<string, { contributionNgwee: number; paidNgwee: number; count: number }> = {};
  const calcs = await db.collection("growthCalcs").where("at", ">=", Timestamp.fromMillis(Date.now() - 90 * 86_400_000)).select("category", "contribution.eligibleNgwee", "paidNgwee", "reversed").limit(10000).get();
  for (const d of calcs.docs) { const k = d.get("category"); const b = (byCategory[k] ??= { contributionNgwee: 0, paidNgwee: 0, count: 0 });
    b.contributionNgwee += Number(d.get("contribution.eligibleNgwee") ?? 0); b.paidNgwee += d.get("reversed") ? 0 : Number(d.get("paidNgwee") ?? 0); b.count++; }
  const byRole: Record<string, number> = {};
  const cms = await CM.where("createdAt", ">=", Timestamp.fromMillis(Date.now() - 90 * 86_400_000)).where("status", "in", ["PENDING", "HELD_REVIEW", "APPROVED"]).select("actor", "amountNgwee").limit(10000).get();
  for (const d of cms.docs) byRole[d.get("actor")] = (byRole[d.get("actor")] ?? 0) + Number(d.get("amountNgwee") ?? 0);
  const camps = await db.collection("growthCampaigns").orderBy("startAt", "desc").limit(30).get();
  const contribution = Number(t.contributionNgwee ?? 0), accrued = Number(t.accruedNgwee ?? 0), reversed = Number(t.reversedNgwee ?? 0);
  return {
    config: { enabled: cfg.enabled, accrualEnabled: cfg.accrualEnabled, campaignsEnabled: cfg.campaignsEnabled, level2Enabled: cfg.level2Enabled },
    liabilities: { availableNgwee: available, reservedNgwee: reserved, pendingNgwee: pending, outstandingNgwee: available + reserved + pending, debtNgwee: debt },
    lifetime: { accruedNgwee: accrued, reversedNgwee: reversed, approvedNgwee: Number(t.approvedNgwee ?? 0), redeemedNgwee: redeemed, expiredNgwee: expired,
      campaignNgwee: Number(t.campaignNgwee ?? 0), adjustmentsNgwee: Number(t.adjustmentsNgwee ?? 0), contributionNgwee: contribution, transactions: Number(t.transactions ?? 0),
      contributionAfterRewardsNgwee: contribution - (accrued - reversed) - Number(t.campaignNgwee ?? 0) },
    budget: { totalNgwee: cfg.totalBudgetNgwee, usedNgwee: accrued - reversed, monthlyNgwee: cfg.monthlyBudgetNgwee },
    months: months.docs.map((m) => ({ month: m.get("month"), accruedNgwee: m.get("accruedNgwee") ?? 0, reversedNgwee: m.get("reversedNgwee") ?? 0, approvedNgwee: m.get("approvedNgwee") ?? 0,
      redeemedNgwee: m.get("redeemedNgwee") ?? 0, expiredNgwee: m.get("expiredNgwee") ?? 0, contributionNgwee: m.get("contributionNgwee") ?? 0, campaignNgwee: m.get("campaignNgwee") ?? 0,
      transactions: m.get("transactions") ?? 0 })),
    byCategory, byActor: byRole, otherCurrencies,
    campaigns: camps.docs.map((c) => ({ id: c.id, name: c.get("name"), status: c.get("status"), spentNgwee: c.get("spentNgwee") ?? 0, budgetNgwee: c.get("budgetNgwee"), grants: c.get("grants") ?? 0 })),
    counts: { members: members.data().count, enrolled: enrolled.data().count, attributions: attributions.data().count, heldForReview: held.data().count,
      openAppeals: appeals.data().count, highRisk: risky.data().count },
    reconciliation: recon.docs[0] ? { day: recon.docs[0].get("day"), ok: recon.docs[0].get("ok"), exceptionCount: recon.docs[0].get("exceptionCount") } : null,
  };
});

export const admin_growthConfig = onCall(async (req) => {
  requireAdmin(req, ...READ);
  const s = await C.config().get();
  return { config: withDefaults(s.data()), updatedAt: ms(s.get("updatedAt")), updatedBy: s.get("updatedByEmail") ?? null };
});

export const admin_growthConfigSave = onCall(async (req) => {
  const a = requireAdmin(req); // super admin only
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can change the programme configuration.");
  const reason = reasonOf(req.data?.reason, 10);
  const before = withDefaults((await C.config().get()).data());
  const next = withDefaults({ ...before, ...(req.data?.config ?? {}) }) as GrowthConfig;
  const problems = configProblems(next);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  if (next.level2Enabled && !before.level2Enabled && !next.legalReview.level2Approved) throw new HttpsError("failed-precondition", "Record the legal review first.");
  await C.config().set({ ...JSON.parse(JSON.stringify(next)), updatedAt: FieldValue.serverTimestamp(), updatedBy: a.uid, updatedByEmail: a.email });
  clearGrowthCache();
  await growthAudit(a, "config.save", "growthConfig/main", before, next, reason);
  await audit(a, "growth.config", "growthConfig/main", null, { reason });
  return { ok: true };
});

/** Emergency switch: stop (or resume) new commissions and campaign rewards without touching the marketplace. */
export const admin_growthEmergency = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const reason = reasonOf(req.data?.reason, 10);
  const on = req.data?.accrualEnabled === true;
  if (on && a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can resume rewards.");
  const before = withDefaults((await C.config().get()).data());
  await C.config().set({ accrualEnabled: on, updatedAt: FieldValue.serverTimestamp(), updatedBy: a.uid, updatedByEmail: a.email }, { merge: true });
  clearGrowthCache();
  await growthAudit(a, on ? "emergency.resume" : "emergency.stop", "growthConfig/main", { accrualEnabled: before.accrualEnabled }, { accrualEnabled: on }, reason);
  return { ok: true, accrualEnabled: on };
});

/** Find members by phone, referral code, name or id. */
export const admin_growthSearch = onCall(async (req) => {
  requireAdmin(req, ...READ);
  const q = String(req.data?.q ?? "").trim();
  if (q.length < 3) return { results: [] };
  const uids = new Set<string>();
  const msisdn = normaliseMsisdn(q);
  if (msisdn) { const i = await db.doc(`msisdnIndex/${msisdn}`).get(); if (i.exists) uids.add(i.get("uid")); }
  const code = normaliseCode(q);
  if (code) { const c = await C.code(code).get(); if (c.exists) uids.add(c.get("uid")); }
  if ((await db.doc(`users/${q}`).get()).exists) uids.add(q);
  if (!uids.size) {
    const byName = await db.collection("growthProfiles").where("name", ">=", q).where("name", "<=", `${q}`).limit(20).get();
    byName.docs.forEach((d) => uids.add(d.id));
  }
  const out = [];
  for (const uid of [...uids].slice(0, 20)) {
    const [u, p, w, r] = await Promise.all([db.doc(`users/${uid}`).get(), C.profile(uid).get(), C.wallet(uid).get(), C.risk(uid).get()]);
    out.push({ uid, name: u.get("storeName") ?? u.get("fullName") ?? "", role: u.get("role"), msisdn: u.get("msisdn") ?? null, code: p.get("code") ?? null,
      direct: p.get("counts.direct") ?? 0, revenueClients: p.get("counts.revenueClients") ?? 0, availableNgwee: w.get("availableNgwee") ?? 0, risk: r.get("level") ?? "low" });
  }
  return { results: out };
});

/** Full view of one member: identity, sponsor chain, network, commissions, wallet ledger, risk and grants. */
export const admin_growthMember = onCall(async (req) => {
  requireAdmin(req, ...READ);
  const uid = String(req.data?.uid ?? "");
  const u = await db.doc(`users/${uid}`).get();
  if (!u.exists) throw new HttpsError("not-found", "No such member.");
  const prof = await ensureProfile(uid, u.data());
  const [att, w, risk, l1, l2, cms, txs, ev, grants, corr, sig] = await Promise.all([
    C.attribution(uid).get(), C.wallet(uid).get(), C.risk(uid).get(),
    db.collection("growthAttributions").where("sponsorUid", "==", uid).orderBy("at", "desc").limit(300).get(),
    db.collection("growthAttributions").where("ancestors", "array-contains", uid).limit(600).get(),
    db.collection("growthCommissions").where("beneficiaryUid", "==", uid).orderBy("createdAt", "desc").limit(200).get(),
    db.collection("growthWalletTx").where("uid", "==", uid).orderBy("at", "desc").limit(200).get(),
    db.collection("growthRiskEvents").where("uid", "==", uid).orderBy("at", "desc").limit(50).get(),
    db.collection("growthGrants").where("uid", "==", uid).limit(50).get(),
    db.collection("growthAttributionCorrections").where("uid", "==", uid).limit(20).get(),
    db.doc(`growthSignals/${uid}`).get(),
  ]);
  const names = async (ids: string[]) => { const s = ids.length ? await db.getAll(...ids.map((i) => db.doc(`users/${i}`))) : []; return Object.fromEntries(s.map((d) => [d.id, d.get("storeName") ?? d.get("fullName") ?? d.id])); };
  const chain = (prof.ancestors ?? []) as string[];
  const memberIds = [...l1.docs.map((d) => d.id), ...l2.docs.filter((d) => d.get("ancestors")?.[1] === uid).map((d) => d.id)];
  const nm = await names([...chain, ...memberIds.slice(0, 300)]);
  return {
    user: { uid, name: u.get("storeName") ?? u.get("fullName"), role: u.get("role"), msisdn: u.get("msisdn"), accountStatus: u.get("accountStatus"), createdAt: ms(u.get("createdAt")) },
    profile: { code: prof.code, enrolled: !!prof.enrolled, linkDisabled: !!prof.linkDisabled, disqualified: !!prof.disqualified, counts: prof.counts ?? {}, revenueGenerating: !!prof.revenueGenerating,
      roles: prof.roles ?? {}, networkContributionNgwee: prof.networkContributionNgwee ?? 0 },
    attribution: att.exists ? { ...att.data(), at: ms(att.get("at")) } : null,
    chain: chain.map((id, i) => ({ uid: id, level: i + 1, name: nm[id] ?? id })),
    network: [...l1.docs.map((d) => ({ uid: d.id, level: 1, name: nm[d.id], role: d.get("role"), source: d.get("source"), at: ms(d.get("at")) })),
      ...l2.docs.filter((d) => d.get("ancestors")?.[1] === uid).map((d) => ({ uid: d.id, level: 2, name: nm[d.id], role: d.get("role"), source: d.get("source"), at: ms(d.get("at")), via: d.get("sponsorUid") }))],
    wallet: w.data() ?? {}, risk: { level: risk.get("level") ?? "low", reasons: risk.get("reasons") ?? [], note: risk.get("note") ?? null },
    signals: { devices: (sig.get("deviceHashes") ?? []).length, networks: (sig.get("ipHashes") ?? []).length },
    commissions: cms.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: ms(d.get("createdAt")), availableAt: ms(d.get("availableAt")), approvedAt: ms(d.get("approvedAt")), expiresAt: ms(d.get("expiresAt")), reversedAt: ms(d.get("reversedAt")) })),
    ledger: txs.docs.map((d) => ({ id: d.id, ...d.data(), at: ms(d.get("at")) })),
    riskEvents: ev.docs.map((d) => ({ id: d.id, ...d.data(), at: ms(d.get("at")) })),
    grants: grants.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: ms(d.get("createdAt")), validUntil: ms(d.get("validUntil")) })),
    corrections: corr.docs.map((d) => ({ id: d.id, ...d.data(), at: ms(d.get("at")) })),
  };
});

/**
 * Audited attribution correction (e.g. a proven dispute). The original attribution is kept in the corrections log; the
 * member's sponsor chain and their downline's chains are rebuilt. Past commissions are not changed.
 */
export const admin_growthCorrectSponsor = onCall(async (req) => {
  const a = requireAdmin(req);
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can correct an attribution.");
  const reason = reasonOf(req.data?.reason, 15);
  const uid = String(req.data?.uid ?? ""), sponsor = req.data?.sponsorUid ? String(req.data.sponsorUid) : null;
  if (!(await db.doc(`users/${uid}`).get()).exists) throw new HttpsError("not-found", "No such member.");
  if (sponsor === uid) throw new HttpsError("invalid-argument", "A member can't sponsor themselves.");
  const sp = sponsor ? await ensureProfile(sponsor) : null;
  if (sponsor && !sp) throw new HttpsError("not-found", "No such sponsor.");
  if (sp && (sp.ancestors ?? []).includes(uid)) throw new HttpsError("failed-precondition", "That would create a loop (the new sponsor is in this member's downline).");
  const before = (await C.attribution(uid).get()).data() ?? null;
  const ancestors = sponsor ? [sponsor, ...((sp!.ancestors ?? []) as string[])].slice(0, 3) : [];
  const l1 = await db.collection("growthAttributions").where("sponsorUid", "==", uid).get();
  const l2 = await db.collection("growthAttributions").where("ancestors", "array-contains", uid).get();
  await db.runTransaction(async (tx) => {
    tx.create(db.collection("growthAttributionCorrections").doc(), { uid, before, newSponsorUid: sponsor, by: a.uid, byEmail: a.email, reason, at: FieldValue.serverTimestamp() });
    if (before?.sponsorUid) tx.set(C.profile(before.sponsorUid), { counts: { direct: FieldValue.increment(-1) } }, { merge: true });
    if (sponsor) tx.set(C.profile(sponsor), { counts: { direct: FieldValue.increment(1) } }, { merge: true });
    if (sponsor) tx.set(C.attribution(uid), { uid, sponsorUid: sponsor, ancestors, source: "admin_correction", corrected: true, role: before?.role ?? null, at: before?.at ?? FieldValue.serverTimestamp(), correctedAt: FieldValue.serverTimestamp() });
    else tx.delete(C.attribution(uid));
    tx.set(C.profile(uid), { sponsorUid: sponsor, ancestors }, { merge: true });
    // downline chains: [their sponsor..., uid, ...new ancestors]
    for (const d of [...l1.docs, ...l2.docs]) {
      const anc = (d.get("ancestors") ?? []) as string[]; const i = anc.indexOf(uid); if (i < 0) continue;
      const next = [...anc.slice(0, i + 1), ...ancestors].slice(0, 3);
      tx.update(d.ref, { ancestors: next }); tx.set(C.profile(d.id), { ancestors: next }, { merge: true });
    }
  });
  await growthAudit(a, "attribution.correct", `growthAttributions/${uid}`, before, { sponsorUid: sponsor, ancestors }, reason);
  return { ok: true };
});

export const admin_growthLink = onCall(async (req) => {
  const a = requireAdmin(req, "compliance", "operations");
  const reason = reasonOf(req.data?.reason);
  const uid = String(req.data?.uid ?? ""), disabled = req.data?.disabled === true;
  const p = await ensureProfile(uid);
  await C.profile(uid).set({ linkDisabled: disabled }, { merge: true });
  await C.code(p.code).set({ disabled }, { merge: true });
  await growthAudit(a, disabled ? "link.disable" : "link.enable", `growthProfiles/${uid}`, { linkDisabled: !!p.linkDisabled }, { linkDisabled: disabled }, reason);
  return { ok: true };
});

export const admin_growthQueue = onCall(async (req) => {
  requireAdmin(req, ...READ);
  const [held, appeals] = await Promise.all([
    db.collection("growthCommissions").where("status", "==", "HELD_REVIEW").orderBy("createdAt", "asc").limit(200).get(),
    db.collection("growthAppeals").where("status", "==", "open").orderBy("createdAt", "asc").limit(100).get(),
  ]);
  return { held: held.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: ms(d.get("createdAt")), availableAt: ms(d.get("availableAt")) })),
    appeals: appeals.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: ms(d.get("createdAt")) })) };
});

/** Approve or reject held rewards. Large rewards (over 10× the review threshold) need finance or a Super Admin. */
export const admin_growthDecide = onCall(async (req) => {
  const a = requireAdmin(req, "finance", "compliance");
  const reason = reasonOf(req.data?.reason);
  const ids = (Array.isArray(req.data?.ids) ? req.data.ids : [req.data?.id]).filter((x: unknown) => typeof x === "string").slice(0, 100) as string[];
  const cfg = await growthConfig();
  let done = 0;
  for (const id of ids) {
    const c = await C.commission(id).get();
    if (!c.exists) continue;
    if (req.data?.decision === "approve") {
      if (Number(c.get("amountNgwee")) > cfg.manualReviewAboveNgwee * 10 && !["finance", "super_admin"].includes(a.role)) throw new HttpsError("permission-denied", "High-value rewards need finance approval.");
      if (await approve(id, a.uid, cfg)) done++;
    } else if (await reject(id, a.uid, reason)) done++;
    await growthAudit(a, `commission.${req.data?.decision === "approve" ? "approve" : "reject"}`, `growthCommissions/${id}`, { status: c.get("status") }, null, reason);
  }
  return { done };
});

export const admin_growthAppeal = onCall(async (req) => {
  const a = requireAdmin(req, "compliance", "support", "finance");
  const reply = reasonOf(req.data?.reply, 5);
  const ref = db.doc(`growthAppeals/${String(req.data?.id ?? "")}`);
  const s = await ref.get();
  if (!s.exists) throw new HttpsError("not-found", "No such appeal.");
  await ref.update({ status: req.data?.outcome === "upheld" ? "upheld" : "dismissed", reply, decidedBy: a.uid, decidedAt: FieldValue.serverTimestamp() });
  await notify(s.get("uid"), "Your Growth Network appeal", reply, "GROWTH", "selo://growth").catch(() => undefined);
  await growthAudit(a, "appeal.decide", ref.path, { status: "open" }, { outcome: req.data?.outcome }, reply);
  return { ok: true };
});

/** Manual reward correction (credit or debit of reward credits only — never cash). */
export const admin_growthAdjust = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const reason = reasonOf(req.data?.reason, 10);
  const uid = String(req.data?.uid ?? ""), amount = Math.round(Number(req.data?.amountNgwee));
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1_000_000) throw new HttpsError("invalid-argument", "Enter an amount between -K10,000 and K10,000 (not zero).");
  if (!(await db.doc(`users/${uid}`).get()).exists) throw new HttpsError("not-found", "No such member.");
  const cfg = await growthConfig();
  const key = typeof req.data?.idempotencyKey === "string" ? req.data.idempotencyKey.slice(0, 80) : null;
  await db.runTransaction(async (tx) => {
    if (key) { const k = await tx.get(db.doc(`growthAdjustKeys/${key}`)); if (k.exists) return; }
    const w = await tx.get(C.wallet(uid));
    const lots = amount < 0 ? await readLots(tx, uid) : [];
    if (key) tx.create(db.doc(`growthAdjustKeys/${key}`), { uid, amount, at: FieldValue.serverTimestamp() });
    adjustInTx(tx, uid, amount, w, lots.sort((x, y) => x.expiresAtMs - y.expiresAtMs), cfg, { by: a.uid, byEmail: a.email, reason });
  });
  await growthAudit(a, "wallet.adjust", `growthWallets/${uid}`, null, { amountNgwee: amount }, reason);
  return { ok: true };
});

export const admin_growthRisk = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const reason = reasonOf(req.data?.reason, 10);
  const uid = String(req.data?.uid ?? "");
  const before = (await C.risk(uid).get()).data() ?? null;
  const upd: Record<string, unknown> = { uid, note: reason, reviewedBy: a.uid, updatedAt: FieldValue.serverTimestamp() };
  if (req.data?.level) { if (!RISK_LEVELS.includes(req.data.level)) throw new HttpsError("invalid-argument", "Unknown risk level."); upd.level = req.data.level; }
  await C.risk(uid).set(upd, { merge: true });
  if (typeof req.data?.disqualified === "boolean") await C.profile(uid).set({ disqualified: req.data.disqualified }, { merge: true });
  if (req.data?.closeEvents) { const ev = await db.collection("growthRiskEvents").where("uid", "==", uid).where("status", "==", "open").get(); for (const d of ev.docs) await d.ref.update({ status: "closed", closedBy: a.uid }); }
  await growthAudit(a, "risk.update", `growthRisk/${uid}`, before, { level: req.data?.level ?? null, disqualified: req.data?.disqualified ?? null }, reason);
  return { ok: true };
});

export const admin_growthRiskEvents = onCall(async (req) => {
  requireAdmin(req, ...READ);
  const s = await db.collection("growthRiskEvents").where("status", "==", "open").orderBy("at", "desc").limit(200).get();
  const risky = await db.collection("growthRisk").where("level", "in", ["medium", "high", "suspicious", "under_investigation"]).limit(200).get();
  return { events: s.docs.map((d) => ({ id: d.id, ...d.data(), at: ms(d.get("at")) })), accounts: risky.docs.map((d) => ({ uid: d.id, level: d.get("level"), reasons: d.get("reasons") ?? [], note: d.get("note") ?? null })) };
});

/** Manually reverse every reward from one transaction (fraud found after the fact). */
export const admin_growthReverse = onCall(async (req) => {
  const a = requireAdmin(req, "finance", "compliance");
  const reason = reasonOf(req.data?.reason, 10);
  const calcId = String(req.data?.calcId ?? "");
  const n = await reverseSource(calcId, reason, a.uid);
  await growthAudit(a, "source.reverse", `growthCalcs/${calcId}`, null, { reversed: n }, reason);
  return { reversed: n };
});

export const admin_growthCampaigns = onCall(async (req) => {
  requireAdmin(req, ...READ);
  const s = await db.collection("growthCampaigns").orderBy("startAt", "desc").limit(100).get();
  return { campaigns: s.docs.map((d) => ({ id: d.id, ...d.data(), startAt: ms(d.get("startAt")), endAt: ms(d.get("endAt")) })) };
});

export const admin_growthCampaignSave = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "finance");
  const reason = reasonOf(req.data?.reason);
  const d = req.data?.campaign ?? {};
  const c: Partial<Campaign> = { name: String(d.name ?? "").trim().slice(0, 80), description: String(d.description ?? "").trim().slice(0, 300),
    roles: (Array.isArray(d.roles) ? d.roles : []).filter((r: string) => ["BUYER", "SELLER", "RIDER", "RESTAURANT"].includes(r)),
    metric: d.metric, targetRole: ["BUYER", "SELLER", "RIDER", "RESTAURANT"].includes(d.targetRole) ? d.targetRole : null, target: Number(d.target),
    reward: { type: d.reward?.type, amountNgwee: Math.round(Number(d.reward?.amountNgwee ?? 0)) || undefined, pct: Number(d.reward?.pct ?? 0) || undefined,
      days: Number(d.reward?.days ?? 0) || undefined, capNgwee: Math.round(Number(d.reward?.capNgwee ?? 0)) || undefined },
    budgetNgwee: Math.round(Number(d.budgetNgwee)), startAt: Timestamp.fromMillis(Number(d.startAt) || Date.now()), endAt: Timestamp.fromMillis(Number(d.endAt) || Date.now() + 30 * 86_400_000) };
  const problems = campaignProblems(c);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const id = typeof req.data?.id === "string" && req.data.id ? req.data.id : null;
  const clean = JSON.parse(JSON.stringify({ ...c, startAt: null, endAt: null }));
  if (id) {
    const before = (await db.doc(`growthCampaigns/${id}`).get()).data();
    if (!before) throw new HttpsError("not-found", "No such campaign.");
    if (Number(before.spentNgwee ?? 0) > c.budgetNgwee!) throw new HttpsError("failed-precondition", "The budget can't be lower than what's already been spent.");
    await db.doc(`growthCampaigns/${id}`).update({ ...clean, startAt: c.startAt, endAt: c.endAt, updatedAt: FieldValue.serverTimestamp() });
    await growthAudit(a, "campaign.update", `growthCampaigns/${id}`, before, c, reason);
    return { id };
  }
  const ref = await db.collection("growthCampaigns").add({ ...clean, startAt: c.startAt, endAt: c.endAt, status: "paused", spentNgwee: 0, grants: 0, createdBy: a.uid, createdAt: FieldValue.serverTimestamp() });
  await growthAudit(a, "campaign.create", ref.path, null, c, reason);
  return { id: ref.id };
});

export const admin_growthCampaignStatus = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "finance");
  const reason = reasonOf(req.data?.reason);
  const status = req.data?.status;
  if (!["active", "paused", "ended"].includes(status)) throw new HttpsError("invalid-argument", "Unknown status.");
  const ref = db.doc(`growthCampaigns/${String(req.data?.id ?? "")}`);
  const before = (await ref.get()).data();
  if (!before) throw new HttpsError("not-found", "No such campaign.");
  await ref.update({ status, updatedAt: FieldValue.serverTimestamp() });
  await growthAudit(a, `campaign.${status}`, ref.path, { status: before.status }, { status }, reason);
  if (status === "active" && req.data?.announce === true) {
    const profs = await db.collection("growthProfiles").where("enrolled", "==", true).limit(2000).get();
    for (const p of profs.docs) if (!p.get("promoOptOut") && (before.roles ?? []).includes(p.get("role")))
      await notify(p.id, `New campaign: ${before.name}`, String(before.description ?? "").slice(0, 160), "GROWTH_CAMPAIGN", "selo://growth").catch(() => undefined);
  }
  return { ok: true };
});

/** Report rows for CSV / Excel / PDF export in the back office. */
export const admin_growthReport = onCall({ timeoutSeconds: 120 }, async (req) => {
  requireAdmin(req, ...READ);
  const type = String(req.data?.type ?? "commissions");
  const from = Timestamp.fromMillis(Number(req.data?.from) || Date.now() - 30 * 86_400_000), to = Timestamp.fromMillis(Number(req.data?.to) || Date.now());
  const K = (n: unknown) => (Number(n ?? 0) / 100).toFixed(2);
  const date = (t: any) => t?.toDate?.().toISOString().slice(0, 19).replace("T", " ") ?? "";
  switch (type) {
    case "commissions": {
      const s = await db.collection("growthCommissions").where("createdAt", ">=", from).where("createdAt", "<=", to).limit(20000).get();
      return { columns: ["Commission", "Beneficiary", "Level", "Category", "Participant", "Source", "Eligible contribution (K)", "Rate %", "Amount (K)", "Status", "Hold / reversal", "Created", "Approved"],
        rows: s.docs.map((d) => { const c = d.data(); return [d.id, c.beneficiaryUid, c.level, c.category, c.actor, `${c.sourceKind}/${c.sourceId}`, K(c.eligibleNgwee), c.rateBps / 100, K(c.amountNgwee), c.status, c.holdReason ?? c.reversalReason ?? "", date(c.createdAt), date(c.approvedAt)]; }) };
    }
    case "acquisition": {
      const s = await db.collection("growthAttributions").where("at", ">=", from).where("at", "<=", to).limit(20000).get();
      const profs = new Map<string, any>();
      for (let i = 0; i < s.docs.length; i += 100) (await db.getAll(...s.docs.slice(i, i + 100).map((d) => C.profile(d.id)))).forEach((p) => profs.set(p.id, p.data()));
      return { columns: ["Member", "Account type", "Sponsor", "Level-2 sponsor", "Source", "Campaign", "Joined", "Revenue-generating", "Settled transactions"],
        rows: s.docs.map((d) => { const a = d.data(), p = profs.get(d.id) ?? {}; return [d.id, a.role, a.sponsorUid, a.ancestors?.[1] ?? "", a.source, a.campaignId ?? "", date(a.at), p.revenueGenerating ? "yes" : "no",
          Object.values((p.roles ?? {}) as Record<string, any>).reduce((x, r) => x + Number(r.settledTx ?? 0), 0)]; }) };
    }
    case "revenue_referrals": {
      const s = await db.collection("growthProfiles").where("revenueGeneratingAt", ">=", from).where("revenueGeneratingAt", "<=", to).limit(20000).get();
      return { columns: ["Member", "Account type", "Sponsor", "Revenue-generating since", "Network contribution (K)"],
        rows: s.docs.map((d) => [d.id, d.get("role"), d.get("sponsorUid") ?? "", date(d.get("revenueGeneratingAt")), K(d.get("networkContributionNgwee"))]) };
    }
    case "wallets": {
      const s = await db.collection("growthWallets").limit(20000).get();
      return { columns: ["Member", "Pending (K)", "Available (K)", "Reserved (K)", "Redeemed (K)", "Reversed (K)", "Expired (K)", "Debt offset (K)", "Lifetime (K)"],
        rows: s.docs.map((d) => [d.id, K(d.get("pendingNgwee")), K(d.get("availableNgwee")), K(d.get("reservedNgwee")), K(d.get("redeemedNgwee")), K(d.get("reversedNgwee")), K(d.get("expiredNgwee")), K(d.get("debtNgwee")), K(d.get("lifetimeNgwee"))]) };
    }
    case "fraud": {
      const s = await db.collection("growthRiskEvents").where("at", ">=", from).where("at", "<=", to).limit(20000).get();
      return { columns: ["Event", "Member", "Type", "Level", "Status", "Detail", "At"], rows: s.docs.map((d) => [d.id, d.get("uid"), d.get("type"), d.get("level"), d.get("status"), JSON.stringify(d.get("detail") ?? {}), date(d.get("at"))]) };
    }
    case "campaigns": {
      const s = await db.collection("growthCampaigns").limit(500).get();
      return { columns: ["Campaign", "Name", "Status", "Metric", "Target", "Reward", "Budget (K)", "Spent (K)", "Grants", "Start", "End"],
        rows: s.docs.map((d) => [d.id, d.get("name"), d.get("status"), d.get("metric"), d.get("target"), d.get("reward.type"), K(d.get("budgetNgwee")), K(d.get("spentNgwee")), d.get("grants") ?? 0, date(d.get("startAt")), date(d.get("endAt"))]) };
    }
    case "roles": {
      const s = await db.collection("growthCommissions").where("createdAt", ">=", from).where("createdAt", "<=", to).limit(20000).get();
      const agg = new Map<string, { n: number; amt: number; contrib: number }>();
      for (const d of s.docs) { if (["REVERSED", "REJECTED"].includes(d.get("status"))) continue; const k = `${d.get("category")}|${d.get("actor")}|L${d.get("level")}`; const v = agg.get(k) ?? { n: 0, amt: 0, contrib: 0 }; v.n++; v.amt += d.get("amountNgwee"); v.contrib += d.get("eligibleNgwee"); agg.set(k, v); }
      return { columns: ["Category", "Participant", "Level", "Rewards", "Amount (K)", "Eligible contribution (K)"], rows: [...agg.entries()].map(([k, v]) => [...k.split("|"), v.n, K(v.amt), K(v.contrib)]) };
    }
    case "profitability": {
      const s = await db.collection("growthCalcs").where("at", ">=", from).where("at", "<=", to).limit(20000).get();
      return { columns: ["Source", "Category", "Revenue (K)", "Tax (K)", "Processing (K)", "Variable (K)", "Credits used (K)", "Eligible contribution (K)", "Rewards (K)", "Retained (K)", "Reversed"],
        rows: s.docs.map((d) => { const c = d.get("contribution") ?? {}; return [d.id, d.get("category"), K(c.revenueNgwee), K(c.taxNgwee), K(c.processingNgwee), K(c.variableNgwee), K(c.creditFundedNgwee), K(c.eligibleNgwee), K(d.get("paidNgwee")), K(d.get("retainedNgwee")), d.get("reversed") ? "yes" : "no"]; }) };
    }
    default: throw new HttpsError("invalid-argument", "Unknown report.");
  }
});

export const admin_growthReconcile = onCall({ timeoutSeconds: 540 }, async (req) => {
  const a = requireAdmin(req, "finance");
  if (req.data?.runApprovals === true) await runApprovals();
  const r = await reconcile();
  await growthAudit(a, "reconcile.run", "growthReconciliations", null, { ok: r.ok, exceptions: r.exceptionCount }, "manual run");
  return { ...r, at: Date.now() };
});

export const admin_growthAudit = onCall(async (req) => {
  requireAdmin(req, ...READ);
  const s = await db.collection("growthAudit").orderBy("at", "desc").limit(200).get();
  return { entries: s.docs.map((d) => ({ id: d.id, ...d.data(), at: ms(d.get("at")) })) };
});
