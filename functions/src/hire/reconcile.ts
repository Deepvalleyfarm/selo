/**
 * Automotive Phase 8 — reconciliation. Checks that money records agree: every paid car hire has its payment journal,
 * every settled hire or service job has its release guard and settlement journal, and every journal posting balances.
 * Read-only; problems are listed for finance to investigate.
 */
import { onCall } from "../activity";
import { db } from "../config";
import { journalProblem } from "../ledger";
import { audit, requireAdmin } from "../util";

export async function reconcileAutomotive(limit = 500) {
  const problems: { kind: string; id: string; detail: string }[] = [];
  const j = await db.collection("ledger_journal").orderBy("atMs", "desc").limit(limit * 2).get();
  for (const d of j.docs) { const bad = journalProblem(d.get("lines") ?? []); if (bad) problems.push({ kind: "journal_unbalanced", id: d.id, detail: bad }); }
  const keys = new Set(j.docs.map((d) => d.id));
  const has = async (k: string) => keys.has(k) || (await db.doc(`ledger_journal/${k}`).get()).exists;
  const paid = await db.collection("rentals").where("payment.status", "==", "PAID").limit(limit).get();
  for (const d of paid.docs) {
    const r = d.data();
    if (!(await has(`hrp_${r.payment.paidRef}`))) problems.push({ kind: "hire_payment_unjournaled", id: d.id, detail: r.payment.paidRef });
    if (r.state === "COMPLETED") {
      if (!(await db.doc(`escrow_releases/hire_${d.id}`).get()).exists) problems.push({ kind: "hire_settled_without_guard", id: d.id, detail: "" });
      if (!(await has(`hst_${d.id}`))) problems.push({ kind: "hire_settlement_unjournaled", id: d.id, detail: "" });
    }
    if (["PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE", "RETURN_INSPECTION", "DISPUTED"].includes(r.state) && (await db.doc(`escrow_releases/hire_${d.id}`).get()).exists)
      problems.push({ kind: "hire_released_but_open", id: d.id, detail: r.state });
  }
  const jobs = await db.collection("svcJobs").where("state", "==", "SETTLED").limit(limit).get();
  for (const d of jobs.docs) if (!(await has(`sst_${d.id}`))) problems.push({ kind: "service_settlement_unjournaled", id: d.id, detail: "" });
  return { checked: { journals: j.size, paidHires: paid.size, settledJobs: jobs.size }, problems };
}

export const admin_auto_reconcileAll = onCall({ timeoutSeconds: 300 }, async (req) => {
  const a = requireAdmin(req, "finance");
  const out = await reconcileAutomotive();
  await audit(a, "automotive.reconcile", "ledger_journal", null, { problems: out.problems.length }, req.rawRequest?.ip);
  return out;
});
