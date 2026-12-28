/**
 * Real Estate Management Centre (back office, existing admin roles):
 *   compliance  — seller verification and property document review (two separate checks)
 *   moderator   — listing moderation, reports and fraud flags (cannot move money)
 *   finance     — holds, bank payments, escrow decisions; every release/refund decision needs a second, different
 *                 finance or super admin to confirm (maker-checker)
 *   super_admin — configuration: drafted as a new version and approved with typed confirmations. One super admin
 *                 can open a country and its features alone; escrow and payments need a different super admin
 * Everything is audited (auditLogs).
 */
import { FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { isFailed, isSuccessful, lipila } from "../lipila";
import { audit, notify, requireAdmin } from "../util";
import { HOLDING, RE_DEFAULTS, RELEASE_HELP, configProblems, countryCfg, listingDays, reWithDefaults, shareExample, type ReConfig } from "./core";
import { withCover } from "../media/publicUrl";
import { R, card, clearReCache, currencyFor, docStatus, idOf, money, now, reConfig, text, txnSummary } from "./store";
import { PAY } from "./seller";
import { onPropertyPayment, refundTxn, settleTxn } from "./deals";
import { afterPublish, alertSavers } from "./listings";

const signed = async (path: string) => (await getStorage().bucket().file(path).getSignedUrl({ action: "read", expires: now() + 10 * 60_000 }).catch(() => [null]))[0];
const ccOf = (v: unknown) => (/^[A-Z]{2}$/.test(String(v ?? "")) ? String(v) : null);
const scope = <T extends FirebaseFirestore.Query>(q: T, cc: string | null) => (cc ? q.where("countryCode", "==", cc) : q) as T;
const count = (docs: FirebaseFirestore.QueryDocumentSnapshot[], f: string) => docs.reduce<Record<string, number>>((m, d) => { const k = String(d.get(f)); m[k] = (m[k] ?? 0) + 1; return m; }, {});

/* ------------------------------------------------------------------ overview */

export const admin_re_overview = onCall(async (req) => {
  requireAdmin(req, "operations", "finance", "compliance", "moderator", "analyst", "support");
  const cc = ccOf(req.data?.countryCode);
  const [sellers, listings, txns, disputes, flagged, docReq, payables, reports, cfg, drafts] = await Promise.all([
    scope(R.sellers(), cc).select("status", "countryCode", "subscription").limit(5000).get(), scope(R.listings(), cc).select("status", "purpose", "countryCode", "flagged").limit(10000).get(),
    scope(R.txns(), cc).orderBy("createdAtMs", "desc").limit(3000).get(), scope(R.disputes(), cc).where("status", "in", ["OPEN", "INVESTIGATING", "DECISION_PENDING"]).limit(500).get(),
    scope(R.listings(), cc).where("flagged", "==", true).limit(300).get(), scope(R.listings(), cc).where("docReview.status", "==", "REQUESTED").limit(300).get(),
    R.payables().where("status", "==", "OWED").limit(500).get(), R.reports().where("status", "==", "OPEN").limit(500).get(), reConfig(true),
    db.collection("reConfig/main/drafts").where("status", "==", "PENDING").limit(20).get()]);
  const ts = txns.docs.map((d) => d.data());
  const currencies = [...new Set(ts.map((t) => t.currency))];
  const money_ = Object.fromEntries(currencies.map((cur) => {
    const mine = ts.filter((t) => t.currency === cur);
    return [cur, { held: mine.filter((t) => HOLDING.includes(t.status)).reduce((s, t) => s + (t.receivedMinor ?? 0) + (t.servicesReceivedMinor ?? 0) + (t.depositHeldMinor ?? 0), 0),
      settledGmv: mine.filter((t) => t.settlement).reduce((s, t) => s + (t.settlement.priceMinor ?? 0), 0), commission: mine.filter((t) => t.settlement).reduce((s, t) => s + (t.settlement.commissionMinor ?? 0) + (t.settlement.serviceCommissionMinor ?? 0), 0),
      awaitingRelease: mine.filter((t) => t.status === "RELEASE_ELIGIBLE").reduce((s, t) => s + (t.receivedMinor ?? 0), 0) }];
  }));
  return { sellers: count(sellers.docs, "status"), verifiedTicks: sellers.docs.filter((d) => d.get("subscription.status") === "ACTIVE").length, listings: count(listings.docs, "status"),
    txns: count(txns.docs, "status"), openDisputes: disputes.size, flaggedListings: flagged.size, docReviewsWaiting: docReq.size, payablesOwed: payables.size, openReports: reports.size,
    awaitingApproval: ts.filter((t) => t.decision && !t.decision.confirmedAtMs).length, configDraftsPending: drafts.size, money: money_,
    countries: Object.entries(cfg.countries).map(([code, c]) => ({ code, enabled: c.enabled, paymentsEnabled: c.paymentsEnabled, escrowConfirmed: c.escrow.confirmed, escrowPartner: c.escrow.partnerName || null })) };
});

/* ------------------------------------------------------------------ seller verification (compliance) */

export const admin_re_sellers = onCall(async (req) => {
  requireAdmin(req, "compliance", "operations", "support", "moderator");
  const status = String(req.data?.status ?? "PENDING");
  let q: FirebaseFirestore.Query = scope(R.sellers(), ccOf(req.data?.countryCode));
  if (status !== "ALL") q = q.where("status", "==", status);
  const s = await q.limit(300).get();
  return { sellers: s.docs.map((d) => ({ uid: d.id, status: d.get("status"), kinds: d.get("kinds") ?? [], name: d.get("businessName") || d.get("displayName") || d.get("legalName") || "",
    town: d.get("town") ?? null, countryCode: d.get("countryCode"), docs: Object.keys(d.get("docs") ?? {}), checks: d.get("checks") ?? [], submittedAtMs: d.get("submittedAtMs") ?? null,
    approvedAtMs: d.get("approvedAtMs") ?? null, subscription: d.get("subscription") ?? null })) };
});

/** One seller with short-lived document links. ID numbers are shown to compliance and super admins only. */
export const admin_re_seller = onCall(async (req) => {
  const a = requireAdmin(req, "compliance", "operations", "support");
  const uid = idOf(req.data?.uid, "seller");
  const [s, p, ls, txns] = await Promise.all([R.seller(uid).get(), R.sellerPrivate(uid).get(), R.listings().where("sellerUid", "==", uid).limit(100).get(),
    R.txns().where("sellerUid", "==", uid).orderBy("createdAtMs", "desc").limit(50).get()]);
  if (!s.exists) throw new HttpsError("not-found", "Seller not found.");
  const docs = s.get("docs") ?? {};
  const links = Object.fromEntries(await Promise.all(Object.entries(docs).map(async ([k, path]) => [k, await signed(String(path))])));
  if (["compliance", "super_admin"].includes(a.role)) await audit(a, "re_seller_documents_viewed", `propertySellers/${uid}`, null, { docs: Object.keys(docs) });
  return { seller: { uid, ...s.data() }, private: ["compliance", "super_admin"].includes(a.role) ? p.data() ?? {} : null, documentLinks: links,
    listings: ls.docs.map((d) => card(d.id, d.data())), txns: txns.docs.map((d) => txnSummary(d.id, d.data())) };
});

/** Approve, reject, request information, suspend, restrict or reinstate — with per-document statuses. */
export const admin_re_sellerDecide = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const uid = idOf(req.data?.uid, "seller");
  const action = String(req.data?.action ?? "");
  const note = text(req.data?.note, 600);
  const map: Record<string, [string[], string]> = { approve: [["PENDING", "INFO_REQUIRED"], "APPROVED"], reject: [["PENDING", "INFO_REQUIRED"], "REJECTED"],
    request_info: [["PENDING"], "INFO_REQUIRED"], suspend: [["APPROVED", "RESTRICTED"], "SUSPENDED"], restrict: [["APPROVED"], "RESTRICTED"], reinstate: [["SUSPENDED", "RESTRICTED"], "APPROVED"], expire: [["APPROVED"], "EXPIRED"] };
  const m = map[action];
  if (!m) throw new HttpsError("invalid-argument", "Unknown action.");
  if (["reject", "request_info", "suspend", "restrict"].includes(action) && note.length < 5) throw new HttpsError("invalid-argument", "Give the seller a reason.");
  const docUpd = (req.data?.docStatus ?? {}) as Record<string, string>;
  const before = (await R.seller(uid).get()).data();
  if (!before) throw new HttpsError("not-found", "Seller not found.");
  if (!m[0].includes(before.status)) throw new HttpsError("failed-precondition", `A ${String(before.status).toLowerCase()} seller can't be changed that way.`);
  const cfg = await reConfig();
  const c = countryCfg(cfg, before.countryCode ?? "ZM");
  const ds: Record<string, string> = { ...(before.docStatus ?? {}) };
  for (const [k, v] of Object.entries(docUpd)) if (["VERIFIED", "REJECTED", "IN_REVIEW"].includes(v) && before.docs?.[k]) ds[k] = v;
  if (action === "approve") {
    const entity = (await import("./core")).entityOf(before.kinds ?? []);
    const need = c.docTypes.filter((d) => d.scope === "SELLER" && d.mandatory && (d.entity === "BOTH" || d.entity === entity)).map((d) => d.key);
    const notOk = need.filter((k) => ds[k] !== "VERIFIED");
    if (notOk.length) throw new HttpsError("failed-precondition", `Mark these documents verified first: ${notOk.join(", ")}.`);
  }
  await R.seller(uid).update({ status: m[1], docStatus: ds, decisionNote: note || null, decidedBy: a.uid, decidedAtMs: now(), ...(m[1] === "APPROVED" && !before.approvedAtMs ? { approvedAtMs: now() } : {}),
    history: FieldValue.arrayUnion({ status: m[1], atMs: now(), by: a.uid, note: note || null }) });
  // The exact map pin follows the Verified tick, which needs an approved seller.
  await (await import("./map")).syncPins(uid).catch(() => undefined);
  // Suspension hides the seller's live listings; reinstatement brings back the ones it hid.
  if (["suspend", "restrict"].includes(action) || action === "reinstate") {
    const ls = await R.listings().where("sellerUid", "==", uid).limit(300).get();
    const b = db.batch();
    for (const d of ls.docs) {
      if (action !== "reinstate" && d.get("status") === "ACTIVE") b.update(d.ref, { status: "PAUSED", pausedBySuspension: true, updatedAtMs: now() });
      if (action === "reinstate" && d.get("pausedBySuspension")) b.update(d.ref, { status: (d.get("expiresAtMs") ?? 0) > now() ? "ACTIVE" : "EXPIRED", pausedBySuspension: FieldValue.delete(), updatedAtMs: now() });
    }
    await b.commit();
  }
  await audit(a, `re_seller_${action}`, `propertySellers/${uid}`, { status: before.status, docStatus: before.docStatus ?? {} }, { status: m[1], docStatus: ds, note });
  const msg: Record<string, string> = { approve: "Your Real Estate seller profile is approved. You can publish listings.", reject: `Your Real Estate application wasn't approved: ${note}`,
    request_info: `Compliance needs more information: ${note}`, suspend: `Your Real Estate profile is suspended: ${note}`, restrict: `Your Real Estate profile is restricted: ${note}`,
    reinstate: "Your Real Estate profile is active again.", expire: "Your Real Estate verification has expired. Update your documents to continue." };
  await notify(uid, "Real Estate profile update", msg[action], "RE_SELLER", "selo://property/seller").catch(() => undefined);
  return { status: m[1] };
});

