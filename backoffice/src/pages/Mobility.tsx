import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { when } from "../lib/format";
import { can, useSession } from "../lib/session";
import { Drawer, Kpi, Page, Panel, Pill, StatePill, Table, useAction } from "../lib/ui";

type Tab = "drivers" | "rules";
const SERVICE_LABEL: Record<string, string> = { parcels: "Parcels", food: "Food & orders", passenger: "Passenger rides", carpool: "Carpool", freight: "Freight" };
const TYPE_LABEL: Record<string, string> = { CYCLIST: "Cyclist", WALKER: "On foot", MOTORCYCLIST: "Motorcyclist", CAR: "Car driver", VAN: "Van driver", TRUCK: "Truck driver" };
const COUNTRIES = ["ZM", "ZW", "MW", "TZ", "KE", "BW", "NA", "MZ"];
const IL = { display: "inline-flex", alignItems: "center", gap: 6, marginRight: 16, fontWeight: 400 } as const;
const tone = (s: string, problem?: string | null) => s === "APPROVED" ? (problem ? "warn" : "ok") : s === "PENDING" ? "info" : s === "SUSPENDED" || s === "REJECTED" ? "red" : "grey";

/**
 * Mobility Control Centre: each driver's services are approved one by one (documents checked per service), passenger
 * vehicles per country (widening needs AUTHORISE), parcel load limits per vehicle, and the cancellation reliability rules.
 * Live rides and refunds stay in the Safety Command Centre.
 */
export default function Mobility() {
  const [tab, setTab] = useState<Tab>("drivers");
  return <Page title="Mobility Control Centre" sub="Drivers and riders · per-service approvals · vehicle permissions · reliability">
    <div className="tabs">
      {(["drivers", "rules"] as Tab[]).map((t) => <button key={t} className={`tab ${tab === t ? "on" : ""}`} onClick={() => setTab(t)}>
        {t === "drivers" ? "Drivers & approvals" : "Vehicle & safety rules"}</button>)}
    </div>
    {tab === "drivers" && <Drivers />}
    {tab === "rules" && <Rules />}
  </Page>;
}

function Drivers() {
  const { admin } = useSession();
  const [filter, setFilter] = useState("pending");
  const [rows, setRows] = useState<any[] | null>(null);
  const [sel, setSel] = useState<any>(null);
  const load = () => { setRows(null); callAdmin("admin_mobilityDrivers", { filter }).then((r) => setRows(r.drivers ?? [])).catch(() => setRows([])); };
  useEffect(load, [filter]);
  const list = rows ?? [];
  const now = Date.now();
  return <>
    <div className="kpis">
      <Kpi label="Shown" value={list.length} />
      <Kpi label="Waiting for a decision" value={list.filter((d) => Object.values(d.services).some((s: any) => s.status === "PENDING") || d.operatorPending).length} />
      <Kpi label="Paused (cancellations)" value={list.filter((d) => (d.restrictedUntilMs ?? 0) > now).length} tone="wn" />
      <Kpi label="Document expiring ≤ 30 days" value={list.filter((d) => d.nextExpiry && d.nextExpiry.days <= 30).length} tone="wn" />
    </div>
    <Panel title="Driver registry" right={<select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter">
      <option value="pending">Waiting for a decision</option><option value="restricted">Paused after cancellations</option>
      <option value="expiring">Documents expiring</option><option value="all">All</option></select>}>
      {rows === null ? <p>Loading…</p> : <Table rows={list.map((d) => ({ ...d, id: d.uid }))} onRow={setSel} empty="No drivers match." cols={[
        { h: "Driver", r: (r) => <><b>{r.name || r.uid}</b><br /><small>{r.msisdn ?? ""} · {r.countryCode}</small></> },
        { h: "Type", r: (r) => <>{TYPE_LABEL[r.operatorType] ?? "—"}<br /><small>{r.vehicle ?? ""} {r.plate ?? ""}</small></> },
        { h: "ID", r: (r) => <StatePill s={r.kycStatus} /> },
        { h: "Services", r: (r) => <>{Object.entries(r.services).map(([s, a]: any) => <span key={s} style={{ marginRight: 4 }}><Pill tone={tone(a.status, a.problem) as any}>{SERVICE_LABEL[s]}: {a.status.replace(/_/g, " ").toLowerCase()}</Pill></span>)}</> },
        { h: "Reliability", r: (r) => <>{r.reliabilityScore}{(r.restrictedUntilMs ?? 0) > now && <> <Pill tone="warn">paused</Pill></>}<br /><small>{r.cancels7d} cancels / 7 days</small></> },
        { h: "Next expiry", r: (r) => r.nextExpiry ? <Pill tone={r.nextExpiry.days < 0 ? "red" : r.nextExpiry.days <= 30 ? "warn" : "grey"}>{r.nextExpiry.doc} {r.nextExpiry.days < 0 ? "expired" : `in ${r.nextExpiry.days} d`}</Pill> : "—" },
      ]} />}
    </Panel>
    {sel && <DriverDrawer d={sel} canDecide={can(admin, "compliance", "operations")} onClose={() => setSel(null)} onDone={() => { setSel(null); load(); }} />}
  </>;
}

