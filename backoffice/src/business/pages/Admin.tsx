import { useEffect, useState } from "react";
import { call, download, K, when, type Ws } from "../api";
import { AddressSearch, Msg, useMsg, type Place } from "../components";

const label = (r: string) => r.replace(/_/g, " ");

/** Approvals waiting for me (and my own requests). */
export function Approvals({ orgId }: Ws) {
  const [rows, setRows] = useState<any[] | null>(null);
  const { m, run } = useMsg();
  const load = () => call<any>("logistics_approvals", { orgId }).then((r) => setRows(r.requests));
  useEffect(() => { load(); }, [orgId]);
  const decide = (id: string, approve: boolean) => { const note = approve ? "" : prompt("Why not? (the booker sees this)") ?? ""; if (!approve && !note) return;
    run(async () => { await call("logistics_decide", { orgId, requestId: id, approve, note }); load(); }, approve ? "Approved and booked." : "Declined."); };
  return <><h2>Approvals</h2><Msg m={m} />
    {!rows ? <p className="mute">Loading…</p> : !rows.length ? <p className="mute">Nothing waiting.</p> : <table className="tbl"><thead><tr><th>Requested</th><th>By</th><th>Receiver</th><th>To</th><th>Ref</th><th>Price</th><th /></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.id}><td>{when(r.createdAt)}</td><td>{r.mine ? "You" : r.bookedByName || "—"}</td><td>{r.receiver}</td><td>{r.to}</td><td>{r.reference ?? ""}</td><td>{K(r.totalNgwee)}</td>
        <td>{r.canDecide ? <div className="row"><button className="btn sm" onClick={() => decide(r.id, true)}>Approve</button><button className="btn out sm danger" onClick={() => decide(r.id, false)}>Decline</button></div> : <span className="mute small">waiting</span>}</td></tr>)}</tbody></table>}</>;
}