/* ------------------------------------------------------------------ property documents (compliance) */

export const admin_re_docReviews = onCall(async (req) => {
  requireAdmin(req, "compliance", "operations");
  const s = await scope(R.listings(), ccOf(req.data?.countryCode)).where("docReview.status", "==", "REQUESTED").limit(200).get();
  return { listings: s.docs.map((d) => ({ ...card(d.id, d.data()), docKeys: d.get("docKeys") ?? [], interest: d.get("interest") ?? null, requestedAtMs: d.get("docReview.requestedAtMs") ?? null })) };
});

/** One listing for moderators/compliance: private ownership details and document links (compliance only). */
export const admin_re_listing = onCall(async (req) => {
  const a = requireAdmin(req, "compliance", "moderator", "operations", "support");
  const id = idOf(req.data?.id, "listing");
  const [s, p, reps, offers] = await Promise.all([R.listing(id).get(), R.listingPrivate(id).get(), R.reports().where("listingId", "==", id).limit(50).get(),
    R.offers().where("listingId", "==", id).orderBy("createdAtMs", "desc").limit(30).get()]);
  if (!s.exists) throw new HttpsError("not-found", "Listing not found.");
  const priv = p.data() ?? {};
  const isCompliance = ["compliance", "super_admin"].includes(a.role);
  const links = isCompliance ? Object.fromEntries(await Promise.all(Object.entries(priv.docs ?? {}).map(async ([k, path]) => [k, await signed(String(path))]))) : {};
  if (isCompliance && Object.keys(links).length) await audit(a, "re_property_documents_viewed", `properties/${id}`, null, { docs: Object.keys(links) });
  return { listing: { id, ...s.data() }, card: card(id, s.data()), docStatus: docStatus(s.data()), private: isCompliance ? { ...priv, docs: Object.keys(priv.docs ?? {}) } : { exactAddress: priv.exactAddress ?? null },
    documentLinks: links, reports: reps.docs.map((r) => ({ id: r.id, ...r.data() })), offers: offers.docs.map((o) => ({ id: o.id, status: o.get("status"), amountMinor: o.get("amountMinor"), buyerName: o.get("buyerName"), createdAtMs: o.get("createdAtMs") })) };
});

