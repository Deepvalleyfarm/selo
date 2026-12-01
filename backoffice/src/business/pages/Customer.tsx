import { useEffect, useState } from "react";
import { call, K, key, when, WEIGHTS, STATUS } from "../api";
import { AddressSearch, Msg, Pill, useMsg, type Place } from "../components";

/** Courier customer portal: book and pay, track, receipts, support — powered by SeloNaChipa, branded by the courier. */
export function CustomerPortal({ orgId, onBack }: { orgId: string; onBack: () => void }) {
  const [home, setHome] = useState<any>(null), [tab, setTab] = useState("book"), [list, setList] = useState<any[]>([]);
  const [f, setF] = useState<any>({ receiverName: "", receiverPhone: "", weightBand: "Under 1 kg", description: "", wallet: "" }), [drop, setDrop] = useState<Place | null>(null), [pickup, setPickup] = useState<Place | null>(null);
  const [q, setQ] = useState<any>(null), [idem, setIdem] = useState(key());
  const { m, run } = useMsg();
  useEffect(() => { call("portal_customerHome", { orgId }).then(setHome).catch((e) => alert(e.message)); }, [orgId]);
  useEffect(() => { if (tab === "shipments") call<any>("portal_customerShipments", { orgId }).then((r) => setList(r.shipments)); }, [tab]);
  if (!home) return <p className="mute" style={{ padding: 20 }}>Loading…</p>;
  const brand = home.courier.branding?.colour ?? "var(--red)";
  const shipment = () => ({ pickup: pickup ?? undefined, dropoff: drop, receiver: { name: f.receiverName, msisdn: f.receiverPhone }, weightBand: f.weightBand, description: f.description, walletMsisdn: f.wallet });
  return <div className="shell" style={{ display: "block" }}><section className="main" style={{ maxWidth: 900, margin: "0 auto" }}>
    <div className="row between" style={{ borderBottom: `4px solid ${brand}`, paddingBottom: 8 }}><h2 style={{ margin: 0 }}>{home.courier.branding?.displayName ?? home.courier.name}</h2>
      <div className="row"><span className="mute small">{home.customer.name}</span><button className="link" onClick={onBack}>Switch</button></div></div>
    {home.courier.branding?.welcome && <p>{home.courier.branding.welcome}</p>}
    <div className="chips">{[["book", "Send a parcel"], ["shipments", "My shipments"], ["support", "Help"]].map(([k, l]) => <button key={k} className={tab === k ? "chip on" : "chip"} onClick={() => setTab(k)}>{l}</button>)}</div>
    <Msg m={m} />
    {tab === "book" && <div className="card stack">
      {!home.customer.addresses.length && <label>Collect from<AddressSearch value={pickup} onChange={(p) => { setPickup(p); setQ(null); }} /></label>}
      {home.customer.addresses.length > 0 && <p className="small">Collected from <b>{home.customer.addresses[0].label || home.customer.addresses[0].address}</b></p>}
      <label>Deliver to<AddressSearch value={drop} onChange={(p) => { setDrop(p); setQ(null); }} /></label>
      <div className="grid3"><label>Receiver<input value={f.receiverName} onChange={(e) => setF({ ...f, receiverName: e.target.value })} /></label>
        <label>Receiver's phone<input value={f.receiverPhone} onChange={(e) => setF({ ...f, receiverPhone: e.target.value })} /></label>
        <label>Weight<select value={f.weightBand} onChange={(e) => { setF({ ...f, weightBand: e.target.value }); setQ(null); }}>{WEIGHTS.map((w) => <option key={w}>{w}</option>)}</select></label></div>
      <label>What is it?<input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <label>Pay from (mobile money)<input value={f.wallet} onChange={(e) => setF({ ...f, wallet: e.target.value })} /></label>
      <div className="row"><button className="btn out" disabled={!drop} onClick={() => run(async () => setQ(await call("portal_customerQuote", { orgId, shipment: shipment() })))}>Get price</button>
        {q && <b>{K(q.totalNgwee)} <span className="mute small">about {q.etaMin} min</span></b>}
        <button className="btn" style={{ background: brand }} disabled={!q || !f.receiverName || !f.receiverPhone || !f.description || !f.wallet} onClick={() => run(async () => {
          const r: any = await call("portal_customerBook", { orgId, shipment: shipment(), idempotencyKey: idem }); setIdem(key()); setTab("shipments"); return r; }, "Booked. Approve the mobile money prompt to send it for collection.")}>Book and pay</button></div>
      <p className="small mute">Your payment is held safely until the receiver confirms delivery with their code.</p></div>}
    {tab === "shipments" && <table className="tbl"><thead><tr><th>Tracking</th><th>Booked</th><th>Status</th><th>To</th><th>Price</th><th /></tr></thead>
      <tbody>{list.map((s) => <tr key={s.parcelId}><td><b>{s.parcelId}</b></td><td>{when(s.createdAt)}</td><td><Pill s={s.status} /></td><td>{s.receiver} · {s.to}</td><td>{K(s.priceNgwee)}</td>
        <td>{s.trackingUrl && <a href={s.trackingUrl} target="_blank" rel="noreferrer">Track</a>}</td></tr>)}</tbody></table>}
    {tab === "support" && <div className="card stack"><p>Call {home.courier.supportPhone ?? "the courier"} or send a message:</p>
      <SupportForm orgId={orgId} list={list} run={run} /></div>}
    <p className="small mute">Powered by SeloNaChipa. Statuses: {Object.values(STATUS).slice(0, 4).join(", ")}…</p>
  </section></div>;
}

function SupportForm({ orgId, list, run }: { orgId: string; list: any[]; run: any }) {
  const [msg, setMsg] = useState(""), [pid, setPid] = useState("");
  return <><label>Shipment (optional)<select value={pid} onChange={(e) => setPid(e.target.value)}><option value="">General question</option>{list.map((s) => <option key={s.parcelId}>{s.parcelId}</option>)}</select></label>
    <label>Message<textarea rows={4} value={msg} onChange={(e) => setMsg(e.target.value)} /></label>
    <button className="btn" disabled={msg.length < 5} onClick={() => run(async () => { await call("portal_customerSupport", { orgId, parcelId: pid || undefined, message: msg }); setMsg(""); }, "Sent. The courier replies in the app notifications.")}>Send</button></>;
}
