/**
 * Restaurant reports (§19), settlement requests (§12.5) and the Super Admin restaurant overview (§20).
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db, SMS_SECRETS } from "../config";
import { audit, requireAdmin, str } from "../util";
import { statement, summarise } from "./finance-rules";
import { load } from "./finance";
import { lusaka } from "./kitchen";
import { can } from "./model";
import { requireMember } from "./orgs";
import { REPORT_TYPES, buildReport, reportCsv, type ReportRow, type ReportType } from "./report-rules";

const DAY = 86_400_000;

export const merchant_report = onCall({ timeoutSeconds: 120, memory: "512MiB" }, async (req) => {
  const { orgId, m } = await requireMember(req, req.data?.orgId, "reports.view");
  const type = String(req.data?.type ?? "sales") as ReportType;
  if (!(type in REPORT_TYPES)) throw new HttpsError("invalid-argument", "Unknown report.");
  if (REPORT_TYPES[type].money && !can(m, "finance.view")) throw new HttpsError("permission-denied", "This report needs finance access.");
  const to = Number(req.data?.to) > 0 ? Number(req.data.to) : Date.now();
  const from = Number(req.data?.from) > 0 ? Number(req.data.from) : Date.parse(`${lusaka(to).date}T00:00:00+02:00`) - 6 * DAY;
  if (to - from > 366 * DAY || to < from) throw new HttpsError("invalid-argument", "Choose a range of up to one year.");
  const branchId = typeof req.data?.branchId === "string" && req.data.branchId ? req.data.branchId : null;
  if (branchId && !can(m, "reports.view", branchId)) throw new HttpsError("permission-denied", "You can only report on your branches.");
  let rows: ReportRow[] = (await load(orgId, m, from, to, branchId ?? undefined)).map((r) => ({ s: statement(r.order, r.ledger, r.payouts), raw: r.raw }));
  // Filters: brand (through the branch), staff member, product.
  if (req.data?.brandId) {
    const branches = (await db.collection(`orgs/${orgId}/branches`).where("brandId", "==", String(req.data.brandId)).get()).docs.map((d) => d.id);
    rows = rows.filter((r) => branches.includes(r.s.branchId ?? ""));
  }
  if (req.data?.staffUid) { const u = String(req.data.staffUid); rows = rows.filter((r) => [r.raw.kitchen?.acceptedBy, r.raw.kitchen?.collectedBy, r.raw.kitchen?.updatedBy].includes(u)); }
  if (req.data?.product) { const p = String(req.data.product).toLowerCase(); rows = rows.filter((r) => (r.raw.items ?? []).some((i: any) => i.listingId === req.data.product || String(i.title).toLowerCase().includes(p))); }
  const staff = await db.collection("orgMembers").where("orgId", "==", orgId).limit(500).get();
  const staffNames = Object.fromEntries(staff.docs.map((d) => [d.get("uid"), d.get("name") || d.get("msisdn") || String(d.get("uid")).slice(0, 8)]));
  const report = buildReport(type, rows, { bucket: ["day", "week", "month"].includes(req.data?.bucket) ? req.data.bucket : "day", staffNames });
  const money = can(m, "finance.view");
  return { type, label: REPORT_TYPES[type].label, from, to, orders: rows.length, ...report,
    summary: money ? summarise(rows.map((r) => r.s)) : null,
    csv: req.data?.csv ? reportCsv(report) : undefined, filename: `selonachipa-${type}-${lusaka(from).date}-to-${lusaka(to).date}.csv`,
    filters: { staff: staff.docs.filter((d) => !d.get("system")).map((d) => ({ uid: d.get("uid"), name: staffNames[d.get("uid")] })) } };
});

/**
 * Settlement request: the restaurant asks SeloNaChipa to chase a failed or missing payout. It doesn't move money —
 * finance staff act on it in the back office; payout status still only changes on the provider's confirmation.
 */
export const merchant_settlementRequest = onCall({ secrets: [...SMS_SECRETS] }, async (req) => {
  const { uid, orgId } = await requireMember(req, req.data?.orgId, "finance.reconcile");
  const orderId = str(req.data?.orderId, "order", 40);
  const note = String(req.data?.note ?? "").trim().slice(0, 300);
  const o = (await db.doc(`orders/${orderId}`).get()).data();
  if (!o || o.orgId !== orgId) throw new HttpsError("not-found", "Order not found.");
  const ref = db.doc(`settlementRequests/${orgId}_${orderId}`);
  const cur = (await ref.get()).data();
  if (cur?.status === "open") throw new HttpsError("already-exists", "There's already an open request for this order.");
  const payouts = (await db.collection("payouts").where("orderId", "==", orderId).get()).docs.filter((d) => d.get("leg") === "seller")
    .map((d) => ({ ref: d.id, status: d.get("status"), amountNgwee: d.get("amountNgwee") }));
  await ref.set({ orgId, orderId, branchId: o.branchId ?? null, note, payouts, status: "open", requestedBy: uid, requestedAt: FieldValue.serverTimestamp(), resolvedAt: null, resolution: null });
  await db.collection("orgAudit").add({ orgId, actorUid: uid, action: "settlement.requested", before: null, after: { orderId, note }, at: FieldValue.serverTimestamp() });
  return { ok: true };
});