/** Record the outcome of a property document review (never a guarantee of title; limitations are shown to buyers). */
export const admin_re_docReview = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const id = idOf(req.data?.id, "listing");
  const decision = String(req.data?.decision ?? "");
  if (!["REVIEWED", "REJECTED", "NONE"].includes(decision)) throw new HttpsError("invalid-argument", "Choose reviewed or rejected.");
  const summary = text(req.data?.summary, 200), limitations = text(req.data?.limitations, 400);
  if (decision === "REVIEWED" && summary.length < 5) throw new HttpsError("invalid-argument", "Summarise what was reviewed (e.g. \"Certificate of title checked against the seller's ID\").");
  if (decision === "REJECTED" && limitations.length < 5) throw new HttpsError("invalid-argument", "Say why the documents weren't accepted.");
  const before = (await R.listing(id).get()).data();
  if (!before) throw new HttpsError("not-found", "Listing not found.");
  const docReview = { status: decision, summary, limitations: limitations || "SeloNaChipa checked the documents provided. This isn't a title search, survey or legal opinion.", reviewedBy: a.uid, reviewedAtMs: now() };
  await R.listing(id).update({ docReview, docReviewHistory: FieldValue.arrayUnion({ ...docReview }), updatedAtMs: now() });
  await audit(a, "re_property_documents_decided", `properties/${id}`, before.docReview ?? null, docReview);
  await notify(before.sellerUid, decision === "REVIEWED" ? "Property documents reviewed" : "Property documents not accepted", decision === "REVIEWED" ? `${before.title} now shows Documents reviewed.` : `${before.title}: ${limitations}`, "RE_LISTING", `selo://property/listing/${id}`).catch(() => undefined);
  return { ok: true };
});

/* ------------------------------------------------------------------ moderation (moderator — never money) */

export const admin_re_moderation = onCall(async (req) => {
  requireAdmin(req, "moderator", "operations", "compliance");
  const cc = ccOf(req.data?.countryCode);
  const view = String(req.data?.view ?? "pending");
  if (view === "reports") {
    const r = await scope(R.reports(), cc).where("status", "==", "OPEN").limit(200).get();
    return { reports: r.docs.map((d) => ({ id: d.id, ...d.data() })) };
  }
  const q = view === "flagged" ? scope(R.listings(), cc).where("flagged", "==", true) : scope(R.listings(), cc).where("status", "==", "PENDING_REVIEW");
  const s = await q.limit(200).get();
  return { listings: s.docs.map((d) => ({ ...card(d.id, d.data()), flags: d.get("flags") ?? [], reports: d.get("reports") ?? 0, submittedAtMs: d.get("submittedAtMs") ?? null, description: d.get("description") ?? "" })) };
});

export const admin_re_moderate = onCall(async (req) => {
  const a = requireAdmin(req, "moderator", "operations");
  const id = idOf(req.data?.id, "listing");
  const action = String(req.data?.action ?? "");
  const note = text(req.data?.note, 400);
  const cfg = await reConfig();
  const out = await db.runTransaction(async (tx) => {
    const s = await tx.get(R.listing(id));
    const l = s.data();
    if (!l) throw new HttpsError("not-found", "Listing not found.");
    const c = countryCfg(cfg, l.countryCode);
    const days = l.listingFee?.days ?? listingDays(c, l.purpose);
    const upd: Record<string, unknown> = { updatedAtMs: now(), moderation: FieldValue.arrayUnion({ action, by: a.uid, note: note || null, atMs: now() }) };
    if (action === "approve") {
      if (l.status !== "PENDING_REVIEW") throw new HttpsError("failed-precondition", "Only listings waiting for review can be approved.");
      Object.assign(upd, { status: "ACTIVE", publishedAtMs: l.publishedAtMs ?? now(), expiresAtMs: now() + days * 86_400_000, lastVerifiedAtMs: now() });
    } else if (action === "reject") {
      if (!["PENDING_REVIEW", "ACTIVE", "PAUSED"].includes(l.status) || l.activeTxnId) throw new HttpsError("failed-precondition", "This listing can't be rejected now.");
      if (note.length < 5) throw new HttpsError("invalid-argument", "Tell the seller what to fix.");
      Object.assign(upd, { status: "REJECTED", rejectionNote: note });
    } else if (action === "suspend") {
      if (note.length < 5) throw new HttpsError("invalid-argument", "Give a reason.");
      if (l.activeTxnId) throw new HttpsError("failed-precondition", "This property has an active transaction; put the transaction on hold in Escrow & settlements instead.");
      Object.assign(upd, { status: "SUSPENDED", suspendedNote: note, prevStatus: l.status });
    } else if (action === "reinstate") {
      if (l.status !== "SUSPENDED") throw new HttpsError("failed-precondition", "This listing isn't suspended.");
      Object.assign(upd, { status: (l.expiresAtMs ?? 0) > now() ? "ACTIVE" : "EXPIRED", suspendedNote: null });
    } else if (action === "clear_flags") Object.assign(upd, { flags: [], flagged: false, flagsClearedBy: a.uid });
    else throw new HttpsError("invalid-argument", "Unknown action.");
    tx.update(s.ref, upd);
    return { l, to: upd.status ?? l.status };
  });
  await audit(a, `re_listing_${action}`, `properties/${id}`, { status: out.l.status }, { status: out.to, note });
  if (action === "approve") { await afterPublish(id).catch(() => undefined); await notify(out.l.sellerUid, "Listing is live", `${out.l.title} is now visible to buyers.`, "RE_LISTING", `selo://property/listing/${id}`).catch(() => undefined); }
  if (["reject", "suspend"].includes(action)) await notify(out.l.sellerUid, action === "reject" ? "Listing needs changes" : "Listing suspended", `${out.l.title}: ${note}`, "RE_LISTING", `selo://property/listing/${id}`).catch(() => undefined);
  if (action === "reinstate" && out.to === "ACTIVE") await alertSavers(id, "available").catch(() => undefined);
  return { status: out.to };
});

export const admin_re_reportClose = onCall(async (req) => {
  const a = requireAdmin(req, "moderator", "operations");
  const id = String(req.data?.id ?? "").slice(0, 200);
  const r = await R.report(id).get();
  if (!r.exists) throw new HttpsError("not-found", "Report not found.");
  await r.ref.update({ status: "CLOSED", outcome: text(req.data?.outcome, 300), closedBy: a.uid, closedAtMs: now() });
  await audit(a, "re_report_closed", `propertyReports/${id}`, null, { outcome: req.data?.outcome ?? null });
  return { ok: true };
});

