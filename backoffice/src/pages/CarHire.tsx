import { useEffect, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { callAdmin } from "../lib/data";
import { km, when } from "../lib/format";
import { useSession } from "../lib/session";
import { Kpi, Panel, Pill, Table, useAction } from "../lib/ui";

/**
 * Car Hire & Fleet (Automotive Ecosystem Phase 1). Settings and country switches (Super Admin), vehicle categories,
 * the Commercial Configuration Centre (versioned prices with maker-checker: one finance admin drafts, another
 * approves), operator and vehicle review with 10-minute document links, bookings and payment exceptions. Every
 * button calls an admin_hire_* callable that checks the role and writes the audit log.
 */
const SUB = ["Overview", "Operators", "Vehicles", "Bookings", "Disputes", "Terms", "Fleet", "Corporate", "Pricing", "Categories", "Exceptions", "Settings"] as const;
type Sub = (typeof SUB)[number];
const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const words = (s: unknown) => String(s ?? "—").replace(/_/g, " ").toLowerCase();
const tone = (s: string) => (["VERIFIED", "APPROVED", "ACTIVE", "PAYMENT_CONFIRMED", "COMPLETED", "RESOLVED"].includes(s) ? "ok"
  : ["PENDING", "PENDING_REVIEW", "PENDING_APPROVAL", "PENDING_OPERATOR", "QUOTED", "AWAITING_PAYMENT", "UNDER_REVIEW", "GRACE", "OPEN"].includes(s) ? "warn"
    : ["REJECTED", "SUSPENDED", "EXPIRED", "DISPUTED"].includes(s) ? "red" : "grey") as "ok" | "warn" | "red" | "grey";
const S = ({ s }: { s?: string }) => <Pill tone={tone(s ?? "")}>{words(s)}</Pill>;
const day = (ms?: number | null) => (ms ? new Date(ms).toISOString().slice(0, 10) : "—");
const DOCS: Record<string, string> = { idFront: "ID · front", idBack: "ID · back", registration: "Company registration", proofOfAddress: "Proof of address", taxCertificate: "Tax certificate",
  authority: "Owner's authority letter", ownership: "Ownership (white book)", insurance: "Insurance", fitness: "Fitness certificate", roadTax: "Road tax" };
function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{help && <small className="mute">{help}</small>}</label>;
}
const ask = (msg: string) => { const r = prompt(`${msg}\n\nReason (the operator sees this; at least 5 characters):`); return r && r.trim().length >= 5 ? r.trim() : null; };
function Docs({ links }: { links?: Record<string, string | null> }) {
  const e = Object.entries(links ?? {});
  if (!e.length) return <div className="mute">No documents uploaded.</div>;
  return <ul>{e.map(([k, u]) => <li key={k}>{u ? <a href={u} target="_blank" rel="noreferrer">{DOCS[k] ?? k}</a> : <span className="mute">{DOCS[k] ?? k} (unavailable)</span>}</li>)}</ul>;
}

export default function CarHire() {
  const { tab = "" } = useParams();
  const go = useNavigate();
  const sub: Sub = (SUB as readonly string[]).find((t) => slug(t) === tab) as Sub ?? "Overview";
  const setSub = (t: Sub) => go(t === "Overview" ? "/car-hire" : `/car-hire/${slug(t)}`);
  return <>
    <h2 style={{ margin: "4px 0 10px" }}>Vehicle Rental &amp; Fleet Management</h2>
    <div className="banner"><div>Car hire stays <b>off</b> in every country until a Super Admin turns it on (Settings), and online booking payments have a separate switch.
      Prices and fees are never built in: finance sets them under <b>Pricing</b>, and a second finance admin approves each one. The commission is under <b>Automotive → Commission</b>. Paid money is <b>held</b> until the return is accepted;
      then the operator's share goes to their Selo Ledger balance and the rest of the deposit back to the customer.</div></div>
    <div className="tabs" role="tablist">{SUB.map((t) => <button key={t} role="tab" aria-selected={sub === t} className={sub === t ? "on" : ""} onClick={() => setSub(t)}>{t}</button>)}</div>
    {sub === "Overview" && <Overview go={setSub} />}
    {sub === "Operators" && <Operators />}
    {sub === "Vehicles" && <Vehicles />}
    {sub === "Bookings" && <Bookings />}
    {sub === "Pricing" && <Pricing />}
    {sub === "Categories" && <Categories />}
    {sub === "Disputes" && <Disputes />}
    {sub === "Terms" && <Terms />}
    {sub === "Fleet" && <Fleet />}
    {sub === "Corporate" && <Corporate />}
    {sub === "Exceptions" && <Exceptions />}
    {sub === "Settings" && <Settings />}
  </>;
}

function useLoad<T = any>(name: string, data: Record<string, unknown> = {}, deps: unknown[] = []) {
  const [d, setD] = useState<T | null>(null), [err, setErr] = useState<string | null>(null);
  const load = () => callAdmin(name, data).then((x) => { setD(x as T); setErr(null); }).catch((e) => setErr((e as Error).message));
  useEffect(() => { setD(null); load(); }, deps);
  return { d, err, load };
}
const Loading = ({ err }: { err: string | null }) => <div className="empty">{err ?? "Loading…"}</div>;

