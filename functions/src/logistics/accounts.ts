/**
 * Postpaid parcel accounts (Logistics Phase 3) — for organisations and, when approved, individuals.
 *
 *  postpaidAccounts/{accountId}            accountId = orgId, or u_{uid} for a person. Limit, cycle, terms, outstanding.
 *  postpaidAccounts/{accountId}/entries/*   CHARGE (booking), REVERSAL (cancelled), PAYMENT (mobile money / bank), ADJUSTMENT (finance, audited)
 *  postpaidInvoices/{invoiceId}             per account and billing period, with lines, paid amount and status
 *
 * The charge is recognised when the shipment is booked (available credit drops at once); a cancellation reverses it.
 * Entries have deterministic ids, so a retried booking, callback or job can never bill twice. Delivery and payment
 * stay separate: a parcel can be delivered while its invoice is still open, and paying never marks a parcel delivered.
 * Riders are paid on delivery exactly as today (escrow is recorded as held against the account).
 */
import { FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall } from "../activity";
import { LIPILA_API_KEY, db, loadConfig, SMS_SECRETS } from "../config";
import { lipila } from "../lipila";
import { audit, notify, requireAdmin, requireUser, str } from "../util";
import { availableCredit, billingPeriod, invoiceStatus, owedDelta, type EntryType } from "./model";
import { formatMoney } from "../country/commerce";
import { msisdnIn, localContext, tzOffsetMs } from "../country/local";
import { lgAudit, orgCurrency, requireLogistics } from "./orgs";

const DAY = 86_400_000;
export const accountRef = (id: string) => db.doc(`postpaidAccounts/${id}`);
const entryRef = (accountId: string, type: EntryType, ref: string) => db.doc(`postpaidAccounts/${accountId}/entries/${type}_${ref.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120)}`);

/** Which account a caller acts on: an organisation (needs the permission) or their own personal account. */
async function resolveAccount(req: any, perm: "billing.view" | "billing.pay") {
  if (req.data?.orgId) { const { uid, orgId, org } = await requireLogistics(req, req.data.orgId, perm, false);
    return { uid, accountId: orgId, countryCode: String(org.countryCode ?? "ZM"), currency: orgCurrency(org), owner: { type: "org" as const, id: orgId, name: org.tradingName ?? org.name } }; }
  const { uid } = requireUser(req);
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  return { uid, accountId: `u_${uid}`, countryCode: String(u.countryCode ?? "ZM"), currency: String(u.currency ?? "ZMW"), owner: { type: "user" as const, id: uid, name: u.fullName ?? "" } };
}

/** Charge a booking to the account inside the caller's transaction; refuses if it exceeds available credit. */
export async function chargeAccountTx(tx: Transaction, accountId: string, parcelId: string, amountNgwee: number, meta: Record<string, unknown>) {
  const ref = accountRef(accountId), a = (await tx.get(ref)).data();
  if (!a) throw new HttpsError("failed-precondition", "There's no postpaid account. Apply for one under Billing, or pay by mobile money.");
  const entry = entryRef(accountId, "CHARGE", parcelId);
  if ((await tx.get(entry)).exists) return; // already charged (retry)
  const avail = availableCredit({ status: a.status, creditLimitNgwee: a.creditLimitNgwee ?? 0, outstandingNgwee: a.outstandingNgwee ?? 0, overdue: a.overdue });
  if (meta.currency && meta.currency !== (a.currency ?? "ZMW")) throw new HttpsError("failed-precondition", `The postpaid account is in ${a.currency ?? "ZMW"}; this shipment is in ${meta.currency}. Pay by mobile money.`);
  if (a.status !== "active") throw new HttpsError("failed-precondition", a.status === "suspended" ? "The postpaid account is suspended. Pay by mobile money or contact SeloNaChipa." : "The postpaid account isn't approved yet.");
  if (a.overdue) throw new HttpsError("failed-precondition", "The postpaid account has an overdue invoice. Pay it to keep booking on account.");
  if (amountNgwee > avail) throw new HttpsError("failed-precondition", `Not enough credit: ${formatMoney(avail, a.currency ?? "ZMW")} available, this shipment is ${formatMoney(amountNgwee, a.currency ?? "ZMW")}.`);
  tx.update(ref, { outstandingNgwee: FieldValue.increment(amountNgwee), updatedAt: FieldValue.serverTimestamp() });
  tx.create(entry, { type: "CHARGE", amountNgwee, owedDeltaNgwee: amountNgwee, parcelId, invoiceId: null, at: Timestamp.now(), ...meta });
}

