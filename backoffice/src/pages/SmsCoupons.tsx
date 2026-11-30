import { useState } from "react";
import { limit, orderBy } from "firebase/firestore";
import { useCollection } from "../lib/data";
import { when } from "../lib/format";
import { useSession } from "../lib/session";
import { Page, Panel, StatePill, Table, useAction } from "../lib/ui";

/**
 * Pickup SMS that were charged (K1.50) but not delivered, and the SMS coupons issued for them. Finance, support and
 * super admins issue a coupon per failure (server-checked); the coupon is texted to the buyer only when they click.
 * Coupons last 30 days, are single-use and get one reminder 10 days before they expire.
 */
const K = (n: number) => `K ${((n ?? 0) / 100).toFixed(2)}`;
const mask = (m?: string) => (m && m.length > 9 ? `${m.slice(0, 7)}•••${m.slice(-3)}` : m ?? "—");
const status = (c: any) => (c.status !== "REDEEMED" && Date.now() >= (c.expiresAt ?? 0) ? "EXPIRED" : c.status);
const date = (ms?: number | null) => (ms ? new Date(ms).toLocaleDateString("en-GB") : "—");

export default function SmsCoupons() {
  const { admin } = useSession();
  const allowed = ["super_admin", "finance", "support"].includes(admin?.role ?? "");
  const failures = useCollection("smsFailures", [orderBy("at", "desc"), limit(300)], "fails").rows;
  const coupons = useCollection("smsCoupons", [orderBy("issuedAt", "desc"), limit(500)], "coupons").rows;
  const [filter, setFilter] = useState<"ALL" | "ISSUED" | "SENT" | "REDEEMED" | "EXPIRED">("ALL");
  const { busy, run, Msg } = useAction();
  const open = failures.filter((f) => !f.couponCode);
  const shown = coupons.filter((c) => filter === "ALL" || status(c) === filter);
  const count = (s: string) => coupons.filter((c) => status(c) === s).length;
  if (!allowed) return <Page title="SMS coupons"><Panel><p>Only finance, support and super admins can see this page.</p></Panel></Page>;
  return <Page title="SMS coupons" sub="Charged pickup SMS that didn't go through, and the coupons issued for them">
    <Msg />
    <div className="kpis">
      {[["Failed, no coupon yet", open.length], ["Issued (not sent)", count("ISSUED")], ["Sent", count("SENT")], ["Redeemed", count("REDEEMED")], ["Expired", count("EXPIRED")]].map(([l, v]) =>
        <div className="kpi" key={l as string}><span>{l}</span><b>{v}</b></div>)}
    </div>
    <Panel title="Failed pickup SMS">
      <Table rows={failures} empty="No failed charged SMS." cols={[
        { h: "When", r: (f) => when(f.at) }, { h: "Order / parcel", r: (f) => `${f.kind} ${f.refId}` }, { h: "Recipient", r: (f) => mask(f.recipientMsisdn) },
        { h: "Paid by", r: (f) => `${f.payerName || "—"} · ${mask(f.payerMsisdn)}` }, { h: "Charged", r: (f) => K(f.chargedNgwee) }, { h: "Reason", r: (f) => f.reason },
        { h: "Coupon", r: (f) => f.couponCode ? <code>{f.couponCode}</code> :
          <button className="btn" disabled={busy} onClick={() => confirm(`Issue a ${K(f.chargedNgwee)} SMS coupon to ${f.payerName || mask(f.payerMsisdn)} and text it now?`) &&
            run("admin_issueSmsCoupon", { failureId: f.id }, "Coupon issued and texted.")}>Issue coupon &amp; send</button> },
      ]} />
    </Panel>
    <Panel title="Coupons" right={<select value={filter} onChange={(e) => setFilter(e.target.value as any)}>
      {["ALL", "ISSUED", "SENT", "REDEEMED", "EXPIRED"].map((s) => <option key={s} value={s}>{s === "ALL" ? "All statuses" : s.toLowerCase()}</option>)}</select>}>
      <Table rows={shown} empty="No coupons." cols={[
        { h: "Code", r: (c) => <code>{c.code}</code> }, { h: "Buyer", r: (c) => `${c.buyerName || "—"} · ${mask(c.buyerMsisdn)}` }, { h: "Amount", r: (c) => K(c.amountNgwee) },
        { h: "Issued", r: (c) => date(c.issuedAt) }, { h: "Expires", r: (c) => date(c.expiresAt) },
        { h: "Sent", r: (c) => c.sentStatus === "SENT" ? `Yes · ${date(c.sentAt)}` : c.sentStatus === "FAILED" ? `Failed: ${c.sendError ?? ""}` : "Not yet" },
        { h: "Status", r: (c) => <StatePill s={status(c)} /> },
        { h: "Redeemed", r: (c) => c.redeemedAt ? `${date(c.redeemedAt)} · ${c.redeemedKind} ${c.redeemedRef}` : "—" },
        { h: "Reminder", r: (c) => c.reminderAt ? `${date(c.reminderAt)} (${(c.reminderStatus ?? "").toLowerCase()})` : "—" },
        { h: "", r: (c) => (status(c) === "ISSUED" || status(c) === "SENT") && c.sentStatus !== "SENT"
          ? <button className="btn out" disabled={busy} onClick={() => run("admin_sendSmsCoupon", { code: c.code }, "Coupon texted.")}>Send SMS</button> : null },
      ]} />
    </Panel>
  </Page>;
}