/* ------------------------------------------------------------------ transactions and escrow (finance) */

export const admin_re_txns = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "support", "compliance", "analyst");
  const status = String(req.data?.status ?? "ALL");
  let q: FirebaseFirestore.Query = scope(R.txns(), ccOf(req.data?.countryCode));
  if (status === "AWAITING_APPROVAL") q = q.where("status", "in", ["RELEASE_ELIGIBLE", "DISPUTED"]);
  else if (status !== "ALL") q = q.where("status", "==", status);
  const s = await q.orderBy("createdAtMs", "desc").limit(300).get();
  return { txns: s.docs.map((d) => ({ ...txnSummary(d.id, d.data()), kindLabel: d.get("kind"), decision: d.get("decision") ?? null, releaseBlockers: d.get("releaseBlockers") ?? [], needsReview: d.get("needsReview") ?? null })) };
});

export const admin_re_txn = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "support", "compliance");
  const id = idOf(req.data?.id, "transaction");
  const [t, pays, tl, ledger, ag] = await Promise.all([R.txn(id).get(), R.payments(id).orderBy("createdAtMs", "asc").limit(300).get(), db.collection(`propertyTxns/${id}/timeline`).orderBy("atMs", "asc").limit(300).get(),
    db.collection("escrow_ledger").where("orderId", "==", id).limit(300).get(), R.agreement(id, 1).get()]);
  if (!t.exists) throw new HttpsError("not-found", "Transaction not found.");
  const x = t.data()!;
  const dis = x.disputeId ? (await R.dispute(x.disputeId).get()).data() : null;
  const l = ledger.docs.filter((e) => e.get("kind") === "property").map((e) => ({ id: e.id, ...e.data(), at: e.get("at")?.toMillis?.() ?? null }));
  const sum = (type: string) => l.filter((e: any) => e.type === type).reduce((s, e: any) => s + e.amountNgwee, 0);
  return { txn: { id, ...withCover(x) }, payments: pays.docs.map((p) => ({ ref: p.id, ...p.data() })), timeline: tl.docs.map((e) => e.data()), ledger: l,
    ledgerTotals: { held: sum("HELD"), released: sum("RELEASED"), refunded: sum("REFUNDED"), balance: sum("HELD") - sum("RELEASED") - sum("REFUNDED") }, agreement: ag.data() ?? null,
    dispute: dis ? { id: x.disputeId, ...dis } : null, releaseHelp: RELEASE_HELP };
});

export const admin_re_hold = onCall(async (req) => {
  const a = requireAdmin(req, "finance", "operations", "compliance");
  const id = idOf(req.data?.id, "transaction");
  const hold = req.data?.hold ? text(req.data.hold, 200) : null;
  const before = (await R.txn(id).get()).data();
  if (!before) throw new HttpsError("not-found", "Transaction not found.");
  await R.txn(id).update({ hold, holdBy: a.uid, holdAtMs: now() });
  await db.collection(`propertyTxns/${id}/timeline`).add({ event: hold ? "ON_HOLD" : "HOLD_LIFTED", by: a.uid, note: hold, atMs: now() });
  await audit(a, hold ? "re_txn_hold" : "re_txn_unhold", `propertyTxns/${id}`, { hold: before.hold ?? null }, { hold });
  return { ok: true };
});

/** Ask the provider for the final status of a payment and apply it (same idempotent path as the callback). */
export const admin_re_paymentCheck = onCall(PAY, async (req) => {
  const a = requireAdmin(req, "finance", "operations");
  const id = idOf(req.data?.txnId, "transaction");
  const ref = String(req.data?.ref ?? "");
  if (!ref.startsWith(`SELO-RE-${id}-`)) throw new HttpsError("invalid-argument", "Unknown payment.");
  const st = await lipila.status("collection", ref).catch(() => null);
  if (!st) throw new HttpsError("unavailable", "The provider didn't answer. Try again.");
  if (isSuccessful(st.status) || isFailed(st.status)) await onPropertyPayment(ref, isSuccessful(st.status), st.status, st.message);
  await audit(a, "re_payment_checked", `propertyTxns/${id}/payments/${ref}`, null, { status: st.status });
  return { status: st.status, final: isSuccessful(st.status) || isFailed(st.status) };
});

/**
 * Bank transfer into the escrow account (large purchases): one finance user records it with the bank reference, a
 * second, different finance user confirms it against the bank statement; only then is it credited (same path as mobile money).
 */
export const admin_re_bankRecord = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const id = idOf(req.data?.txnId, "transaction");
  const amount = Math.round(Number(req.data?.amountMinor));
  const bankRef = text(req.data?.bankRef, 60);
  const purpose = req.data?.purpose === "SERVICES" ? "SERVICES" : "PROPERTY";
  if (!(amount > 0) || bankRef.length < 4) throw new HttpsError("invalid-argument", "Enter the amount and the bank reference.");
  const ref = await db.runTransaction(async (tx) => {
    const t = (await tx.get(R.txn(id))).data();
    if (!t) throw new HttpsError("not-found", "Transaction not found.");
    const left = purpose === "SERVICES" ? (t.servicesMinor ?? 0) - (t.servicesReceivedMinor ?? 0) : t.priceMinor - (t.receivedMinor ?? 0);
    if (amount > left) throw new HttpsError("invalid-argument", `Only ${money(left, t.currency)} is outstanding.`);
    const dup = await tx.get(R.payments(id).where("bankRef", "==", bankRef).limit(1));
    if (!dup.empty) throw new HttpsError("already-exists", "That bank reference is already recorded.");
    const seq = Number(t.paySeq ?? 0) + 1;
    const ref = `SELO-RE-${id}-${seq}`;
    tx.create(R.payment(id, ref), { kind: "property", ref, seq, txnId: id, purpose, amountMinor: amount, msisdn: null, network: "bank", method: "BANK", bankRef, status: "AWAITING_CONFIRMATION",
      recordedBy: a.uid, currency: t.currency, createdAtMs: now() });
    tx.update(R.txn(id), { paySeq: seq, updatedAtMs: now() });
    return ref;
  });
  await audit(a, "re_bank_payment_recorded", `propertyTxns/${id}/payments/${ref}`, null, { amount, bankRef, purpose });
  return { ref };
});
export const admin_re_bankConfirm = onCall(PAY, async (req) => {
  const a = requireAdmin(req, "finance");
  const id = idOf(req.data?.txnId, "transaction");
  const ref = String(req.data?.ref ?? "");
  const ok = await db.runTransaction(async (tx) => {
    const p = (await tx.get(R.payment(id, ref))).data();
    if (!p || p.method !== "BANK" || p.status !== "AWAITING_CONFIRMATION") throw new HttpsError("failed-precondition", "Nothing to confirm.");
    if (p.recordedBy === a.uid) throw new HttpsError("permission-denied", "A different finance user must confirm this bank payment.");
    tx.update(R.payment(id, ref), { status: "PENDING", confirmedBy: a.uid });
    return true;
  });
  if (ok) await onPropertyPayment(ref, true, "BANK_CONFIRMED");
  await audit(a, "re_bank_payment_confirmed", `propertyTxns/${id}/payments/${ref}`, null, { confirmedBy: a.uid });
  return { ok: true };
});