/** Reverse a charge (cancelled before delivery). Idempotent. */
export async function reverseCharge(accountId: string, parcelId: string, amountNgwee: number, reason: string) {
  await db.runTransaction(async (tx) => {
    const rev = entryRef(accountId, "REVERSAL", parcelId);
    const [r, c] = await Promise.all([tx.get(rev), tx.get(entryRef(accountId, "CHARGE", parcelId))]);
    if (r.exists || !c.exists) return;
    const amt = Math.min(amountNgwee, c.get("amountNgwee"));
    tx.create(rev, { type: "REVERSAL", amountNgwee: amt, owedDeltaNgwee: -amt, parcelId, reason, invoiceId: null, at: Timestamp.now() });
    tx.update(accountRef(accountId), { outstandingNgwee: FieldValue.increment(-amt), updatedAt: FieldValue.serverTimestamp() });
  });
}

/** Apply a payment once (by its reference) to an invoice and the account. */
export async function applyPayment(accountId: string, invoiceId: string, reference: string, amountNgwee: number, method: "mobile_money" | "bank", by: string) {
  const r = await applyPaymentTx(accountId, invoiceId, reference, amountNgwee, method, by);
  const currency = String((await db.doc(`postpaidInvoices/${invoiceId}`).get()).get("currency") ?? "ZMW");
  if (r === "applied") await (await import("../open/orgEvents")).orgEmit(accountId, "payment.received", reference,
    { payment: { kind: "invoice", invoiceId, reference, amountNgwee, method, currency } }).catch(() => undefined);
  return r;
}
function applyPaymentTx(accountId: string, invoiceId: string, reference: string, amountNgwee: number, method: "mobile_money" | "bank", by: string) {
  return db.runTransaction(async (tx) => {
    const pe = entryRef(accountId, "PAYMENT", reference), inv = db.doc(`postpaidInvoices/${invoiceId}`);
    const [p, i] = await Promise.all([tx.get(pe), tx.get(inv)]);
    if (p.exists) return "duplicate";
    if (!i.exists || i.get("accountId") !== accountId) throw new HttpsError("not-found", "Invoice not found.");
    const paid = (i.get("paidNgwee") ?? 0) + amountNgwee;
    tx.create(pe, { type: "PAYMENT", amountNgwee, owedDeltaNgwee: -amountNgwee, invoiceId, reference, method, by, at: Timestamp.now() });
    tx.update(inv, { paidNgwee: paid, status: invoiceStatus({ totalNgwee: i.get("totalNgwee"), paidNgwee: paid, dueAt: i.get("dueAt").toMillis() }, Date.now()),
      payments: FieldValue.arrayUnion({ reference, amountNgwee, method, at: Timestamp.now() }) });
    tx.update(accountRef(accountId), { outstandingNgwee: FieldValue.increment(-amountNgwee), updatedAt: FieldValue.serverTimestamp() });
    return "applied";
  });
}

/* ---------------------------------------------------------------- customer side */

