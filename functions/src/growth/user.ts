/**
 * Growth Network — member callables (app and Restaurant HQ use the same ones). Members only ever see their own wallet
 * and a privacy-limited view of their network: first name + initial, account type, status and activity counts.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { requireUser } from "../util";
import { qualification, series, SKIP_HELP, STATUS_HELP, tierFor, consumeLots, type Category, type GrowthRole, type Period, redeemable } from "./core";
import { recordSignals, shareKit } from "./attribution";
import { C, ensureProfile, growthConfig, growthRoleOf } from "./store";
import { GROWTH_TERMS } from "./terms";

const ms = (t: any) => t?.toMillis?.() ?? null;
const shortName = (n: unknown) => { const p = String(n ?? "").trim().split(/\s+/); return p[0] ? `${p[0]}${p[1] ? ` ${p[1][0]}.` : ""}` : "Member"; };
const WALLET0 = { pendingNgwee: 0, availableNgwee: 0, reservedNgwee: 0, redeemedNgwee: 0, reversedNgwee: 0, expiredNgwee: 0, debtNgwee: 0, lifetimeNgwee: 0 };

/** One member's account state for each role they take part in. */
async function memberState(uid: string, prof: Record<string, any>, cfg: Awaited<ReturnType<typeof growthConfig>>, user?: Record<string, any>) {
  const u = user ?? (await db.doc(`users/${uid}`).get()).data() ?? {};
  const role = growthRoleOf(u);
  let orgStatus: string | null = null;
  if (role === "RESTAURANT") { const o = await db.collection("orgs").where("ownerUid", "==", uid).limit(1).get(); orgStatus = o.docs[0]?.get("status") ?? null; }
  const own = Number(prof.roles?.[role]?.settledTx ?? 0);
  const need = Number(cfg.qualification[role] ?? 1);
  return { role, state: qualification({ accountStatus: u.accountStatus, msisdnVerified: u.msisdnVerified, settledTx: prof.revenueGenerating ? Math.max(own, need) : own,
    lastTxAtMs: ms(prof.lastTxAt), disqualified: prof.disqualified, role, orgStatus }, cfg), name: u.storeName ?? u.fullName ?? "" };
}

export const growth_overview = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cfg = await growthConfig();
  const user = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const prof = await ensureProfile(uid, user);
  if (typeof req.data?.deviceId === "string") await recordSignals(uid, req.data.deviceId.slice(0, 80), req.rawRequest?.ip ?? null).catch(() => undefined);
  const [w, risk, kit, st, byStatus] = await Promise.all([
    C.wallet(uid).get(), C.risk(uid).get(), shareKit(uid), memberState(uid, prof, cfg, user),
    Promise.all(["PENDING", "HELD_REVIEW", "APPROVED", "REVERSED", "REJECTED"].map(async (s) => {
      const q = db.collection("growthCommissions").where("beneficiaryUid", "==", uid).where("status", "==", s);
      const [n, sum] = await Promise.all([q.count().get(), q.aggregate({ v: (await import("firebase-admin/firestore")).AggregateField.sum("amountNgwee") }).get()]);
      return [s, { count: n.data().count, amountNgwee: Number(sum.data().v ?? 0) }] as const;
    })),
  ]);
  const counts = prof.counts ?? {};
  const tier = tierFor(Number(counts.revenueClients ?? 0), Number(prof.networkContributionNgwee ?? 0), cfg.tiers);
  const commissions = Object.fromEntries(byStatus);
  const wallet = { ...WALLET0, ...(w.data() ?? {}) };
  const verified = await db.collection("growthAttributions").where("sponsorUid", "==", uid).count().get().then((r) => r.data().count);
  return {
    programme: { enabled: cfg.enabled, accrualEnabled: cfg.accrualEnabled, level2Enabled: cfg.level2Enabled, roleEnabled: cfg.roles[st.role], termsVersion: cfg.termsVersion,
      settlementDelayHours: cfg.settlementDelayHours, rewardExpiryDays: cfg.rewardExpiryDays, maxRedeemPct: cfg.redemption.maxPctOfOrder,
      rates: Object.fromEntries(Object.entries(cfg.categories).filter(([, r]) => r.enabled).map(([k, r]) => [k, { l1Pct: r.l1Pct, l2Pct: cfg.level2Enabled ? r.l2Pct : 0 }])) },
    me: { uid, role: st.role, state: st.state, enrolled: !!prof.enrolled, enrolledTermsVersion: prof.termsVersion ?? null, risk: String(risk.get("level") ?? "low"),
      sponsor: prof.sponsorUid ? shortName((await db.doc(`users/${prof.sponsorUid}`).get()).get("fullName")) : null, promoOptOut: !!prof.promoOptOut },
    share: kit,
    stats: { invitations: Number(counts.invitations ?? 0), clicks: Number(counts.clicks ?? 0), registrations: verified, direct: Number(counts.direct ?? 0),
      indirect: Number(counts.indirect ?? 0), directByRole: counts.directByRole ?? {}, revenueClients: Number(counts.revenueClients ?? 0),
      revenueClientsL2: Number(counts.revenueClientsL2 ?? 0), networkTxNgwee: Number(prof.networkTxNgwee ?? 0), networkTxCount: Number(prof.networkTxCount ?? 0),
      networkContributionNgwee: Number(prof.networkContributionNgwee ?? 0) + Number(prof.networkL2ContributionNgwee ?? 0) },
    commissions, wallet, tier: { name: tier.name, next: tier.next }, statusHelp: STATUS_HELP,
  };
});

