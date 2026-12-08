import { useEffect, useState } from "react";
import { call, K, when, type Ws } from "../api";
import { AddressSearch, Msg, useMsg, type Place } from "../components";

const blank = { id: "", name: "", phone: "", email: "", company: "", mode: "standard", value: "", portalAccess: true, notes: "" };

/** Courier customers: records, pricing, portal access, statement and payments received. */
export function Customers({ orgId }: Ws) {
  const [rows, setRows] = useState<any[] | null>(null), [f, setF] = useState<any>(blank), [addr, setAddr] = useState<Place | null>(null), [stmt, setStmt] = useState<any>(null);
  const { m, run } = useMsg();
  const load = () => call<any>("courier_customers", { orgId }).then((r) => setRows(r.customers));
  useEffect(() => { load(); }, [orgId]);
  const edit = (c: any) => { setF({ id: c.id, name: c.name, phone: c.phone, email: c.email ?? "", company: c.company ?? "", mode: c.pricing?.mode ?? "standard",
    value: c.pricing?.mode === "fixed" ? String((c.pricing.value ?? 0) / 100) : String(c.pricing?.value ?? ""), portalAccess: !!c.portalAccess, notes: c.notes ?? "" }); setAddr(c.addresses?.[0] ? { ...c.addresses[0] } : null); };
  const save = () => run(async () => { await call("courier_customerUpsert", { orgId, customer: { ...f, id: f.id || undefined, pricing: { mode: f.mode, value: f.mode === "fixed" ? Math.round(Number(f.value) * 100) : Number(f.value || 0) },
    addresses: addr ? [{ label: "Main", address: addr.address, lat: addr.lat, lng: addr.lng }] : [] } }); setF(blank); setAddr(null); load(); }, "Customer saved.");
  const statement = (id: string) => run(async () => setStmt(await call("courier_customerStatement", { orgId, customerId: id })));
  return <><h2>Customers</h2><Msg m={m} />
    <div className="two"><div>{!rows ? <p className="mute">Loading…</p> : <table className="tbl"><thead><tr><th>Customer</th><th>Phone</th><th>Pricing</th><th>Portal</th><th>Balance</th><th /></tr></thead>
      <tbody>{rows.map((c) => <tr key={c.id}><td><b>{c.name}</b>{c.company ? <div className="small mute">{c.company}</div> : null}</td><td>{c.phone}</td>
        <td className="small">{c.pricing?.mode === "discount_pct" ? `${c.pricing.value}% off` : c.pricing?.mode === "fixed" ? `fixed ${K(c.pricing.value)}` : "standard"}</td><td>{c.portalAccess ? "yes" : "no"}</td>
        <td>{K(c.balanceNgwee)}</td><td className="row"><button className="link" onClick={() => edit(c)}>Edit</button><button className="link" onClick={() => statement(c.id)}>Statement</button></td></tr>)}</tbody></table>}</div>
      <div className="card stack"><h3>{f.id ? "Edit customer" : "New customer"}</h3>
        <label>Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label>Mobile number (their portal login)<input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
        <label>Company<input value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} /></label>
        <label>Email<input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
        <label>Usual collection address<AddressSearch value={addr} onChange={setAddr} /></label>
        <div className="grid3"><label>Pricing<select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option value="standard">Your standard tariff</option><option value="discount_pct">Discount %</option><option value="fixed">Fixed price</option></select></label>
          {f.mode !== "standard" && <label>{f.mode === "fixed" ? "Price per shipment (K)" : "Discount %"}<input inputMode="decimal" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></label>}</div>
        <label className="inline"><input type="checkbox" checked={f.portalAccess} onChange={(e) => setF({ ...f, portalAccess: e.target.checked })} /> Can book and track in your customer portal</label>
        <div className="row"><button className="btn" disabled={!f.name || !f.phone} onClick={save}>Save</button>{f.id && <button className="btn out" onClick={() => { setF(blank); setAddr(null); }}>New</button>}</div>
        <p className="small mute">Prices are never below SeloNaChipa's own charge for the delivery.</p></div></div>
    {stmt && <div className="modal" onClick={() => setStmt(null)}><div className="card wide" onClick={(e) => e.stopPropagation()}>
      <div className="row between"><h3>{stmt.customer.name} · balance {K(stmt.customer.balanceNgwee)}</h3><button className="btn out sm" onClick={() => setStmt(null)}>Close</button></div>
      <button className="btn sm" onClick={() => { const a = prompt("Amount received (K)"); const ref = a && prompt("Receipt or transaction reference"); const method = ref && prompt("How (cash, bank, mobile money)?", "cash");
        if (a && ref) run(async () => { await call("courier_recordCustomerPayment", { orgId, customerId: stmt.customer.id, amountNgwee: Math.round(Number(a) * 100), reference: ref, method }); statement(stmt.customer.id); load(); }, "Payment recorded."); }}>Record a payment received</button>
      <table className="tbl"><tbody>{stmt.entries.map((e: any) => <tr key={e.id}><td>{when(e.at)}</td><td>{e.type.toLowerCase()}</td><td>{e.parcelId ?? e.reference ?? ""}</td><td>{e.type === "PAYMENT" ? "−" : "+"}{K(e.amountNgwee)}</td></tr>)}</tbody></table>
    </div></div>}</>;
}

