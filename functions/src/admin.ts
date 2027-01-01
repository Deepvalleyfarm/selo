import { getAuth } from "firebase-admin/auth";
import { getMessaging } from "firebase-admin/messaging";
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { DEFAULT_CONFIG, LIPILA_API_KEY, db, SMS_SECRETS } from "./config";
import { disburse, refund, retryPayout } from "./escrow";
import { overrideDeliveryCore } from "./deliveryConfirmation";
import { AdminRole, audit, notify, requireAdmin, securityEvent, str } from "./util";
import { createHash, randomBytes } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";

/**
 * Back office APIs. Every write is audited (auditLogs) and money/role/KYC changes only happen here,
 * so the web back office and the Android app always agree.
 */
const ip = (r: { rawRequest: { ip?: string } }) => r.rawRequest.ip;

export const admin_updateConfig = onCall(async (req) => {
  const a = requireAdmin(req, "finance", "operations");
  const changes = (req.data?.changes ?? {}) as Record<string, unknown>;
  const allowed = Object.keys(DEFAULT_CONFIG);
  const clean: Record<string, number | boolean> = {};
  for (const [k, v] of Object.entries(changes)) {
    if (!allowed.includes(k)) throw new HttpsError("invalid-argument", `Unknown setting ${k}.`);
    const def = (DEFAULT_CONFIG as Record<string, unknown>)[k];
    if (typeof def === "boolean") { if (typeof v !== "boolean") throw new HttpsError("invalid-argument", `${k} must be on or off.`); clean[k] = v; continue; }
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new HttpsError("invalid-argument", `${k} must be a positive number.`);
    if (k === "mapsCacheDays" && v > 30) throw new HttpsError("invalid-argument", "Google results may be cached for at most 30 days.");
    const buyerProblem = (await import("./franchise/buyerFees")).buyerConfigProblem(k, v);
    if (buyerProblem) throw new HttpsError("invalid-argument", buyerProblem);
    clean[k] = v;
  }
  const ref = db.doc("platformConfig/default");
  const before = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() ?? {};
    if (typeof req.data?.expectedVersion === "number" && (cur.version ?? 0) !== req.data.expectedVersion)
      throw new HttpsError("aborted", "Someone else changed the settings. Reload and try again.");
    tx.set(ref, { ...clean, version: (cur.version ?? 0) + 1, updatedBy: a.email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return cur;
  });
  await audit(a, "config.update", "platformConfig/default", Object.fromEntries(Object.keys(clean).map((k) => [k, before[k] ?? null])), clean, ip(req));
  return { ok: true, version: (before.version ?? 0) + 1 };
});

export const admin_setKyc = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const uid = str(req.data?.uid, "user");
  const approve = req.data?.approve === true;
  const reason = approve ? null : str(req.data?.reason, "reason", 300);
  const note = typeof req.data?.note === "string" ? req.data.note.trim().slice(0, 300) || null : null;
  const user = (await db.doc(`users/${uid}`).get()).data();
  if (!user) throw new HttpsError("not-found", "User not found.");
  await db.doc(`users/${uid}`).update({ accountStatus: approve ? "ACTIVE" : user.accountStatus, kycStatus: approve ? "VERIFIED" : "REJECTED",
    kycReason: reason, kycNote: note, kycDecidedBy: a.email, kycDecidedAt: FieldValue.serverTimestamp() });
  await db.doc(`kycQueue/${uid}`).set({ uid, role: user.role, status: approve ? "APPROVED" : "REJECTED", reason, note, decidedBy: a.email, decidedAt: FieldValue.serverTimestamp() }, { merge: true });
  await audit(a, approve ? "kyc.approve" : "kyc.reject", `users/${uid}`, { kycStatus: user.kycStatus }, { kycStatus: approve ? "VERIFIED" : "REJECTED", reason, note }, ip(req));
  await notify(uid, "Account Update", approve ? "Your account has been approved. Welcome to SeloNaChipa!" : `Your verification needs action: ${reason}`,
    "VERIFICATION_STATUS_UPDATE", "selo://profile");
  return { ok: true };
});