export const growth_enrol = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cfg = await growthConfig();
  if (!cfg.enabled) throw new HttpsError("failed-precondition", "The Growth Network is paused.");
  if (req.data?.accept !== true || req.data?.termsVersion !== cfg.termsVersion) throw new HttpsError("invalid-argument", "Read and accept the current programme rules.");
  await ensureProfile(uid);
  await C.profile(uid).set({ enrolled: true, termsVersion: cfg.termsVersion, enrolledAt: FieldValue.serverTimestamp() }, { merge: true });
  return { ok: true };
});

export const growth_prefs = onCall(async (req) => {
  const { uid } = requireUser(req);
  await C.profile(uid).set({ promoOptOut: req.data?.promoOptOut === true }, { merge: true });
  return { ok: true };
});

/** Direct (level 1) and indirect (level 2) members, privacy-limited, with filters. */
export const growth_network = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cfg = await growthConfig();
  const level = Number(req.data?.level ?? 0), roleF = typeof req.data?.role === "string" ? req.data.role : null;
  const [l1, l2] = await Promise.all([
    level === 2 ? Promise.resolve(null) : db.collection("growthAttributions").where("sponsorUid", "==", uid).orderBy("at", "desc").limit(300).get(),
    level === 1 ? Promise.resolve(null) : db.collection("growthAttributions").where("ancestors", "array-contains", uid).orderBy("at", "desc").limit(600).get(),
  ]);
  const rows = [...(l1?.docs ?? []).map((d) => ({ d, level: 1 })), ...(l2?.docs ?? []).filter((d) => d.get("ancestors")?.[1] === uid).map((d) => ({ d, level: 2 }))]
    .filter((r) => !roleF || r.d.get("role") === roleF);
  const earned = new Map<string, number>();
  const cm = await db.collection("growthCommissions").where("beneficiaryUid", "==", uid).where("status", "in", ["PENDING", "HELD_REVIEW", "APPROVED"]).limit(2000).get();
  for (const c of cm.docs) earned.set(c.get("actorUid"), (earned.get(c.get("actorUid")) ?? 0) + Number(c.get("amountNgwee") ?? 0));
  const out = [];
  for (let i = 0; i < rows.length; i += 100) {
    const slice = rows.slice(i, i + 100);
    const [users, profs] = await Promise.all([db.getAll(...slice.map((r) => db.doc(`users/${r.d.id}`))), db.getAll(...slice.map((r) => C.profile(r.d.id)))]);
    for (const [k, r] of slice.entries()) {
      const u = users[k].data() ?? {}, p = profs[k].data() ?? {};
      const st = await memberState(r.d.id, p, cfg, u);
      const settled = Object.values((p.roles ?? {}) as Record<string, { settledTx?: number }>).reduce((s, x) => s + Number(x.settledTx ?? 0), 0);
      out.push({ id: r.d.id.slice(0, 6), level: r.level, name: shortName(u.storeName ?? u.fullName), role: r.d.get("role"), state: st.state,
        revenueGenerating: !!p.revenueGenerating, joinedAt: ms(r.d.get("at")), transactions: settled, earnedNgwee: earned.get(r.d.id) ?? 0,
        via: r.level === 2 ? shortName((await db.doc(`users/${r.d.get("sponsorUid")}`).get()).get("fullName")) : null });
    }
  }
  const summary = { direct: out.filter((x) => x.level === 1).length, indirect: out.filter((x) => x.level === 2).length,
    verified: out.filter((x) => ["verified", "active", "revenue_generating"].includes(x.state)).length, revenue: out.filter((x) => x.state === "revenue_generating").length,
    inactive: out.filter((x) => x.state === "inactive").length, suspended: out.filter((x) => ["suspended", "disqualified"].includes(x.state)).length };
  return { members: out, summary };
});

