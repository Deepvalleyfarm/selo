import { useEffect, useState } from "react";
import { call, K } from "../api";
import type { Ctx } from "../main";

const DAY = 86_400_000;
const midnight = () => Date.parse(`${new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 10)}T00:00:00+02:00`); // Lusaka
const RANGES = {
  today: ["Today", () => [midnight(), Date.now()]], yesterday: ["Yesterday", () => [midnight() - DAY, midnight() - 1]],
  week: ["Last 7 days", () => [midnight() - 6 * DAY, Date.now()]], month: ["Last 30 days", () => [midnight() - 29 * DAY, Date.now()]],
  quarter: ["Last 90 days", () => [midnight() - 89 * DAY, Date.now()]],
} as const;
type R = keyof typeof RANGES;
const date = (ms: number) => new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Lusaka", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Sales & Reconciliation Centre: every figure comes from the orders, the escrow ledger and payouts on the server.
 * Commission and processing fees follow the restaurant's contract as it stood when each order was placed.
 */
export function Finance({ orgId, branchId, perms }: Ctx) {
  const [range, setRange] = useState<R>("week"), [d, setD] = useState<any>(null), [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"orders" | "exceptions" | "settlements">("orders");
  const [sett, setSett] = useState<any>(null), [open, setOpen] = useState<any>(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState<string | null>(null);
  const [from, to] = RANGES[range][1]();
  const args = { orgId, branchId, from, to };
  const load = () => { setErr(null); call("merchant_reconciliation", args).then(setD).catch((e) => setErr(e.message)); };
  useEffect(() => { setD(null); setSett(null); load(); }, [orgId, branchId, range]);
  useEffect(() => { if (tab === "settlements" && !sett) call("merchant_settlements", args).then(setSett).catch((e) => setErr(e.message)); }, [tab, sett]);

  const csv = async () => {
    setBusy(true);
    try {
      const r = await call<{ filename: string; csv: string }>("merchant_reconciliationCsv", args);
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + r.csv], { type: "text/csv" })); a.download = r.filename; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5_000);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const rerun = async () => {
    setBusy(true); setMsg(null);
    try { const r = await call<{ orders: number; exceptions: number; opened: number }>("merchant_runReconciliation", { orgId, from: Math.max(from, Date.now() - 31 * DAY), to });
      setMsg(`Checked ${r.orders} orders: ${r.exceptions} disagreement${r.exceptions === 1 ? "" : "s"}, ${r.opened} new.`); load(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const resolve = async (id: string) => {
    const note = prompt("How was this resolved? (kept with the exception and in the audit log)");
    if (!note) return;
    try { await call("merchant_resolveException", { orgId, id, note }); load(); } catch (e) { setErr((e as Error).message); }
  };

  const s = d?.summary;
  return <div className="finance">
    <div className="row between noprint"><h2>Sales &amp; reconciliation</h2>
      <div className="chips">{(Object.keys(RANGES) as R[]).map((r) => <button key={r} className={range === r ? "chip on" : "chip"} onClick={() => setRange(r)}>{RANGES[r][0]}</button>)}</div></div>
    <h2 className="printonly">Statement · {date(from)} – {date(to)}</h2>
    {err && <div className="banner err">{err}</div>}
    {msg && <div className="banner ok">{msg}</div>}
    {!s ? <p className="mute">Loading…</p> : <>
      <div className="kpis">
        {[["Orders received", s.ordersReceived], ["Accepted", s.ordersAccepted], ["Completed", s.ordersCompleted], ["Cancelled", s.ordersCancelled]].map(([l, v]) => <div className="kpi" key={l}><span>{l}</span><b>{v}</b></div>)}
      </div>
      <div className="card"><h3>Money for the period (completed orders)</h3>
        <table className="tbl money"><tbody>
          <tr><td>Gross sales</td><td>{K(s.grossCompletedNgwee)}</td></tr>
          <tr><td>Discounts funded by the restaurant</td><td>− {K(s.restaurantDiscountsNgwee)}</td></tr>
          {s.platformDiscountsNgwee > 0 && <tr><td>Discounts funded by SeloNaChipa</td><td>− {K(s.platformDiscountsNgwee)}</td></tr>}
          <tr><td>Food sales</td><td>{K(s.foodCompletedNgwee)}</td></tr>
          <tr><td>Commission</td><td>− {K(s.commissionNgwee)}</td></tr>
          <tr><td>Processing fees paid by the restaurant</td><td>− {K(s.processingFeesNgwee)}</td></tr>
          <tr className="total"><td>Payable to the restaurant</td><td>{K(s.payableNgwee)}</td></tr>
          <tr><td>Paid out</td><td>{K(s.settledNgwee)}</td></tr>
          <tr className={s.outstandingNgwee > 0 ? "warn" : ""}><td>Outstanding</td><td>{K(s.outstandingNgwee)}</td></tr>
          <tr className="sub"><td>Refunds to customers (all orders)</td><td>{K(s.refundsNgwee)}</td></tr>
          <tr className="sub"><td>Delivery charges paid by customers (go to riders)</td><td>{K(s.deliveryChargesNgwee)}</td></tr>
        </tbody></table>
        <div className="row noprint">
          <button className="btn out sm" onClick={csv} disabled={busy}>Download CSV (Excel)</button>
          <button className="btn out sm" onClick={() => print()}>Print / Save as PDF</button>
          {perms.has("finance.reconcile") && <button className="btn out sm" onClick={rerun} disabled={busy}>{busy ? "Checking…" : "Reconcile now"}</button>}
          <span className="mute small">{d.lastRunAt ? `Last checked ${date(d.lastRunAt)}. ` : ""}Checked automatically every night.</span>
        </div>
      </div>
      {!branchId && d.byBranch.length > 1 && <div className="card"><h3>By branch</h3>
        <table className="tbl"><thead><tr><th>Branch</th><th>Completed</th><th>Food sales</th><th>Commission</th><th>Payable</th><th>Paid out</th><th>Outstanding</th></tr></thead>
          <tbody>{d.byBranch.map((b: any) => <tr key={b.branchId ?? "none"}><td>{b.name ?? "—"}</td><td>{b.ordersCompleted}</td><td>{K(b.foodCompletedNgwee)}</td><td>{K(b.commissionNgwee)}</td>
            <td>{K(b.payableNgwee)}</td><td>{K(b.settledNgwee)}</td><td className={b.outstandingNgwee > 0 ? "bad" : ""}>{K(b.outstandingNgwee)}</td></tr>)}</tbody></table></div>}

      <div className="chips noprint">
        <button className={tab === "orders" ? "chip on" : "chip"} onClick={() => setTab("orders")}>Orders ({d.statements.length})</button>
        <button className={tab === "exceptions" ? "chip on" : "chip"} onClick={() => setTab("exceptions")}>Exceptions {d.exceptions.length ? `(${d.exceptions.length})` : ""}</button>
        <button className={tab === "settlements" ? "chip on" : "chip"} onClick={() => setTab("settlements")}>Settlements</button>
      </div>

      {tab === "orders" && <div className="scroll"><table className="tbl"><thead><tr><th>Order</th><th>Date</th><th>Branch</th><th>Status</th><th>Food</th><th>Discount</th><th>Commission</th><th>Fees</th><th>Refund</th><th>Payable</th><th>Paid out</th></tr></thead>
        <tbody>{d.statements.map((r: any) => <tr key={r.orderId} className="click" onClick={() => call("merchant_orderStatement", { orgId, orderId: r.orderId }).then(setOpen).catch((e) => setErr(e.message))}>
          <td>#{r.orderId.slice(-6).toUpperCase()}</td><td>{date(r.createdMs)}</td><td>{r.branchName ?? "—"}</td>
          <td><span className={`pill ${r.cancelled ? "cancelled" : r.completed ? "collected" : ""}`}>{r.cancelled ? "cancelled" : r.completed ? "completed" : (r.kitchenStatus ?? r.state).toLowerCase().replace(/_/g, " ")}</span></td>
          <td>{K(r.foodNgwee)}</td><td>{r.discountNgwee ? K(r.discountNgwee) : "—"}</td><td>{K(r.commissionNgwee)}{r.commissionPct != null ? <small className="mute"> {r.commissionPct}%</small> : null}</td>
          <td>{r.restaurantProcessingNgwee ? K(r.restaurantProcessingNgwee) : "—"}</td><td>{r.refundNgwee ? K(r.refundNgwee) : "—"}</td><td>{K(r.payableNgwee)}</td>
          <td>{r.settledNgwee ? K(r.settledNgwee) : <span className="mute">{r.settlementStatus?.toLowerCase() ?? "—"}</span>}</td></tr>)}</tbody></table>
        {d.truncated && <p className="mute small">Showing the latest 1,000 orders. Download the CSV for all of them.</p>}
        {!d.statements.length && <p className="mute">No orders in this period.</p>}</div>}

      {tab === "exceptions" && (d.exceptions.length ? <table className="tbl"><thead><tr><th>Order</th><th>Problem</th><th>Detail</th><th>Amount</th><th>Since</th><th /></tr></thead>
        <tbody>{d.exceptions.map((e: any) => <tr key={e.id}><td>#{e.orderId.slice(-6).toUpperCase()}</td><td><b>{e.label}</b></td><td>{e.detail}</td><td>{K(Math.abs(e.amountNgwee))}</td>
          <td>{date(e.firstSeenAt)}</td><td>{perms.has("finance.reconcile") && <button className="btn out sm" onClick={() => resolve(e.id)}>Resolve…</button>}</td></tr>)}</tbody></table>
        : <div className="banner ok">No open exceptions — orders, payments, refunds and payouts agree.</div>)}

      {tab === "settlements" && (!sett ? <p className="mute">Loading…</p> : <>
        <div className="kpis">{[["Paid out", K(sett.paidNgwee)], ["In progress", K(sett.inProgressNgwee)], ["Failed — being retried", K(sett.failedNgwee)]].map(([l, v]) => <div className="kpi" key={l}><span>{l}</span><b>{v}</b></div>)}</div>
        <table className="tbl"><thead><tr><th>Reference</th><th>Order</th><th>Branch</th><th>Amount</th><th>Status</th></tr></thead>
          <tbody>{sett.settlements.map((p: any) => <tr key={p.ref}><td><code>{p.ref}</code></td><td>#{p.orderId.slice(-6).toUpperCase()}</td><td>{p.branchName ?? "—"}</td><td>{K(p.amountNgwee)}</td>
            <td><span className={`pill ${p.status === "DISBURSED" ? "collected" : p.status === "PENDING" ? "" : "cancelled"}`}>{p.status.toLowerCase().replace(/_/g, " ")}</span>
              {perms.has("finance.reconcile") && ["FAILED_RETRY", "ESCALATED"].includes(p.status) && <button className="link small" onClick={async () => {
                const note = prompt("Anything SeloNaChipa should know? (optional)") ?? "";
                try { await call("merchant_settlementRequest", { orgId, orderId: p.orderId, note }); setMsg("Request sent to SeloNaChipa finance."); } catch (e) { setErr((e as Error).message); } }}> Ask SeloNaChipa to chase</button>}</td></tr>)}</tbody></table>
        <p className="mute small">Each order is paid to your payout wallet as soon as it's delivered or collected.</p></>)}
    </>}

    {open && <div className="modal" onClick={() => setOpen(null)}><div className="card wide" onClick={(e) => e.stopPropagation()}>
      <div className="row between"><h3>Order #{open.statement.orderId.slice(-6).toUpperCase()}</h3><button className="btn out sm" onClick={() => setOpen(null)}>Close</button></div>
      <table className="tbl"><tbody>{open.items.map((i: any, n: number) => <tr key={n}><td>{i.qty} × {i.title}{i.mods.length ? <small className="mute"> · {i.mods.join(", ")}</small> : null}</td><td>{K(i.lineNgwee)}</td></tr>)}</tbody></table>
      <table className="tbl money"><tbody>
        <tr><td>Products</td><td>{K(open.statement.productsNgwee)}</td></tr><tr><td>Options</td><td>{K(open.statement.modifiersNgwee)}</td></tr>
        <tr><td>Discount ({open.statement.discountFunding})</td><td>− {K(open.statement.discountNgwee)}</td></tr><tr><td>Food sales</td><td>{K(open.statement.foodNgwee)}</td></tr>
        <tr><td>Commission{open.statement.commissionPct != null ? ` (${open.statement.commissionPct}%)` : ""}</td><td>− {K(open.statement.commissionNgwee)}</td></tr>
        <tr><td>Processing fee</td><td>− {K(open.statement.restaurantProcessingNgwee)}</td></tr>
        <tr className="total"><td>Payable</td><td>{K(open.statement.payableNgwee)}</td></tr>
        <tr><td>Customer paid (incl. delivery and fees)</td><td>{K(open.statement.paymentNgwee)}</td></tr>
        {open.statement.refundNgwee > 0 && <tr><td>Refunded</td><td>{K(open.statement.refundNgwee)}</td></tr>}
      </tbody></table>
      <h4>Ledger</h4><table className="tbl"><tbody>{open.ledger.map((l: any, n: number) => <tr key={n}><td>{date(l.at)}</td><td>{l.type.toLowerCase()}</td><td>{l.leg.replace(/_/g, " ")}</td><td>{K(l.amountNgwee)}</td></tr>)}</tbody></table>
      {open.payouts.length > 0 && <><h4>Payouts</h4><table className="tbl"><tbody>{open.payouts.map((p: any) => <tr key={p.ref}><td><code>{p.ref}</code></td><td>{p.leg}</td><td>{K(p.amountNgwee)}</td><td>{p.status.toLowerCase()}</td></tr>)}</tbody></table></>}
      <p className="mute small">Payment reference {open.statement.paidRef ?? "—"}{open.contract ? ` · contract from ${open.contract.contractFrom}` : ""}</p>
    </div></div>}
  </div>;
}