/**
 * The verification record for one applicant: ID type and number, TPIN, corporate details and the stored document
 * paths (the images themselves are read by compliance through Storage rules). Each view is written to the audit log.
 */
export const admin_kycDetail = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const uid = str(req.data?.uid, "user");
  const [user, kyc, queue] = await Promise.all([db.doc(`users/${uid}`).get(), db.doc(`users/${uid}/private/kyc`).get(), db.doc(`kycQueue/${uid}`).get()]);
  if (!user.exists) throw new HttpsError("not-found", "User not found.");
  await audit(a, "kyc.view", `users/${uid}`, null, null, ip(req));
  const k = kyc.data() ?? {};
  return { idType: k.idType ?? null, idNumber: k.idNumber ?? null, tpin: k.tpin ?? null, corporate: k.corporate ?? null,
    documents: (k.documents ?? {}) as Record<string, string>, submittedAt: k.submittedAt?.toMillis?.() ?? null,
    queue: queue.exists ? { status: queue.get("status"), reason: queue.get("reason") ?? null } : null };
});

/** Ask an applicant to upload (or re-take) their documents; they get a push and can upload from the app. */
export const admin_requestKycDocuments = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const uid = str(req.data?.uid, "user");
  const message = str(req.data?.message, "message", 300);
  const user = (await db.doc(`users/${uid}`).get()).data();
  if (!user) throw new HttpsError("not-found", "User not found.");
  await db.doc(`users/${uid}`).update({ kycStatus: "DOCUMENTS_REQUESTED", kycReason: message });
  await db.doc(`kycQueue/${uid}`).set({ uid, role: user.role, status: "AWAITING_DOCUMENTS", reason: message, requestedBy: a.email, requestedAt: FieldValue.serverTimestamp() }, { merge: true });
  await audit(a, "kyc.request_documents", `users/${uid}`, { kycStatus: user.kycStatus }, { kycStatus: "DOCUMENTS_REQUESTED", message }, ip(req));
  await notify(uid, "Documents needed", message, "VERIFICATION_STATUS_UPDATE", "selo://kyc");
  return { ok: true };
});

export const admin_suspendUser = onCall(async (req) => {
  const a = requireAdmin(req, "compliance", "support");
  const uid = str(req.data?.uid, "user");
  const suspend = req.data?.suspend !== false;
  const user = (await db.doc(`users/${uid}`).get()).data();
  if (!user) throw new HttpsError("not-found", "User not found.");
  if (["DELETING", "DELETED"].includes(user.accountStatus)) throw new HttpsError("failed-precondition", "This account was deleted by its owner.");
  await db.doc(`users/${uid}`).update({ accountStatus: suspend ? "SUSPENDED" : "ACTIVE" });
  if (suspend) { await getAuth().revokeRefreshTokens(uid); await db.doc(`riderPresence/${uid}`).set({ isOnline: false }, { merge: true }); await (await import("./geozones/ingest")).markRiderOffline(uid, "suspended").catch(() => undefined); }
  await audit(a, suspend ? "user.suspend" : "user.reactivate", `users/${uid}`, { accountStatus: user.accountStatus }, { accountStatus: suspend ? "SUSPENDED" : "ACTIVE" }, ip(req));
  return { ok: true };
});

/** Manual identity check by support → single-use reset token (legacy accounts without questions). */
export const admin_issueResetToken = onCall(async (req) => {
  const a = requireAdmin(req, "support");
  const uid = str(req.data?.uid, "user");
  const raw = randomBytes(24).toString("hex");
  await db.doc(`users/${uid}/private/security`).set({ resetTokenHash: createHash("sha256").update(raw).digest("hex"),
    resetTokenExpires: Timestamp.fromMillis(Date.now() + 30 * 60_000) }, { merge: true });
  await audit(a, "pin.manual_reset_token", `users/${uid}`, null, { expiresInMin: 30, note: str(req.data?.note, "verification note", 300) }, ip(req));
  await securityEvent("MANUAL_RESET_TOKEN", { uid, by: a.email });
  return { resetToken: `${uid}.${raw}` };
});

