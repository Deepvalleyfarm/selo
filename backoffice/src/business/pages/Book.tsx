import { useEffect, useState } from "react";
import { call, K, key, WEIGHTS, type Ws } from "../api";
import { AddressSearch, Msg, useMsg, type Place } from "../components";

/** Book one shipment for the organisation (or, for a courier, for one of its customers). */
export function Book({ orgId, detail, perms, onBooked }: Ws & { onBooked: (id: string) => void }) {
  const courier = detail.org.kind === "courier";
  const [f, setF] = useState<any>({ siteId: detail.sites[0]?.id ?? "", departmentId: "", receiverName: "", receiverPhone: "", weightBand: "Under 1 kg", description: "", reference: "",
    instructions: "", payment: "mobile_money", walletMsisdn: "", customerId: "", fleetMode: "" , when: "" });
  const [drop, setDrop] = useState<Place | null>(null), [pickup, setPickup] = useState<Place | null>(null);
  const [q, setQ] = useState<any>(null), [acct, setAcct] = useState<any>(null), [customers, setCustomers] = useState<any[]>([]);
  const [idem, setIdem] = useState(key());
  const { m, run } = useMsg();
  useEffect(() => { if (perms.has("billing.view")) call("postpaid_account", { orgId }).then((r: any) => setAcct(r.account)).catch(() => undefined);
    if (courier) call("courier_customers", { orgId }).then((r: any) => setCustomers(r.customers)).catch(() => undefined); }, [orgId]);
  const set = (k: string) => (e: any) => { setF({ ...f, [k]: e.target.value }); setQ(null); };
  const shipment = () => ({ siteId: f.siteId || null, departmentId: f.departmentId || null, pickup: pickup ?? undefined, dropoff: drop, receiver: { name: f.receiverName, msisdn: f.receiverPhone },
    weightBand: f.weightBand, description: f.description, reference: f.reference || null, instructions: f.instructions, payment: f.payment, walletMsisdn: f.walletMsisdn,
    scheduledFor: f.when ? Date.parse(f.when) : null, customerId: f.customerId || undefined, fleetMode: f.fleetMode || undefined });
  const ready = drop && f.receiverName && f.receiverPhone && f.description && (!courier || f.customerId) && (f.siteId || pickup);
  const quote = () => run(async () => setQ(await call(courier ? "courier_quote" : "logistics_quote", { orgId, shipment: shipment() })));
  const book = () => run(async () => {
    const r: any = await call(courier ? "courier_book" : "logistics_book", { orgId, shipment: shipment(), idempotencyKey: idem });
    setIdem(key());
    if (r.pendingApproval) return alert(`Sent for approval (K${(r.totalNgwee / 100).toFixed(2)}). You'll be told when it's approved.`);
    if (r.status === "PENDING_PAYMENT") alert(`Booked ${r.parcelId}. Approve the mobile money prompt on ${f.walletMsisdn} to send it for collection.`);
    onBooked(r.parcelId);
  });
  const accountOk = acct?.status === "active" && !acct.overdue;
  return <>
    <h2>{courier ? "Book for a customer" : "Book a shipment"}</h2>
    <Msg m={m} />
    <div className="card stack">
      {courier && <label>Customer<select value={f.customerId} onChange={set("customerId")}><option value="">Choose…</option>{customers.filter((c) => c.status === "active").map((c) => <option key={c.id} value={c.id}>{c.name} · {c.phone}</option>)}</select></label>}
      <div className="grid3">
        {detail.sites.length > 0 && <label>Collect from<select value={f.siteId} onChange={set("siteId")}><option value="">Another address…</option>{detail.sites.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
        {detail.departments.length > 0 && <label>Department<select value={f.departmentId} onChange={set("departmentId")}><option value="">—</option>{detail.departments.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
        <label>Your reference<input value={f.reference} onChange={set("reference")} placeholder="Cost centre, PO or invoice no." /></label>
      </div>
      {!f.siteId && <label>Collection address<AddressSearch value={pickup} onChange={(p) => { setPickup(p); setQ(null); }} /></label>}
      <label>Deliver to<AddressSearch value={drop} onChange={(p) => { setDrop(p); setQ(null); }} /></label>
      <div className="grid3">
        <label>Receiver's name<input value={f.receiverName} onChange={set("receiverName")} /></label>
        <label>Receiver's phone (gets the delivery code)<input inputMode="tel" value={f.receiverPhone} onChange={set("receiverPhone")} placeholder="097…" /></label>
        <label>Weight<select value={f.weightBand} onChange={set("weightBand")}>{WEIGHTS.map((w) => <option key={w}>{w}</option>)}</select></label>
      </div>
      <label>What is it?<input value={f.description} onChange={set("description")} placeholder="e.g. Signed loan documents" /></label>
      <div className="grid3">
        <label>Instructions for the rider<input value={f.instructions} onChange={set("instructions")} /></label>
        <label>Collect later (optional)<input type="datetime-local" value={f.when} onChange={set("when")} /></label>
        {courier && <label>Fleet<select value={f.fleetMode} onChange={set("fleetMode")}><option value="">Default</option><option value="shared">SeloNaChipa network</option><option value="own">Our own riders</option></select></label>}
      </div>
      <div className="grid3">
        <label>Payment<select value={f.payment} onChange={set("payment")}><option value="mobile_money">Mobile money now</option><option value="account" disabled={!accountOk}>On account{accountOk ? ` (${K(acct.availableNgwee)} available)` : acct ? ` (${acct.overdue ? "overdue" : acct.status})` : " (apply under Billing)"}</option></select></label>
        {f.payment === "mobile_money" && <label>Pay from<input inputMode="tel" value={f.walletMsisdn} onChange={set("walletMsisdn")} placeholder="Airtel, MTN or Zamtel number" /></label>}
      </div>
      <div className="row"><button className="btn out" disabled={!ready} onClick={quote}>Get price</button>
        {q && <span><b>{K(courier ? q.customerPriceNgwee : q.totalNgwee)}</b> <span className="mute small">{q.distanceKm} km · about {q.etaMin} min{courier ? ` · SeloNaChipa ${K(q.platformNgwee)}, your margin ${K(q.marginNgwee)}` : ""}{q.needsApproval ? " · needs approval" : ""}</span></span>}
        <button className="btn" disabled={!ready || !q} onClick={book}>{q?.needsApproval ? "Send for approval" : "Book"}</button></div>
      <p className="small mute">The price includes delivery and the service fee; it's held until the receiver confirms with their code. Parcels up to 30 kg (heavier ones go to riders whose vehicle can carry them).</p>
    </div>
  </>;
}