function Overview({ go }: { go: (s: Sub) => void }) {
  const { d, err } = useLoad<any>("admin_hire_overview");
  if (!d) return <Loading err={err} />;
  const on = Object.entries(d.config.countries ?? {}).filter(([, v]) => v).map(([k]) => k);
  return <>
    <div className="kpis">
      <Kpi label="Operators to verify" value={d.operators.pending} note={`${d.operators.verified} verified`} tone={d.operators.pending ? "wn" : undefined} />
      <Kpi label="Vehicles to review" value={d.vehicles.pending} note={`${d.vehicles.approved} approved`} tone={d.vehicles.pending ? "wn" : undefined} />
      <Kpi label="Waiting for operators" value={d.bookings.pendingOperator} note={`${d.config.confirmHours} h to confirm`} />
      <Kpi label="Awaiting payment" value={d.bookings.awaitingPayment} />
      <Kpi label="Paid (money held)" value={d.bookings.paid} />
      <Kpi label="Prices to approve" value={d.policiesPending} tone={d.policiesPending ? "wn" : undefined} />
      <Kpi label="Payment exceptions" value={d.exceptions} tone={d.exceptions ? "dn" : undefined} />
    </div>
    <Panel title="Status">
      <p>Open in: <b>{on.length ? on.join(", ") : "no country yet"}</b>. Online booking payments: <b>{Object.entries(d.config.bookingPayments ?? {}).filter(([, v]) => v).map(([k]) => k).join(", ") || "off everywhere"}</b>.
        Maker-checker for prices: <b>{d.config.makerChecker ? "on" : "off"}</b>.</p>
      <div className="row">
        <button className="btn sm out" onClick={() => go("Operators")}>Review operators</button>
        <button className="btn sm out" onClick={() => go("Vehicles")}>Review vehicles</button>
        <button className="btn sm out" onClick={() => go("Pricing")}>Pricing</button>
      </div>
    </Panel>
  </>;
}