export const admin_retryPayout = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const a = requireAdmin(req, "finance");
  const ref = str(req.data?.ref, "payout");
  if (req.data?.markPaid === true) {
    const lipilaRef = str(req.data?.lipilaRef, "Lipila reference");
    await db.doc(`payouts/${ref}`).update({ status: "DISBURSED", manualLipilaRef: lipilaRef, completedAt: FieldValue.serverTimestamp() });
    await audit(a, "payout.mark_paid", `payouts/${ref}`, null, { lipilaRef }, ip(req));
  } else {
    await retryPayout(ref);
    await audit(a, "payout.retry", `payouts/${ref}`, null, null, ip(req));
  }
  return { ok: true };
});

export const admin_resolveDispute = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const a = requireAdmin(req, "support", "finance");
  const id = str(req.data?.disputeId, "dispute");
  const outcome = req.data?.outcome as "refund" | "release" | "split";
  const dRef = db.doc(`disputes/${id}`);
  const d = (await dRef.get()).data();
  if (!d) throw new HttpsError("not-found", "Dispute not found.");
  if (outcome === "refund") {
    const done = await refund(d.orderId, "Dispute resolved in your favour");
    // Large orders are still in escrow while disputed: a refund that didn't happen must not close the case.
    if (!done && d.kind === "order" && (await db.doc(`orders/${d.orderId}`).get()).get("releaseRule") === "BUYER_CODE") throw new HttpsError("failed-precondition", "This order's money was already released or refunded, so it can't be refunded from escrow.");
  }
  else if (outcome === "release") await overrideDeliveryCore(d.kind === "parcel" ? "parcel" : "order", d.orderId, a,
    `Dispute ${id} resolved in the rider's favour. ${String(req.data?.notes ?? "")}`.trim(), [`dispute:${id}`]);
  else if (outcome === "split") {
    const o = (await db.doc(`orders/${d.orderId}`).get()).data()!;
    const buyerShare = Math.round(Number(req.data?.buyerShareNgwee) || 0);
    if (buyerShare <= 0 || buyerShare > o.totalNgwee) throw new HttpsError("invalid-argument", "Enter the buyer's share.");
    if (o.fulfilment === "handover" && o.sellerPayoutStatus === "HELD") await (await import("./payments/orderPlan")).settleByDecision(d.orderId, `admin:${a.email}`, `Dispute ${id}: split`, buyerShare);
    else if (o.releaseRule === "BUYER_CODE" && o.sellerPayoutStatus === "HELD") throw new HttpsError("failed-precondition", "All the money for this order is still in escrow. Choose a full refund or a release.");
    else
    await disburse(`SELO-REF-${d.orderId}-P`, "refund", o.buyerUid, buyerShare, o.walletMsisdn, d.orderId);
  } else throw new HttpsError("invalid-argument", "Choose an outcome.");
  await dRef.update({ status: "RESOLVED", resolution: outcome, notes: req.data?.notes ?? null, resolvedBy: a.email, resolvedAt: FieldValue.serverTimestamp() });
  await audit(a, `dispute.${outcome}`, `disputes/${id}`, { status: d.status }, { status: "RESOLVED", outcome }, ip(req));
  return { ok: true };
});

export const admin_decideClaim = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const a = requireAdmin(req, "finance");
  const id = str(req.data?.claimId, "claim");
  const approve = req.data?.approve === true;
  const cRef = db.doc(`socialFundClaims/${id}`);
  const c = (await cRef.get()).data();
  if (!c || c.status !== "PENDING") throw new HttpsError("failed-precondition", "Claim already decided.");
  const amount = approve ? Math.round(Number(req.data?.amountNgwee ?? c.amountNgwee)) : 0;
  if (approve) {
    const rider = (await db.doc(`users/${c.riderUid}`).get()).data()!;
    await db.doc(`riderWallets/${c.riderUid}`).update({ socialFundNgwee: FieldValue.increment(-Math.min(amount, c.amountNgwee)) });
    await disburse(`SELO-SFC-${id}`, "social_fund_claim", c.riderUid, amount, rider.payoutWallet);
  }
  await cRef.update({ status: approve ? "APPROVED" : "REJECTED", approvedNgwee: amount, decidedBy: a.email, decidedAt: FieldValue.serverTimestamp(), reason: req.data?.reason ?? null });
  await audit(a, approve ? "claim.approve" : "claim.reject", `socialFundClaims/${id}`, null, { amount }, ip(req));
  await notify(c.riderUid, "Social Fund claim", approve ? `Approved: K${(amount / 100).toFixed(2)} is on its way.` : "Your claim was not approved. Tap for details.", "CLAIM_DECIDED");
  return { ok: true };
});