export const postpaid_apply = onCall(async (req) => {
  const { uid, accountId, owner, countryCode, currency } = await resolveAccount(req, "billing.pay");
  const limit = Math.round(Number(req.data?.requestedLimitNgwee) || 0);
  if (limit < 10_000 || limit > 100_000_000) throw new HttpsError("invalid-argument", `Request a limit between ${formatMoney(10_000, currency)} and ${formatMoney(100_000_000, currency)}.`);
  const cur = (await accountRef(accountId).get()).data();
  if (cur && ["applied", "active"].includes(cur.status)) throw new HttpsError("already-exists", cur.status === "active" ? "The account is already active." : "Your application is being reviewed.");
  if (cur?.currency && cur.currency !== currency && (cur.outstandingNgwee ?? 0) !== 0) throw new HttpsError("failed-precondition", "Settle the balance in the account's current currency first.");
  await accountRef(accountId).set({ owner, countryCode, currency, status: "applied", requestedLimitNgwee: limit, creditLimitNgwee: 0, outstandingNgwee: cur?.outstandingNgwee ?? 0,
    cycle: req.data?.cycle === "weekly" ? "weekly" : "monthly", termsDays: 14, overdue: false, reason: String(req.data?.reason ?? "").slice(0, 300),
    appliedBy: uid, appliedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  if (owner.type === "org") await lgAudit(owner.id, uid, "postpaid.applied", null, { requestedLimitNgwee: limit });
  return { status: "applied" };
});

export const postpaid_account = onCall(async (req) => {
  const { accountId } = await resolveAccount(req, "billing.view");
  const a = (await accountRef(accountId).get()).data();
  if (!a) return { account: null, invoices: [], entries: [] };
  const [inv, ent] = await Promise.all([db.collection("postpaidInvoices").where("accountId", "==", accountId).orderBy("issuedAt", "desc").limit(36).get(),
    accountRef(accountId).collection("entries").orderBy("at", "desc").limit(200).get()]);
  const ms = (t: any) => t?.toMillis?.() ?? null;
  return { account: { ...a, availableNgwee: availableCredit({ status: a.status, creditLimitNgwee: a.creditLimitNgwee ?? 0, outstandingNgwee: a.outstandingNgwee ?? 0, overdue: a.overdue }),
      appliedAt: ms(a.appliedAt), updatedAt: ms(a.updatedAt), approvedAt: ms(a.approvedAt) },
    invoices: inv.docs.map((d) => ({ id: d.id, ...d.data(), issuedAt: ms(d.get("issuedAt")), dueAt: ms(d.get("dueAt")), payments: (d.get("payments") ?? []).map((p: any) => ({ ...p, at: ms(p.at) })) })),
    entries: ent.docs.map((d) => ({ id: d.id, ...d.data(), at: ms(d.get("at")) })) };
});

/** Pay (part of) an invoice by mobile money; the payment counts only when Lipila confirms it. */
export const postpaid_payInvoice = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const { accountId, countryCode } = await resolveAccount(req, "billing.pay");
  const invoiceId = str(req.data?.invoiceId, "invoice", 60);
  const inv = (await db.doc(`postpaidInvoices/${invoiceId}`).get()).data();
  if (!inv || inv.accountId !== accountId) throw new HttpsError("not-found", "Invoice not found.");
  const due = inv.totalNgwee - (inv.paidNgwee ?? 0);
  const amount = Math.min(due, Math.round(Number(req.data?.amountNgwee) || due));
  if (amount <= 0) throw new HttpsError("failed-precondition", "This invoice is already paid.");
  const wallet = await msisdnIn(req.data?.walletMsisdn, countryCode);
  if (!wallet) throw new HttpsError("invalid-argument", "Choose a mobile money number to pay with.");
  const n = (inv.attempts ?? 0) + 1;
  const reference = `SELO-INV-${invoiceId}-${n}`;
  await db.doc(`postpaidInvoices/${invoiceId}`).update({ attempts: n, [`pending.${n}`]: { amountNgwee: amount, wallet, at: Timestamp.now() } });
  const r = await lipila.collect(reference, amount, wallet, `SeloNaChipa invoice ${inv.number}`, inv.currency ?? "ZMW").catch(() => ({ ok: false }));
  if (!r.ok) throw new HttpsError("unavailable", "The payment couldn't start. Try again or use another number.");
  return { reference, amountNgwee: amount, status: "awaiting_approval" };
});

/** Lipila callback for invoice payments (routed from processLipilaEvent). */
export async function onInvoicePayment(reference: string, ok: boolean) {
  const m = /^SELO-INV-(.+)-(\d+)$/.exec(reference);
  if (!m || !ok) return;
  const inv = (await db.doc(`postpaidInvoices/${m[1]}`).get()).data();
  const pend = inv?.pending?.[m[2]];
  if (!inv || !pend) return;
  const r = await applyPayment(inv.accountId, m[1], reference, pend.amountNgwee, "mobile_money", "lipila");
  if (r === "applied") await notifyAccount(inv.accountId, "Payment received", `${formatMoney(pend.amountNgwee, inv.currency ?? "ZMW")} paid on invoice ${inv.number}. Thank you.`);
}