/**
 * Escrow decision (maker): RELEASE (settle), PARTIAL (refund part, release the rest) or REFUND (everything back).
 * Nothing moves until a different finance or super admin confirms it.
 */
export const admin_re_decide = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const id = idOf(req.data?.txnId, "transaction");
  const outcome = String(req.data?.outcome ?? "");
  if (!["RELEASE", "PARTIAL", "REFUND"].includes(outcome)) throw new HttpsError("invalid-argument", "Choose release, partial or refund.");
  const note = text(req.data?.note, 600);
  if (note.length < 10) throw new HttpsError("invalid-argument", "Record the reason for the decision.");
  const t = (await R.txn(id).get()).data();
  if (!t) throw new HttpsError("not-found", "Transaction not found.");
  const refundMinor = outcome === "PARTIAL" ? Math.round(Number(req.data?.refundMinor)) : 0;
  if (outcome === "PARTIAL" && !(refundMinor > 0 && refundMinor < (t.receivedMinor ?? 0))) throw new HttpsError("invalid-argument", "The refund must be more than zero and less than the amount held for the property.");
  if (outcome === "RELEASE" && !["RELEASE_ELIGIBLE", "DISPUTED"].includes(t.status)) throw new HttpsError("failed-precondition", "Release is decided once the transaction is eligible (or to resolve a dispute).");
  if (outcome !== "RELEASE" && !HOLDING.includes(t.status)) throw new HttpsError("failed-precondition", "There's nothing held to decide on.");
  const decision = { outcome, refundMinor, note, by: a.uid, atMs: now(), confirmedAtMs: null, confirmedBy: null };
  await R.txn(id).update({ decision, updatedAtMs: now() });
  if (t.disputeId) await R.dispute(t.disputeId).update({ status: "DECISION_PENDING", proposed: decision, updatedAtMs: now() });
  await db.collection(`propertyTxns/${id}/timeline`).add({ event: "DECISION_PROPOSED", by: a.uid, outcome, refundMinor, atMs: now() });
  await audit(a, "re_escrow_decision_proposed", `propertyTxns/${id}`, t.decision ?? null, decision);
  return { ok: true, needs: "A different finance or super admin must confirm." };
});

/** Escrow decision (checker): a different finance/super admin confirms and the money moves. */
export const admin_re_decideConfirm = onCall({ ...PAY, timeoutSeconds: 120 }, async (req) => {
  const a = requireAdmin(req, "finance");
  const id = idOf(req.data?.txnId, "transaction");
  const t = (await R.txn(id).get()).data();
  const d = t?.decision;
  if (!t || !d || d.confirmedAtMs) throw new HttpsError("failed-precondition", "There's no decision waiting for confirmation.");
  if (d.by === a.uid) throw new HttpsError("permission-denied", "The person who proposed a decision can't confirm it.");
  if (String(req.data?.confirm ?? "").trim().toUpperCase() !== d.outcome) throw new HttpsError("failed-precondition", `Type ${d.outcome} to confirm.`);
  const disputed = t.status === "DISPUTED";
  let result: unknown;
  if (d.outcome === "REFUND") {
    const ok = await refundTxn(id, `Refunded after SeloNaChipa review: ${d.note}`, a.uid, { by: "PLATFORM", force: true });
    if (!ok) throw new HttpsError("failed-precondition", "This transaction can't be refunded now (a tenancy deposit is settled at the end of the tenancy).");
    result = { refunded: true };
  } else result = await settleTxn(id, a.uid, { force: disputed || d.outcome === "PARTIAL", refundMinor: d.outcome === "PARTIAL" ? d.refundMinor : 0, note: d.note });
  await R.txn(id).update({ "decision.confirmedAtMs": now(), "decision.confirmedBy": a.uid });
  if (t.disputeId) await R.dispute(t.disputeId).update({ status: "RESOLVED", outcome: d.outcome, decision: { ...d, confirmedBy: a.uid, confirmedAtMs: now() }, resolvedAtMs: now(), updatedAtMs: now() });
  await audit(a, "re_escrow_decision_confirmed", `propertyTxns/${id}`, d, { ...d, confirmedBy: a.uid, result });
  return { ok: true, result };
});
export const admin_re_decideCancel = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const id = idOf(req.data?.txnId, "transaction");
  const t = (await R.txn(id).get()).data();
  if (!t?.decision || t.decision.confirmedAtMs) throw new HttpsError("failed-precondition", "Nothing to withdraw.");
  await R.txn(id).update({ decision: null });
  if (t.disputeId) await R.dispute(t.disputeId).update({ status: "INVESTIGATING", proposed: null, updatedAtMs: now() });
  await audit(a, "re_escrow_decision_withdrawn", `propertyTxns/${id}`, t.decision, null);
  return { ok: true };
});

/* ------------------------------------------------------------------ disputes */

export const admin_re_disputes = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "support", "compliance");
  const status = String(req.data?.status ?? "OPEN");
  let q: FirebaseFirestore.Query = scope(R.disputes(), ccOf(req.data?.countryCode));
  q = status === "OPEN" ? q.where("status", "in", ["OPEN", "INVESTIGATING", "DECISION_PENDING"]) : q.where("status", "==", status);
  const s = await q.limit(200).get();
  return { disputes: await Promise.all(s.docs.map(async (d) => ({ id: d.id, ...d.data(), evidenceLinks: await Promise.all(((d.get("evidence") ?? []) as string[]).map(signed)) }))) };
});