export const growth_commissions = onCall(async (req) => {
  const { uid } = requireUser(req);
  let q = db.collection("growthCommissions").where("beneficiaryUid", "==", uid);
  if (typeof req.data?.status === "string" && req.data.status) q = q.where("status", "==", req.data.status);
  if ([1, 2].includes(Number(req.data?.level))) q = q.where("level", "==", Number(req.data.level));
  const s = await q.orderBy("createdAt", "desc").limit(Math.min(200, Number(req.data?.limit ?? 100))).get();
  const calcs = await db.getAll(...[...new Set(s.docs.map((d) => d.get("calcId")))].slice(0, 200).map((c) => C.calc(c)));
  const calcOf = new Map(calcs.map((c) => [c.id, c.data()]));
  return { items: s.docs.map((d) => { const c = d.data(), k = calcOf.get(c.calcId);
    return { id: d.id, status: c.status, help: STATUS_HELP[c.status] ?? "", holdReason: c.holdReason ?? null, reversalReason: c.reversalReason ?? null,
      level: c.level, kind: c.kind ?? "referral", category: c.category, actor: c.actor, amountNgwee: c.amountNgwee, ratePct: c.rateBps / 100,
      eligibleNgwee: c.eligibleNgwee, revenueNgwee: k?.contribution?.revenueNgwee ?? null, createdAt: ms(c.createdAt), availableAt: ms(c.availableAt), approvedAt: ms(c.approvedAt),
      expiresAt: ms(c.expiresAt), source: `${c.sourceKind} ${String(c.sourceId).slice(-6)}` }; }), skipHelp: SKIP_HELP };
});

export const growth_ledger = onCall(async (req) => {
  const { uid } = requireUser(req);
  const s = await db.collection("growthWalletTx").where("uid", "==", uid).orderBy("at", "desc").limit(Math.min(300, Number(req.data?.limit ?? 100))).get();
  const lots = await C.lots().where("uid", "==", uid).where("remainingNgwee", ">", 0).get();
  return { entries: s.docs.map((d) => ({ id: d.id, type: d.get("type"), delta: d.get("delta"), at: ms(d.get("at")), sourceKind: d.get("sourceKind") ?? null,
      sourceId: d.get("sourceId") ? String(d.get("sourceId")).slice(-8) : null, reason: d.get("reason") ?? null })),
    lots: lots.docs.map((l) => ({ remainingNgwee: l.get("remainingNgwee"), expiresAt: ms(l.get("expiresAt")), restrict: l.get("restrict") ?? null, source: l.get("source") }))
      .sort((a, b) => (a.expiresAt ?? 0) - (b.expiresAt ?? 0)) };
});

