import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { when } from "../lib/format";
import { can, useSession } from "../lib/session";
import { Drawer, Kpi, Page, Panel, Pill, StatePill, Table, useAction } from "../lib/ui";
import { CountrySelect } from "../lib/geo";

type Tab = "drivers" | "rules" | "carpools";
const PREFS: [string, string][] = [["AC", "Air conditioning"], ["LUGGAGE", "Extra luggage space"], ["CHILD_SEAT", "Child seat"], ["ACCESSIBLE", "Wheelchair accessible"], ["PET_FRIENDLY", "Pet friendly"], ["QUIET", "Quiet ride"]];
const money = (n: number, cur = "ZMW") => `${cur} ${(Number(n ?? 0) / 100).toFixed(2)}`;
const SERVICE_LABEL: Record<string, string> = { parcels: "Parcels", food: "Food & orders", passenger: "Passenger rides", carpool: "Carpool", freight: "Freight" };
const TYPE_LABEL: Record<string, string> = { CYCLIST: "Cyclist", WALKER: "On foot", MOTORCYCLIST: "Motorcyclist", CAR: "Car driver", VAN: "Van driver", TRUCK: "Truck driver" };
const IL = { display: "inline-flex", flexDirection: "row", alignItems: "center", gap: 6, marginRight: 16, fontWeight: 400 } as const;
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
      {(["drivers", "rules", "carpools"] as Tab[]).map((t) => <button key={t} className={`tab ${tab === t ? "on" : ""}`} onClick={() => setTab(t)}>
        {t === "drivers" ? "Drivers & approvals" : t === "rules" ? "Rules & booking options" : "Carpools"}</button>)}
    </div>
    {tab === "drivers" && <Drivers />}
    {tab === "rules" && <Rules />}
    {tab === "carpools" && <Carpools />}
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
  const bk = cfg.booking ?? {}; const setBk = (p: any) => set({ booking: { ...bk, ...p } });
  const cp = cfg.carpoolRules ?? {}; const setCp = (p: any) => set({ carpoolRules: { ...cp, ...p } });
  const save = async () => { if (await run("admin_mobility_config", { set: cfg, confirm: confirmText }, "Mobility rules saved.")) { setConfirmText(""); load(); } };
  const N = ({ label, v, on }: { label: string; v: number; on: (n: number) => void }) =>
    <label style={{ ...IL, marginBottom: 8 }}>{label} <input type="number" style={{ width: 80 }} value={v} disabled={!sa} onChange={(e) => on(Number(e.target.value))} /></label>;
  return <>
    <Msg />
    {!sa && <div className="banner">Only a Super Admin can change these rules.</div>}
    <Panel title="Country" right={<CountrySelect value={cc} onChange={setCc} />}>
      <p><b>Vehicles allowed to carry passengers in {cc}</b> <small>(default Car and SUV; motorbikes, bicycles and on-foot couriers never)</small></p>
      <div>{defs.authorisable.map((v: string) => <label key={v} style={IL}><input type="checkbox" checked={pv.includes(v)} disabled={!sa} onChange={() => togglePv(v)} /> {v}</label>)}</div>
      <p style={{ marginTop: 10 }}>
        <small><b>Parcels</b> go by motorbike, van or truck only. Bicycles, cars, SUVs and pickups never take parcels (they still deliver marketplace orders).
          Passenger car types and their prices are under Safety → Rides.</small>
        </p>
    </Panel>
    <Panel title={`Booking options in ${cc}`}>
      <p><small>Each option is off until switched on here, and the app shows only what is on. Driver offers, business rides and carpooling need AUTHORISE.</small></p>
      <p>
        <label style={IL}><input type="checkbox" checked={bk.bookForOther?.[cc] !== false} disabled={!sa} onChange={(e) => setBk({ bookForOther: { ...bk.bookForOther, [cc]: e.target.checked } })} /> Book for someone else</label>
        <label style={IL}><input type="checkbox" checked={bk.scheduled?.[cc] === true} disabled={!sa} onChange={(e) => setBk({ scheduled: { ...bk.scheduled, [cc]: e.target.checked } })} /> Scheduled rides</label>
        <label style={IL}><input type="checkbox" checked={bk.offers?.[cc] === true} disabled={!sa} onChange={(e) => setBk({ offers: { ...bk.offers, [cc]: e.target.checked } })} /> Driver offers (negotiated fare)</label>
        <label style={IL}><input type="checkbox" checked={bk.corporate?.[cc] === true} disabled={!sa} onChange={(e) => setBk({ corporate: { ...bk.corporate, [cc]: e.target.checked } })} /> Business rides</label>
        <label style={IL}><input type="checkbox" checked={cfg.carpool?.[cc] === true} disabled={!sa} onChange={(e) => set({ carpool: { ...cfg.carpool, [cc]: e.target.checked } })} /> Carpooling</label>
      </p>
      <p><b>Passenger preferences offered in {cc}</b> <small>(only what drivers there can actually provide; drivers tick their vehicle's features in the app)</small></p>
      <div>{PREFS.map(([id, l]) => { const on: string[] = bk.preferences?.[cc] ?? [];
        return <label key={id} style={IL}><input type="checkbox" checked={on.includes(id)} disabled={!sa}
          onChange={() => setBk({ preferences: { ...bk.preferences, [cc]: on.includes(id) ? on.filter((x) => x !== id) : [...on, id] } })} /> {l}</label>; })}</div>
      <p style={{ marginTop: 10 }}><N label="Stops on the way (all countries)" v={bk.maxStops} on={(n) => setBk({ maxStops: n })} />
        <N label="Offers from % of fare" v={bk.offerMinPct} on={(n) => setBk({ offerMinPct: n })} />
        <N label="to %" v={bk.offerMaxPct} on={(n) => setBk({ offerMaxPct: n })} />
        <N label="Offer open (seconds)" v={bk.offerTtlSec} on={(n) => setBk({ offerTtlSec: n })} /></p>
      <p><N label="Schedule at least (minutes ahead)" v={bk.scheduleMinLeadMin} on={(n) => setBk({ scheduleMinLeadMin: n })} />
        <N label="Up to (days ahead)" v={bk.scheduleMaxDays} on={(n) => setBk({ scheduleMaxDays: n })} />
        <N label="Offer to drivers (minutes before pickup)" v={bk.dispatchLeadMin} on={(n) => setBk({ dispatchLeadMin: n })} /></p>
      <p><small>Business rides use the corporate accounts in Logistics: members who can book are the authorised bookers; each account sets its own limits and reference rule. Rides are paid by mobile money at pickup; postpaid billing for rides is not enabled.</small></p>
    </Panel>
    <Panel title="Carpool rules (all countries)">
      <p><N label="Max detour (km)" v={cp.maxDetourKm} on={(n) => setCp({ maxDetourKm: n })} />
        <N label="Max detour (% of route)" v={cp.maxDetourPct} on={(n) => setCp({ maxDetourPct: n })} />
        <N label="Seat price cap (% of solo fare)" v={cp.maxSeatPct} on={(n) => setCp({ maxSeatPct: n })} />
        <N label="Seat request held (minutes)" v={cp.holdMin} on={(n) => setCp({ holdMin: n })} />
        <N label="Search ahead (hours)" v={cp.searchHours} on={(n) => setCp({ searchHours: n })} /></p>
      <p><small>Seats are held in one transaction, so a journey can't be overbooked. Each passenger pays for their own seat at pickup after the PIN check; each seat's money is held and released separately when that passenger is dropped off.</small></p>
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
    <Panel title="Pickup reach (rides and parcels)">
      {(() => { const r = cfg.pickupReach ?? { on: true, maxKm: 2, chargeMaxKm: 2 }; return <>
        <p><label><input type="checkbox" checked={r.on !== false} disabled={!sa} onChange={(e) => set({ pickupReach: { ...r, on: e.target.checked } })} /> On</label>{" "}
          <N label="Furthest driver/rider from the pickup (km)" v={r.maxKm} on={(n) => set({ pickupReach: { ...r, maxKm: n } })} />
          <N label="Most of that distance charged (km)" v={r.chargeMaxKm} on={(n) => set({ pickupReach: { ...r, chargeMaxKm: n } })} /></p>
        <p><small>Rides and parcels are only offered to, and can only be accepted by, drivers and riders whose position in the last 15 minutes is within
          this distance of the pickup. The price covers their way to the pickup plus the trip, counting the way to the pickup up to the charged limit and nothing beyond it.
          Rides: quoted with the nearest free driver (or the full charged limit if none is placed yet) and reworked for the driver who accepts, never above the booked price.
          Parcels: priced with the nearest suitable rider when booked. Default 2 km and 2 km.</small></p>
      </>; })()}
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
      <p><small>Letting more vehicles carry passengers, or switching on carpooling, driver offers or business rides in a country, is a production change: type AUTHORISE.</small></p>
      <div className="row" style={{ gap: 8 }}><input placeholder="AUTHORISE (only when widening)" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} />
        <button className="btn" disabled={busy} onClick={save}>Save rules</button></div>
    </Panel>}
  </>;
}

