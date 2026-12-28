import { useEffect, useState, type ReactNode } from "react";
import { callAdmin } from "../lib/data";
import { download, km, when } from "../lib/format";
import { useSession } from "../lib/session";
import { Kpi, Panel, Pill, Table, useAction } from "../lib/ui";
import { useGeo } from "../lib/geo";

/**
 * Automotive Control Centre: dealer verification, listing moderation, vehicle orders and installments, escrow holds,
 * handover codes, disputes, third-party service payables, inspections, country settings, reconciliation and reports.
 * Every action calls an admin_auto_* callable that checks the admin's role and writes the audit log.
 */
const SUB = ["Overview", "Dealers", "Listings", "Orders", "Disputes", "Payables", "Inspections", "Settings", "Reports"] as const;
type Sub = typeof SUB[number];
const words = (s: unknown) => String(s ?? "—").replace(/_/g, " ").toLowerCase();
const tone = (s: string): "ok" | "warn" | "red" | "info" | "fund" | "grey" =>
  ["VERIFIED", "AVAILABLE", "COMPLETED", "PAID", "CONFIRMED", "DECIDED"].includes(s) ? "ok"
    : ["PENDING", "RESERVED", "PART_PAID", "OPEN", "OWED", "REQUESTED", "SCHEDULED"].includes(s) ? "info"
      : ["FUNDED", "HANDOVER_STARTED", "ACCEPTED"].includes(s) ? "fund"
        : ["DISPUTED", "PAYMENT_OVERDUE", "SUSPENDED", "FAILED"].includes(s) ? "warn"
          : ["REJECTED"].includes(s) ? "red" : "grey";
const S = ({ s }: { s: string }) => <Pill tone={tone(s)}>{words(s)}</Pill>;
const reasonFor = (msg: string, min = 5) => { const r = prompt(`${msg}\n\nReason (kept in the audit log${min >= 10 ? " and shown to both sides" : ""}, at least ${min} characters):`); return r && r.trim().length >= min ? r.trim() : null; };
function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{help && <small className="mute">{help}</small>}</label>;
}

export default function Automotive() {
  const [sub, setSub] = useState<Sub>("Overview");
  return <>
    <div className="banner">Car sales stay <b>off</b> in every country until a Super Admin turns them on (Settings). Buyer money is held in Selo Escrow and moves only when the buyer accepts the car and gives the dealer their code, or on a decision recorded here.</div>
    <div className="tabs" role="tablist">{SUB.map((t) => <button key={t} role="tab" aria-selected={sub === t} className={sub === t ? "on" : ""} onClick={() => setSub(t)}>{t}</button>)}</div>
    {sub === "Overview" && <Overview />}
    {sub === "Dealers" && <Dealers />}
    {sub === "Listings" && <Listings />}
    {sub === "Orders" && <Orders />}
    {sub === "Disputes" && <Disputes />}
    {sub === "Payables" && <Payables />}
    {sub === "Inspections" && <Inspections />}
    {sub === "Settings" && <Settings />}
    {sub === "Reports" && <Reports />}
  </>;
}