/** Investigate (note, message both parties) or resume (both sides agreed; the transaction carries on where it was). */
export const admin_re_disputeAction = onCall(async (req) => {
  const a = requireAdmin(req, "finance", "operations", "support");
  const id = idOf(req.data?.disputeId, "dispute");
  const action = String(req.data?.action ?? "");
  const note = text(req.data?.note, 1000);
  const ds = await R.dispute(id).get();
  const x = ds.data();
  if (!x || !["OPEN", "INVESTIGATING", "DECISION_PENDING"].includes(x.status)) throw new HttpsError("failed-precondition", "This case is closed.");
  if (action === "investigate" || action === "message") {
    await ds.ref.update({ status: x.status === "DECISION_PENDING" ? x.status : "INVESTIGATING", messages: FieldValue.arrayUnion({ by: "SELONACHIPA", text: note, atMs: now(), adminUid: a.uid }), updatedAtMs: now() });
    if (action === "message" && note) for (const u of [x.buyerUid, x.sellerUid]) await notify(u, "Update on your reported problem", note.slice(0, 200), "RE_DISPUTE", `selo://property/txn/${x.txnId}`).catch(() => undefined);
  } else if (action === "resume") {
    if (note.length < 10) throw new HttpsError("invalid-argument", "Record what was agreed.");
    await db.runTransaction(async (tx) => {
      const t = (await tx.get(R.txn(x.txnId))).data()!;
      if (t.status !== "DISPUTED") throw new HttpsError("failed-precondition", "The transaction isn't disputed.");
      tx.update(R.txn(x.txnId), { status: t.prevStatus ?? "FULLY_PAID", disputeOpen: false, disputeId: null, decision: null, updatedAtMs: now(),
        statusHistory: FieldValue.arrayUnion({ from: "DISPUTED", to: t.prevStatus, atMs: now(), by: a.uid }) });
      tx.set(db.collection(`propertyTxns/${x.txnId}/timeline`).doc(), { event: "DISPUTE_RESOLVED_RESUMED", by: a.uid, note, atMs: now() });
      tx.update(ds.ref, { status: "RESOLVED", outcome: "AGREED", resolution: note, resolvedBy: a.uid, resolvedAtMs: now(), updatedAtMs: now() });
    });
    for (const u of [x.buyerUid, x.sellerUid]) await notify(u, "Problem resolved", `The transaction continues: ${note.slice(0, 160)}`, "RE_DISPUTE", `selo://property/txn/${x.txnId}`).catch(() => undefined);
  } else throw new HttpsError("invalid-argument", "Unknown action. Money decisions go through Escrow decisions (two approvals).");
  await audit(a, `re_dispute_${action}`, `propertyDisputes/${id}`, { status: x.status }, { action, note });
  return { ok: true };
});

/* ------------------------------------------------------------------ rentals, payables */

export const admin_re_rentals = onCall(async (req) => {
  requireAdmin(req, "operations", "finance", "support", "compliance");
  const cc = ccOf(req.data?.countryCode);
  const [apps, ten] = await Promise.all([scope(R.applications(), cc).orderBy("createdAtMs", "desc").limit(200).get(), scope(R.txns(), cc).where("kind", "==", "RENTAL").limit(300).get()]);
  return { applications: apps.docs.map((d) => ({ id: d.id, ...d.data(), docPaths: (d.get("docPaths") ?? []).length })),
    tenancies: ten.docs.map((d) => ({ ...txnSummary(d.id, d.data()), rentMinor: d.get("rentMinor"), depositHeldMinor: d.get("depositHeldMinor") ?? 0, rentPaidMonths: d.get("rentPaidMonths") ?? [], tenancyEndsAtMs: d.get("tenancyEndsAtMs") ?? null })) };
});
export const admin_re_payables = onCall(async (req) => {
  requireAdmin(req, "finance");
  const s = await R.payables().where("status", "==", String(req.data?.status ?? "OWED")).limit(300).get();
  return { payables: s.docs.map((d) => ({ id: d.id, ...d.data() })) };
});
export const admin_re_payablePaid = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const id = String(req.data?.id ?? "").slice(0, 120);
  const ref = text(req.data?.ref, 80);
  if (ref.length < 3) throw new HttpsError("invalid-argument", "Enter the payment reference.");
  const p = await R.payable(id).get();
  if (!p.exists || p.get("status") !== "OWED") throw new HttpsError("failed-precondition", "Not owed.");
  await p.ref.update({ status: "PAID", paidRef: ref, paidBy: a.uid, paidAtMs: now() });
  if (p.get("kind") === "FEE_REFUND") await R.charge(p.get("chargeId")).update({ "refundDue.status": "REFUNDED", "refundDue.paidRef": ref, "refundDue.paidAtMs": now() });
  await audit(a, "re_payable_paid", `propertyPayables/${id}`, { status: "OWED" }, { status: "PAID", ref });
  return { ok: true };
});

/* ------------------------------------------------------------------ configuration (versioned, maker-checker) */

export const admin_re_config = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "compliance", "analyst");
  const [cfg, vers, drafts] = await Promise.all([reConfig(true), db.collection("reConfig/main/versions").orderBy("version", "desc").limit(30).get(),
    db.collection("reConfig/main/drafts").orderBy("createdAtMs", "desc").limit(20).get()]);
  const examples = Object.fromEntries(Object.entries(cfg.countries).map(([cc, c]) => [cc, shareExample(250_000_000, c.commission.salePct, c.share.growthPartnerPct, c.share.buyerReferrerPct)]));
  return { config: cfg, defaults: RE_DEFAULTS, examples, history: vers.docs.map((v) => ({ version: v.get("version"), by: v.get("by"), approvedBy: v.get("approvedBy") ?? null, atMs: v.get("atMs"), note: v.get("note") ?? null, changes: v.get("changes") ?? [] })),
    drafts: drafts.docs.map((d) => ({ id: d.id, status: d.get("status"), by: d.get("by"), note: d.get("note"), createdAtMs: d.get("createdAtMs"), changes: d.get("changes") ?? [], baseVersion: d.get("baseVersion") })) };
});

/** Flat list of what changed ("ZM re.listing_fee.sale 35000 → 40000") for the approver and the history. */
function diff(a: any, b: any, path = ""): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b))
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => diff(a[k], b[k], path ? `${path}.${k}` : k));
  const s = (v: unknown) => (v === undefined ? "—" : JSON.stringify(v).slice(0, 80));
  return [`${path}: ${s(a)} → ${s(b)}`];
}

/** Draft a new version (finance or super admin). It changes nothing until a super admin approves it. */
export const admin_re_configDraft = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin", "finance");
  const next: ReConfig = reWithDefaults(req.data?.config);
  const problems = configProblems(next);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const cur = await reConfig(true);
  const changes = diff(JSON.parse(JSON.stringify(cur)), JSON.parse(JSON.stringify(next))).filter((c) => !c.startsWith("version:") && !c.startsWith("updated"));
  if (!changes.length) throw new HttpsError("invalid-argument", "Nothing changed.");
  const ref = db.collection("reConfig/main/drafts").doc();
  await ref.set({ config: JSON.parse(JSON.stringify(next)), changes, by: a.uid, note: text(req.data?.note, 300), status: "PENDING", baseVersion: cur.version ?? 0, createdAtMs: now() });
  await audit(a, "re_config_drafted", `reConfig/main/drafts/${ref.id}`, null, { changes });
  return { id: ref.id, changes };
});