/** Carpool journeys with each passenger's seat and escrow. A seat with a problem is settled on its own (release to the driver or refund). */
function Carpools() {
  const { admin } = useSession();
  const [rows, setRows] = useState<any[] | null>(null);
  const [sel, setSel] = useState<any>(null);
  const [reason, setReason] = useState("");
  const { busy, run, Msg } = useAction();
  const load = () => { setRows(null); callAdmin("admin_carpools", {}).then((r) => setRows(r.journeys ?? [])).catch(() => setRows([])); };
  useEffect(load, []);
  const list = rows ?? [];
  const seats = list.flatMap((j) => j.seats);
  const settle = async (seatId: string, action: "release" | "refund") => {
    if (reason.trim().length < 5) { alert("Write the reason first (kept on the booking and in the audit log)."); return; }
    if (await run("admin_carpoolSettle", { seatId, action, reason }, action === "release" ? "Released to the driver." : "Refund started.")) { setReason(""); setSel(null); load(); }
  };
  return <>
    <Msg />
    <div className="kpis">
      <Kpi label="Journeys" value={list.length} />
      <Kpi label="Open or on the way" value={list.filter((j) => ["OPEN", "DEPARTED"].includes(j.status)).length} />
      <Kpi label="Seats with money held" value={seats.filter((s) => s.escrowStatus === "HELD").length} />
      <Kpi label="Problems reported" value={seats.filter((s) => s.issue).length} tone="wn" />
    </div>
    <Panel title="Carpool journeys">
      {rows === null ? <p>Loading…</p> : <Table rows={list} onRow={setSel} empty="No carpool journeys yet." cols={[
        { h: "Driver", r: (r) => <><b>{r.driverName}</b><br /><small>{r.plate ?? ""}</small></> },
        { h: "Route", r: (r) => <>{r.origin} → {r.destination}<br /><small>{when(r.departAtMs)}</small></> },
        { h: "Seats", r: (r) => `${r.seatsTotal - r.seatsLeft} / ${r.seatsTotal} · ${money(r.pricePerSeatNgwee, r.currency)}` },
        { h: "Status", r: (r) => <StatePill s={r.status} /> },
        { h: "Bookings", r: (r) => <>{r.seats.map((s: any) => <span key={s.id} style={{ marginRight: 4 }}><Pill tone={s.issue ? "red" : s.escrowStatus === "HELD" ? "info" : "grey"}>{s.passengerName}: {String(s.status).toLowerCase()}</Pill></span>)}</> },
      ]} />}
    </Panel>
    {sel && <Drawer title={`${sel.origin} → ${sel.destination}`} onClose={() => setSel(null)}>
      <p>{sel.driverName} · {sel.plate} · leaves {when(sel.departAtMs)} · <StatePill s={sel.status} /></p>
      <Table rows={sel.seats as any[]} empty="No bookings." cols={[
        { h: "Passenger", r: (r: any) => <><b>{r.passengerName}</b><br /><small>{r.seats} seat(s) · {money(r.fareNgwee, sel.currency)}</small></> },
        { h: "Seat", r: (r: any) => <StatePill s={r.status} /> },
        { h: "Money", r: (r: any) => r.escrowStatus ? <StatePill s={r.escrowStatus} /> : "—" },
        { h: "Problem", r: (r: any) => r.issue ?? "—" },
        { h: "", r: (r: any) => r.escrowStatus === "HELD" && can(admin, "operations", "finance") ? <div className="row" style={{ gap: 6 }}>
          {["BOARDED", "DROP_PENDING", "COMPLETED"].includes(r.status) && <button className="btn ok" disabled={busy} onClick={() => settle(r.id, "release")}>Release</button>}
          <button className="btn out" disabled={busy} onClick={() => settle(r.id, "refund")}>Refund</button></div> : null },
      ]} />
      {can(admin, "operations", "finance") && <textarea rows={2} style={{ width: "100%", marginTop: 8 }} placeholder="Reason for a release or refund (kept on the booking and in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} />}
    </Drawer>}
  </>;
}