/** Courier-owned fleet: invited SeloNaChipa riders who only take this company's shipments. */
export function Fleet({ orgId }: Ws) {
  const [d, setD] = useState<any>(null), [msisdn, setMsisdn] = useState("");
  const { m, run } = useMsg();
  const load = () => call<any>("courier_fleet", { orgId }).then(setD);
  useEffect(() => { load(); }, [orgId]);
  return <><h2>Fleet</h2><Msg m={m} />
    <div className="card"><p>Riders register through the normal SeloNaChipa rider sign-up, then join your fleet from their app. Fleet riders only receive your shipments (marked "our own riders"); your other shipments can still use the shared SeloNaChipa network.</p>
      <div className="row"><input placeholder="Rider's mobile number" value={msisdn} onChange={(e) => setMsisdn(e.target.value)} />
        <button className="btn" disabled={!msisdn} onClick={() => run(async () => { await call("courier_fleetInvite", { orgId, msisdn }); setMsisdn(""); load(); }, "Invitation sent to the rider's app.")}>Invite rider</button></div></div>
    {d && <table className="tbl"><thead><tr><th>Rider</th><th>Phone</th><th>Vehicle</th><th>Online</th><th>Active jobs</th><th>Deliveries</th><th /></tr></thead>
      <tbody>{d.riders.map((r: any) => <tr key={r.uid}><td>{r.name}</td><td>{r.msisdn}</td><td>{r.vehicle ?? "—"} {r.plate ?? ""}</td><td>{r.online ? "yes" : "no"}</td><td>{r.active}</td><td>{r.completed}</td>
        <td><button className="link" onClick={() => confirm(`Remove ${r.name} from your fleet? They return to the shared network.`) && run(async () => { await call("fleet_leave", { riderUid: r.uid }); load(); }, "Removed.")}>Remove</button></td></tr>)}</tbody></table>}
    {d?.invites.length > 0 && <p className="small mute">Waiting for: {d.invites.map((i: any) => i.msisdn).join(", ")}</p>}</>;
}

/** Courier tariff and customer support tickets. */
export function Pricing({ orgId }: Ws) {
  const [t, setT] = useState<any>(null), [tickets, setTickets] = useState<any[]>([]);
  const { m, run } = useMsg();
  useEffect(() => { call<any>("courier_tariff", { orgId }).then((r) => setT({ ...r.tariff, minMargin: (r.tariff.minMarginNgwee / 100).toFixed(2) })); call<any>("courier_tickets", { orgId }).then((r) => setTickets(r.tickets)).catch(() => undefined); }, [orgId]);
  return <><h2>Pricing & support</h2><Msg m={m} />
    {t && <div className="card stack"><h3>Your tariff</h3><p className="small mute">Your price = SeloNaChipa's delivery charge plus your markup (at least the minimum margin). Customer-specific prices are set on each customer.</p>
      <div className="grid3"><label>Markup %<input inputMode="decimal" value={t.markupPct} onChange={(e) => setT({ ...t, markupPct: e.target.value })} /></label>
        <label>Minimum margin (K)<input inputMode="decimal" value={t.minMargin} onChange={(e) => setT({ ...t, minMargin: e.target.value })} /></label>
        <label>Default riders<select value={t.defaultFleetMode} onChange={(e) => setT({ ...t, defaultFleetMode: e.target.value })}><option value="shared">SeloNaChipa network</option><option value="own">Our own fleet</option></select></label></div>
      <button className="btn" onClick={() => run(() => call("courier_tariff", { orgId, tariff: { markupPct: Number(t.markupPct), minMarginNgwee: Math.round(Number(t.minMargin) * 100), defaultFleetMode: t.defaultFleetMode } }), "Tariff saved.")}>Save</button></div>}
    <h3>Customer tickets</h3>
    <table className="tbl"><tbody>{tickets.map((x) => <tr key={x.id}><td>{when(x.createdAt)}</td><td><b>{x.customerName}</b>{x.parcelId ? ` · ${x.parcelId}` : ""}<div className="small">{x.message}</div>
      {x.replies.map((r: any, i: number) => <div key={i} className="small mute">↳ {r.text}</div>)}</td><td>{x.status}</td>
      <td><button className="link" onClick={() => { const reply = prompt("Reply to the customer"); if (reply) run(async () => { const r = await call<any>("courier_tickets", { orgId, ticketId: x.id, reply }); setTickets(r.tickets); }, "Sent."); }}>Reply</button></td></tr>)}</tbody></table>
    {!tickets.length && <p className="mute small">No tickets.</p>}</>;
}