/** Does this change record/alter an escrow arrangement or switch on property payments in any country? */
export function touchesMoney(cur: ReConfig, next: ReConfig): boolean {
  return Object.entries(next.countries).some(([cc, c]) => {
    const was = countryCfg(cur, cc);
    return (c.paymentsEnabled && !was.paymentsEnabled) || JSON.stringify(c.escrow ?? {}) !== JSON.stringify(was.escrow ?? {});
  });
}

/**
 * Approve a draft (a super admin; the one who drafted it may approve it unless it touches money, see touchesMoney). Typed confirmations: TURN ON to open a country; ESCROW CONFIRMED to record
 * the escrow arrangement (partner name and arrangement reference required); ENABLE PAYMENTS to take purchase money.
 */
export const admin_re_configApprove = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const id = String(req.data?.id ?? "").slice(0, 40);
  const ds = await db.doc(`reConfig/main/drafts/${id}`).get();
  const d = ds.data();
  if (!d || d.status !== "PENDING") throw new HttpsError("failed-precondition", "This draft isn't waiting for approval.");
  const cur = await reConfig(true);
  if ((cur.version ?? 0) !== d.baseVersion) throw new HttpsError("failed-precondition", "The configuration changed since this draft was made. Draft it again.");
  const next = reWithDefaults(d.config);
  // One Super Admin can activate Real Estate and its features (opening a country, fees, listings, discovery) on their own,
  // with the typed confirmation. Money stays two-person: recording the escrow arrangement or switching on property
  // payments still needs a different Super Admin from the one who drafted it.
  if (d.by === a.uid && touchesMoney(cur, next)) throw new HttpsError("permission-denied", "This draft records an escrow arrangement or switches on property payments: a different Super Admin must approve it.");
  const confirm = new Set(String(req.data?.confirm ?? "").toUpperCase().split(/[,;]/).map((s) => s.trim()).filter(Boolean));
  for (const [cc, c] of Object.entries(next.countries)) {
    const was = countryCfg(cur, cc);
    if (c.enabled && !was.enabled && !confirm.has("TURN ON")) throw new HttpsError("failed-precondition", `Type TURN ON to open Real Estate in ${cc}.`);
    if (c.escrow.confirmed && !was.escrow.confirmed) {
      if (!confirm.has("ESCROW CONFIRMED")) throw new HttpsError("failed-precondition", `Type ESCROW CONFIRMED to record ${cc}'s escrow arrangement with ${c.escrow.partnerName || "the partner"} (only once the authorised arrangement and legal requirements are confirmed).`);
      c.escrow.confirmedBy = a.uid; c.escrow.confirmedAtMs = now();
    }
    if (c.paymentsEnabled && !was.paymentsEnabled && !confirm.has("ENABLE PAYMENTS")) throw new HttpsError("failed-precondition", `Type ENABLE PAYMENTS to take property payments in ${cc} (check the provider's per-transaction limits first).`);
  }
  const problems = configProblems(next);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const version = (cur.version ?? 0) + 1;
  const batch = db.batch();
  batch.set(R.config(), { ...JSON.parse(JSON.stringify(next)), version, updatedBy: a.uid, updatedAtMs: now() });
  batch.set(R.version(version), { version, config: JSON.parse(JSON.stringify(next)), before: JSON.parse(JSON.stringify(cur)), by: d.by, approvedBy: a.uid, atMs: now(), note: d.note ?? null, changes: d.changes });
  batch.update(ds.ref, { status: "APPROVED", approvedBy: a.uid, approvedAtMs: now(), version });
  await batch.commit();
  clearReCache();
  await audit(a, "re_config_approved", "reConfig/main", { version: cur.version }, { version, changes: d.changes, draftBy: d.by });
  return { version };
});
/**
 * One-step switch for a Super Admin: open (TURN ON) or close Real Estate in a country, so listings and discovery are
 * available in the app there. Saved as a new configuration version like any approved draft. Payments are untouched.
 */
export const admin_re_activate = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const cc = String(req.data?.countryCode ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) throw new HttpsError("invalid-argument", "Choose a country.");
  const on = req.data?.enabled === true;
  if (on && String(req.data?.confirm ?? "").trim().toUpperCase() !== "TURN ON") throw new HttpsError("failed-precondition", `Type TURN ON to open Real Estate in ${cc}.`);
  if (on) await currencyFor(cc); // the country must be open for local commerce (Zambia always is)
  const cur = await reConfig(true);
  const was = countryCfg(cur, cc);
  if (was.enabled === on) return { version: cur.version ?? 0, unchanged: true };
  const next = reWithDefaults(JSON.parse(JSON.stringify(cur)));
  next.countries[cc] = { ...was, enabled: on, paymentsEnabled: on ? was.paymentsEnabled : false };
  const problems = configProblems(next);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const version = (cur.version ?? 0) + 1;
  const changes = [`countries.${cc}.enabled: ${was.enabled} → ${on}`, ...(!on && was.paymentsEnabled ? [`countries.${cc}.paymentsEnabled: true → false`] : [])];
  const note = String(req.data?.note ?? "").slice(0, 300) || (on ? `Real Estate opened in ${cc}` : `Real Estate closed in ${cc}`);
  const batch = db.batch();
  batch.set(R.config(), { ...JSON.parse(JSON.stringify(next)), version, updatedBy: a.uid, updatedAtMs: now() });
  batch.set(R.version(version), { version, config: JSON.parse(JSON.stringify(next)), before: JSON.parse(JSON.stringify(cur)), by: a.uid, approvedBy: a.uid, atMs: now(), note, changes });
  await batch.commit();
  clearReCache();
  await audit(a, on ? "re_activated" : "re_deactivated", "reConfig/main", { version: cur.version, enabled: was.enabled }, { version, enabled: on, countryCode: cc });
  return { version, enabled: on };
});

export const admin_re_configReject = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin", "finance");
  const id = String(req.data?.id ?? "").slice(0, 40);
  const ds = await db.doc(`reConfig/main/drafts/${id}`).get();
  if (ds.get("status") !== "PENDING") throw new HttpsError("failed-precondition", "This draft isn't pending.");
  await ds.ref.update({ status: "REJECTED", rejectedBy: a.uid, rejectedAtMs: now(), rejectNote: text(req.data?.note, 300) });
  await audit(a, "re_config_draft_rejected", `reConfig/main/drafts/${id}`, null, { note: req.data?.note ?? null });
  return { ok: true };
});

/* ------------------------------------------------------------------ reconciliation and reports */

/**
 * Per transaction, the escrow ledger must equal what the transaction records: HELD = every confirmed receipt;
 * RELEASED + REFUNDED ≤ HELD; a closed transaction holds nothing. Paid charges must each have their revenue record.
 */