export const admin_moderateListing = onCall(async (req) => {
  const a = requireAdmin(req, "moderator");
  const id = str(req.data?.listingId, "listing");
  const status = req.data?.status as string;
  if (!["live", "paused", "removed"].includes(status)) throw new HttpsError("invalid-argument", "Invalid status.");
  const before = (await db.doc(`listings/${id}`).get()).data();
  await db.doc(`listings/${id}`).update({ status, moderatedBy: a.email, moderatedAt: FieldValue.serverTimestamp() });
  await audit(a, "listing.moderate", `listings/${id}`, { status: before?.status }, { status, reason: req.data?.reason ?? null }, ip(req));
  return { ok: true };
});

/** v6.2: stop a Boost or Feed Story (policy breach or seller request), optionally refunding the unused days. */
export const admin_endPromotion = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const a = requireAdmin(req, "moderator", "finance", "operations");
  const id = str(req.data?.promoId, "promotion");
  const reason = str(req.data?.reason, "reason", 200);
  const p = (await db.doc(`promotions/${id}`).get()).data();
  if (!p || p.status !== "ACTIVE") throw new HttpsError("failed-precondition", "Only live promotions can be ended.");
  const now = Date.now(), start = p.startsAt?.toMillis?.() ?? now, end = p.endsAt?.toMillis?.() ?? now;
  const unused = req.data?.refund ? Math.max(0, Math.floor((p.priceNgwee * (end - now)) / Math.max(1, end - start))) : 0;
  await db.doc(`promotions/${id}`).update({ status: "ENDED", endedAt: FieldValue.serverTimestamp(), endedBy: a.email, endReason: reason, refundNgwee: unused });
  await db.doc(`listings/${p.listingId}`).set({ [p.type === "story" ? "storyPromoId" : "boostPromoId"]: null }, { merge: true });
  if (unused > 0) {
    await disburse(`SELO-REF-PRM-${id}`, "promo_refund", p.sellerUid, unused, p.walletMsisdn);
    await db.doc(`platformRevenue/rev_refund_${id}`).set({ source: p.type === "story" ? "feed_story" : "boost", promoId: id, sellerUid: p.sellerUid,
      amountNgwee: -unused, refund: true, at: FieldValue.serverTimestamp() });
  }
  await notify(p.sellerUid, "Promotion stopped", `${p.listingTitle}: ${reason}${unused ? ` K${(unused / 100).toFixed(2)} is on its way back to you.` : ""}`, "PROMO_ENDED");
  await audit(a, "promotion.end", `promotions/${id}`, { status: "ACTIVE" }, { status: "ENDED", reason, refundNgwee: unused }, ip(req));
  return { ok: true, refundNgwee: unused };
});

/**
 * Notifications page: records the broadcast and returns at once; onBroadcastCreated (broadcasts.ts) sends the inbox
 * items and pushes (with sound) in the background, for any audience size, and writes delivery counts back.
 */
export const admin_sendNotification = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "moderator");
  const title = str(req.data?.title, "title", 80), body = str(req.data?.body, "message", 300);
  const { cleanAudience, audienceLabel } = await import("./broadcasts");
  const audience = cleanAudience(req.data?.audience);
  const ref = db.collection("broadcasts").doc();
  await ref.set({ title, body, audience, audienceLabel: audienceLabel(audience), status: "QUEUED", by: a.email ?? a.uid, createdAt: FieldValue.serverTimestamp() });
  await audit(a, "notification.send", `broadcasts/${ref.id}`, null, { title, audience }, ip(req));
  return { ok: true, broadcastId: ref.id };
});