/** Back office: settlement requests, resolved with a note (finance). */
export const admin_settlementRequests = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  if (req.data?.id && req.data?.resolution) {
    const ref = db.doc(`settlementRequests/${str(req.data.id, "request", 200)}`), cur = (await ref.get()).data();
    if (!cur) throw new HttpsError("not-found", "Request not found.");
    await ref.update({ status: "resolved", resolution: String(req.data.resolution).slice(0, 300), resolvedAt: FieldValue.serverTimestamp(), resolvedBy: a.email });
    await audit(a, "restaurant.settlement_request_resolved", `settlementRequests/${req.data.id}`, { status: cur.status }, { resolution: req.data.resolution });
    const { orgNotify } = await import("./notifications");
    await orgNotify(cur.orgId, cur.branchId ?? null, "settlement_confirmed", `Settlement request answered: #${String(cur.orderId).slice(-6).toUpperCase()}`, String(req.data.resolution), "#finance").catch(() => undefined);
  }
  const snap = await db.collection("settlementRequests").orderBy("requestedAt", "desc").limit(200).get();
  return { requests: snap.docs.map((d) => ({ id: d.id, ...d.data(), requestedAt: d.get("requestedAt")?.toMillis?.() ?? null, resolvedAt: d.get("resolvedAt")?.toMillis?.() ?? null })) };
});

/**
 * Super Admin overview: every restaurant's operational and financial health at a glance — counts only, no customer
 * data. Opening a restaurant's detailed figures (admin_restaurantView) requires a reason and is audited.
 */
export const admin_restaurantOverview = onCall({ timeoutSeconds: 120 }, async (req) => {
  requireAdmin(req, "operations", "finance", "compliance", "analyst");
  const orgs = await db.collection("orgs").where("status", "in", ["active", "suspended"]).limit(300).get();
  const since = Timestamp.fromMillis(Date.now() - DAY);
  const out = await Promise.all(orgs.docs.map(async (o) => {
    const [orders, branches, overdue, exc, integ, reqs] = await Promise.all([
      db.collection("orders").where("orgId", "==", o.id).where("createdAt", ">=", since).get(),
      db.collection(`orgs/${o.id}/branches`).count().get(),
      db.collection("orders").where("orgId", "==", o.id).where("kitchen.status", "==", "awaiting_acceptance").where("kitchen.acceptBy", "<", Timestamp.now()).count().get(),
      db.collection("reconExceptions").where("orgId", "==", o.id).where("status", "==", "open").count().get(),
      db.collection(`orgs/${o.id}/integrations`).where("status", "==", "active").get(),
      db.collection("settlementRequests").where("orgId", "==", o.id).where("status", "==", "open").count().get(),
    ]);
    const ds = orders.docs.map((d) => d.data()).filter((x) => x.kitchen?.status !== "awaiting_payment");
    const cancelled = ds.filter((x) => ["rejected", "cancelled"].includes(x.kitchen?.status)).length;
    const ids = orders.docs.map((d) => d.id);
    let failedPayouts = 0;
    for (let i = 0; i < ids.length; i += 30) failedPayouts += (await db.collection("payouts").where("orderId", "in", ids.slice(i, i + 30)).get()).docs
      .filter((p) => p.get("leg") === "seller" && ["FAILED_RETRY", "ESCALATED"].includes(p.get("status"))).length;
    return { orgId: o.id, name: o.get("name"), status: o.get("status"), slug: o.get("slug") ?? null, ownership: o.get("ownership"), branches: branches.data().count,
      orders24h: ds.length, completed24h: ds.filter((x) => ["DELIVERED", "COMPLETED"].includes(x.state)).length, cancelled24h: cancelled,
      cancellationRatePct: ds.length ? Math.round((cancelled / ds.length) * 1000) / 10 : 0, overdueAcceptance: overdue.data().count, failedPayouts24h: failedPayouts,
      openExceptions: exc.data().count, activeIntegrations: integ.size, failingIntegrations: integ.docs.filter((d) => d.get("lastError")).length,
      openSettlementRequests: reqs.data().count, integrationsAllowed: o.get("integrationsAllowed") !== false };
  }));
  return { restaurants: out.sort((a, b) => (b.overdueAcceptance + b.failedPayouts24h + b.openExceptions) - (a.overdueAcceptance + a.failedPayouts24h + a.openExceptions)) };
});