/** Organisation settings: documents for verification, payout wallet, booking rules, customer portal branding. */
export function Settings({ orgId, detail, perms, reload }: Ws) {
  const o = detail.org;
  const [s, setS] = useState({ payoutWallet: o.payoutWallet ?? "", requireReference: !!o.settings?.requireReference, displayName: o.branding?.displayName ?? o.tradingName ?? "", colour: o.branding?.colour ?? "#C8102E",
    supportPhone: o.branding?.supportPhone ?? "", welcome: o.branding?.welcome ?? "" });
  const { m, run } = useMsg();
  const upload = async (name: string, file: File) => {
    const b64 = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.readAsDataURL(file); });
    run(async () => { await call("logistics_uploadDocument", { orgId, name, contentType: file.type, base64: b64 }); reload(); }, "Uploaded.");
  };
  if (!perms.has("settings.manage")) return <><h2>Organisation</h2><p>{o.name} · {o.kind} · {o.status}</p></>;
  const address = <PortalAddress orgId={orgId} active={o.status === "active"} />;
  return <><h2>Organisation settings</h2><Msg m={m} />
    <div className="card"><h3>{o.name}</h3><p className="small mute">{o.kind === "courier" ? "Courier company" : `Corporate account · ${o.orgType}`} · {o.status}{o.reviewNote ? ` · ${o.reviewNote}` : ""}</p>
      <h4>Verification documents (PDF, JPEG or PNG, up to 4 MB)</h4>
      <div className="grid3">{["certificate_of_incorporation", "tax_clearance", "director_id", ...(o.kind === "courier" ? ["operating_licence"] : [])].map((d) =>
        <label key={d}>{d.replace(/_/g, " ")} {o.documents.includes(d) ? "✓" : ""}<input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => e.target.files?.[0] && upload(d, e.target.files[0])} /></label>)}</div></div>
    {address}
    <div className="card stack"><h3>Settings</h3>
      <label className="inline"><input type="checkbox" checked={s.requireReference} onChange={(e) => setS({ ...s, requireReference: e.target.checked })} /> Every booking needs a reference (cost centre, PO…)</label>
      {o.kind === "courier" && <><label>Payout wallet (your margin on customer-paid shipments)<input value={s.payoutWallet} onChange={(e) => setS({ ...s, payoutWallet: e.target.value })} /></label>
        <h4>Customer portal</h4><div className="grid3"><label>Name shown<input value={s.displayName} onChange={(e) => setS({ ...s, displayName: e.target.value })} /></label>
          <label>Colour<input type="color" value={s.colour} onChange={(e) => setS({ ...s, colour: e.target.value })} /></label>
          <label>Support phone<input value={s.supportPhone} onChange={(e) => setS({ ...s, supportPhone: e.target.value })} /></label></div>
        <label>Welcome message<input value={s.welcome} onChange={(e) => setS({ ...s, welcome: e.target.value })} /></label>
        <p className="small mute">Your customers sign in at {location.origin}/business with the mobile number on their customer record.</p></>}
      <button className="btn" onClick={() => run(async () => { await call("logistics_settings", { orgId, settings: { requireReference: s.requireReference,
        ...(o.kind === "courier" ? { payoutWallet: s.payoutWallet || undefined, branding: { displayName: s.displayName, colour: s.colour, supportPhone: s.supportPhone, welcome: s.welcome } } : {}) } }); reload(); }, "Saved.")}>Save</button></div></>;
}

/** The organisation's own portal address (https://<name>.selonachipa.com), once SeloNaChipa switches addresses on. */
function PortalAddress({ orgId, active }: { orgId: string; active: boolean }) {
  const [d, setD] = useState<any>(null), [slug, setSlug] = useState("");
  const { m, run } = useMsg();
  const load = () => call<any>("logistics_domain", { orgId }).then((r) => { setD(r); setSlug(r.slug ?? ""); }).catch(() => setD(null));
  useEffect(() => { load(); }, [orgId]);
  if (!d) return null;
  return <div className="card stack"><h3>Portal address</h3><Msg m={m} />
    {!d.enabled ? <p className="small mute">Your own address (like <b>yourcompany.{d.base}</b>) will be available here soon.{d.slug ? ` Reserved: ${d.slug}.${d.base}.` : ""}</p>
      : <>{d.url && <p>Your team signs in at <a href={d.url} target="_blank" rel="noreferrer">{d.url}</a></p>}
        {active ? <div className="row"><label>Name<input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40))} placeholder="yourcompany" /></label>
          <span className="mute">.{d.base}</span>
          <button className="btn sm" disabled={!slug || slug === d.slug} onClick={() => run(async () => { const r = await call("logistics_domainSet", { orgId, slug }); load(); return r; }, d.slug ? "Changed. The old address redirects for 90 days." : "Saved.")}>{d.slug ? "Change" : "Claim"}</button></div>
          : <p className="small mute">Available once your organisation is approved.</p>}</>}
  </div>;
}