/** How much of a checkout the member's credits can pay (the server decides again when the order is placed). */
export const growth_redeemPreview = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cfg = await growthConfig();
  const category = String(req.data?.category ?? "product") as Category;
  const total = Math.max(0, Math.round(Number(req.data?.totalNgwee ?? 0)));
  const [w, lots] = await Promise.all([C.wallet(uid).get(), C.lots().where("uid", "==", uid).where("remainingNgwee", ">", 0).get()]);
  const usable = consumeLots(lots.docs.map((l) => ({ id: l.id, remainingNgwee: Number(l.get("remainingNgwee")), expiresAtMs: ms(l.get("expiresAt")) ?? 0, restrict: l.get("restrict") })),
    Number.MAX_SAFE_INTEGER, category).total;
  const available = Math.min(usable, Number(w.get("availableNgwee") ?? 0));
  return { availableNgwee: Number(w.get("availableNgwee") ?? 0), usableNgwee: available, applicableNgwee: redeemable(available, total, cfg, category), maxPct: cfg.redemption.maxPctOfOrder,
    enabled: cfg.redemption.enabled && !!cfg.redemption.categories[category] };
});

export const growth_benefits = onCall(async (req) => {
  const { uid } = requireUser(req);
  const user = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const role = growthRoleOf(user);
  const [grants, camps, prog] = await Promise.all([
    db.collection("growthGrants").where("uid", "==", uid).limit(100).get(),
    db.collection("growthCampaigns").where("status", "==", "active").limit(50).get(),
    db.collection("growthCampaignProgress").where("uid", "==", uid).limit(100).get(),
  ]);
  const p = new Map(prog.docs.map((d) => [d.get("campaignId"), d.get("progress")]));
  return {
    grants: grants.docs.map((g) => ({ id: g.id, campaign: g.get("campaignName"), type: g.get("type"), status: g.get("status"), amountNgwee: g.get("amountNgwee") ?? null,
      pct: g.get("pct") ?? null, capNgwee: g.get("capNgwee") ?? null, usedNgwee: g.get("usedNgwee") ?? null, validUntil: ms(g.get("validUntil")), at: ms(g.get("createdAt")) })),
    campaigns: camps.docs.filter((c) => (c.get("roles") ?? []).includes(role) && ms(c.get("endAt")) > Date.now()).map((c) => ({ id: c.id, name: c.get("name"), description: c.get("description"),
      metric: c.get("metric"), targetRole: c.get("targetRole") ?? null, target: c.get("target"), progress: p.get(c.id) ?? 0, reward: c.get("reward"),
      startAt: ms(c.get("startAt")), endAt: ms(c.get("endAt")), claimed: grants.docs.some((g) => g.get("campaignId") === c.id) })),
  };
});

export const growth_analytics = onCall(async (req) => {
  const { uid } = requireUser(req);
  const period = (["daily", "weekly", "monthly", "quarterly", "annually"].includes(req.data?.period) ? req.data.period : "monthly") as Period;
  const level = Number(req.data?.level ?? 0), role = typeof req.data?.role === "string" ? req.data.role as GrowthRole : null;
  const spanDays = { daily: 31, weekly: 120, monthly: 366, quarterly: 730, annually: 1830 }[period];
  const since = Timestamp.fromMillis(Date.now() - spanDays * 86_400_000);
  const [cm, att] = await Promise.all([
    db.collection("growthCommissions").where("beneficiaryUid", "==", uid).where("createdAt", ">=", since).limit(5000).get(),
    db.collection("growthAttributions").where("ancestors", "array-contains", uid).where("at", ">=", since).limit(5000).get(),
  ]);
  const roleOfActor = new Map<string, string>();
  att.docs.forEach((d) => roleOfActor.set(d.id, d.get("role")));
  const c = cm.docs.filter((d) => (!level || d.get("level") === level) && !["REVERSED", "REJECTED"].includes(d.get("status")) && (!role || roleOfActor.get(d.get("actorUid")) === role));
  const a = att.docs.filter((d) => (!level || (d.get("ancestors") ?? []).indexOf(uid) + 1 === level) && (!role || d.get("role") === role));
  return {
    period,
    earned: series(c.map((d) => ({ atMs: ms(d.get("createdAt")) ?? 0, value: Number(d.get("amountNgwee") ?? 0) })), period),
    contribution: series(c.map((d) => ({ atMs: ms(d.get("createdAt")) ?? 0, value: Number(d.get("eligibleNgwee") ?? 0) })), period),
    registrations: series(a.map((d) => ({ atMs: ms(d.get("at")) ?? 0, value: 1 })), period),
  };
});