function DriverDrawer({ d, canDecide, onClose, onDone }: { d: any; canDecide: boolean; onClose: () => void; onDone: () => void }) {
  const [check, setCheck] = useState<any>(null);
  const [reason, setReason] = useState("");
  const { busy, run, Msg } = useAction();
  useEffect(() => { callAdmin("admin_riderServiceCheck", { uid: d.uid }).then(setCheck).catch(() => setCheck(null)); }, [d.uid]);
  const act = async (service: string, action: string) => {
    if (action !== "approve" && reason.trim().length < 5) { alert("Write the reason first (the driver sees it)."); return; }
    if (await run("admin_riderService", { uid: d.uid, service, action, reason }, `${SERVICE_LABEL[service]}: ${action} done.`)) { setReason(""); onDone(); }
  };
  const op = { ...(d.operator ?? {}), ...(d.operatorPending ?? {}) };
  const day = (ms?: number) => ms ? new Date(ms).toISOString().slice(0, 10) : "—";
  return <Drawer title={d.name || d.uid} onClose={onClose}>
    <Msg />
    <p>{TYPE_LABEL[d.operatorType] ?? "No vehicle"} · {d.vehicle ?? ""} {d.plate ?? ""} · {d.countryCode} · ID <StatePill s={d.kycStatus} /> · account <StatePill s={d.accountStatus} /></p>
    <Panel title="Declared details">
      <p>Licence class <b>{op.licenceClass ?? "—"}</b> · licence expires {day(op.licenceExpiryMs)} · insurance {day(op.insuranceExpiryMs)} · roadworthiness {day(op.roadworthyExpiryMs)}
        {d.operatorPending && <> · <Pill tone="info">new details waiting for review</Pill></>}</p>
      {check && <p><small>Documents on file: {check.files.length ? check.files.join(", ") : "none"}{check.licenceNumber ? ` · licence no. ${check.licenceNumber}` : ""}</small></p>}
      <p><small>Check the photos in the KYC queue against these details before approving. Approval makes the declared dates the driver's record.</small></p>
    </Panel>
    <Panel title="Services">
      {Object.entries(d.services).map(([s, a]: any) => {
        const missing: string[] = check?.checks?.[s] ?? [];
        return <div key={s} style={{ borderBottom: "1px solid var(--line)", padding: "8px 0" }}>
          <p><b>{SERVICE_LABEL[s]}</b> <Pill tone={tone(a.status, a.problem) as any}>{a.status.replace(/_/g, " ")}</Pill>
            {a.by && <small> · {a.by} {when(a.atMs)}</small>}</p>
          {a.reason && <p><small>Reason: {a.reason}</small></p>}
          {a.problem && <p><small>Can't take requests now: {a.problem}</small></p>}
          {missing.length > 0 && a.status !== "APPROVED" && <p className="err"><small>Before approving: {missing.join(" ")}</small></p>}
          {canDecide && <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            {["PENDING", "REJECTED", "NOT_REQUESTED"].includes(a.status) && <button className="btn ok" disabled={busy || missing.length > 0} onClick={() => act(s, "approve")}>Approve</button>}
            {a.status === "PENDING" && <button className="btn out" disabled={busy} onClick={() => act(s, "reject")}>Reject</button>}
            {a.status === "APPROVED" && <><button className="btn out" disabled={busy || !d.operatorPending} title="Approve the renewed details" onClick={() => act(s, "approve")}>Approve renewed details</button>
              <button className="btn red" disabled={busy} onClick={() => act(s, "suspend")}>Suspend</button></>}
            {a.status === "SUSPENDED" && <button className="btn ok" disabled={busy || missing.length > 0} onClick={() => act(s, "reinstate")}>Reinstate</button>}
          </div>}
        </div>;
      })}
      {canDecide && <textarea rows={2} style={{ width: "100%", marginTop: 8 }} placeholder="Reason for a rejection or suspension (the driver sees it; kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} />}
    </Panel>
    <Panel title="Reliability">
      <p>Score <b>{d.reliabilityScore}</b> · {d.cancels7d} counted cancellations in the window
        {(d.restrictedUntilMs ?? 0) > Date.now() && <> · <Pill tone="warn">no new requests until {when(d.restrictedUntilMs)}</Pill></>}</p>
      <p><small>Safety, breakdown, emergency and passenger no-show cancellations never count.</small></p>
      {canDecide && (d.restrictedUntilMs ?? 0) > Date.now() && <button className="btn out" disabled={busy}
        onClick={() => reason.trim().length >= 5 ? run("admin_riderReliability", { uid: d.uid, reason }, "Restriction lifted.").then((r) => r && onDone()) : alert("Write the reason first.")}>Lift restriction</button>}
    </Panel>
  </Drawer>;
}

function Rules() {
  const { admin } = useSession();
  const sa = admin?.role === "super_admin";
  const [cfg, setCfg] = useState<any>(null);
  const [defs, setDefs] = useState<any>(null);
  const [cc, setCc] = useState("ZM");
  const [confirmText, setConfirmText] = useState("");
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_mobility_config", {}).then((r) => { setCfg(r.config); setDefs(r.defaults); }).catch(() => setCfg(null));
  useEffect(() => { load(); }, []);
  if (!cfg || !defs) return <Panel title="Rules"><p>Loading…</p></Panel>;
  const set = (patch: any) => setCfg({ ...cfg, ...patch });
  const pv: string[] = cfg.passengerVehicles?.[cc] ?? defs.passengerVehicles;
  const togglePv = (v: string) => set({ passengerVehicles: { ...cfg.passengerVehicles, [cc]: pv.includes(v) ? pv.filter((x) => x !== v) : [...pv, v] } });
  const rel = cfg.reliability;
  const save = async () => { if (await run("admin_mobility_config", { set: cfg, confirm: confirmText }, "Mobility rules saved.")) { setConfirmText(""); load(); } };
  const N = ({ label, v, on }: { label: string; v: number; on: (n: number) => void }) =>
    <label style={{ ...IL, marginBottom: 8 }}>{label} <input type="number" style={{ width: 80 }} value={v} disabled={!sa} onChange={(e) => on(Number(e.target.value))} /></label>;
  return <>
    <Msg />
    {!sa && <div className="banner">Only a Super Admin can change these rules.</div>}
    <Panel title="Country" right={<select value={cc} onChange={(e) => setCc(e.target.value)} aria-label="Country">{COUNTRIES.map((c) => <option key={c}>{c}</option>)}</select>}>
      <p><b>Vehicles allowed to carry passengers in {cc}</b> <small>(default Car and SUV; bicycles and on-foot couriers never)</small></p>
      <div>{defs.authorisable.map((v: string) => <label key={v} style={IL}><input type="checkbox" checked={pv.includes(v)} disabled={!sa} onChange={() => togglePv(v)} /> {v}</label>)}</div>
      <p style={{ marginTop: 10 }}>
        <label style={IL}><input type="checkbox" checked={cfg.carParcels?.[cc] !== false} disabled={!sa} onChange={(e) => set({ carParcels: { ...cfg.carParcels, [cc]: e.target.checked } })} /> Cars and SUVs may take parcels</label>
        <label style={IL}><input type="checkbox" checked={cfg.carpool?.[cc] === true} disabled={!sa} onChange={(e) => set({ carpool: { ...cfg.carpool, [cc]: e.target.checked } })} /> Carpooling (not built yet; keep off)</label>
      </p>
    </Panel>
    <Panel title="Parcel load limits per vehicle">
      <p><small>A vehicle is never offered a parcel outside its range: no 1 kg parcels for trucks, no 50 kg loads for motorbikes.</small></p>
      <Table rows={Object.entries(cfg.vehicleLimits).map(([v, l]: any) => ({ id: v, ...l }))} cols={[
        { h: "Vehicle", r: (r) => r.id },
        ...(["minKg", "maxKg", "maxLengthCm", "maxWidthCm", "maxHeightCm"] as const).map((k) => ({ h: { minKg: "Min kg", maxKg: "Max kg", maxLengthCm: "Length cm", maxWidthCm: "Width cm", maxHeightCm: "Height cm" }[k],
          r: (r: any) => <input type="number" style={{ width: 80 }} value={r[k]} disabled={!sa} aria-label={`${r.id} ${k}`}
            onChange={(e) => set({ vehicleLimits: { ...cfg.vehicleLimits, [r.id]: { ...cfg.vehicleLimits[r.id], [k]: Number(e.target.value) } } })} /> })),
      ]} />
    </Panel>
    <Panel title="Driver reliability and passenger payment">
      <p><N label="Window (days)" v={rel.windowDays} on={(n) => set({ reliability: { ...rel, windowDays: n } })} />
        <N label="Warn at cancels" v={rel.warnCancels} on={(n) => set({ reliability: { ...rel, warnCancels: n } })} />
        <N label="Pause at cancels" v={rel.restrictCancels} on={(n) => set({ reliability: { ...rel, restrictCancels: n } })} />
        <N label="Pause for (hours)" v={rel.restrictHours} on={(n) => set({ reliability: { ...rel, restrictHours: n } })} />
        <N label="Staff review at cancels" v={rel.reviewCancels} on={(n) => set({ reliability: { ...rel, reviewCancels: n } })} />
        <N label="False arrivals before review" v={rel.fakeArrivalLimit} on={(n) => set({ reliability: { ...rel, fakeArrivalLimit: n } })} /></p>
      <p><N label="Minutes the passenger has to pay after the PIN check" v={cfg.paymentTimeoutMin} on={(n) => set({ paymentTimeoutMin: n })} /></p>
      <p><small>Passengers are never charged at booking. They pay once the driver has arrived and the PIN matches; the driver can't start until the payment is confirmed. If they don't pay in time the booking is released with no charge.</small></p>
    </Panel>
    {sa && <Panel title="Save">
      <p><small>Letting more vehicles carry passengers, or switching carpooling on, is a production change: type AUTHORISE.</small></p>
      <div className="row" style={{ gap: 8 }}><input placeholder="AUTHORISE (only when widening)" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} />
        <button className="btn" disabled={busy} onClick={save}>Save rules</button></div>
    </Panel>}
  </>;
}
