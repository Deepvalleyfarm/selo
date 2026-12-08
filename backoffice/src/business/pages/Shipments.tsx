import { useEffect, useState } from "react";
import { call, download, K, STATUS, when, type Ws } from "../api";
import { Labels, Msg, Pill, useMsg } from "../components";
import { ShipmentAfterCare } from "./Phase7";

const DAY = 86_400_000;
/** Shipments the person may see, with filters, detail and history, cancel, and labels. */
export function Shipments({ orgId, detail, perms, focus }: Ws & { focus?: string | null }) {
  const [rows, setRows] = useState<any[] | null>(null), [f, setF] = useState({ status: "", siteId: "", q: "", days: "30" }), [open, setOpen] = useState<any>(null);
  const [sel, setSel] = useState<Set<string>>(new Set()), [labels, setLabels] = useState<any[] | null>(null);
  const { m, run } = useMsg();
  const load = () => call<any>("logistics_shipments", { orgId, from: Date.now() - Number(f.days) * DAY, status: f.status || undefined, siteId: f.siteId || undefined, q: f.q || undefined })
    .then((r) => setRows(r.shipments)).catch((e) => alert(e.message));
  useEffect(() => { load(); }, [orgId, f.status, f.siteId, f.days]);
  useEffect(() => { if (focus) show(focus); }, [focus]);
  const show = (id: string) => run(async () => setOpen(await call("logistics_shipment", { orgId, parcelId: id })));
  const cancel = (id: string) => confirm("Cancel this shipment? Prepaid shipments are refunded; on account the charge is reversed.") &&
    run(async () => { const r: any = await call("logistics_cancel", { orgId, parcelId: id }); setOpen(null); load(); return r; }, "Cancelled.");
  if (labels) return <Labels items={labels} orgName={detail.org.tradingName ?? detail.org.name} onClose={() => setLabels(null)} />;
  const csv = () => download("shipments.csv", ["Tracking,Created,Status,Receiver,To,Weight,Reference,Price (K)", ...(rows ?? []).map((r) =>
    [r.parcelId, when(r.createdAt), STATUS[r.status] ?? r.status, r.receiver.name, r.to, r.weightBand, r.reference ?? "", (r.totalNgwee / 100).toFixed(2)].map((x) => `"${String(x).replace(/"/g, '""')}"`).join(","))].join("\n"));
  return <>
    <div className="row between"><h2>Shipments</h2><div className="row"><button className="btn out sm" disabled={!sel.size} onClick={() => setLabels((rows ?? []).filter((r) => sel.has(r.parcelId)))}>Print labels ({sel.size})</button>
      <button className="btn out sm" onClick={csv}>Download CSV</button></div></div>
    <Msg m={m} />
    <div className="row">
      <input placeholder="Tracking no., reference or receiver" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} onKeyDown={(e) => e.key === "Enter" && load()} />
      <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">All statuses</option>{Object.entries(STATUS).filter(([k]) => k !== "COMPLETED").map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      {detail.sites.length > 1 && <select value={f.siteId} onChange={(e) => setF({ ...f, siteId: e.target.value })}><option value="">All sites</option>{detail.sites.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>}
      <select value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })}>{[["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["365", "1 year"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    </div>
    {!rows ? <p className="mute">Loading…</p> : <div className="scroll"><table className="tbl"><thead><tr><th><input type="checkbox" onChange={(e) => setSel(e.target.checked ? new Set(rows.map((r) => r.parcelId)) : new Set())} /></th>
      <th>Tracking</th><th>Booked</th><th>Status</th><th>Receiver</th><th>To</th><th>Weight</th><th>Ref</th><th>Price</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.parcelId} className="click"><td><input type="checkbox" checked={sel.has(r.parcelId)} onChange={(e) => { const n = new Set(sel); e.target.checked ? n.add(r.parcelId) : n.delete(r.parcelId); setSel(n); }} /></td>
        <td onClick={() => show(r.parcelId)}><b>{r.parcelId}</b></td><td onClick={() => show(r.parcelId)}>{when(r.createdAt)}</td><td><Pill s={r.status} /></td><td>{r.receiver.name}</td><td>{r.to}</td>
        <td>{r.weightBand}</td><td>{r.reference ?? ""}</td><td>{K(r.customerPriceNgwee ?? r.totalNgwee)}{r.payment === "account" ? <span className="mute small"> on account</span> : null}</td></tr>)}</tbody></table>
      {!rows.length && <p className="mute">No shipments in this period.</p>}</div>}
    {open && <div className="modal" onClick={() => setOpen(null)}><div className="card wide" onClick={(e) => e.stopPropagation()}>
      <div className="row between"><h3>{open.shipment.parcelId}</h3><div className="row">
        <button className="btn out sm" onClick={() => setLabels([open.shipment])}>Label</button>
        {open.shipment.trackingUrl && <a className="btn out sm" href={open.shipment.trackingUrl} target="_blank" rel="noreferrer">Tracking page</a>}
        {["PENDING_PAYMENT", "AWAITING_RIDER"].includes(open.shipment.status) && (perms.has("shipments.cancel") || open.shipment.bookedBy) && <button className="btn out sm danger" onClick={() => cancel(open.shipment.parcelId)}>Cancel</button>}
        <button className="btn out sm" onClick={() => setOpen(null)}>Close</button></div></div>
      <p><Pill s={open.shipment.status} /> {open.shipment.riderName ? `· Rider ${open.shipment.riderName} ${open.shipment.riderPlate ?? ""}` : ""}</p>
      {open.shipment.pickupPin && <div className="banner ok">Pickup PIN for the rider: <b style={{ fontSize: 20 }}>{open.shipment.pickupPin}</b> — give it only when you hand the parcel over.</div>}
      <table className="tbl"><tbody>
        <tr><td>From</td><td>{open.shipment.from}</td></tr><tr><td>To</td><td>{open.shipment.receiver.name} · {open.shipment.dropoff?.label ?? open.shipment.to} ({open.shipment.dropoff?.neighbourhood})</td></tr>
        <tr><td>Parcel</td><td>{open.shipment.description} · {open.shipment.weightBand}</td></tr>
        <tr><td>Price</td><td>{K(open.shipment.fees?.totalNgwee)} {open.shipment.payment === "account" ? "(on account)" : ""}</td></tr>
        {open.shipment.proofOfDelivery && <tr><td>Proof of delivery</td><td>Receiver's code confirmed · {when(open.shipment.proofOfDelivery.at)}</td></tr>}
        {open.shipment.failure && <tr><td>Problem</td><td className="bad">{open.shipment.failure}</td></tr>}
      </tbody></table>
      <ShipmentAfterCare orgId={orgId} s={open.shipment} onDone={() => show(open.shipment.parcelId)} />
      <h4>History</h4><ol>{open.timeline.map((t: any, i: number) => <li key={i}>{(STATUS[t.event] ?? t.event.replace(/_/g, " ").toLowerCase())} · <span className="mute">{when(t.at)}</span>{t.note ? ` · ${t.note}` : ""}</li>)}</ol>
    </div></div>}
  </>;
}