export const growth_rules = onCall(async (req) => {
  requireUser(req);
  const cfg = await growthConfig();
  return { termsVersion: cfg.termsVersion, terms: GROWTH_TERMS, settlementDelayHours: cfg.settlementDelayHours, rewardExpiryDays: cfg.rewardExpiryDays,
    allocationCapPct: cfg.allocationCapPct, level2Enabled: cfg.level2Enabled, maxRedeemPct: cfg.redemption.maxPctOfOrder, qualification: cfg.qualification,
    rates: Object.fromEntries(Object.entries(cfg.categories).map(([k, r]) => [k, { enabled: r.enabled, l1Pct: r.l1Pct, l2Pct: cfg.level2Enabled ? r.l2Pct : 0 }])),
    statusHelp: STATUS_HELP, skipHelp: SKIP_HELP, tiers: cfg.tiers };
});

/** Appeal a decision (rejected / reversed reward, account review). Goes to the Control Centre queue. */
export const growth_appeal = onCall(async (req) => {
  const { uid } = requireUser(req);
  const message = String(req.data?.message ?? "").trim();
  if (message.length < 10) throw new HttpsError("invalid-argument", "Tell us what happened (at least 10 characters).");
  const open = await db.collection("growthAppeals").where("uid", "==", uid).where("status", "==", "open").count().get();
  if (open.data().count >= 3) throw new HttpsError("resource-exhausted", "You already have open appeals. We'll reply to those first.");
  const ref = await db.collection("growthAppeals").add({ uid, commissionId: typeof req.data?.commissionId === "string" ? req.data.commissionId.slice(0, 200) : null,
    message: message.slice(0, 1000), status: "open", createdAt: FieldValue.serverTimestamp() });
  return { id: ref.id };
});

/** Restaurant owners: the restaurants they referred (one per business, however many branches), with branch and order activity. */
export const growth_restaurantNetwork = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cfg = await growthConfig();
  const atts = await db.collection("growthAttributions").where("sponsorUid", "==", uid).limit(500).get();
  const others: Record<string, number> = {};
  const rest = atts.docs.filter((d) => { const r = d.get("role"); if (r !== "RESTAURANT") others[r] = (others[r] ?? 0) + 1; return r === "RESTAURANT" || d.get("role") === "SELLER"; });
  const earned = new Map<string, number>();
  const cm = await db.collection("growthCommissions").where("beneficiaryUid", "==", uid).where("status", "in", ["PENDING", "HELD_REVIEW", "APPROVED"]).limit(2000).get();
  for (const c of cm.docs) earned.set(c.get("actorUid"), (earned.get(c.get("actorUid")) ?? 0) + Number(c.get("amountNgwee") ?? 0));
  const out = [];
  for (const a of rest.slice(0, 200)) {
    const orgs = await db.collection("orgs").where("ownerUid", "==", a.id).limit(5).get();
    const orgsR = orgs.docs.filter((o) => !o.get("kind") || o.get("kind") === "restaurant");
    if (!orgsR.length) { if (a.get("role") === "SELLER") others.SELLER = (others.SELLER ?? 0) + 1; continue; }
    const [u, p] = await Promise.all([db.doc(`users/${a.id}`).get(), C.profile(a.id).get()]);
    for (const o of orgsR) {
      const branches = await o.ref.collection("branches").where("status", "==", "active").count().get();
      const settled = Number(p.get("roles.RESTAURANT.settledTx") ?? 0);
      out.push({ id: o.id, name: o.get("name") ?? "Restaurant", ownership: o.get("ownership") ?? null, activeBranches: branches.data().count, settledOrders: settled,
        state: qualification({ accountStatus: u.get("accountStatus"), settledTx: settled, lastTxAtMs: ms(p.get("lastTxAt")), disqualified: p.get("disqualified"), role: "RESTAURANT", orgStatus: o.get("status") }, cfg),
        earnedNgwee: earned.get(a.id) ?? 0, joinedAt: ms(a.get("at")) });
    }
  }
  return { restaurants: out, others };
});