async function notifyAccount(accountId: string, title: string, body: string) {
  const a = (await accountRef(accountId).get()).data();
  if (!a) return;
  if (a.owner.type === "user") { await notify(a.owner.id, title, body, "POSTPAID").catch(() => undefined); return; }
  const ms = await db.collection("orgMembers").where("orgId", "==", a.owner.id).where("status", "==", "active").get();
  const people = ms.docs.map((d) => d.data()).filter((x) => ["account_owner", "account_admin", "finance_officer"].includes(x.role));
  await Promise.all(people.map((p) => notify(p.uid, title, body, "POSTPAID").catch(() => undefined)));
  // Also by email to the organisation's billing contact, when an email provider is active (otherwise nothing is sent).
  const org = (await db.doc(`orgs/${a.owner.id}`).get()).data();
  const to = org?.billingContact?.email ?? org?.contact?.email;
  if (to) await (await import("../rails/email")).sendEmail({ to, subject: `SeloNaChipa: ${title}`, text: `${body}\n\nSign in to the SeloNaChipa business portal for details.`, eventType: "POSTPAID", referenceId: accountId }).catch(() => undefined);
}

/* ---------------------------------------------------------------- invoicing job */

/** Daily 05:20 Lusaka: invoice closed periods, mark overdue, remind, and hold booking on overdue accounts. */
export const scheduled_postpaidBilling = onSchedule({ schedule: "20 5 * * *", timeZone: "Africa/Lusaka", timeoutSeconds: 540, secrets: [...SMS_SECRETS] }, async () => {
  const cfg = (await loadConfig()) as Record<string, any>;
  const grace = Number(cfg.postpaidGraceDays ?? 7);
  const accounts = await db.collection("postpaidAccounts").where("status", "in", ["active", "suspended"]).get();
  for (const a of accounts.docs) await invoiceAccount(a.id, Date.now(), grace).catch((e) => logger.error("postpaid billing", a.id, String(e)));
});