/** Recent broadcasts with their delivery counts (Notifications page). */
export const admin_broadcasts = onCall(async (req) => {
  requireAdmin(req, "operations", "moderator");
  const docs = await db.collection("broadcasts").orderBy("createdAt", "desc").limit(20).get();
  const ms = (t: any) => (t?.toMillis ? t.toMillis() : null);
  return { broadcasts: docs.docs.map((d) => { const b = d.data(); return { id: d.id, title: b.title, body: b.body, audienceLabel: b.audienceLabel ?? "", status: b.status,
    users: b.users ?? null, usersWithDevice: b.usersWithDevice ?? null, devices: b.devices ?? null, delivered: b.delivered ?? null, failed: b.failed ?? null,
    by: b.by ?? null, createdAt: ms(b.createdAt), finishedAt: ms(b.finishedAt), error: b.error ?? null }; }) };
});

/** Super Admin only: grant or remove an admin role (custom claim). */
export const admin_setRole = onCall(async (req) => {
  const a = requireAdmin(req);
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can change admin roles.");
  const email = str(req.data?.email, "email");
  const role = (req.data?.role ?? null) as AdminRole | null;
  // Geographic scope (franchise/scope.ts): null/absent = global. A Super Admin is always global.
  let scope: string[] | null = null;
  if (role && req.data?.scope != null) {
    if (role === "super_admin") throw new HttpsError("invalid-argument", "A Super Admin always has global access; remove the area limit.");
    const { validateScope } = await import("./franchise/scope");
    const { geoData } = await import("./geozones/store");
    const v = validateScope(req.data.scope, await geoData(), (await db.collection("countries").get().catch(() => null))?.docs.map((d) => d.id).concat("ZM") ?? ["ZM"]);
    if (v.problems.length) throw new HttpsError("invalid-argument", v.problems.join(" "));
    scope = v.scope;
  }
  // A Country Director approves partners in principle for whole countries, so the role is always limited to countries.
  if (role === "country_director" && !(scope?.length && scope.every((k) => k.startsWith("country:"))))
    throw new HttpsError("invalid-argument", "Limit a Country Director to one or more countries (country areas only).");
  const user = await getAuth().getUserByEmail(email).catch(() => getAuth().createUser({ email }));
  const before = (await db.doc(`admins/${user.uid}`).get()).data() ?? null;
  // Firebase Auth is shared with Mabala: keep its claims (e.g. Mabala's own role) and change only `admin` (+ adminScoped).
  const claims = withAdminClaim(user.customClaims, role);
  if (role && scope) claims.adminScoped = true; else delete claims.adminScoped;
  await getAuth().setCustomUserClaims(user.uid, claims);
  // Existing sessions keep old claims for up to an hour; revoking forces a fresh token with the new scope.
  if (scope || before?.scope) await getAuth().revokeRefreshTokens(user.uid).catch(() => undefined);
  await db.doc(`admins/${user.uid}`).set({ email, role, scope, updatedBy: a.email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await audit(a, "admin.set_role", `admins/${user.uid}`, before ? { role: before.role ?? null, scope: before.scope ?? null } : null, { email, role, scope }, ip(req));
  return { ok: true };
});

/** Pushes a data-only message so background apps wake and re-read platformConfig. */
export async function broadcastConfigChange(version: number) {
  await getMessaging().send({ topic: "config-updates", data: { type: "CONFIG_UPDATED", version: String(version) } }).catch(() => undefined);
}

/* ---------------------------------------------------------------- v6.1 discovery admin */

import { DEFAULT_GUARDRAILS } from "./algorithm";

/**
 * Guardrails are admin-configurable (operations / super admin), but turning them OFF, or raising the session cap
 * above the PRD's 145 minutes, needs a CEO-level override (custom claim ceo: true).
 */
export const admin_updateGuardrails = onCall(async (req) => {
  const a = requireAdmin(req, "operations");
  const ceo = req.auth?.token.ceo === true;
  const c = req.data?.changes ?? {};
  const ref = db.doc("platformConfig/guardrails");
  const before = { ...DEFAULT_GUARDRAILS, ...((await ref.get()).data() ?? {}) };
  const next = { ...before };
  for (const k of ["sessionCapMinutes", "warnAtMinutes", "budgetMultiplier", "budgetWindowWeeks"] as const) {
    if (c[k] !== undefined) { const v = Number(c[k]); if (!Number.isFinite(v) || v <= 0) throw new HttpsError("invalid-argument", `${k} must be positive.`); next[k] = v; }
  }
  if (c.enabled !== undefined) next.enabled = c.enabled === true;
  if (!next.enabled && before.enabled && !ceo) throw new HttpsError("permission-denied", "Turning guardrails off needs a CEO-level override.");
  if (next.sessionCapMinutes > DEFAULT_GUARDRAILS.sessionCapMinutes && !ceo) throw new HttpsError("permission-denied", `A cap above ${DEFAULT_GUARDRAILS.sessionCapMinutes} minutes needs a CEO-level override.`);
  if (next.warnAtMinutes >= next.sessionCapMinutes) throw new HttpsError("invalid-argument", "The warning must come before the cap.");
  await ref.set({ ...next, updatedBy: a.email, updatedAt: FieldValue.serverTimestamp() });
  await audit(a, ceo ? "guardrails.update.ceo" : "guardrails.update", "platformConfig/guardrails", before, next, ip(req));
  return { ok: true };
});

/** Replays a prior algorithm version as the new current state (rollback is itself a new version). */
export const admin_rollbackAlgorithm = onCall(async (req) => {
  const a = requireAdmin(req, "operations");
  const v = str(req.data?.versionId, "version");
  const old = (await db.doc(`algorithmState/${v}`).get()).data();
  if (!old) throw new HttpsError("not-found", "Version not found.");
  const { saveAlgoVersion } = await import("./algoJobs");
  const version = await saveAlgoVersion({ cohorts: old.cohorts, centroids: old.centroids, variants: old.variants }, `rollback to ${v}`, [{ rule: "rollback", detail: `replayed ${v}` }], a.email);
  await audit(a, "algorithm.rollback", "algorithmState/current", { version: old.version }, { version }, ip(req));
  return { version };
});

/**
 * Buyer leads for a seller. Admins see every engaged buyer for operations; only buyers who consented
 * to be contacted by sellers (users.leadConsent) are included in the export a seller may receive.
 */
export const admin_exportLeads = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "support");
  const sellerUid = str(req.data?.sellerUid, "seller");
  const since = Date.now() - 30 * 86_400_000;
  const evs = await db.collection("behaviourEvents").where("sellerUid", "==", sellerUid).where("ts", ">=", since).limit(10_000).get();
  const by = new Map<string, { likes: number; saves: number; enquiries: number; listings: Set<string>; last: number }>();
  evs.docs.forEach((d) => {
    const t = d.get("type"); if (!["like", "save", "enquiry_open"].includes(t)) return;
    const u = d.get("userId"), x = by.get(u) ?? { likes: 0, saves: 0, enquiries: 0, listings: new Set<string>(), last: 0 };
    if (t === "like") x.likes++; if (t === "save") x.saves++; if (t === "enquiry_open") x.enquiries++;
    x.listings.add(d.get("listingId")); x.last = Math.max(x.last, d.get("ts")); by.set(u, x);
  });
  const rows = [];
  for (const [uid, x] of by) {
    const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
    rows.push({ uid, name: u.fullName ?? "", msisdn: u.msisdn ?? "", area: u.area ?? "", district: u.district ?? "", consent: u.leadConsent === true,
      likes: x.likes, saves: x.saves, enquiries: x.enquiries, listings: x.listings.size, lastActive: x.last });
  }
  await audit(a, "leads.view", `sellers/${sellerUid}`, null, { buyers: rows.length, consented: rows.filter((r) => r.consent).length }, ip(req));
  return { rows, shareable: rows.filter((r) => r.consent) };
});

/** Custom claims with SeloNaChipa's `admin` role set (or removed when null), every other claim kept. */
export function withAdminClaim(existing: Record<string, unknown> | undefined | null, role: string | null) {
  const next: Record<string, unknown> = { ...(existing ?? {}) };
  if (role) next.admin = role; else delete next.admin;
  return next;
}