function Overview() {
  const [d, setD] = useState<any>(null);
  useEffect(() => { callAdmin("admin_auto_overview", {}).then(setD).catch(() => setD({ error: true })); }, []);
  if (!d) return <div className="empty">Loading…</div>;
  if (d.error) return <div className="empty">You don't have access to the Automotive Control Centre.</div>;
  const sum = (m: Record<string, number> = {}) => Object.values(m).reduce((a, b) => a + b, 0);
  return <>
    <div className="kpis">
      <Kpi label="Dealers waiting verification" value={d.dealers?.PENDING ?? 0} tone={(d.dealers?.PENDING ?? 0) > 0 ? "wn" : undefined} />
      <Kpi label="Verified dealers" value={d.dealers?.VERIFIED ?? 0} />
      <Kpi label="Live listings" value={d.vehicles?.AVAILABLE ?? 0} note={`${sum(d.vehicles)} in total`} />
      <Kpi label="Flagged listings" value={d.flaggedListings} tone={d.flaggedListings ? "wn" : undefined} />
      <Kpi label="Open disputes" value={d.openDisputes} tone={d.openDisputes ? "wn" : undefined} />
      <Kpi label="Service payables owed" value={d.payablesOwed} />
    </div>
    <Panel title="Money by currency">
      <Table<any> rows={Object.entries(d.money ?? {}).map(([cur, m]: any) => ({ id: cur, cur, ...m }))} empty="No vehicle orders yet." cols={[
        { h: "Currency", r: (r) => r.cur }, { h: "Held in escrow now", r: (r) => km(r.held, r.cur) }, { h: "Completed sales (GMV)", r: (r) => km(r.gmv, r.cur) },
        { h: "Platform revenue", r: (r) => km(r.revenue, r.cur) }, { h: "Settled to dealers", r: (r) => km(r.settled, r.cur) }]} />
    </Panel>
    <Panel title="Orders by status">
      <div className="row">{Object.entries(d.orders ?? {}).map(([s, n]) => <Pill key={s} tone={tone(s)}>{words(s)}: {String(n)}</Pill>)}{!Object.keys(d.orders ?? {}).length && <span className="mute">None yet.</span>}</div>
    </Panel>
    <Panel title="Countries">
      <Table<any> rows={(d.countries ?? []).map((c: any) => ({ id: c.code, ...c }))} cols={[
        { h: "Country", r: (r) => r.code }, { h: "Car sales", r: (r) => <Pill tone={r.enabled ? "ok" : "grey"}>{r.enabled ? "on" : "off"}</Pill> },
        { h: "Payments", r: (r) => <Pill tone={r.paymentsEnabled ? "ok" : "grey"}>{r.paymentsEnabled ? "on" : "off"}</Pill> },
        { h: "Max per payment", r: (r) => km(r.maxTxnMinor, r.code === "ZM" ? "ZMW" : undefined) }, { h: "Commission", r: (r) => `${r.commissionPct}%` }]} />
    </Panel>
  </>;
}