export async function invoiceAccount(accountId: string, now: number, graceDays = 7) {
  const a = (await accountRef(accountId).get()).data();
  if (!a) return { invoices: 0 };
  const cur = String(a.currency ?? "ZMW");
  const tz = (await localContext(String(a.countryCode ?? "ZM")).catch(() => null))?.timezone ?? "Africa/Lusaka";
  const off = tzOffsetMs(tz, now);
  const today = new Date(now + off).toISOString().slice(0, 10);
  const open = await accountRef(accountId).collection("entries").where("invoiceId", "==", null).get();
  const byPeriod = new Map<string, { from: string; to: string; docs: FirebaseFirestore.QueryDocumentSnapshot[] }>();
  for (const e of open.docs) {
    if (!["CHARGE", "REVERSAL", "ADJUSTMENT"].includes(e.get("type"))) continue;
    const p = billingPeriod(e.get("at").toMillis(), a.cycle ?? "monthly", off);
    if (p.to >= today) continue; // period still running
    const g = byPeriod.get(p.key) ?? { from: p.from, to: p.to, docs: [] }; g.docs.push(e); byPeriod.set(p.key, g);
  }
  let made = 0;
  for (const [key, g] of byPeriod) {
    const invoiceId = `${accountId}_${key}`;
    const total = g.docs.reduce((s, d) => s + owedDelta(d.get("type"), d.get("amountNgwee")), 0);
    const due = Date.parse(`${g.to}T23:59:59Z`) - off + (a.termsDays ?? 14) * DAY;
    const created = await db.runTransaction(async (tx) => {
      const ref = db.doc(`postpaidInvoices/${invoiceId}`);
      if ((await tx.get(ref)).exists) return false;
      tx.create(ref, { accountId, owner: a.owner, number: `SNC-${key.slice(1).replace(/-/g, "")}-${accountId.slice(-5).toUpperCase()}`, period: { from: g.from, to: g.to, key },
        lines: g.docs.map((d) => ({ type: d.get("type"), parcelId: d.get("parcelId") ?? null, amountNgwee: owedDelta(d.get("type"), d.get("amountNgwee")), siteId: d.get("siteId") ?? null,
          departmentId: d.get("departmentId") ?? null, reference: d.get("reference") ?? null, note: d.get("note") ?? d.get("reason") ?? null })).slice(0, 5000),
        totalNgwee: total, currency: cur, countryCode: a.countryCode ?? "ZM", paidNgwee: 0, status: total <= 0 ? "paid" : "open", issuedAt: Timestamp.fromMillis(now), dueAt: Timestamp.fromMillis(due), attempts: 0, remindersSent: [] });
      for (const d of g.docs) tx.update(d.ref, { invoiceId });
      return true;
    });
    made++;
    if (created) await (await import("../open/orgEvents")).orgEmit(accountId, "invoice.generated", invoiceId,
      { invoice: { invoiceId, number: `SNC-${key.slice(1).replace(/-/g, "")}-${accountId.slice(-5).toUpperCase()}`, period: { from: g.from, to: g.to }, totalNgwee: total, dueAt: new Date(due).toISOString(), currency: cur } }).catch(() => undefined);
    if (total > 0) await notifyAccount(accountId, "New invoice", `Invoice for ${g.from} to ${g.to}: ${formatMoney(total, cur)}, due ${new Date(due).toDateString()}.`);
  }
  // Status, reminders and the overdue hold.
  const invs = await db.collection("postpaidInvoices").where("accountId", "==", accountId).where("status", "in", ["open", "partially_paid", "overdue", "overdue_partial"]).get();
  let overdue = false;
  for (const i of invs.docs) {
    const dueAt = i.get("dueAt").toMillis(), st = invoiceStatus({ totalNgwee: i.get("totalNgwee"), paidNgwee: i.get("paidNgwee") ?? 0, dueAt }, now);
    if (st !== i.get("status")) await i.ref.update({ status: st });
    const sent: string[] = i.get("remindersSent") ?? [];
    const left = i.get("totalNgwee") - (i.get("paidNgwee") ?? 0);
    const remind = async (key: string, text: string) => { if (!sent.includes(key)) { await notifyAccount(accountId, "Invoice reminder", text); await i.ref.update({ remindersSent: FieldValue.arrayUnion(key) }); } };
    if (dueAt - now < 3 * DAY && dueAt > now) await remind("due_soon", `Invoice ${i.get("number")}: ${formatMoney(left, cur)} due ${new Date(dueAt).toDateString()}.`);
    if (now > dueAt) await remind("overdue", `Invoice ${i.get("number")} is overdue: ${formatMoney(left, cur)}. Booking on account stops after ${graceDays} days overdue.`);
    if (now > dueAt + graceDays * DAY) overdue = true;
  }
  if (overdue !== !!a.overdue) await accountRef(accountId).update({ overdue, overdueSince: overdue ? FieldValue.serverTimestamp() : null });
  return { invoices: made, overdue };
}

/* ---------------------------------------------------------------- finance (back office) */

export const admin_postpaidAccounts = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "analyst");
  const [acc, inv] = await Promise.all([db.collection("postpaidAccounts").limit(500).get(),
    db.collection("postpaidInvoices").where("status", "in", ["open", "partially_paid", "overdue", "overdue_partial"]).limit(500).get()]);
  const ms = (t: any) => t?.toMillis?.() ?? null;
  return { accounts: acc.docs.map((d) => ({ id: d.id, ...d.data(), availableNgwee: availableCredit(d.data() as any), appliedAt: ms(d.get("appliedAt")), updatedAt: ms(d.get("updatedAt")), approvedAt: ms(d.get("approvedAt")), overdueSince: ms(d.get("overdueSince")) })),
    openInvoices: inv.docs.map((d) => ({ id: d.id, accountId: d.get("accountId"), owner: d.get("owner"), number: d.get("number"), totalNgwee: d.get("totalNgwee"), paidNgwee: d.get("paidNgwee") ?? 0,
      status: d.get("status"), dueAt: ms(d.get("dueAt")), period: d.get("period") })),
    exposureNgwee: acc.docs.reduce((s, d) => s + Math.max(0, d.get("outstandingNgwee") ?? 0), 0) };
});