/** Privileged, read-only look at one restaurant's reconciliation figures. Needs a reason; audited. Changes nothing. */
export const admin_restaurantView = onCall({ timeoutSeconds: 120 }, async (req) => {
  const a = requireAdmin(req, "operations", "finance", "compliance");
  const orgId = str(req.data?.orgId, "restaurant", 40);
  const reason = String(req.data?.reason ?? "").trim();
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Give a reason (at least 10 characters). It's recorded in the audit log.");
  const to = Date.now(), from = to - 7 * DAY;
  const rows = await load(orgId, null, from, to);
  const st = rows.map((r) => statement(r.order, r.ledger, r.payouts));
  await audit(a, "restaurant.privileged_view", `orgs/${orgId}`, null, { reason, period: "7d" });
  return { summary: summarise(st), orders: st.length, byBranch: [...new Set(st.map((s) => s.branchName))].map((b) => ({ branch: b, ...summarise(st.filter((s) => s.branchName === b)) })) };
});

/**
 * Migration (§23): link a restaurant's older orders — placed while it was an ordinary seller — to its organisation so
 * they appear in reconciliation and reports. Super admin only. Dry run by default (counts, duplicates, sample);
 * applying never overwrites an existing orgId, records every changed order for rollback, then verifies.
 */
export const admin_restaurantBackfill = onCall({ timeoutSeconds: 540, memory: "1GiB" }, async (req) => {
  const a = requireAdmin(req);
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a super admin can run migrations.");
  const orgId = str(req.data?.orgId, "restaurant", 40);
  const org = (await db.doc(`orgs/${orgId}`).get()).data();
  if (!org?.legacySellerUid) throw new HttpsError("failed-precondition", "This restaurant has no seller account to migrate from.");
  if (req.data?.rollback) {
    const runRef = db.doc(`migrations/${str(req.data.rollback, "run", 80)}`), run = (await runRef.get()).data();
    if (!run || run.orgId !== orgId || run.rolledBackAt) throw new HttpsError("failed-precondition", "Nothing to roll back.");
    for (let i = 0; i < run.orderIds.length; i += 400) {
      const b = db.batch(); for (const id of run.orderIds.slice(i, i + 400)) b.update(db.doc(`orders/${id}`), { orgId: FieldValue.delete(), branchId: FieldValue.delete(), branchName: FieldValue.delete(), migratedBy: FieldValue.delete() }); await b.commit();
    }
    await runRef.update({ rolledBackAt: FieldValue.serverTimestamp() });
    await audit(a, "restaurant.backfill_rolled_back", `orgs/${orgId}`, null, { run: req.data.rollback, orders: run.orderIds.length });
    return { rolledBack: run.orderIds.length };
  }
  const branches = (await db.collection(`orgs/${orgId}/branches`).get()).docs;
  const target = branches.find((b) => b.id === req.data?.branchId) ?? (branches.length === 1 ? branches[0] : null);
  const snap = await db.collection("orders").where("sellerUid", "==", org.legacySellerUid).limit(20000).get();
  const todo = snap.docs.filter((d) => !d.get("orgId"));
  const already = snap.size - todo.length;
  const refs = new Map<string, string[]>();
  for (const d of snap.docs) if (d.get("paidRef")) refs.set(d.get("paidRef"), [...(refs.get(d.get("paidRef")) ?? []), d.id]);
  const duplicates = [...refs.entries()].filter(([, ids]) => ids.length > 1).map(([ref, ids]) => ({ ref, orders: ids }));
  const report = { orders: snap.size, alreadyLinked: already, toLink: todo.length, duplicates, branch: target ? { id: target.id, name: target.get("name") } : null,
    sample: todo.slice(0, 10).map((d) => ({ id: d.id, state: d.get("state"), createdAt: d.get("createdAt")?.toMillis?.() ?? null })) };
  if (req.data?.apply !== true) return { dryRun: true, ...report, note: target ? "Run again with apply to link these orders." : "Choose the branch these orders belong to (the restaurant has several)." };
  if (!target) throw new HttpsError("failed-precondition", "Choose the branch these orders belong to.");
  if (duplicates.length && req.data?.acceptDuplicates !== true) throw new HttpsError("failed-precondition", `${duplicates.length} payment reference(s) appear on more than one order. Review them, then confirm.`);
  const runRef = db.collection("migrations").doc();
  const changed: string[] = [];
  for (let i = 0; i < todo.length; i += 400) {
    const chunk = todo.slice(i, i + 400);
    await db.runTransaction(async (tx) => {
      const cur = await Promise.all(chunk.map((d) => tx.get(d.ref)));
      for (const c of cur) if (c.exists && !c.get("orgId")) { tx.update(c.ref, { orgId, branchId: target.id, branchName: target.get("name"), migratedBy: runRef.id }); changed.push(c.id); }
    });
  }
  const verify = (await db.collection("orders").where("sellerUid", "==", org.legacySellerUid).limit(20000).get()).docs.filter((d) => !d.get("orgId")).length;
  await runRef.set({ kind: "restaurant_backfill", orgId, branchId: target.id, orderIds: changed, before: report, remainingUnlinked: verify, by: a.email, at: FieldValue.serverTimestamp(), rolledBackAt: null });
  await audit(a, "restaurant.backfill", `orgs/${orgId}`, { unlinked: todo.length }, { linked: changed.length, run: runRef.id, remainingUnlinked: verify });
  return { dryRun: false, linked: changed.length, remainingUnlinked: verify, run: runRef.id };
});