function Dealers() {
  const [st, setSt] = useState("PENDING"), [d, setD] = useState<any>(null), [open, setOpen] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_auto_dealers", { status: st }).then(setD).catch(() => setD({ dealers: [] }));
  useEffect(() => { load(); }, [st]);
  const view = (uid: string) => callAdmin("admin_auto_dealer", { uid }).then(setOpen).catch((e) => alert(e.message));
  const decide = async (decision: string) => {
    const need = decision === "REJECT" || decision === "SUSPEND";
    const note = need ? reasonFor(`${words(decision)} this seller? They see the reason.`) : prompt(`${words(decision)} this seller? Optional note:`) ?? "";
    if (need && !note) return;
    if (await run("admin_auto_dealerDecide", { uid: open.dealer.uid, decision, note }, "Saved.")) { view(open.dealer.uid); load(); }
  };
  if (!d) return <div className="empty">Loading…</div>;
  const o = open?.dealer;
  return <>
    <Msg />
    <Panel title={`Car sellers (${d.dealers?.length ?? 0})`} right={<select value={st} onChange={(e) => setSt(e.target.value)}>{["PENDING", "UNVERIFIED", "VERIFIED", "REJECTED", "SUSPENDED"].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select>}>
      <Table<any> rows={(d.dealers ?? []).map((x: any) => ({ id: x.uid, ...x }))} onRow={(r) => view(r.uid)} empty="No sellers in this state." cols={[
        { h: "Seller", r: (r) => <>{r.name}<div className="mute">{words(r.kind)} · {r.town ?? "—"} · {r.countryCode}</div></> },
        { h: "Representative", r: (r) => r.rep ?? "—" }, { h: "PACRA", r: (r) => r.registrationNumber ?? "—" },
        { h: "Documents", r: (r) => r.docs.length }, { h: "Submitted", r: (r) => when(r.submittedAtMs) }, { h: "Status", r: (r) => <S s={r.status} /> }]} />
    </Panel>
    {o && <Panel title={`Seller: ${o.businessName ?? o.contactName ?? o.uid}`} right={<div className="row">
      {["PENDING", "UNVERIFIED", "REJECTED"].includes(o.status) && <button className="btn sm" disabled={busy} onClick={() => decide("VERIFY")}>Verify</button>}
      {o.status === "PENDING" && <button className="btn sm out danger" disabled={busy} onClick={() => decide("REJECT")}>Reject</button>}
      {["VERIFIED", "PENDING", "UNVERIFIED"].includes(o.status) && <button className="btn sm out danger" disabled={busy} onClick={() => decide("SUSPEND")}>Suspend</button>}
      {o.status === "SUSPENDED" && <button className="btn sm" disabled={busy} onClick={() => decide("REINSTATE")}>Reinstate</button>}
      <button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      <div className="row"><S s={o.status} /><Pill tone="info">{words(o.kind)}</Pill>{o.decisionNote && <span className="mute">Last note: {o.decisionNote}</span>}</div>
      <div className="grid2">
        {[["Phone", o.phone], ["WhatsApp", o.whatsapp], ["Email", o.email], ["Town", `${o.town ?? "—"}, ${o.province ?? ""}`], ["Address", o.address], ["PACRA number", o.registrationNumber], ["Representative", o.repName], ["Hours", o.hours]]
          .map(([k, v]) => <div key={k}><div className="mute">{k}</div>{v || "—"}</div>)}
      </div>
      <h4>Verification documents (private; links expire in 15 minutes; viewing is audited)</h4>
      <div className="row">{(open.documents ?? []).map((x: any) => <a key={x.key} className="btn sm out" href={x.url} target="_blank" rel="noreferrer">{words(x.key)}</a>)}{!open.documents?.length && <span className="mute">No documents uploaded.</span>}</div>
      <p className="mute">Verification confirms the business and its representative. It is not a check of any car's mechanical condition.</p>
      <h4>Listings</h4>
      <Table<any> rows={open.vehicles ?? []} cols={[{ h: "Car", r: (r) => r.title }, { h: "Price", r: (r) => km(r.priceMinor, r.currency) }, { h: "Status", r: (r) => <S s={r.status} /> }, { h: "Flags", r: (r) => r.flags.length }]} />
      <h4>Orders</h4>
      <Table<any> rows={open.orders ?? []} cols={[{ h: "Order", r: (r) => r.number }, { h: "Car", r: (r) => r.title }, { h: "Total", r: (r) => r.totalText }, { h: "Status", r: (r) => <S s={r.status} /> }]} />
    </Panel>}
  </>;
}

function Listings() {
  const [f, setF] = useState("flagged"), [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_auto_vehicles", f === "flagged" ? { flagged: true } : { status: f }).then(setD).catch(() => setD({ vehicles: [] }));
  useEffect(() => { load(); }, [f]);
  const mod = async (id: string, action: string) => { const note = reasonFor(`${words(action)} this listing?`, 3); if (note && await run("admin_auto_vehicleModerate", { id, action, note }, "Saved.")) load(); };
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <Msg />
    <Panel title={`Listings (${d.vehicles?.length ?? 0})`} right={<select value={f} onChange={(e) => setF(e.target.value)}>
      <option value="flagged">Flagged for review</option>{["AVAILABLE", "RESERVED", "PAID", "DRAFT", "PAUSED", "SUSPENDED", "SOLD", "ALL"].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select>}>
      <Table<any> rows={d.vehicles ?? []} empty="Nothing to review." cols={[
        { h: "", r: (r) => r.coverUrl ? <img src={r.coverUrl} alt="" style={{ width: 72, height: 48, objectFit: "contain", background: "#f4f4f6", borderRadius: 6 }} /> : null },
        { h: "Car", r: (r) => <>{r.title}<div className="mute">{r.dealer?.name} · {r.town}</div></> }, { h: "Price", r: (r) => <>{r.priceText}{r.originalText && <div className="mute">was {r.originalText}</div>}</> },
        { h: "Advert", r: (r) => `${words(r.adStatus)}${r.adSource ? ` · ${words(r.adSource)}` : ""}` }, { h: "Views", r: (r) => r.views },
        { h: "Flags", r: (r) => r.flags.length ? r.flags.map((x: any, i: number) => <div key={i}><Pill tone={x.level === "high" ? "red" : "warn"}>{words(x.type)}</Pill> <span className="mute">{x.detail}</span></div>) : "—" },
        { h: "Status", r: (r) => <S s={r.status} /> },
        { h: "", r: (r) => <div className="row">
          {["AVAILABLE", "PAUSED", "DRAFT"].includes(r.status) && <button className="btn sm out danger" disabled={busy} onClick={() => mod(r.id, "suspend")}>Suspend</button>}
          {r.status === "SUSPENDED" && <button className="btn sm out" disabled={busy} onClick={() => mod(r.id, "restore")}>Restore</button>}
          {r.flags.length > 0 && <button className="btn sm out" disabled={busy} onClick={() => mod(r.id, "clear_flags")}>Clear flags</button>}</div> }]} />
    </Panel>
  </>;
}

function Orders() {
  const [st, setSt] = useState("ALL"), [d, setD] = useState<any>(null), [open, setOpen] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_auto_orders", { status: st }).then(setD).catch(() => setD({ orders: [] }));
  useEffect(() => { load(); }, [st]);
  const view = (id: string) => callAdmin("admin_auto_order", { id }).then(setOpen).catch((e) => alert(e.message));
  const o = open?.order;
  const hold = async (on: boolean) => { const note = reasonFor(on ? "Put this order on hold? Nothing can be released while it's held." : "Lift the hold?"); if (note && await run("admin_auto_orderHold", { id: o.id, hold: on, note }, "Saved.")) view(o.id); };
  const check = async (ref: string) => { const r: any = await run("admin_auto_paymentCheck", { orderId: o.id, ref }, "Checked with the provider."); if (r) { alert(`Provider status: ${r.status}${r.applied ? " (applied)" : ""}`); view(o.id); } };
  const reset = async () => { const note = reasonFor("Issue the buyer a new handover code? The old one stops working."); if (note && await run("admin_auto_codeReset", { orderId: o.id, note }, "New code sent to the buyer.")) view(o.id); };
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <Msg />
    <Panel title={`Vehicle orders (${d.orders?.length ?? 0})`} right={<select value={st} onChange={(e) => setSt(e.target.value)}>
      {["ALL", "RESERVED", "PART_PAID", "PAYMENT_OVERDUE", "FUNDED", "HANDOVER_STARTED", "ACCEPTED", "DISPUTED", "COMPLETED", "PARTLY_REFUNDED", "REFUNDED", "CANCELLED", "EXPIRED"].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select>}>
      <Table<any> rows={d.orders ?? []} onRow={(r) => view(r.id)} empty="No vehicle orders." cols={[
        { h: "Order", r: (r) => <>{r.number}<div className="mute">{when(r.createdAtMs)}</div></> }, { h: "Car", r: (r) => r.title },
        { h: "Buyer → dealer", r: (r) => `${r.buyerName} → ${r.dealerName}` }, { h: "Received / total", r: (r) => `${r.receivedText} / ${r.totalText}` },
        { h: "Payments", r: (r) => `${r.paymentsConfirmed}/${r.plannedPayments ?? "—"}` }, { h: "Escrow", r: (r) => words(r.escrowStatus) },
        { h: "Status", r: (r) => <><S s={r.status} />{r.hold && <Pill tone="red">on hold</Pill>}</> }]} />
    </Panel>
    {o && <Panel title={`Order ${o.number}`} right={<div className="row">
      {!o.hold ? <button className="btn sm out danger" disabled={busy} onClick={() => hold(true)}>Put on hold</button> : <button className="btn sm" disabled={busy} onClick={() => hold(false)}>Lift hold</button>}
      {["HANDOVER_STARTED", "ACCEPTED"].includes(o.status) && <button className="btn sm out" disabled={busy} onClick={reset}>Reset handover code</button>}
      <button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      <div className="row"><S s={o.status} /><Pill tone="info">escrow {words(o.escrowStatus)}</Pill>{o.hold && <Pill tone="red">hold: {o.hold.note ?? "yes"}</Pill>}</div>
      <div className="grid2">
        <div><div className="mute">Car</div>{o.vehicleTitle}</div><div><div className="mute">Buyer wallet</div>{o.buyerMsisdn ?? "—"}</div>
        <div><div className="mute">Received</div>{km(o.receivedMinor, o.currency)} of {km(o.totalMinor, o.currency)}</div><div><div className="mute">Reserved until</div>{when(o.reservationUntilMs)}</div>
        <div><div className="mute">Handover started</div>{when(o.handoverStartedAtMs)}</div><div><div className="mute">Buyer accepted</div>{when(o.acceptedAtMs)}</div>
      </div>
      <h4>Quotation</h4>
      <Table<any> rows={(o.lines ?? []).map((l: any, i: number) => ({ id: String(i), ...l }))} cols={[{ h: "Line", r: (r) => r.label }, { h: "Paid to", r: (r) => r.payee === "THIRD_PARTY" ? `${r.provider} (third party)` : "dealer" }, { h: "Amount", r: (r) => km(r.amountMinor, o.currency) }]} />
      <h4>Payments</h4>
      <Table<any> rows={(open.payments ?? []).map((p: any) => ({ id: p.ref ?? String(p.seq), ...p }))} empty="No payments yet." cols={[
        { h: "#", r: (r) => r.seq }, { h: "Reference", r: (r) => r.ref }, { h: "Wallet", r: (r) => `${r.msisdn} · ${words(r.network)}` }, { h: "Amount", r: (r) => km(r.amountMinor, o.currency) },
        { h: "Applied", r: (r) => km(r.appliedMinor ?? 0, o.currency) }, { h: "Status", r: (r) => <S s={r.status} /> },
        { h: "", r: (r) => r.status === "PENDING" ? <button className="btn sm out" disabled={busy} onClick={() => check(r.ref)}>Check with provider</button> : null }]} />
      <h4>Handover code</h4>
      {open.code ? <div className="row"><Pill tone={open.code.locked ? "red" : "info"}>{open.code.locked ? "locked" : open.code.used ? "used" : "active"}</Pill><span className="mute">Wrong tries {open.code.attempts ?? 0} · issued {open.code.issues ?? 0} times · expires {when(open.code.expiresAtMs)}</span></div> : <span className="mute">Not issued yet.</span>}
      <p className="mute">The code itself is never shown here: only the buyer can see it.</p>
      {open.acceptance && <><h4>Buyer acceptance</h4><div className="mute">Accepted {when(open.acceptance.atMs)} on {open.acceptance.device ?? "—"} · unchecked items: {(open.acceptance.unchecked ?? []).join(", ") || "none"}</div></>}
      <h4>Escrow ledger</h4>
      <Table<any> rows={(open.ledger ?? []).map((l: any, i: number) => ({ id: String(i), ...l }))} empty="No ledger entries." cols={[
        { h: "When", r: (r) => when(r.at) }, { h: "Type", r: (r) => words(r.type) }, { h: "Leg", r: (r) => words(r.leg) }, { h: "Amount", r: (r) => km(r.amountNgwee, o.currency) }, { h: "Reference", r: (r) => r.ref ?? r.reference ?? "—" }]} />
      <h4>Timeline</h4>
      <Table<any> rows={(open.timeline ?? []).map((t: any, i: number) => ({ id: String(i), ...t }))} cols={[{ h: "When", r: (r) => when(r.atMs) }, { h: "Event", r: (r) => words(r.event) }, { h: "By", r: (r) => String(r.by ?? "—").slice(0, 14) }]} />
    </Panel>}
  </>;
}

function Disputes() {
  const [st, setSt] = useState("OPEN"), [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const { admin } = useSession();
  const fin = admin?.role === "finance" || admin?.role === "super_admin";
  const load = () => callAdmin("admin_auto_disputes", { status: st }).then(setD).catch(() => setD({ disputes: [] }));
  useEffect(() => { load(); }, [st]);
  const decide = async (x: any, decision: string) => {
    let refundMinor: number | undefined;
    if (decision === "PARTIAL") { const k = Number(prompt("Refund to the buyer (K):") ?? ""); if (!(k > 0)) return; refundMinor = Math.round(k * 100); }
    const note = reasonFor({ RELEASE: "Release the money to the dealer?", PARTIAL: "Refund part and settle the rest?", REFUND: "Refund the buyer in full and put the car back on sale?", RESUME: "Close the report with no fault and let the purchase continue?" }[decision]!, 10);
    if (note && await run("admin_auto_disputeDecide", { disputeId: x.id, decision, note, refundMinor }, "Decision recorded.")) load();
  };
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <Msg />
    <Panel title={`Problem reports (${d.disputes?.length ?? 0})`} right={<select value={st} onChange={(e) => setSt(e.target.value)}>{["OPEN", "DECIDED"].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select>}>
      {!fin && <p className="mute">Only Finance can decide disputes.</p>}
      {(d.disputes ?? []).map((x: any) => <div key={x.id} className="card" style={{ marginBottom: 12 }}>
        <div className="row"><b>{x.reasonLabel ?? words(x.reason)}</b><S s={x.status} /><span className="mute">order {x.orderNumber ?? x.orderId} · {when(x.createdAtMs)} · was {words(x.prevStatus)}</span></div>
        <p>{x.description}</p>
        {(x.messages ?? []).map((m: any, i: number) => <div key={i} className="mute">{words(m.by)}: {m.text} ({when(m.atMs)})</div>)}
        <div className="row">{(x.evidenceUrls ?? []).filter(Boolean).map((u: string, i: number) => <a key={i} href={u} target="_blank" rel="noreferrer"><img src={u} alt={`evidence ${i + 1}`} style={{ width: 90, height: 70, objectFit: "cover", borderRadius: 6 }} /></a>)}</div>
        {x.decision && <div className="mute">Decision: {words(x.decision)}{x.refundMinor ? ` · refund ${km(x.refundMinor)}` : ""} — {x.decisionNote}</div>}
        {x.status === "OPEN" && fin && <div className="row" style={{ marginTop: 8 }}>
          <button className="btn sm" disabled={busy} onClick={() => decide(x, "RELEASE")}>Release to dealer</button>
          <button className="btn sm out" disabled={busy} onClick={() => decide(x, "PARTIAL")}>Partial refund</button>
          <button className="btn sm out danger" disabled={busy} onClick={() => decide(x, "REFUND")}>Full refund</button>
          <button className="btn sm out" disabled={busy} onClick={() => decide(x, "RESUME")}>No fault · resume</button></div>}
      </div>)}
      {!d.disputes?.length && <div className="empty">No reports.</div>}
    </Panel>
  </>;
}

function Payables() {
  const [st, setSt] = useState("OWED"), [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_auto_payables", { status: st }).then(setD).catch(() => setD({ payables: [], error: true }));
  useEffect(() => { load(); }, [st]);
  const paid = async (id: string) => { const reference = prompt("Payment reference (bank or mobile money):")?.trim(); if (reference && await run("admin_auto_payablePaid", { id, reference }, "Marked paid.")) load(); };
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <Msg />
    <Panel title="Third-party service payables" right={<select value={st} onChange={(e) => setSt(e.target.value)}>{["OWED", "PAID"].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select>}>
      <p className="mute">Money buyers paid for services provided by third parties (e.g. insurance). It was released from escrow to SeloNaChipa on completion and is owed to the provider, not the dealer.</p>
      <Table<any> rows={d.payables ?? []} empty={d.error ? "Finance only." : "Nothing here."} cols={[
        { h: "Order", r: (r) => r.orderNumber ?? r.orderId }, { h: "Service", r: (r) => r.label }, { h: "Provider", r: (r) => r.provider },
        { h: "Amount", r: (r) => km(r.amountMinor, r.currency) }, { h: "Since", r: (r) => when(r.createdAtMs) }, { h: "Status", r: (r) => <S s={r.status} /> },
        { h: "", r: (r) => r.status === "OWED" ? <button className="btn sm" disabled={busy} onClick={() => paid(r.id)}>Mark paid</button> : r.reference ?? "" }]} />
    </Panel>
  </>;
}

function Inspections() {
  const [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_auto_inspections", {}).then(setD).catch(() => setD({ inspections: [] }));
  useEffect(() => { load(); }, []);
  const schedule = async (id: string) => {
    const inspector = prompt("Inspector / garage:")?.trim(); if (!inspector) return;
    const at = prompt("Date and time (YYYY-MM-DD HH:MM):")?.trim(); const price = Number(prompt("Price to the buyer (K):") ?? "");
    if (await run("admin_auto_inspectionUpdate", { id, status: "SCHEDULED", inspector, scheduledAtMs: at ? new Date(at.replace(" ", "T")).getTime() : undefined, priceMinor: price > 0 ? Math.round(price * 100) : undefined }, "Scheduled.")) load();
  };
  const complete = async (id: string) => {
    const summary = prompt("Inspector's report summary (shown to the buyer):")?.trim(); if (!summary) return;
    const rating = prompt("Overall rating (GOOD / FAIR / POOR):")?.trim().toUpperCase();
    if (await run("admin_auto_inspectionUpdate", { id, status: "COMPLETED", summary, rating }, "Report saved.")) load();
  };
  const cancel = async (id: string) => { if (confirm("Cancel this inspection request?") && await run("admin_auto_inspectionUpdate", { id, status: "CANCELLED" }, "Cancelled.")) load(); };
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <Msg />
    <Panel title="Independent inspection requests">
      <Table<any> rows={d.inspections ?? []} empty="No requests." cols={[
        { h: "Requested", r: (r) => when(r.createdAtMs) }, { h: "Car", r: (r) => r.vehicleTitle ?? r.vehicleId }, { h: "Buyer", r: (r) => r.buyerName ?? "—" },
        { h: "Inspector", r: (r) => r.inspector ?? "—" }, { h: "When", r: (r) => when(r.scheduledAtMs) }, { h: "Price", r: (r) => r.priceMinor ? km(r.priceMinor) : "—" },
        { h: "Status", r: (r) => <S s={r.status} /> },
        { h: "", r: (r) => <div className="row">
          {r.status === "REQUESTED" && <button className="btn sm" disabled={busy} onClick={() => schedule(r.id)}>Schedule</button>}
          {r.status === "SCHEDULED" && <button className="btn sm" disabled={busy} onClick={() => complete(r.id)}>Add report</button>}
          {["REQUESTED", "SCHEDULED"].includes(r.status) && <button className="btn sm out" disabled={busy} onClick={() => cancel(r.id)}>Cancel</button>}</div> }]} />
    </Panel>
  </>;
}

function Settings() {
  const { admin } = useSession();
  const sa = admin?.role === "super_admin";
  const [d, setD] = useState<any>(null), [c, setC] = useState<any>(null), [cc, setCc] = useState("ZM");
  const geo = useGeo();
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_auto_config", {}).then((r: any) => { setD(r); setC(structuredClone(r.config)); }).catch(() => setD({ error: true }));
  useEffect(() => { load(); }, []);
  if (!d) return <div className="empty">Loading…</div>;
  if (d.error || !c) return <div className="empty">You don't have access to the automotive settings.</div>;
  const country = c.countries?.[cc] ?? { ...d.defaults.countries?.ZM, enabled: false, paymentsEnabled: false };
  const was = d.config.countries?.[cc] ?? {};
  const setCountry = (patch: any) => setC({ ...c, countries: { ...c.countries, [cc]: { ...country, ...patch } } });
  const num = (v: string) => Number(v || 0);
  const save = async () => {
    const turningOn = Object.entries(c.countries).some(([k, v]: any) => v.enabled && !d.config.countries?.[k]?.enabled);
    const paysOn = Object.entries(c.countries).some(([k, v]: any) => v.paymentsEnabled && !d.config.countries?.[k]?.paymentsEnabled);
    let confirmWord: string | undefined;
    if (paysOn) { if (prompt("Type ENABLE PAYMENTS to take car payments. Confirm the providers' per-transaction limits first.") !== "ENABLE PAYMENTS") return; confirmWord = "ENABLE PAYMENTS"; }
    else if (turningOn) { if (prompt("Type TURN ON to open car sales in this country.") !== "TURN ON") return; confirmWord = "TURN ON"; }
    const note = reasonFor("Save a new configuration version?");
    if (note && await run("admin_auto_configSave", { config: c, confirm: confirmWord, note }, "Saved as a new version.")) load();
  };
  const F = (label: string, key: string, help?: string, money = false) => <Field label={label} help={help}>
    <input type="number" value={money ? (country[key] ?? 0) / 100 : country[key] ?? 0} disabled={!sa} onChange={(e) => setCountry({ [key]: money ? Math.round(num(e.target.value) * 100) : num(e.target.value) })} /></Field>;
  return <>
    <Msg />
    <Panel title="Country" right={<div className="row">
      <select aria-label="Country" value={cc} onChange={(e) => setCc(e.target.value)}>{[...new Set([...Object.keys(c.countries ?? {}), "ZM"])].map((k) => <option key={k} value={k}>{geo.country(k)?.name ?? k}</option>)}</select>
      {sa && geo.countries.some((x) => !c.countries?.[x.code]) && <select aria-label="Add country" value="" onChange={(e) => { const k = e.target.value; if (k) { setC({ ...c, countries: { ...c.countries, [k]: { ...d.defaults.countries?.ZM, enabled: false, paymentsEnabled: false } } }); setCc(k); } }}>
        <option value="">Add country…</option>{geo.countries.filter((x) => !c.countries?.[x.code]).map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</select>}
      {sa ? <button className="btn sm" disabled={busy} onClick={save}>Save new version</button> : <span className="mute">Only a Super Admin can change these.</span>}</div>}>
      <div className="row">
        <label className="check"><input type="checkbox" checked={!!country.enabled} disabled={!sa} onChange={(e) => setCountry({ enabled: e.target.checked, ...(e.target.checked ? {} : { paymentsEnabled: false }) })} /> Car sales open {was.enabled ? "" : "(currently off)"}</label>
        <label className="check"><input type="checkbox" checked={!!country.paymentsEnabled} disabled={!sa || !country.enabled} onChange={(e) => setCountry({ paymentsEnabled: e.target.checked })} /> Take payments into escrow {was.paymentsEnabled ? "" : "(currently off)"}</label>
      </div>
      <div className="grid2">
        {F("Max per mobile money payment", "maxTxnMinor", "Installments are split at this amount (e.g. K10,000 → K24,000 = 10k + 10k + 4k). Confirm with the provider before enabling payments.", true)}
        {F("Commission on the car price (%)", "commissionPct")}
        <Field label="Commission on the dealer's services (%)" help="Transport, inspection and other services the dealer provides with a car. Taken from the dealer. Third-party services pay none.">
          <input type="number" min={0} max={50} disabled={!sa} value={country.serviceCommissionPct?.default ?? 10} onChange={(e) => setCountry({ serviceCommissionPct: { ...country.serviceCommissionPct, default: num(e.target.value) } })} /></Field>
        {F("Platform fee per sale", "platformFeeMinor", undefined, true)}
        {F("Reservation (hours)", "reservationHours", "How long the buyer has to pay in full.")}
        {F("Offer expiry (hours)", "offerExpiryHours")}
        {F("Quotation / price lock (hours)", "quoteLockHours")}
        {F("Handover code valid (hours)", "codeExpiryHours")}
        {F("Wrong code tries before lock", "codeMaxAttempts")}
        {F("Max discount shown (%)", "maxDiscountPct")}
        {F("Max installments per order", "maxInstallments")}
        {F("Acceptance reminders (days)", "acceptanceWindowDays", "Reminders only: money is never released on a timer.")}
      </div>
    </Panel>
    <Panel title="Verification documents required">
      {(["DEALERSHIP", "PRIVATE"] as const).map((k) => <Field key={k} label={k === "DEALERSHIP" ? "Dealerships" : "Private sellers"} help="Comma-separated document keys.">
        <input value={(c.verification?.[k] ?? []).join(", ")} disabled={!sa} onChange={(e) => setC({ ...c, verification: { ...c.verification, [k]: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) } })} /></Field>)}
    </Panel>
    <Panel title="Version history">
      <Table<any> rows={(d.history ?? []).map((v: any) => ({ id: String(v.version), ...v }))} empty="Only the defaults so far." cols={[
        { h: "Version", r: (r) => r.version }, { h: "When", r: (r) => when(r.atMs) }, { h: "By", r: (r) => String(r.by ?? "—").slice(0, 14) }, { h: "Note", r: (r) => r.note ?? "—" }]} />
    </Panel>
  </>;
}

function Reports() {
  const [cc, setCc] = useState("ZM"), [days, setDays] = useState(30), [rec, setRec] = useState<any>(null), [rep, setRep] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const report = async () => { const r: any = await run("admin_auto_report", { countryCode: cc, fromMs: Date.now() - days * 86_400_000, toMs: Date.now() }, "Report ready."); if (r) setRep(r); };
  const reconcile = async () => { const r: any = await run("admin_auto_reconcile", {}, "Reconciliation finished."); if (r) setRec(r); };
  return <>
    <Msg />
    <Panel title="Sales report" right={<div className="row">
      <input style={{ width: 60 }} value={cc} onChange={(e) => setCc(e.target.value.toUpperCase().slice(0, 2))} />
      <select value={days} onChange={(e) => setDays(Number(e.target.value))}>{[7, 30, 90, 365].map((n) => <option key={n} value={n}>last {n} days</option>)}</select>
      <button className="btn sm" disabled={busy} onClick={report}>Run</button></div>}>
      {rep ? <>
        <div className="row"><Pill tone="info">{rep.count} orders</Pill>{Object.entries(rep.totals ?? {}).map(([k, v]) => <Pill key={k} tone="grey">{words(k)}: {typeof v === "number" ? km(v, rep.currency) : String(v)}</Pill>)}</div>
        <button className="btn sm out" onClick={() => download(`vehicle-sales-${cc}.csv`, rep.csv)}>Download CSV</button>
      </> : <span className="mute">Completed, refunded and open orders with their settlement lines.</span>}
    </Panel>
    <Panel title="Reconciliation" right={<button className="btn sm" disabled={busy} onClick={reconcile}>Run now</button>}>
      <p className="mute">Checks confirmed payments against each order's received amount and the escrow ledger, and that settlements add up.</p>
      {rec && <>
        <div className="row"><Pill tone="info">{rec.checked} orders checked</Pill><Pill tone={rec.mismatches.length ? "red" : "ok"}>{rec.mismatches.length} mismatches</Pill></div>
        <Table<any> rows={rec.mismatches.map((m: any, i: number) => ({ id: String(i), ...m }))} empty="Everything reconciles." cols={[{ h: "Order", r: (r) => r.number }, { h: "Problem", r: (r) => r.problem }]} />
      </>}
    </Panel>
  </>;
}