function Operators() {
  const [st, setSt] = useState("PENDING");
  const { d, err, load } = useLoad<any>("admin_hire_operators", { status: st || undefined }, [st]);
  const [open, setOpen] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const view = (uid: string) => callAdmin("admin_hire_operator", { uid }).then(setOpen).catch((e) => alert((e as Error).message));
  const decide = async (status: string) => {
    let note = "";
    if (status !== "VERIFIED") { const r = ask(status === "UNDER_REVIEW" ? "Ask for more information" : status === "REJECTED" ? "Reject this operator" : "Suspend this operator"); if (!r) return; note = r; }
    else if (!confirm("Verify this operator? Their approved vehicles can then take bookings.")) return;
    if (await run("admin_hire_operatorDecide", { uid: open.operator.uid, status, note }, "Saved and the operator was notified.")) { setOpen(null); load(); }
  };
  const rows = (d?.operators ?? []).map((o: any) => ({ id: o.uid, ...o }));
  const o = open?.operator;
  return <>
    <Msg />
    <Panel title="Car hire operators" right={<select value={st} onChange={(e) => setSt(e.target.value)}>{["PENDING", "UNDER_REVIEW", "VERIFIED", "REJECTED", "SUSPENDED", "DRAFT", ""].map((s) => <option key={s} value={s}>{s ? words(s) : "all"}</option>)}</select>}>
      {!d ? <Loading err={err} /> : <Table<any> rows={rows} onRow={(r) => view(r.uid)} empty="No operators in this state." cols={[
        { h: "Operator", r: (r) => <>{r.name}<div className="mute">{words(r.kind)} · {r.town} · {r.countryCode}</div></> },
        { h: "Contact", r: (r) => <>{r.contactName}<div className="mute">{r.phone}</div></> },
        { h: "Documents", r: (r) => r.docs.length },
        { h: "Submitted", r: (r) => when(r.submittedAtMs) },
        { h: "Status", r: (r) => <S s={r.status} /> }]} />}
    </Panel>
    {o && <Panel title={`Operator: ${o.businessName || o.contactName}`} right={<div className="row">
      {["PENDING", "UNDER_REVIEW", "REJECTED", "SUSPENDED"].includes(o.status) && <button className="btn sm" disabled={busy} onClick={() => decide("VERIFIED")}>Verify</button>}
      {["PENDING", "UNDER_REVIEW"].includes(o.status) && <button className="btn sm out" disabled={busy} onClick={() => decide("UNDER_REVIEW")}>Ask for information</button>}
      {["PENDING", "UNDER_REVIEW"].includes(o.status) && <button className="btn sm out danger" disabled={busy} onClick={() => decide("REJECTED")}>Reject</button>}
      {o.status === "VERIFIED" && <button className="btn sm out danger" disabled={busy} onClick={() => decide("SUSPENDED")}>Suspend</button>}
      <button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      <div className="grid2">
        <div><table className="kv"><tbody>
          <tr><td>Type</td><td>{words(o.kind)}</td></tr>
          <tr><td>Business</td><td>{o.businessName || "—"} {o.registrationNo ? `· Reg. ${o.registrationNo}` : ""} {o.tpin ? `· TPIN ${o.tpin}` : ""}</td></tr>
          <tr><td>Contact</td><td>{o.contactName} · {o.phone}</td></tr>
          <tr><td>Address</td><td>{o.address || "—"}, {o.town} ({o.countryCode})</td></tr>
          <tr><td>Status</td><td><S s={o.status} /> {o.reviewNote ? <span className="mute">· {o.reviewNote}</span> : null}</td></tr>
        </tbody></table><p className="mute">{o.description}</p></div>
        <div><h4>Documents (links last 10 minutes)</h4><Docs links={open.docLinks} />
          <h4>Vehicles</h4>{open.vehicles.length ? <ul>{open.vehicles.map((v: any) => <li key={v.id}>{v.title} · {v.registration} · {words(v.status)} · listing {words(v.sub?.status)}</li>)}</ul> : <div className="mute">None yet.</div>}</div>
      </div>
    </Panel>}
  </>;
}

function Vehicles() {
  const [st, setSt] = useState("PENDING_REVIEW");
  const { d, err, load } = useLoad<any>("admin_hire_vehicles", { status: st || undefined }, [st]);
  const [open, setOpen] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const view = (id: string) => callAdmin("admin_hire_vehicle", { id }).then(setOpen).catch((e) => alert((e as Error).message));
  const decide = async (status: string) => {
    let note = "";
    if (status !== "APPROVED") { const r = ask(status === "REJECTED" ? "Reject this vehicle" : "Suspend this vehicle (no new bookings)"); if (!r) return; note = r; }
    else if (!confirm("Approve this vehicle? It's listed once the operator pays its subscription.")) return;
    if (await run("admin_hire_vehicleDecide", { id: open.vehicle.id, status, note }, "Saved and the operator was notified.")) { setOpen(null); load(); }
  };
  const rows = d?.vehicles ?? [];
  const v = open?.vehicle;
  return <>
    <Msg />
    <Panel title="Hire vehicles" right={<select value={st} onChange={(e) => setSt(e.target.value)}>{["PENDING_REVIEW", "APPROVED", "PAUSED", "MAINTENANCE", "REJECTED", "SUSPENDED", "DRAFT", ""].map((s) => <option key={s} value={s}>{s ? words(s) : "all"}</option>)}</select>}>
      {!d ? <Loading err={err} /> : <Table<any> rows={rows} onRow={(r) => view(r.id)} empty="No vehicles in this state." cols={[
        { h: "Vehicle", r: (r) => <>{r.title}<div className="mute">{r.categoryName} · {r.registration} · {r.town}</div></> },
        { h: "Day rate", r: (r) => r.rates?.DAY ? km(r.rates.DAY, r.currency) : "—" },
        { h: "Operator", r: (r) => r.operatorVerified ? <Pill tone="ok">verified</Pill> : <Pill tone="warn">not verified</Pill> },
        { h: "Listing", r: (r) => <><S s={r.sub?.status ?? "NONE"} /><div className="mute">{r.sub?.untilMs ? `until ${day(r.sub.untilMs)}` : ""}</div></> },
        { h: "In search", r: (r) => r.listed ? "yes" : "no" },
        { h: "Status", r: (r) => <S s={r.status} /> }]} />}
    </Panel>
    {v && <Panel title={`Vehicle: ${v.title}`} right={<div className="row">
      {["PENDING_REVIEW", "REJECTED", "SUSPENDED"].includes(v.status) && <button className="btn sm" disabled={busy} onClick={() => decide("APPROVED")}>Approve</button>}
      {v.status === "PENDING_REVIEW" && <button className="btn sm out danger" disabled={busy} onClick={() => decide("REJECTED")}>Reject</button>}
      {["APPROVED", "PAUSED", "MAINTENANCE"].includes(v.status) && <button className="btn sm out danger" disabled={busy} onClick={() => decide("SUSPENDED")}>Suspend</button>}
      <button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      <div className="grid2">
        <div>
          <div className="row">{v.photos.slice(0, 6).map((p: string) => <img key={p} src={p} alt="" style={{ width: 120, height: 80, objectFit: "cover", borderRadius: 6 }} />)}</div>
          <table className="kv"><tbody>
            <tr><td>Registration</td><td>{v.registration}</td></tr>
            <tr><td>VIN / engine</td><td>{v.vin || "—"} / {v.engineNo || "—"}</td></tr>
            <tr><td>Category</td><td>{v.categoryName}</td></tr>
            <tr><td>Specs</td><td>{v.seats} seats · {v.fuel} · {v.transmission} · {v.colour || "—"}</td></tr>
            <tr><td>Ownership</td><td>{v.ownership === "AUTHORISED" ? "Authorised by the owner (letter required)" : "Owner"}</td></tr>
            <tr><td>Rates</td><td>{Object.entries(v.rates ?? {}).map(([u, a]) => `${u.toLowerCase()} ${km(a as number, v.currency)}`).join(" · ")}</td></tr>
            <tr><td>Deposit</td><td>{km(v.depositMinor, v.currency)}</td></tr>
            <tr><td>Offers</td><td>{[v.selfDrive && "self-drive", v.chauffeur && "chauffeur", v.delivery && "delivery"].filter(Boolean).join(", ")}</td></tr>
            <tr><td>Operator</td><td>{open.operator?.name} · {words(open.operator?.status)} · {open.operator?.phone}</td></tr>
            <tr><td>Status</td><td><S s={v.status} /> {v.reviewNote ? <span className="mute">· {v.reviewNote}</span> : null}</td></tr>
          </tbody></table>
        </div>
        <div><h4>Documents (links last 10 minutes)</h4><Docs links={open.docLinks} />
          <p className="mute">Staff check the documents by eye. They aren't checked against any government system.</p></div>
      </div>
    </Panel>}
  </>;
}

function Bookings() {
  const [st, setSt] = useState("");
  const { d, err } = useLoad<any>("admin_hire_bookings", { state: st || undefined }, [st]);
  const [open, setOpen] = useState<any>(null);
  const [loc, setLoc] = useState<any>(null);
  const view = (id: string) => { setLoc(null); callAdmin("admin_hire_booking", { id }).then(setOpen).catch((e) => alert((e as Error).message)); };
  const locate = (id: string) => callAdmin("admin_hire_trackView", { id }).then((r: any) => setLoc(r.tracking)).catch((e) => alert((e as Error).message));
  const b = open?.booking;
  return <>
    <Panel title="Bookings" right={<select value={st} onChange={(e) => setSt(e.target.value)}>{["", "PENDING_OPERATOR", "AVAILABILITY_CONFIRMED", "QUOTED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "CANCELLED"].map((s) => <option key={s} value={s}>{s ? words(s) : "all"}</option>)}</select>}>
      {!d ? <Loading err={err} /> : <Table<any> rows={d.bookings} onRow={(r) => view(r.id)} empty="No bookings." cols={[
        { h: "Booking", r: (r) => <>{r.id}<div className="mute">{when(r.createdAtMs)}</div></> },
        { h: "Vehicle", r: (r) => <>{r.vehicleTitle}<div className="mute">{r.operatorName}</div></> },
        { h: "Customer", r: (r) => <>{r.customerName}{r.walkIn ? <div className="mute">walk-in · {r.customerPhone}</div> : null}</> },
        { h: "Dates", r: (r) => `${day(r.startMs)} → ${day(r.endMs)}` },
        { h: "Amount", r: (r) => r.quote ? km(r.quote.payableMinor, r.currency) : <span className="mute">est. {km(r.estimateMinor, r.currency)}</span> },
        { h: "Deadline", r: (r) => r.deadlineMs ? when(r.deadlineMs) : "—" },
        { h: "State", r: (r) => <S s={r.state} /> }]} />}
    </Panel>
    {b && <Panel title={`Booking ${b.id}`} right={<div className="row"><button className="btn sm out" onClick={() => locate(b.id)}>Location (audited)</button><button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      {loc && <div className="banner"><div>Location: <b>{loc.label}</b>{loc.lastTs ? ` · last update ${when(loc.lastTs)}` : ""}{loc.outside ? " · outside the allowed area" : ""}
        {loc.last ? <> · <a href={`https://www.openstreetmap.org/?mlat=${loc.last.lat}&mlon=${loc.last.lng}#map=15/${loc.last.lat}/${loc.last.lng}`} target="_blank" rel="noreferrer">open last point</a> ({loc.path?.length ?? 0} recent points)</> : null}
        <div className="mute">{loc.note}</div></div></div>}
      <div className="grid2">
        <div><table className="kv"><tbody>
          <tr><td>Vehicle</td><td>{b.vehicleTitle} · {b.categoryName}</td></tr>
          <tr><td>Operator</td><td>{b.operatorName} · {b.operatorPhone}</td></tr>
          <tr><td>Customer</td><td>{b.customerName} · {b.customerPhone}</td></tr>
          <tr><td>Dates</td><td>{when(b.startMs)} → {when(b.endMs)} ({words(b.unit)}{b.chauffeur ? ", with chauffeur" : ""})</td></tr>
          {b.quote && <>
            <tr><td>Hire charges</td><td>{km(b.quote.rentalTotalMinor, b.currency)} (incl. tax {km(b.quote.taxMinor, b.currency)})</td></tr>
            <tr><td>Booking fee</td><td>{km(b.quote.bookingFeeMinor, b.currency)}</td></tr>
            <tr><td>Deposit (refundable)</td><td>{km(b.quote.depositMinor, b.currency)}</td></tr>
            <tr><td>Customer pays</td><td><b>{km(b.quote.payableMinor, b.currency)}</b></td></tr>
            <tr><td>Commission (preview)</td><td>{km(b.quote.commissionPreviewMinor, b.currency)} → operator {km(b.quote.operatorNetPreviewMinor, b.currency)}</td></tr></>}
          {b.settlement && <tr><td>Settlement</td><td>operator {km(b.settlement.operatorMinor, b.currency)} · commission {km(b.settlement.commissionMinor, b.currency)} · deposit refund {km(b.settlement.refundMinor, b.currency)} (deductions {km(b.settlement.deductionsMinor, b.currency)})</td></tr>}
          {b.deductions?.length > 0 && <tr><td>Return deductions</td><td>{b.deductions.map((x: any) => `${x.label} ${km(x.amountMinor, b.currency)}`).join(" · ")}</td></tr>}
          <tr><td>Payment</td><td>{b.payment ? `${words(b.payment.status)} ${b.payment.paidRef ?? b.payment.pendingRef ?? ""}` : "—"}</td></tr>
          <tr><td>State</td><td><S s={b.state} /> {b.cancel ? <span className="mute">· {b.cancel.reason}</span> : null}</td></tr>
        </tbody></table></div>
        <div><h4>Timeline</h4><ul>{open.timeline.map((t: any, i: number) => <li key={i}>{when(t.atMs)} · {words(t.event)} {t.reason ? `· ${t.reason}` : ""}</li>)}</ul>
          <h4>Ledger</h4>{open.ledger.length ? <ul>{open.ledger.map((l: any) => <li key={l.id}>{l.type} · {words(l.leg)} · {km(l.amountNgwee, b.currency)}</li>)}</ul> : <div className="mute">No money movements.</div>}</div>
      </div>
    </Panel>}
  </>;
}

function Pricing() {
  const { admin } = useSession();
  const [stream, setStream] = useState("");
  const { d, err, load } = useLoad<any>("admin_hire_policies", { stream: stream || undefined }, [stream]);
  const cfg = useLoad<any>("admin_hire_config");
  const cats = useLoad<any>("admin_hire_categories");
  const { busy, run, Msg } = useAction();
  const blank = { stream: "vehicle_subscription", countryCode: "ZM", currency: "ZMW", categoryId: "", period: "MONTHLY", fixed: "", pct: "", min: "", max: "", from: "", to: "", note: "", supersedes: "" };
  const [f, setF] = useState<any>(blank);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const minor = (v: string) => (v === "" ? null : Math.round(Number(v) * 100));
  const save = async () => {
    const r = await run("admin_hire_policySave", { stream: f.stream, countryCode: f.countryCode.toUpperCase(), currency: f.currency.toUpperCase(), categoryId: f.categoryId || null,
      period: f.period || null, fixedMinor: minor(f.fixed) ?? 0, pct: f.pct === "" ? null : Number(f.pct), minMinor: minor(f.min), maxMinor: minor(f.max),
      effectiveFromMs: f.from ? Date.parse(f.from) : undefined, effectiveToMs: f.to ? Date.parse(f.to) : null, note: f.note || null, supersedes: f.supersedes || null },
      "Draft saved. Send it for approval when it's right.");
    if (r) { setF(blank); load(); }
  };
  const act = async (name: string, data: any, ok: string) => { if (await run(name, data, ok)) load(); };
  const streams = cfg.d?.streams ?? [];
  const label = (s: string) => streams.find((x: any) => x.id === s)?.label ?? words(s);
  const catName = (id?: string | null) => (id ? cats.d?.categories?.find((c: any) => c.id === id)?.name ?? id : "all categories");
  const periods = f.stream === "vehicle_subscription" ? ["MONTHLY", "QUARTERLY", "ANNUAL"] : f.stream === "rental_commission" ? ["", "HOUR", "DAY", "WEEK", "MONTH"] : [""];
  const rows = (d?.policies ?? []).map((p: any) => ({ ...p }));
  const commission = ["rental_commission", "service_commission"].includes(f.stream);
  return <>
    <Msg />
    <div className="banner"><div>Each price is a <b>draft</b> until another finance admin approves it{cfg.d?.config?.makerChecker === false ? " (maker-checker is off)" : ""}.
      A new version keeps the old one running until it's approved, then retires it. Bookings keep the version they were quoted with.</div></div>
    <Panel title="New price or new version">
      <div className="grid3">
        <Field label="For"><select value={f.stream} onChange={(e) => setF({ ...f, stream: e.target.value, period: e.target.value === "vehicle_subscription" ? "MONTHLY" : "" })}>{streams.map((s: any) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></Field>
        <Field label="Country"><input value={f.countryCode} onChange={set("countryCode")} maxLength={2} /></Field>
        <Field label="Currency"><input value={f.currency} onChange={set("currency")} maxLength={3} /></Field>
        <Field label="Category"><select value={f.categoryId} onChange={set("categoryId")}><option value="">All categories</option>{(cats.d?.categories ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label={f.stream === "vehicle_subscription" ? "Billing period" : "Rental type"}><select value={f.period} onChange={set("period")}>{periods.map((p) => <option key={p} value={p}>{p ? words(p) : "all"}</option>)}</select></Field>
        <Field label="Fixed amount" help="In the currency's main unit, e.g. 250.00"><input value={f.fixed} onChange={set("fixed")} inputMode="decimal" /></Field>
        {f.stream !== "vehicle_subscription" && <>
          <Field label="Percentage"><input value={f.pct} onChange={set("pct")} inputMode="decimal" /></Field>
          <Field label="Minimum (optional)"><input value={f.min} onChange={set("min")} inputMode="decimal" /></Field>
          <Field label="Maximum (optional)"><input value={f.max} onChange={set("max")} inputMode="decimal" /></Field></>}
        <Field label="Starts (optional)"><input type="date" value={f.from} onChange={set("from")} /></Field>
        <Field label="Ends (optional)"><input type="date" value={f.to} onChange={set("to")} /></Field>
        <Field label="Replaces (new version of)"><select value={f.supersedes} onChange={set("supersedes")}><option value="">— new price —</option>
          {rows.filter((p: any) => p.status === "ACTIVE").map((p: any) => <option key={p.id} value={p.id}>{label(p.stream)} · {p.countryCode} · {catName(p.categoryId)} · {words(p.period ?? "all")} · v{p.version}</option>)}</select></Field>
        <Field label="Note"><input value={f.note} onChange={set("note")} maxLength={200} /></Field>
      </div>
      {commission && <div className="banner"><div>A country's commission is set under <b>Automotive → Commission</b>. Here a Super Admin can add a different rate for one category or rental type.</div></div>}
      <button className="btn" disabled={busy || !admin || (commission && (admin.role !== "super_admin" || (!f.categoryId && !f.period)))} onClick={save}>Save draft</button>
    </Panel>
    <Panel title="Prices, commissions and fees" right={<select value={stream} onChange={(e) => setStream(e.target.value)}><option value="">all</option>{streams.map((s: any) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>}>
      {!d ? <Loading err={err} /> : <Table<any> rows={rows} empty="No prices yet. Only the commission applies until a price here is approved." cols={[
        { h: "For", r: (r) => <>{label(r.stream)}<div className="mute">{r.countryCode} · {catName(r.categoryId)} · {words(r.period ?? "all")}</div></> },
        { h: "Amount", r: (r) => <>{r.fixedMinor ? km(r.fixedMinor, r.currency) : ""}{r.fixedMinor && r.pct ? " + " : ""}{r.pct ? `${r.pct}%` : ""}
          <div className="mute">{r.minMinor != null ? `min ${km(r.minMinor, r.currency)} ` : ""}{r.maxMinor != null ? `max ${km(r.maxMinor, r.currency)}` : ""}</div></> },
        { h: "Version", r: (r) => `v${r.version}` },
        { h: "Effective", r: (r) => `${day(r.effectiveFromMs)} → ${r.effectiveToMs ? day(r.effectiveToMs) : "open"}` },
        { h: "By", r: (r) => <>{r.createdByEmail ?? "—"}<div className="mute">{r.approvedByEmail ? `approved by ${r.approvedByEmail}` : ""}</div></> },
        { h: "Status", r: (r) => <S s={r.status} /> },
        { h: "", r: (r) => <div className="row">
          {r.status === "DRAFT" && <button className="btn sm out" disabled={busy} onClick={() => act("admin_hire_policySubmit", { id: r.id }, "Sent for approval.")}>Send for approval</button>}
          {r.status === "PENDING_APPROVAL" && <>
            <button className="btn sm" disabled={busy} onClick={() => confirm("Approve and activate this price?") && act("admin_hire_policyDecide", { id: r.id, decision: "approve" }, "Approved and active.")}>Approve</button>
            <button className="btn sm out danger" disabled={busy} onClick={() => { const n = prompt("Reject: note for the author"); if (n !== null) act("admin_hire_policyDecide", { id: r.id, decision: "reject", note: n }, "Rejected."); }}>Reject</button></>}
          {["ACTIVE", "DRAFT"].includes(r.status) && <button className="btn sm out" disabled={busy} onClick={() => confirm("Retire this price? It stops applying to new quotations.") && act("admin_hire_policyRetire", { id: r.id }, "Retired.")}>Retire</button>}
        </div> }]} />}
    </Panel>
  </>;
}

function Categories() {
  const { d, err, load } = useLoad<any>("admin_hire_categories");
  const { busy, run, Msg } = useAction();
  const [name, setName] = useState("");
  const add = async (n: string) => { if (await run("admin_hire_categorySave", { name: n, sort: 100 }, `Added ${n}.`)) { setName(""); load(); } };
  const toggle = async (c: any) => { if (await run("admin_hire_categorySave", { id: c.id, name: c.name, sort: c.sort, active: !c.active }, "Saved.")) load(); };
  const have = new Set((d?.categories ?? []).map((c: any) => c.name.toLowerCase()));
  return <>
    <Msg />
    <Panel title="Vehicle categories">
      <div className="row"><input placeholder="New category" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
        <button className="btn sm" disabled={busy || name.trim().length < 2} onClick={() => add(name.trim())}>Add</button></div>
      {d && <div className="row" style={{ marginTop: 8 }}>{d.suggested.filter((s: string) => !have.has(s.toLowerCase())).map((s: string) =>
        <button key={s} className="btn sm out" disabled={busy} onClick={() => add(s)}>+ {s}</button>)}</div>}
      {!d ? <Loading err={err} /> : <Table<any> rows={[...d.categories].sort((a: any, b: any) => a.sort - b.sort || a.name.localeCompare(b.name))} empty="No categories yet." cols={[
        { h: "Name", r: (r) => r.name }, { h: "Order", r: (r) => r.sort },
        { h: "Shown to operators", r: (r) => r.active ? <Pill tone="ok">yes</Pill> : <Pill tone="grey">hidden</Pill> },
        { h: "", r: (r) => <button className="btn sm out" disabled={busy} onClick={() => toggle(r)}>{r.active ? "Hide" : "Show"}</button> }]} />}
    </Panel>
  </>;
}

function Exceptions() {
  const { d, err, load } = useLoad<any>("admin_hire_exceptions");
  const { busy, run, Msg } = useAction();
  const resolve = async (ref: string) => {
    const note = prompt("How was it resolved? (e.g. refund reference)"); if (!note) return;
    if (await run("admin_hire_exceptionResolve", { ref, note }, "Resolved.")) load();
  };
  return <>
    <Msg />
    <div className="banner"><div>Payments that arrived for a booking that was already cancelled or paid. The customer's money was received: refund or apply it, then record what you did.</div></div>
    <Panel title="Payment exceptions">{!d ? <Loading err={err} /> : <Table<any> rows={d.exceptions.map((e: any) => ({ id: e.ref, ...e }))} empty="No exceptions." cols={[
      { h: "Payment", r: (r) => <>{r.ref}<div className="mute">{when(r.atMs)}</div></> }, { h: "Booking", r: (r) => r.rentalId },
      { h: "Amount", r: (r) => km(r.amountMinor, r.currency) }, { h: "Reason", r: (r) => r.reason },
      { h: "Status", r: (r) => <><S s={r.status} />{r.note ? <div className="mute">{r.note}</div> : null}</> },
      { h: "", r: (r) => r.status === "OPEN" ? <button className="btn sm out" disabled={busy} onClick={() => resolve(r.ref)}>Resolve</button> : null }]} />}</Panel>
  </>;
}

function Settings() {
  const { admin } = useSession();
  const { d, err, load } = useLoad<any>("admin_hire_config");
  const { busy, run, Msg } = useAction();
  const [f, setF] = useState<any>(null);
  useEffect(() => { if (d) setF({ ...d.config, cc: "" }); }, [d]);
  if (!d || !f) return <Loading err={err} />;
  const isSuper = admin?.role === "super_admin";
  const num = (k: string) => (e: any) => setF({ ...f, [k]: Number(e.target.value) });
  const save = async (extra: Record<string, unknown> = {}) => {
    if (await run("admin_hire_configSave", { confirmHours: f.confirmHours, quoteHours: f.quoteHours, payHours: f.payHours, graceDays: f.graceDays, maxDays: f.maxDays,
      minLeadMin: f.minLeadMin, maxAheadDays: f.maxAheadDays, makerChecker: f.makerChecker, ...extra }, "Settings saved.")) load();
  };
  const countries = [...new Set([...Object.keys(f.countries ?? {}), ...Object.keys(f.bookingPayments ?? {}), "ZM"])].sort();
  return <>
    <Msg />
    {!isSuper && <div className="banner"><div>Only a Super Admin can change these settings.</div></div>}
    <Panel title="Countries">
      <Table<any> rows={countries.map((c) => ({ id: c }))} cols={[
        { h: "Country", r: (r) => r.id },
        { h: "Car hire", r: (r) => <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" disabled={!isSuper || busy} checked={f.countries?.[r.id] === true}
          onChange={(e) => confirm(`${e.target.checked ? "Open" : "Close"} car hire in ${r.id}?`) && save({ countries: { [r.id]: e.target.checked } })} /> {f.countries?.[r.id] ? "open" : "off"}</label> },
        { h: "Online booking payments", r: (r) => <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" disabled={!isSuper || busy} checked={f.bookingPayments?.[r.id] === true}
          onChange={(e) => confirm(e.target.checked ? `Take car hire payments online in ${r.id}? Money is held until Phase 2 settlement is live; paid cancellations go through support.` : `Stop online car hire payments in ${r.id}?`)
            && save({ bookingPayments: { [r.id]: e.target.checked } })} /> {f.bookingPayments?.[r.id] ? "on" : "off"}</label> }]} />
      <div className="row"><input placeholder="Add country (e.g. MW)" value={f.cc} maxLength={2} onChange={(e) => setF({ ...f, cc: e.target.value.toUpperCase() })} />
        <button className="btn sm out" disabled={!isSuper || busy || !/^[A-Z]{2}$/.test(f.cc)} onClick={() => save({ countries: { [f.cc]: false } })}>Add (off)</button></div>
    </Panel>
    <Panel title="Timers and limits">
      <div className="grid3">
        <Field label="Hours the operator has to confirm" help="Requests not confirmed in time are released."><input type="number" value={f.confirmHours} onChange={num("confirmHours")} /></Field>
        <Field label="Hours a quotation is valid"><input type="number" value={f.quoteHours} onChange={num("quoteHours")} /></Field>
        <Field label="Hours to pay after accepting"><input type="number" value={f.payHours} onChange={num("payHours")} /></Field>
        <Field label="Subscription grace (days)" help="No new bookings during grace."><input type="number" value={f.graceDays} onChange={num("graceDays")} /></Field>
        <Field label="Longest booking (days)"><input type="number" value={f.maxDays} onChange={num("maxDays")} /></Field>
        <Field label="Earliest start (minutes from now)"><input type="number" value={f.minLeadMin} onChange={num("minLeadMin")} /></Field>
        <Field label="Book up to (days ahead)"><input type="number" value={f.maxAheadDays} onChange={num("maxAheadDays")} /></Field>
        <Field label="Maker-checker for prices"><label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={f.makerChecker} onChange={(e) => setF({ ...f, makerChecker: e.target.checked })} /> a second admin approves</label></Field>
      </div>
      <button className="btn" disabled={!isSuper || busy} onClick={() => save()}>Save</button>
    </Panel>
  </>;
}

function Disputes() {
  const { d, err, load } = useLoad<any>("admin_hire_disputes");
  const { busy, run, Msg } = useAction();
  const decide = async (c: any) => {
    const note = prompt("Decision (both sides see this; at least 10 characters):"); if (!note || note.trim().length < 10) return;
    if (c.stateBefore === "RETURN_INSPECTION") {
      const v = prompt(`Deduction from the deposit (max ${km(c.depositMinor, c.currency)}). The operator proposed ${km(c.deductionsMinor, c.currency)}. Amount in ${c.currency}:`, String((c.deductionsMinor ?? 0) / 100));
      if (v === null) return;
      const ded = Math.round(Number(v) * 100);
      if (await run("admin_hire_disputeDecide", { rentalId: c.rentalId, deductionMinor: ded, note: note.trim() }, "Decided and settled.")) load();
    } else if (["ACTIVE", "RETURN_OVERDUE"].includes(c.stateBefore)) {
      alert("The car is still out. Ask the operator to record the return inspection, then decide.");
    } else {
      const v = prompt("Refund to the customer (blank = full refund). Amount in " + c.currency + ":", "");
      if (v === null) return;
      if (await run("admin_hire_disputeDecide", { rentalId: c.rentalId, note: note.trim(), ...(v.trim() ? { refundMinor: Math.round(Number(v) * 100) } : {}) }, "Decided: booking cancelled and refund sent.")) load();
    }
  };
  return <>
    <Msg />
    <div className="banner"><div>Money stays held while a dispute is open. Return disputes are settled with the deduction you decide (never more than the deposit); disputes before pick-up cancel the booking with the refund you decide.</div></div>
    <Panel title="Car hire disputes">{!d ? <Loading err={err} /> : <Table<any> rows={d.cases} empty="No disputes." cols={[
      { h: "Booking", r: (r) => <>{r.rentalId}<div className="mute">{when(r.atMs)} · raised by {r.raisedBy}</div></> },
      { h: "Stage", r: (r) => words(r.stateBefore) },
      { h: "Reason", r: (r) => <>{r.reason}{r.evidenceUrls?.length ? <div>{r.evidenceUrls.map((u: string | null, i: number) => u ? <a key={i} href={u} target="_blank" rel="noreferrer">photo {i + 1} </a> : null)}</div> : null}</> },
      { h: "Deposit / proposed", r: (r) => `${km(r.depositMinor, r.currency)} / ${km(r.deductionsMinor, r.currency)}` },
      { h: "Status", r: (r) => <><S s={r.status} />{r.decision?.note ? <div className="mute">{r.decision.note}</div> : null}</> },
      { h: "", r: (r) => r.status === "OPEN" ? <button className="btn sm" disabled={busy} onClick={() => decide(r)}>Decide</button> : null }]} />}</Panel>
  </>;
}

function Terms() {
  const { d, err, load } = useLoad<any>("admin_hire_clauses");
  const { busy, run, Msg } = useAction();
  const decide = async (c: any, approve: boolean) => {
    const note = approve ? "" : prompt("Why not? (the operator sees this)") ?? ""; if (!approve && !note) return;
    if (await run("admin_hire_clauseDecide", { operatorUid: c.operatorUid, clauseId: c.id, approve, note }, approve ? "Approved: added to new agreements." : "Rejected.")) load();
  };
  return <>
    <Msg />
    <div className="banner"><div>Operators can add up to 10 terms to their rental agreement. Only approved terms appear in new agreements, under the standard terms (which are a draft for legal review).</div></div>
    <Panel title="Operators' additional terms">{!d ? <Loading err={err} /> : <Table<any> rows={d.clauses} empty="No terms submitted." cols={[
      { h: "Operator", r: (r) => r.operatorName }, { h: "Term", r: (r) => r.text }, { h: "Submitted", r: (r) => when(r.atMs) },
      { h: "Status", r: (r) => <S s={r.status} /> },
      { h: "", r: (r) => r.status === "PENDING" ? <div className="row"><button className="btn sm" disabled={busy} onClick={() => decide(r, true)}>Approve</button>
        <button className="btn sm out danger" disabled={busy} onClick={() => decide(r, false)}>Reject</button></div> : null }]} />}</Panel>
  </>;
}

function Fleet() {
  const holds = useLoad<any>("admin_hire_compliance");
  const ags = useLoad<any>("admin_hire_mgmt");
  const all = useLoad<any>("admin_hire_vehicles", {});
  const vs: any[] = all.d?.vehicles ?? [];
  const by = (f: (v: any) => boolean) => vs.filter(f).length;
  return <>
    <div className="kpis">
      <Kpi label="Rental vehicles" value={vs.length} note={`${by((v) => v.listed)} listed now`} />
      <Kpi label="Approved" value={by((v) => v.status === "APPROVED")} />
      <Kpi label="Under maintenance" value={by((v) => v.status === "MAINTENANCE")} />
      <Kpi label="Paused" value={by((v) => v.status === "PAUSED")} />
      <Kpi label="Subscription expired / none" value={by((v) => !v.listed && v.status === "APPROVED")} tone="wn" />
      <Kpi label="Compliance holds" value={holds.d?.vehicles?.length ?? "…"} tone="dn" />
      <Kpi label="EV / hybrid" value={by((v) => !!v.ev)} />
    </div>
    <div className="banner"><div>Vehicles whose insurance, fitness or road tax expired are held from new bookings automatically until the operator updates the date. Dates are the operator's declaration with their uploaded documents.</div></div>
    <Panel title="Compliance holds">{!holds.d ? <Loading err={holds.err} /> : <Table<any> rows={holds.d.vehicles} empty="No vehicles on hold." cols={[
      { h: "Vehicle", r: (r) => <>{r.title}<div className="mute">{r.registration}</div></> },
      { h: "Expired", r: (r) => r.expired.map((k: string) => DOCS[k] ?? k).join(", ") },
      { h: "Dates", r: (r) => Object.entries(r.compliance).map(([k, v]) => `${k}: ${day(v as number)}`).join(" · ") }]} />}</Panel>
    <Panel title="Owner/operator management agreements">{!ags.d ? <Loading err={ags.err} /> : <Table<any> rows={ags.d.agreements} empty="No agreements." cols={[
      { h: "Vehicle", r: (r) => <>{r.vehicleTitle}<div className="mute">{r.registration}</div></> },
      { h: "Owner share", r: (r) => `${r.ownerPct}%` }, { h: "Created", r: (r) => when(r.createdAtMs) },
      { h: "Status", r: (r) => <S s={r.status} /> }]} />}</Panel>
  </>;
}

function Corporate() {
  const { d, err } = useLoad<any>("admin_hire_corporates");
  return <>
    <div className="banner"><div>Company accounts book car hire for their staff. Bookings above the company's threshold or a member's monthly limit wait for the company's approver; payment is by mobile money (no credit). The corporate booking fee is set under Pricing (Corporate booking fee).</div></div>
    <Panel title="Company accounts">{!d ? <Loading err={err} /> : <Table<any> rows={d.accounts} empty="No company accounts." cols={[
      { h: "Company", r: (r) => r.name }, { h: "Members", r: (r) => r.members }, { h: "Approval above", r: (r) => r.approvalAboveMinor != null ? km(r.approvalAboveMinor) : "—" }, { h: "Country", r: (r) => r.countryCode }]} />}</Panel>
  </>;
}