export const admin_re_reconcile = onCall({ timeoutSeconds: 300 }, async (req) => {
  requireAdmin(req, "finance", "analyst");
  const cc = ccOf(req.data?.countryCode);
  const txns = await scope(R.txns(), cc).orderBy("createdAtMs", "desc").limit(1000).get();
  const issues: { id: string; issue: string; detail: string }[] = [];
  let checked = 0;
  for (const d of txns.docs) {
    const t = d.data();
    const ledger = await db.collection("escrow_ledger").where("orderId", "==", d.id).limit(500).get();
    const es = ledger.docs.filter((e) => e.get("kind") === "property");
    const sum = (type: string) => es.filter((e) => e.get("type") === type).reduce((s, e) => s + Number(e.get("amountNgwee")), 0);
    const held = sum("HELD"), out = sum("RELEASED") + sum("REFUNDED");
    const pays = await R.payments(d.id).where("status", "in", ["CONFIRMED", "REFUND_DUE"]).get();
    const confirmed = pays.docs.reduce((s, p) => s + Number(p.get("amountMinor")), 0);
    checked++;
    if (held !== confirmed) issues.push({ id: d.id, issue: "held_vs_receipts", detail: `ledger HELD ${held} vs confirmed receipts ${confirmed}` });
    if (out > held) issues.push({ id: d.id, issue: "paid_out_more_than_held", detail: `out ${out} > held ${held}` });
    const closed = ["SETTLED", "PARTLY_REFUNDED", "REFUNDED", "CANCELLED", "ENDED"].includes(t.status);
    if (closed && held !== out) issues.push({ id: d.id, issue: "closed_with_balance", detail: `balance ${held - out} left in escrow` });
    const recorded = (t.receivedMinor ?? 0) + (t.servicesReceivedMinor ?? 0) + (t.rentReceivedMinor ?? 0);
    if (!closed && t.status !== "ACTIVE_TENANCY" && recorded + sumExcess(pays.docs) !== confirmed) issues.push({ id: d.id, issue: "txn_vs_receipts", detail: `transaction records ${recorded} (+excess ${sumExcess(pays.docs)}) vs receipts ${confirmed}` });
  }
  const charges = await scope(R.charges(), cc).where("status", "==", "PAID").limit(1000).get();
  for (const ch of charges.docs) for (const l of ch.get("lines") ?? []) {
    if (!(l.amountMinor > 0) || (ch.get("refundDue.kinds") ?? []).includes(l.kind)) continue; // owed back, so never booked as revenue
    if (!(await db.doc(`platformRevenue/rev_property_${l.kind}_${ch.id}`).get()).exists) issues.push({ id: ch.id, issue: "charge_without_revenue", detail: `${l.kind} ${l.amountMinor}` });
  }
  return { checked, charges: charges.size, issues, ok: issues.length === 0, atMs: now() };
});
const sumExcess = (docs: FirebaseFirestore.QueryDocumentSnapshot[]) => docs.reduce((s, p) => s + Number(p.get("excessMinor") ?? 0), 0);

export const admin_re_report = onCall(async (req) => {
  const a = requireAdmin(req, "finance", "analyst", "operations");
  const kind = String(req.data?.kind ?? "txns");
  const cc = ccOf(req.data?.countryCode);
  const from = Number(req.data?.fromMs) || now() - 30 * 86_400_000, to = Number(req.data?.toMs) || now();
  const date = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString().slice(0, 10) : "");
  let header: string[] = [], rows: (string | number)[][] = [];
  if (kind === "txns") {
    const s = await scope(R.txns(), cc).where("createdAtMs", ">=", from).where("createdAtMs", "<=", to).limit(5000).get();
    header = ["id", "kind", "country", "currency", "status", "price", "received", "services_received", "commission", "seller_net", "refunded", "created", "settled"];
    rows = s.docs.map((d) => { const t = d.data(); return [d.id, t.kind, t.countryCode, t.currency, t.status, t.priceMinor, t.receivedMinor ?? 0, t.servicesReceivedMinor ?? 0,
      t.settlement?.commissionMinor ?? 0, t.settlement?.sellerNetTotalMinor ?? 0, t.refundedMinor ?? 0, date(t.createdAtMs), date(t.settledAtMs)]; });
  } else if (kind === "charges") {
    const s = await scope(R.charges(), cc).where("status", "==", "PAID").limit(5000).get();
    header = ["id", "country", "currency", "seller", "listing", "lines", "total", "paid", "listing_fees", "refund_due", "refund_status"];
    rows = s.docs.filter((d) => (d.get("paidAtMs") ?? 0) >= from && (d.get("paidAtMs") ?? 0) <= to).map((d) => [d.id, d.get("countryCode"), d.get("currency"), d.get("uid"), d.get("listingId") ?? "",
      (d.get("lines") ?? []).map((l: any) => `${l.kind}:${l.amountMinor}`).join(" "), d.get("totalMinor"), date(d.get("paidAtMs")),
      (d.get("lines") ?? []).filter((l: any) => ["listing", "renewal"].includes(l.kind)).reduce((t: number, l: any) => t + l.amountMinor, 0), d.get("refundDue.amountMinor") ?? 0, d.get("refundDue.status") ?? ""]);
  } else if (kind === "listings") {
    const s = await scope(R.listings(), cc).limit(10000).get();
    header = ["id", "country", "status", "purpose", "category", "town", "price", "seller", "verified", "docs_reviewed", "views", "saves", "offers", "published"];
    rows = s.docs.map((d) => { const l = d.data(); return [d.id, l.countryCode, l.status, l.purpose, l.category, l.town ?? "", l.priceMinor ?? 0, l.sellerUid, l.sellerVerified ? "yes" : "no",
      l.docReview?.status === "REVIEWED" ? "yes" : "no", l.views ?? 0, l.saves ?? 0, l.offersCount ?? 0, date(l.publishedAtMs)]; });
  } else if (kind === "sellers") {
    const s = await scope(R.sellers(), cc).limit(5000).get();
    header = ["uid", "country", "status", "kinds", "verified_until", "deals", "rating"];
    rows = s.docs.map((d) => [d.id, d.get("countryCode"), d.get("status"), (d.get("kinds") ?? []).join("|"), date(d.get("subscription.paidUntilMs")), d.get("stats.completedDeals") ?? 0,
      d.get("rating.count") ? (d.get("rating.sum") / d.get("rating.count")).toFixed(1) : ""]);
  } else throw new HttpsError("invalid-argument", "Unknown report.");
  await audit(a, "re_report_exported", `report/${kind}`, null, { countryCode: cc, from, to, rows: rows.length });
  const esc = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return { csv: [header, ...rows].map((r) => r.map(esc).join(",")).join("\n"), rows: rows.length };
});