/** approve / reject / set_limit / suspend / reactivate / adjust — all audited; limits and adjustments need a reason. */
export const admin_postpaidAction = onCall({ secrets: [...SMS_SECRETS] }, async (req) => {
  const a = requireAdmin(req, "finance");
  const accountId = str(req.data?.accountId, "account", 60);
  const action = String(req.data?.action ?? "");
  const reason = String(req.data?.reason ?? "").trim().slice(0, 300);
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason (kept in the audit log).");
  const ref = accountRef(accountId), cur = (await ref.get()).data();
  if (!cur) throw new HttpsError("not-found", "Account not found.");
  let upd: Record<string, unknown> = {};
  const limit = Math.round(Number(req.data?.creditLimitNgwee) || 0);
  switch (action) {
    case "approve": if (limit <= 0) throw new HttpsError("invalid-argument", "Set the credit limit.");
      upd = { status: "active", creditLimitNgwee: limit, cycle: req.data?.cycle === "weekly" ? "weekly" : cur.cycle ?? "monthly", termsDays: Math.min(60, Math.max(0, Number(req.data?.termsDays) || 14)),
        approvedBy: a.email, approvedAt: FieldValue.serverTimestamp() }; break;
    case "reject": upd = { status: "rejected", rejectedReason: reason }; break;
    case "set_limit": if (limit < 0) throw new HttpsError("invalid-argument", "Set a valid limit."); upd = { creditLimitNgwee: limit }; break;
    case "suspend": upd = { status: "suspended", suspendedReason: reason }; break;
    case "reactivate": upd = { status: "active", suspendedReason: null }; break;
    case "adjust": {
      const amt = Math.round(Number(req.data?.amountNgwee) || 0);
      if (!amt) throw new HttpsError("invalid-argument", "Enter the adjustment amount (positive adds to what they owe, negative is a credit).");
      await db.runTransaction(async (tx) => {
        tx.create(entryRef(accountId, "ADJUSTMENT", `${Date.now()}`), { type: "ADJUSTMENT", amountNgwee: amt, owedDeltaNgwee: amt, note: reason, by: a.email, invoiceId: null, at: Timestamp.now() });
        tx.update(ref, { outstandingNgwee: FieldValue.increment(amt) });
      });
      break;
    }
    default: throw new HttpsError("invalid-argument", "Unknown action.");
  }
  if (Object.keys(upd).length) await ref.update({ ...upd, updatedAt: FieldValue.serverTimestamp() });
  const { approvedAt: _t, ...logged } = upd as Record<string, unknown>;
  await audit(a, `postpaid.${action}`, `postpaidAccounts/${accountId}`, { status: cur.status, creditLimitNgwee: cur.creditLimitNgwee ?? 0 },
    { ...logged, ...(req.data?.amountNgwee != null ? { amountNgwee: Number(req.data.amountNgwee) } : {}), reason });
  await notifyAccount(accountId, action === "approve" ? "Postpaid account approved" : `Postpaid account: ${action.replace("_", " ")}`,
    action === "approve" ? `Credit limit ${formatMoney(limit, cur.currency ?? "ZMW")}, ${upd.cycle} invoices, ${upd.termsDays} days to pay.` : reason);
  return { ok: true };
});

/** Record a bank transfer against an invoice (finance; audited; needs the bank reference). */
export const admin_recordInvoicePayment = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const invoiceId = str(req.data?.invoiceId, "invoice", 60);
  const bankRef = str(req.data?.bankReference, "bank reference", 60);
  const amount = Math.round(Number(req.data?.amountNgwee) || 0);
  if (amount <= 0) throw new HttpsError("invalid-argument", "Enter the amount received.");
  const inv = (await db.doc(`postpaidInvoices/${invoiceId}`).get()).data();
  if (!inv) throw new HttpsError("not-found", "Invoice not found.");
  if (amount > inv.totalNgwee - (inv.paidNgwee ?? 0)) throw new HttpsError("invalid-argument", "That's more than is owed on this invoice.");
  const r = await applyPayment(inv.accountId, invoiceId, `BANK-${bankRef}`, amount, "bank", a.email ?? a.uid);
  await audit(a, "postpaid.bank_payment", `postpaidInvoices/${invoiceId}`, { paidNgwee: inv.paidNgwee ?? 0 }, { amountNgwee: amount, bankRef, result: r });
  if (r === "applied") await notifyAccount(inv.accountId, "Payment recorded", `${formatMoney(amount, inv.currency ?? "ZMW")} bank transfer applied to invoice ${inv.number}.`);
  return { result: r };
});