/** Sites (branches, offices, collection points) and departments. */
export function Sites({ orgId, detail, reload }: Ws) {
  const [site, setSite] = useState<any>({ name: "", contactName: "", contactPhone: "", hours: "" }), [place, setPlace] = useState<Place | null>(null), [dept, setDept] = useState({ name: "", siteId: "", costCentre: "" });
  const { m, run } = useMsg();
  return <><h2>Sites & departments</h2><Msg m={m} />
    <div className="two"><div className="card"><h3>Sites</h3>
      <table className="tbl"><tbody>{detail.sites.map((s: any) => <tr key={s.id}><td><b>{s.name}</b><div className="small mute">{s.address} · {s.town}</div></td><td>{s.contactName}</td><td>{s.status}</td></tr>)}</tbody></table>
      <h4>Add a site</h4><div className="stack">
        <label>Name<input value={site.name} onChange={(e) => setSite({ ...site, name: e.target.value })} placeholder="e.g. Kitwe Branch" /></label>
        <label>Location<AddressSearch value={place} onChange={setPlace} /></label>
        <div className="grid3"><label>Contact<input value={site.contactName} onChange={(e) => setSite({ ...site, contactName: e.target.value })} /></label>
          <label>Contact phone<input value={site.contactPhone} onChange={(e) => setSite({ ...site, contactPhone: e.target.value })} /></label>
          <label>Hours<input value={site.hours} onChange={(e) => setSite({ ...site, hours: e.target.value })} placeholder="Mon–Fri 08:00–17:00" /></label></div>
        <button className="btn" disabled={!site.name || !place} onClick={() => run(async () => { await call("logistics_siteUpsert", { orgId, site: { ...site, lat: place!.lat, lng: place!.lng, address: place!.address } }); setSite({ name: "", contactName: "", contactPhone: "", hours: "" }); setPlace(null); reload(); }, "Site saved.")}>Save site</button></div></div>
      <div className="card"><h3>Departments</h3>
        <table className="tbl"><tbody>{detail.departments.map((d: any) => <tr key={d.id}><td>{d.name}</td><td className="small">{detail.sites.find((s: any) => s.id === d.siteId)?.name ?? "All sites"}</td><td className="small">{d.costCentre}</td></tr>)}</tbody></table>
        <div className="stack"><label>Name<input value={dept.name} onChange={(e) => setDept({ ...dept, name: e.target.value })} /></label>
          <label>Site<select value={dept.siteId} onChange={(e) => setDept({ ...dept, siteId: e.target.value })}><option value="">All sites</option>{detail.sites.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label>Cost centre<input value={dept.costCentre} onChange={(e) => setDept({ ...dept, costCentre: e.target.value })} /></label>
          <button className="btn" disabled={!dept.name} onClick={() => run(async () => { await call("logistics_departmentUpsert", { orgId, department: dept }); setDept({ name: "", siteId: "", costCentre: "" }); reload(); }, "Department saved.")}>Save department</button></div></div></div></>;
}

/** Team: invitations by phone number, roles, scope, approval limits, suspend / reactivate / revoke. */
export function Team({ orgId, detail }: Ws) {
  const [d, setD] = useState<any>(null), [inv, setInv] = useState<any>({ msisdn: "", role: "booking_officer", siteIds: [], departmentIds: [], limit: "", approval: false });
  const { m, run } = useMsg();
  const load = () => call<any>("logistics_members", { orgId }).then(setD);
  useEffect(() => { load(); }, [orgId]);
  const name = (ids: string[], list: any[]) => ids.map((i) => list.find((x: any) => x.id === i)?.name ?? i).join(", ");
  return <><h2>Team</h2><Msg m={m} />
    <div className="card stack"><h3>Invite</h3>
      <div className="grid3"><label>Mobile number<input value={inv.msisdn} onChange={(e) => setInv({ ...inv, msisdn: e.target.value })} /></label>
        <label>Role<select value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })}>{detail.roles.map((r: string) => <option key={r} value={r}>{label(r)}</option>)}</select></label>
        <label>Approval limit (K, 0 = none)<input inputMode="decimal" value={inv.limit} onChange={(e) => setInv({ ...inv, limit: e.target.value })} /></label></div>
      {["site_manager", "department_manager", "booking_officer"].includes(inv.role) && <div className="grid3">
        <label>Sites<select multiple value={inv.siteIds} onChange={(e) => setInv({ ...inv, siteIds: [...e.target.selectedOptions].map((o) => o.value) })}>{detail.sites.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>Departments<select multiple value={inv.departmentIds} onChange={(e) => setInv({ ...inv, departmentIds: [...e.target.selectedOptions].map((o) => o.value) })}>{detail.departments.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label className="inline"><input type="checkbox" checked={inv.approval} onChange={(e) => setInv({ ...inv, approval: e.target.checked })} /> Every booking needs approval</label></div>}
      <button className="btn" disabled={!inv.msisdn} onClick={() => run(async () => { await call("logistics_invite", { orgId, msisdn: inv.msisdn, role: inv.role, siteIds: inv.siteIds, departmentIds: inv.departmentIds,
        limitNgwee: Math.round(Number(inv.limit || 0) * 100), requiresApproval: inv.approval }); load(); }, "Invitation sent. They accept after signing in here with that number.")}>Send invitation</button></div>
    {d && <table className="tbl"><thead><tr><th>Name</th><th>Number</th><th>Role</th><th>Scope</th><th>Limit</th><th>Status</th><th /></tr></thead>
      <tbody>{d.members.map((x: any) => <tr key={x.uid}><td>{x.name || "—"}</td><td>{x.msisdn}</td><td>{label(x.role)}</td><td className="small">{[name(x.siteIds, detail.sites), name(x.departmentIds, detail.departments)].filter(Boolean).join(" · ") || "Whole organisation"}</td>
        <td>{x.limitNgwee ? K(x.limitNgwee) : x.requiresApproval ? "always approve" : "—"}</td><td>{x.status}</td>
        <td>{x.role !== "account_owner" && <div className="row">
          <button className="link" onClick={() => { const v = prompt("New approval limit in K (0 = none)", String((x.limitNgwee ?? 0) / 100)); if (v != null) run(async () => { await call("logistics_memberUpdate", { orgId, uid: x.uid, limitNgwee: Math.round(Number(v) * 100) }); load(); }, "Saved."); }}>Limit</button>
          {x.status === "active" ? <button className="link" onClick={() => run(async () => { await call("logistics_memberUpdate", { orgId, uid: x.uid, action: "suspend" }); load(); }, "Suspended.")}>Suspend</button>
            : <button className="link" onClick={() => run(async () => { await call("logistics_memberUpdate", { orgId, uid: x.uid, action: "reactivate" }); load(); }, "Reactivated.")}>Reactivate</button>}</div>}</td></tr>)}</tbody></table>}
    {d?.invites.length > 0 && <><h3>Pending invitations</h3><table className="tbl"><tbody>{d.invites.map((i: any) => <tr key={i.inviteId}><td>{i.msisdn}</td><td>{label(i.role)}</td><td>expires {when(i.expiresAt)}</td></tr>)}</tbody></table></>}</>;
}

/** Billing: postpaid account (apply, limit, available credit), invoices with mobile money payment, statement CSV. */
export function Billing({ orgId, perms }: Ws) {
  const [d, setD] = useState<any>(null), [req, setReq] = useState({ limit: "", cycle: "monthly", reason: "" });
  const { m, run } = useMsg();
  const load = () => call<any>("postpaid_account", { orgId }).then(setD);
  useEffect(() => { load(); }, [orgId]);
  const a = d?.account;
  const pay = (inv: any) => { const w = prompt(`Pay ${K(inv.totalNgwee - inv.paidNgwee)} from which mobile money number? (You can also pay by bank transfer quoting ${inv.number}.)`); if (!w) return;
    const amt = prompt("Amount in K (part payment allowed)", ((inv.totalNgwee - inv.paidNgwee) / 100).toFixed(2)); if (!amt) return;
    run(() => call("postpaid_payInvoice", { orgId, invoiceId: inv.id, walletMsisdn: w, amountNgwee: Math.round(Number(amt) * 100) }), "Approve the prompt on your phone. The invoice updates when the payment is confirmed."); };
  return <><h2>Billing</h2><Msg m={m} />
    {!d ? <p className="mute">Loading…</p> : !a || a.status === "rejected" ? <div className="card stack"><h3>Postpaid account</h3>
      <p>Book now and pay monthly or weekly. SeloNaChipa reviews each application.{a?.rejectedReason ? ` Previous decision: ${a.rejectedReason}` : ""}</p>
      {perms.has("billing.pay") ? <><div className="grid3"><label>Credit limit you need (K)<input inputMode="decimal" value={req.limit} onChange={(e) => setReq({ ...req, limit: e.target.value })} /></label>
        <label>Invoices<select value={req.cycle} onChange={(e) => setReq({ ...req, cycle: e.target.value })}><option value="monthly">Monthly</option><option value="weekly">Weekly</option></select></label>
        <label>About your volumes<input value={req.reason} onChange={(e) => setReq({ ...req, reason: e.target.value })} placeholder="e.g. ~200 parcels a month" /></label></div>
        <button className="btn" onClick={() => run(async () => { await call("postpaid_apply", { orgId, requestedLimitNgwee: Math.round(Number(req.limit) * 100), cycle: req.cycle, reason: req.reason }); load(); }, "Application sent.")}>Apply</button></>
        : <p className="mute">Ask your finance officer or account owner to apply.</p>}</div>
    : <>
      <div className="kpis">{[["Status", a.status + (a.overdue ? " · overdue" : "")], ["Credit limit", K(a.creditLimitNgwee)], ["Owed", K(a.outstandingNgwee)], ["Available", K(a.availableNgwee)], ["Invoices", `${a.cycle}, ${a.termsDays} days to pay`]]
        .map(([l, v]) => <div className="kpi" key={l}><span>{l}</span><b>{v}</b></div>)}</div>
      {a.status === "applied" && <div className="banner ok">Your application is with SeloNaChipa finance.</div>}
      {a.overdue && <div className="banner err">An invoice is overdue. Booking on account is paused until it's paid.</div>}
      <h3>Invoices</h3><table className="tbl"><thead><tr><th>Number</th><th>Period</th><th>Total</th><th>Paid</th><th>Due</th><th>Status</th><th /></tr></thead>
        <tbody>{d.invoices.map((i: any) => <tr key={i.id}><td>{i.number}</td><td>{i.period.from} – {i.period.to}</td><td>{K(i.totalNgwee)}</td><td>{K(i.paidNgwee)}</td><td>{when(i.dueAt)}</td>
          <td className={/overdue/.test(i.status) ? "bad" : ""}>{i.status.replace(/_/g, " ")}</td>
          <td className="row"><button className="link" onClick={() => download(`${i.number}.csv`, ["Type,Shipment,Amount (K),Reference,Note", ...i.lines.map((l: any) => [l.type, l.parcelId ?? "", (l.amountNgwee / 100).toFixed(2), l.reference ?? "", l.note ?? ""].join(","))].join("\n"))}>CSV</button>
            {perms.has("billing.pay") && i.status !== "paid" && <button className="btn sm" onClick={() => pay(i)}>Pay</button>}</td></tr>)}</tbody></table>
      {!d.invoices.length && <p className="mute small">No invoices yet. Charges are invoiced after each {a.cycle === "weekly" ? "week" : "month"} ends.</p>}
      <h3>Account activity</h3><table className="tbl"><tbody>{d.entries.slice(0, 100).map((e: any) => <tr key={e.id}><td>{when(e.at)}</td><td>{e.type.toLowerCase()}</td><td>{e.parcelId ?? e.reference ?? ""}</td>
        <td>{e.owedDeltaNgwee > 0 ? "+" : "−"}{K(Math.abs(e.owedDeltaNgwee))}</td><td className="small mute">{e.note ?? e.reason ?? ""}</td></tr>)}</tbody></table></>}</>;
}

/** Delivery reports for a period: totals, by site, department, employee (and customer / rider for couriers). */
export function Reports({ orgId, detail }: Ws) {
  const [days, setDays] = useState(30), [r, setR] = useState<any>(null);
  useEffect(() => { setR(null); call("logistics_report", { orgId, from: Date.now() - days * 86_400_000 }).then(setR).catch((e) => alert(e.message)); }, [orgId, days]);
  const siteName = (k: string) => detail.sites.find((s: any) => s.id === k)?.name ?? (k === "—" ? "No site" : k);
  const deptName = (k: string) => detail.departments.find((s: any) => s.id === k)?.name ?? (k === "—" ? "No department" : k);
  const table = (title: string, rows: any[], name: (k: string) => string = (k) => k) => rows.length > 0 && <><h3>{title}</h3><table className="tbl"><thead><tr><th /><th>Booked</th><th>Delivered</th><th>Failed</th><th>Avg time</th>{r.money && <th>Cost</th>}</tr></thead>
    <tbody>{rows.map((x) => <tr key={x.key}><td>{name(x.key)}</td><td>{x.booked}</td><td>{x.delivered}</td><td>{x.failed}</td><td>{x.avgDeliveryMin == null ? "—" : `${x.avgDeliveryMin} min`}</td>{r.money && <td>{K(x.costNgwee)}</td>}</tr>)}</tbody></table></>;
  return <><div className="row between"><h2>Reports</h2><div className="chips">{[7, 30, 90, 365].map((d) => <button key={d} className={days === d ? "chip on" : "chip"} onClick={() => setDays(d)}>{d === 365 ? "1 year" : `${d} days`}</button>)}</div></div>
    {!r ? <p className="mute">Loading…</p> : <>
      <div className="kpis">{[["Booked", r.totals.booked], ["Collected", r.totals.collected], ["Delivered", r.totals.delivered], ["Failed", r.totals.failed], ["In transit", r.totals.inTransit],
        ["Waiting for collection", r.totals.awaitingCollection], ["Cancelled", r.totals.cancelled], ["Average delivery", r.totals.avgDeliveryMin == null ? "—" : `${r.totals.avgDeliveryMin} min`]].map(([l, v]) => <div className="kpi" key={l}><span>{l}</span><b>{v}</b></div>)}</div>
      {r.money && <div className="kpis">{[["Prepaid spend", K(r.money.prepaidNgwee)], ["On account", K(r.money.postpaidNgwee)], ["Owed on account", K(r.money.outstandingNgwee)],
        ...(r.money.customerRevenueNgwee != null ? [["Customer revenue", K(r.money.customerRevenueNgwee)], ["Your margin", K(r.money.marginNgwee)]] : [])].map(([l, v]) => <div className="kpi" key={l}><span>{l}</span><b>{v}</b></div>)}</div>}
      {table("By site", r.bySite, siteName)}{table("By department", r.byDepartment, deptName)}{table("By employee", r.byEmployee)}{table("By customer", r.byCustomer)}{table("By rider", r.byRider)}
      <button className="btn out sm noprint" onClick={() => print()}>Print / Save as PDF</button></>}</>;
}
