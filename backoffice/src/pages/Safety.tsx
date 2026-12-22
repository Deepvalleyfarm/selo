import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { km, when } from "../lib/format";
import { can, useSession } from "../lib/session";
import { Drawer, Kpi, Page, Panel, Pill, StatePill, Table, useAction } from "../lib/ui";
import { useGeo } from "../lib/geo";

/**
 * Safety Command Centre (SelonaChipa Guardian): every SOS, silent SOS, distress-PIN sign-in, trip SOS and trip check-in
 * from every role, most severe first. Area-limited admins see only their area. Staff actions are server-checked,
 * need a reason, go on the incident's timeline and into the audit log.
 * Also: Guardian settings (switch, SMS caps, retention, emergency numbers) and passenger trips.
 */
type Tab = "incidents" | "trips" | "areas" | "settings";
const KIND: Record<string, string> = { sos: "SOS", silent_sos: "Silent SOS", distress_pin: "Distress PIN", share: "Shared location", trip_sos: "Trip SOS", journey_check: "Trip check-in" };
const LEVEL_TONE: Record<number, "grey" | "warn" | "red" | "info"> = { 1: "info", 2: "warn", 3: "red", 4: "red" };
const maps = (lat: number, lng: number) => `https://maps.google.com/?q=${Number(lat).toFixed(6)},${Number(lng).toFixed(6)}`;

export default function Safety() {
  const [tab, setTab] = useState<Tab>("incidents");
  return <Page title="Safety Command Centre" sub="Guardian incidents from every role · call the person first, then their contacts · escalate with a reason">
    <div className="tabs">
      {(["incidents", "trips", "areas", "settings"] as Tab[]).map((t) => <button key={t} className={`tab ${tab === t ? "on" : ""}`} onClick={() => setTab(t)}>
        {t === "incidents" ? "Incidents" : t === "trips" ? "Rides" : t === "areas" ? "Ride locations & demand" : "Guardian & ride settings"}</button>)}
    </div>
    {tab === "incidents" && <Incidents />}
    {tab === "trips" && <Trips />}
    {tab === "areas" && <RideAreas />}
    {tab === "settings" && <Settings />}
  </Page>;
}

function Incidents() {
  const [closed, setClosed] = useState(false);
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => callAdmin<{ incidents: any[] }>("admin_guardian_incidents", { closed }).then((r) => { setRows(r.incidents ?? []); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(load, 15_000); return () => clearInterval(t); }, [closed]); // eslint-disable-line react-hooks/exhaustive-deps
  const active = rows.filter((r) => r.state !== "resolved" && r.state !== "false_alarm");
  return <>
    {err && <div className="banner err">{err}</div>}
    <div className="kpis">
      <Kpi label="Open" value={active.length} />
      <Kpi label="Level 3–4" value={active.filter((r) => r.level >= 3).length} tone={active.some((r) => r.level >= 3) ? "dn" : undefined} />
      <Kpi label="Silent / distress" value={active.filter((r) => r.silent).length} />
      <Kpi label="Unacknowledged" value={active.filter((r) => r.state === "open").length} />
    </div>
    <Panel title={closed ? "Recent incidents" : `Open incidents (${active.length})`} right={<label><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Show closed</label>}>
      <Table rows={rows} onRow={(r) => setOpen(r.id)} empty={closed ? "No incidents yet." : "No open incidents."} cols={[
        { h: "Level", r: (r) => <Pill tone={LEVEL_TONE[r.level] ?? "grey"}>{r.level} · {r.levelName}</Pill> },
        { h: "Type", r: (r) => <>{KIND[r.kind] ?? r.kind}{r.silent && <> <Pill tone="red">silent</Pill></>}</> },
        { h: "Person", r: (r) => <><b>{r.name || "—"}</b><br /><small>{r.role ?? ""} · {r.phone}</small></> },
        { h: "Trip", r: (r) => r.trip ? <small>{r.trip.driver ?? "—"} · {r.trip.plate ?? ""}</small> : "—" },
        { h: "State", r: (r) => <StatePill s={r.state.toUpperCase()} /> },
        { h: "Contacts told", r: (r) => r.contactsNotified },
        { h: "Since", r: (r) => when(r.createdAtMs) },
        { h: "Map", r: (r) => r.lat != null ? <a href={maps(r.lat, r.lng)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>Open</a> : "—" },
      ]} />
    </Panel>
    {open && <IncidentDrawer id={open} onClose={() => { setOpen(null); load(); }} />}
  </>;
}

function IncidentDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [reason, setReason] = useState("");
  const [level, setLevel] = useState(3);
  const [assignee, setAssignee] = useState("");
  const { busy, run, Msg } = useAction();
  const load = (reveal = false) => callAdmin("admin_guardian_incident", { incidentId: id, reveal }).then(setD).catch(() => setD(null));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    const r = await run("admin_guardian_act", { incidentId: id, action, reason, ...extra }, "Saved.");
    if (r) { setReason(""); load(); }
  };
  const i = d?.incident;
  const closed = i && (i.state === "resolved" || i.state === "false_alarm");
  return <Drawer title={i ? `${KIND[i.kind] ?? i.kind} · ${i.name}` : "Incident"} onClose={onClose}>
    <Msg />
    {!i ? <p>Loading…</p> : <>
      <p><Pill tone={LEVEL_TONE[i.level] ?? "grey"}>Level {i.level} · {i.levelName}</Pill> <StatePill s={i.state.toUpperCase()} /> {i.silent && <Pill tone="red">silent: don't call their phone openly</Pill>}</p>
      {i.level >= 3 && <div className="banner err">Emergency services: {(i.emergencyNumbers ?? []).length ? i.emergencyNumbers.map((n: any) => `${n.label} ${n.number}`).join(" · ") : "no numbers set for this country (Guardian settings)"}</div>}
      <p><b>Phone</b> {i.phone ? <a href={`tel:${i.phone}`}>{i.phone}</a> : "—"} <button className="link" onClick={() => load(true)}>Reveal numbers (audited)</button></p>
      {i.trip && <p><b>Trip</b> {i.trip.id} · driver {i.trip.driver ?? "—"} · plate {i.trip.plate ?? "—"} {i.trip.vehicle ? `· ${i.trip.vehicle}` : ""}</p>}
      {i.note && <p><b>Note</b> {i.note}</p>}
      <p><b>Live link</b> {i.linkRevoked ? "revoked" : <a href={i.shareUrl} target="_blank" rel="noreferrer">{i.shareUrl}</a>}</p>
      {i.lat != null && <p><a href={maps(i.lat, i.lng)} target="_blank" rel="noreferrer">Last position on the map</a></p>}
      <h4>Emergency contacts</h4>
      {(d.contacts ?? []).length ? <ul>{d.contacts.map((c: any, k: number) => <li key={k}>{c.name} ({c.relation}) · <a href={`tel:${c.phone}`}>{c.phone}</a></li>)}</ul> : <p>No verified contacts.</p>}
      {(d.notices ?? []).length > 0 && <p><small>SMS: {d.notices.map((n: any) => `${n.to} ${n.ok ? "sent" : `not sent (${n.error})`}`).join(" · ")}</small></p>}
      {!closed && <>
        <h4>Act</h4>
        <textarea placeholder="Reason / note (required for escalate, resolve, false alarm)" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} style={{ width: "100%" }} />
        <div className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 8 }}>
          {i.state === "open" && <button className="btn" disabled={busy} onClick={() => act("acknowledge")}>Acknowledge</button>}
          <input placeholder="Assign to (name or email)" value={assignee} onChange={(e) => setAssignee(e.target.value)} />
          <button className="btn out" disabled={busy || !assignee} onClick={() => act("assign", { assignee })}>Assign</button>
          <select value={level} onChange={(e) => setLevel(Number(e.target.value))}>{[2, 3, 4].filter((l) => l > i.level).map((l) => <option key={l} value={l}>Level {l}</option>)}</select>
          <button className="btn red" disabled={busy || i.level >= 4} onClick={() => act("escalate", { level })}>Escalate</button>
          {i.level > 1 && <button className="btn out" disabled={busy} onClick={() => act("deescalate", { level: i.level - 1 })}>Lower level</button>}
          <button className="btn" disabled={busy} onClick={() => act("resolve")}>Resolve</button>
          <button className="btn out" disabled={busy} onClick={() => act("false_alarm")}>False alarm</button>
          {!i.linkRevoked && <button className="btn out" disabled={busy} onClick={() => act("revoke_link")}>Revoke live link</button>}
        </div>
      </>}
      {closed && <><textarea placeholder="Follow-up note" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} style={{ width: "100%" }} />
        <button className="btn out" disabled={busy} onClick={() => act("note")}>Add note</button></>}
      <h4>Timeline</h4>
      <ul>{(d.events ?? []).map((e: any) => <li key={e.id}><small>{when(e.at)}</small> · <b>{e.type}</b>{e.to?.level ? ` → level ${e.to.level}` : ""}{e.by ? ` · ${e.by}` : ""}{e.reason ? ` · “${e.reason}”` : ""}</li>)}</ul>
      {i.purpose && <p><small>Purpose: {i.purpose}</small></p>}
    </>}
  </Drawer>;
}

function Trips() {
  const { admin } = useSession();
  const [rows, setRows] = useState<any[]>([]);
  const [cfg, setCfg] = useState<any>(null);
  const [sel, setSel] = useState<any>(null);
  const [reason, setReason] = useState("");
  const { busy, run, Msg } = useAction();
  const load = () => { callAdmin("admin_trips", {}).then((r) => setRows(r.trips ?? [])).catch(() => setRows([])); callAdmin("admin_trip_config", {}).then((r) => setCfg(r.config ?? null)).catch(() => setCfg(null)); };
  useEffect(load, []);
  const settle = async (action: "release" | "refund") => { if (await run("admin_trip_settle", { tripId: sel.id, action, reason }, action === "release" ? "Fare released to the driver." : "Refund sent to the passenger.")) { setSel(null); setReason(""); load(); } };
  return <>
    <Msg />
    <Panel title="Rides (people)" right={cfg && <Pill tone={cfg.enabled ? "ok" : "grey"}>{cfg.enabled ? `On: ${Object.keys(cfg.countries ?? {}).filter((c) => cfg.countries[c]).join(", ") || "no country"}` : "Off"}</Pill>}>
      <p><small>Priced from the published vehicle tariff (Tariffs page), paid by mobile money into escrow, released to the driver when the trip ends at the destination. Only ID-verified drivers with a matching vehicle and nothing else on board are offered trips.</small></p>
      <Table rows={rows} onRow={setSel} empty="No trips yet." cols={[
        { h: "Trip", r: (r) => r.id }, { h: "Status", r: (r) => <StatePill s={r.status} /> },
        { h: "Passenger", r: (r) => r.passengerName }, { h: "Driver", r: (r) => r.riderName ? `${r.riderName} · ${r.plate ?? ""}` : "—" },
        { h: "Route", r: (r) => <small>{r.pickup} → {r.dropoff} ({r.distanceKm} km)</small> },
        { h: "Fare", r: (r) => km(r.fareNgwee, r.currency) }, { h: "Escrow", r: (r) => r.escrowStatus ?? "—" },
        { h: "Flags", r: (r) => <>{r.issue && <Pill tone="red">issue</Pill>} {r.overdue && <Pill tone="warn">overdue</Pill>} {r.driverVerified && <Pill tone="ok">ID checked</Pill>}</> },
        { h: "Booked", r: (r) => when(r.createdAtMs) },
      ]} />
    </Panel>
    {sel && <Drawer title={`Trip ${sel.id}`} onClose={() => setSel(null)}>
      <p><StatePill s={sel.status} /> · {km(sel.fareNgwee, sel.currency)} · escrow {sel.escrowStatus ?? "—"}</p>
      {sel.issue && <div className="banner err">Reported: {sel.issue}</div>}
      {sel.escrowStatus === "HELD" && can(admin, "operations", "finance") && <>
        <textarea placeholder="Reason (kept on the trip and in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} style={{ width: "100%" }} />
        <div className="row" style={{ gap: 8 }}>
          {["IN_PROGRESS", "AWAITING_CONFIRMATION"].includes(sel.status) && <button className="btn" disabled={busy} onClick={() => settle("release")}>Release fare to driver</button>}
          <button className="btn red" disabled={busy} onClick={() => settle("refund")}>Refund passenger</button>
        </div>
      </>}
    </Drawer>}
  </>;
}

function Settings() {
  const { admin } = useSession();
  const sa = admin?.role === "super_admin", compliance = admin?.role === "compliance";
  const [cfg, setCfg] = useState<any>(null);
  const [trips, setTrips] = useState<any>(null);
  const [rideDefaults, setRideDefaults] = useState<Record<string, any[]>>({});
  const [confirm, setConfirm] = useState("");
  const [counselRef, setCounselRef] = useState("");
  const [cc, setCc] = useState("ZM");
  const { busy, run, Msg } = useAction();
  const load = () => { callAdmin("admin_guardian_config", {}).then((r) => setCfg(r.config ?? null)).catch(() => setCfg(null)); callAdmin("admin_trip_config", {}).then((r) => { setTrips(r.config ?? null); setRideDefaults(r.defaults ?? {}); }).catch(() => setTrips(null)); };
  useEffect(load, []);
  if (!cfg) return <Panel title="Guardian settings"><p>Loading…</p></Panel>;
  const set = (patch: any) => setCfg({ ...cfg, ...patch });
  const save = async (extra: Record<string, unknown> = {}) => { const r = await run("admin_guardian_config", { set: cfg, confirm, ...extra }, "Guardian settings saved."); if (r) { setConfirm(""); load(); } };
  const numbers: { label: string; number: string }[] = cfg.emergencyNumbers?.[cc] ?? [];
  const setNumbers = (list: { label: string; number: string }[]) => set({ emergencyNumbers: { ...cfg.emergencyNumbers, [cc]: list } });
  const sms = cfg.sms ?? {}, ret = cfg.retention ?? {};
  const NumIn = ({ k, v, on }: { k: string; v: number; on: (n: number) => void }) => <label>{k}<input type="number" value={v} disabled={!sa} onChange={(e) => on(Number(e.target.value))} /></label>;
  return <>
    <Msg />
    <Panel title="Switch" right={<Pill tone={cfg.enabled ? "ok" : "grey"}>{cfg.enabled ? "On" : "Off"}</Pill>}>
      <p><small>While off, every Guardian screen is hidden in the app and rider SOS works as before. Turning it on, or on for a country, is a production change: type TURN ON.</small></p>
      <label><input type="checkbox" checked={cfg.enabled} disabled={!sa} onChange={(e) => set({ enabled: e.target.checked })} /> Guardian on</label>
      <div>{["ZM", "ZW", "MW", "TZ", "KE", "BW", "NA", "MZ"].map((c) => <label key={c} style={{ marginRight: 12 }}><input type="checkbox" checked={cfg.countries?.[c] === true} disabled={!sa}
        onChange={(e) => set({ countries: { ...cfg.countries, [c]: e.target.checked } })} /> {c}</label>)}</div>
    </Panel>
    <Panel title="Emergency SMS caps (the platform pays)">
      <div className="grid4">
        <NumIn k="Per incident" v={sms.perIncident} on={(n) => set({ sms: { ...sms, perIncident: n } })} />
        <NumIn k="Per person per day" v={sms.perUserPerDay} on={(n) => set({ sms: { ...sms, perUserPerDay: n } })} />
        <NumIn k="Platform per day" v={sms.platformPerDay} on={(n) => set({ sms: { ...sms, platformPerDay: n } })} />
        <NumIn k="Contact codes per day" v={sms.otpPerContactPerDay} on={(n) => set({ sms: { ...sms, otpPerContactPerDay: n } })} />
      </div>
      <p><small>Messages over a cap are not sent; each one is recorded on the incident as "sms_cap" so staff can call instead.</small></p>
    </Panel>
    <Panel title="Emergency numbers by country" right={<select value={cc} onChange={(e) => setCc(e.target.value)}>{["ZM", "ZW", "MW", "TZ", "KE", "BW", "NA", "MZ"].map((c) => <option key={c}>{c}</option>)}</select>}>
      <p><small>Shown on the live tracking page, in SOS messages and on level 3–4 incidents. Enter only numbers you have confirmed for {cc}.</small></p>
      {numbers.map((n, k) => <div className="row" key={k} style={{ gap: 8 }}>
        <input value={n.label} disabled={!sa} onChange={(e) => setNumbers(numbers.map((x, j) => j === k ? { ...x, label: e.target.value } : x))} />
        <input value={n.number} disabled={!sa} onChange={(e) => setNumbers(numbers.map((x, j) => j === k ? { ...x, number: e.target.value } : x))} />
        {sa && <button className="link" onClick={() => setNumbers(numbers.filter((_, j) => j !== k))}>Remove</button>}
      </div>)}
      {sa && <button className="btn out" onClick={() => setNumbers([...numbers, { label: "", number: "" }])}>Add number</button>}
      {!numbers.length && <p>No numbers for {cc} yet. Guardian can't be switched on there until they're added.</p>}
    </Panel>
    <Panel title="Retention (Data Protection Act 2021)" right={<Pill tone={ret.confirmedAt ? "ok" : "warn"}>{ret.confirmedAt ? `Counsel: ${ret.counselRef}` : "Awaiting counsel"}</Pill>}>
      <div className="grid4">
        <label>Location kept after close (days)<input type="number" value={ret.locationDays} disabled={!(sa || compliance)} onChange={(e) => set({ retention: { ...ret, locationDays: Number(e.target.value) } })} /></label>
        <label>Evidence kept (days)<input type="number" value={ret.evidenceDays} disabled={!(sa || compliance)} onChange={(e) => set({ retention: { ...ret, evidenceDays: Number(e.target.value) } })} /></label>
      </div>
      <p><small>Nothing is deleted until a compliance admin records counsel's decision below. From then on, location is removed every night from incidents closed longer than the period above.</small></p>
      {(sa || compliance) && <div className="row" style={{ gap: 8 }}>
        <input placeholder="Counsel's reference (memo / opinion no.)" value={counselRef} onChange={(e) => setCounselRef(e.target.value)} />
        <button className="btn out" disabled={busy || counselRef.trim().length < 3} onClick={() => save({ confirmRetention: true, counselRef })}>Record counsel's decision</button>
      </div>}
    </Panel>
    {(sa || compliance) && <Panel title="Save">
      {sa && <input placeholder="Type TURN ON when switching Guardian on" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
      <button className="btn" disabled={busy} onClick={() => save()}>Save Guardian settings</button>
      {sa && <button className="btn out" disabled={busy} style={{ marginLeft: 8 }} onClick={() => run("admin_guardian_importRiderContacts", {}, "Rider emergency contacts imported (unverified; riders are asked to confirm).")}>Import rider emergency contacts</button>}
    </Panel>}
    {trips && <TripSettings cfg={trips} defaults={rideDefaults} sa={sa} onSaved={load} />}
  </>;
}

const RIDE_TIERS = [
  { id: "ordinary", label: "Ordinary", seats: 4, vehicle: "Car, SUV or van · Ordinary class or above" },
  { id: "comfort", label: "Comfort", seats: 6, vehicle: "Car, SUV or van · Comfort class or above" },
  { id: "luxury", label: "Luxury", seats: 4, vehicle: "Car or SUV · Luxury class" },
];
/** Example Zambia starting prices (kwacha) to edit before switching on: Ordinary < Comfort < Luxury. */
const SUGGESTED_ZM = [
  { id: "ordinary", label: "Ordinary", seats: 4, baseFee: 20, perKm: 7, minFee: 30, platformPct: 8, active: true },
  { id: "comfort", label: "Comfort", seats: 6, baseFee: 30, perKm: 10, minFee: 45, platformPct: 8, active: true },
  { id: "luxury", label: "Luxury", seats: 4, baseFee: 50, perKm: 14, minFee: 80, platformPct: 10, active: true },
];
const LEGACY: Record<string, string> = { saloon: "ordinary", suv: "comfort" };
/** Car types the passenger chooses on the booking screen (motorbikes never carry passengers), and which ride types each can serve. */
const CAR_TYPES = [
  { id: "Car", label: "Car", hint: "Saloon or hatchback", tiers: ["ordinary", "comfort", "luxury"] },
  { id: "SUV", label: "SUV", hint: "SUV or crossover, more room", tiers: ["ordinary", "comfort", "luxury"] },
  { id: "Van", label: "Minivan", hint: "Room for luggage", tiers: ["ordinary", "comfort"] },
];
/** Example car type prices (% of the ride type's price) to review before saving: not live until saved. */
const EXAMPLE_PCT = { Car: 100, SUV: 120, Van: 135 };

function TripSettings({ cfg: initial, defaults = {}, sa, onSaved }: { cfg: any; defaults?: Record<string, any[]>; sa: boolean; onSaved: () => void }) {
  const [cfg, setCfg] = useState<any>({ ...initial, rides: initial.rides ?? {}, areas: initial.areas ?? {}, vehiclePricePct: initial.vehiclePricePct ?? {} });
  const [cc, setCc] = useState("ZM");
  const [confirm, setConfirm] = useState("");
  const { busy, run, Msg } = useAction();
  const geo = useGeo();
  // Countries set up on the platform, plus any already switched on in this config.
  const COUNTRIES = [...new Set([...(geo.countries.length ? geo.countries.map((c) => c.code) : ["ZM"]), ...Object.keys(cfg.countries ?? {}).filter((k) => cfg.countries[k])])];
  const cname = (c: string) => geo.country(c)?.name ?? c;
  const list: any[] = (cfg.rides?.[cc] ?? []).filter((r: any) => r.id !== "bike"); // motorbike rides were removed (v7.40)
  const pct = (v: string): number => cfg.vehiclePricePct?.[cc]?.[v] ?? 100;
  const setPct = (v: string, n: number) => setCfg({ ...cfg, vehiclePricePct: { ...cfg.vehiclePricePct, [cc]: { ...(cfg.vehiclePricePct?.[cc] ?? {}), [v]: n } } });
  const pctBad = CAR_TYPES.some((t) => !(pct(t.id) >= 50 && pct(t.id) <= 300));
  const setList = (l: any[]) => setCfg({ ...cfg, rides: { ...cfg.rides, [cc]: l } });
  const row = (id: string) => list.find((r) => (LEGACY[r.id] ?? r.id) === id);
  const upd = (id: string, patch: any) => {
    const t = RIDE_TIERS.find((x) => x.id === id)!;
    const cur = row(id) ?? { id, label: t.label, seats: t.seats, baseFee: 0, perKm: 0, minFee: 0, platformPct: 8, active: true };
    const next = { ...cur, ...patch };
    setList(RIDE_TIERS.map((x) => (x.id === id ? next : row(x.id))).filter(Boolean));
  };
  const fare = (r: any, km: number) => Math.max(Number(r.minFee) || 0, (Number(r.baseFee) || 0) + km * (Number(r.perKm) || 0));
  const active = RIDE_TIERS.map((t) => row(t.id)).filter((r) => r && r.active !== false);
  const dflt: any[] = defaults[cc] ?? [];
  const usingDefaults = !active.length && dflt.length > 0;
  return <Panel title="Rides (people only)" right={<Pill tone={cfg.enabled ? "ok" : "grey"}>{cfg.enabled ? "On" : "Off"}</Pill>}>
    {usingDefaults && <p className="note"><b>Default prices in use.</b> No ride prices are saved for {cname(cc)}, so rides are priced from the vehicle tariff:{" "}
      {dflt.map((r) => `${r.label} K${r.baseFee} + K${r.perKm}/km (minimum K${r.minFee})`).join("; ")}. Switching rides on works with these.
      {sa && <> <button className="btn ghost" onClick={() => setList(dflt.map((r) => ({ ...r })))}>Copy them into the form to edit</button></>}</p>}
    <Msg />
    <p><small>Rides carry people, never goods (goods go by Parcels, priced from the vehicle tariff). Each ride type has its own price,
      paid by the passenger for the transport they choose. Motorbikes never carry passengers. Ordinary &lt; Comfort &lt; Luxury at every distance;
      the server refuses prices that break this. Drivers serve their approved class and the classes below it. Turning rides on is a production change and a financial feature: type TURN ON.</small></p>
    <label><input type="checkbox" checked={cfg.enabled} disabled={!sa} onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })} /> Rides on (master switch)</label>
    <p><small>Countries below are the default for the whole country. Switch individual provinces, cities and zones (territories) on or off under <b>Ride locations</b>; the most specific switch wins.</small></p>
    <div>{COUNTRIES.map((c) => <label key={c} style={{ marginRight: 12 }}><input type="checkbox" checked={cfg.countries?.[c] === true} disabled={!sa}
      onChange={(e) => setCfg({ ...cfg, countries: { ...cfg.countries, [c]: e.target.checked } })} /> {cname(c)}</label>)}</div>
    <div className="row" style={{ gap: 8, marginTop: 8 }}>
      <label>Prices for <select value={cc} onChange={(e) => setCc(e.target.value)}>{COUNTRIES.map((c) => <option key={c} value={c}>{cname(c)}</option>)}</select></label>
      <small>in {cc === "ZM" ? "kwacha" : "the country's currency"} (major units)</small>
      {sa && cc === "ZM" && !list.length && <button className="btn out" onClick={() => setList(SUGGESTED_ZM)}>Fill example starting prices</button>}
    </div>
    <div className="tablewrap"><table className="tbl"><thead><tr><th>Ride type</th><th>Driver vehicle</th><th>On</th><th>Seats</th><th>Base fee</th><th>Per km</th><th>Minimum</th><th>Platform %</th><th>3 km</th><th>10 km</th></tr></thead>
      <tbody>{RIDE_TIERS.map((t) => { const r = row(t.id); const on = !!r && r.active !== false;
        const num = (k: string) => <input type="number" step="0.5" style={{ width: 70 }} disabled={!sa || !on} value={r?.[k] ?? ""} onChange={(e) => upd(t.id, { [k]: Number(e.target.value) })} />;
        return <tr key={t.id}>
          <td>{t.label}</td><td>{t.vehicle}</td>
          <td><input type="checkbox" checked={on} disabled={!sa} onChange={(e) => upd(t.id, { active: e.target.checked })} /></td>
          <td>{num("seats")}</td><td>{num("baseFee")}</td><td>{num("perKm")}</td><td>{num("minFee")}</td><td>{num("platformPct")}</td>
          <td>{on ? fare(r, 3).toFixed(2) : "—"}</td><td>{on ? fare(r, 10).toFixed(2) : "—"}</td>
        </tr>; })}</tbody></table></div>
    {active.slice(1).some((r, i) => fare(r, 3) <= fare(active[i], 3) || fare(r, 10) <= fare(active[i], 10)) &&
      <p style={{ color: "#b91c1c" }}><small>Each type must cost more than the one above it. Raise the dearer type's prices.</small></p>}
    <h4 style={{ marginTop: 16 }}>Car types and their prices in {cname(cc)}</h4>
    <p><small>The passenger chooses the car type on the booking screen (only when booking a ride), with its picture, pickup time and its own fare.
      A car type's price is a % of the ride type's price: Car 100% = the prices above; SUV 120% = a fifth dearer. Base fee, per-km rate and minimum all scale.
      Only car types switched on for passengers under Mobility → Rules are offered. 50–300%. Changing these changes live fares: check the preview before saving.</small></p>
    {sa && !Object.keys(cfg.vehiclePricePct?.[cc] ?? {}).length && <button className="btn out" onClick={() => setCfg({ ...cfg, vehiclePricePct: { ...cfg.vehiclePricePct, [cc]: { ...EXAMPLE_PCT } } })}>Fill example car type prices</button>}
    <div className="tablewrap"><table className="tbl"><thead><tr><th>Car type</th><th>Description</th><th>% of ride price</th>{RIDE_TIERS.map((t) => <th key={t.id}>{t.label} · 10 km</th>)}</tr></thead>
      <tbody>{CAR_TYPES.map((v) => <tr key={v.id}>
        <td><b>{v.label}</b></td><td><small>{v.hint}</small></td>
        <td><input type="number" step="5" min={50} max={300} style={{ width: 70 }} disabled={!sa} value={pct(v.id)} onChange={(e) => setPct(v.id, Number(e.target.value))} aria-label={`${v.label} price %`} /></td>
        {RIDE_TIERS.map((t) => { const r = row(t.id); const on = !!r && r.active !== false && v.tiers.includes(t.id);
          return <td key={t.id}>{on ? (fare(r, 10) * pct(v.id) / 100).toFixed(2) : "—"}</td>; })}
      </tr>)}</tbody></table></div>
    {pctBad && <p style={{ color: "#b91c1c" }}><small>Each car type must be 50–300% of the ride type's price.</small></p>}
    {sa && <><div className="grid4">
        <label>Driver search (min)<input type="number" value={cfg.maxSearchMin} onChange={(e) => setCfg({ ...cfg, maxSearchMin: Number(e.target.value) })} /></label>
        <label>Pickup radius (m)<input type="number" value={cfg.arriveRadiusM} onChange={(e) => setCfg({ ...cfg, arriveRadiusM: Number(e.target.value) })} /></label>
        <label>Drop-off radius (m)<input type="number" value={cfg.endRadiusM} onChange={(e) => setCfg({ ...cfg, endRadiusM: Number(e.target.value) })} /></label>
        <label>Passenger confirms within (h)<input type="number" value={cfg.confirmHours} onChange={(e) => setCfg({ ...cfg, confirmHours: Number(e.target.value) })} /></label>
      </div>
      <input placeholder="Type TURN ON when switching rides on" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      <button className="btn" disabled={busy} onClick={async () => { const { categories, ...set } = cfg; if (await run("admin_trip_config", { set, confirm }, "Ride settings saved.")) { setConfirm(""); onSaved(); } }}>Save ride settings</button></>}
  </Panel>;
}

/**
 * Book a Ride by location: switch rides on or off per country, province, city or zone (territory). The most specific
 * explicit switch wins; "Default" means the area follows its parent. Users see Book a Ride only when the place they
 * registered is on; anywhere off, the app says it's unavailable and offers "Tell us you want rides here" (demand below).
 */
function RideAreas() {
  const { admin } = useSession();
  const sa = admin?.role === "super_admin";
  const [cfg, setCfg] = useState<any>(null);
  const [tree, setTree] = useState<any>(null);
  const [demand, setDemand] = useState<any>(null);
  const [q, setQ] = useState("");
  const [confirm, setConfirm] = useState("");
  const { busy, run, Msg } = useAction();
  const load = () => {
    callAdmin("admin_trip_config", {}).then((r) => setCfg(r.config ?? null)).catch(() => setCfg(null));
    callAdmin("admin_ride_areas", {}).then(setTree).catch(() => setTree({ provinces: [], cities: [], zones: [] }));
    callAdmin("admin_ride_demand", {}).then(setDemand).catch(() => setDemand({ rows: [], totalUsers: 0 }));
  };
  useEffect(load, []);
  const areas: Record<string, boolean> = cfg?.areas ?? {};
  const setArea = (k: string, v: "on" | "off" | "default") => {
    const next = { ...areas }; if (v === "default") delete next[k]; else next[k] = v === "on";
    setCfg({ ...cfg, areas: next });
  };
  const effective = (chain: string[]) => {
    if (!cfg?.enabled) return false;
    for (const k of chain) if (typeof areas[k] === "boolean") return areas[k];
    const cc = chain.find((k) => k.startsWith("country:"))?.slice(8);
    return !!cc && cfg.countries?.[cc] === true;
  };
  const rows = (() => {
    if (!tree) return [];
    const prov = new Map<string, any>(tree.provinces.map((p: any) => [p.key, p]));
    const city = new Map<string, any>(tree.cities.map((c: any) => [c.key, c]));
    const chainOf = (k: string): string[] => {
      const z = tree.zones.find((x: any) => x.key === k);
      const c = city.get(z ? z.parent : k), p = prov.get(c?.parent);
      return [k, z?.parent, c?.parent, `country:${p?.countryCode ?? "ZM"}`].filter((x, i, a): x is string => !!x && a.indexOf(x) === i);
    };
    const all = [
      ...["ZM", "ZW", "MW", "TZ", "KE"].map((cc) => ({ key: `country:${cc}`, name: cc, kind: "Country", depth: 0, chain: [`country:${cc}`] })),
      ...tree.provinces.map((p: any) => ({ key: p.key, name: p.name, kind: "Province", depth: 1, chain: [p.key, `country:${p.countryCode ?? "ZM"}`] })),
      ...tree.cities.map((c: any) => ({ key: c.key, name: c.name, kind: "City", depth: 2, chain: chainOf(c.key) })),
      ...tree.zones.map((z: any) => ({ key: z.key, name: `${z.name} · ${city.get(z.parent)?.name ?? ""}`, kind: "Zone / territory", depth: 3, chain: chainOf(z.key) })),
    ];
    const f = q.trim().toLowerCase();
    return all.filter((r) => !f || r.name.toLowerCase().includes(f) || typeof areas[r.key] === "boolean").slice(0, 400);
  })();
  if (!cfg) return <Panel title="Ride locations"><p>Loading…</p></Panel>;
  const sel = (k: string) => (typeof areas[k] === "boolean" ? (areas[k] ? "on" : "off") : "default");
  return <>
    <Msg />
    <Panel title="Where Book a Ride is on" right={<Pill tone={cfg.enabled ? "ok" : "grey"}>{cfg.enabled ? "Master switch on" : "Master switch off"}</Pill>}>
      <p><small>On: users registered here see Book a Ride and can book from here. Off: hidden for users registered here; anyone here sees
        "not available here" and can register demand. Default: follows the area above it (zone → city → province → country).
        Switching any area on is a production change: type TURN ON. Ride prices for the area's country must be set first.</small></p>
      <input placeholder="Search provinces, cities, zones…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320 }} />
      <div className="tablewrap"><table className="tbl"><thead><tr><th>Area</th><th>Level</th><th>Switch</th><th>Result</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.key}>
          <td style={{ paddingLeft: 8 + r.depth * 14 }}>{r.name}</td><td>{r.kind}</td>
          <td><select value={sel(r.key)} disabled={!sa} onChange={(e) => setArea(r.key, e.target.value as any)}>
            <option value="default">Default</option><option value="on">On</option><option value="off">Off</option></select></td>
          <td><Pill tone={effective(r.chain) ? "ok" : "grey"}>{effective(r.chain) ? "Available" : "Not available"}</Pill></td>
        </tr>)}</tbody></table></div>
      {sa && <div className="row" style={{ gap: 8, marginTop: 8 }}>
        <input placeholder="Type TURN ON when switching an area on" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_trip_config", { set: { areas }, confirm }, "Ride locations saved.")) { setConfirm(""); load(); } }}>Save locations</button>
      </div>}
    </Panel>
    <Panel title="Demand for rides where they're off" right={<Pill tone="info">{demand?.totalUsers ?? 0} people asked</Pill>}>
      <p><small>From "Tell us you want rides here" in the app. One count per person per area (repeat taps within a day aren't counted).
        Use it to decide where to switch rides on next.</small></p>
      <Table rows={(demand?.rows ?? []).map((x: any) => ({ ...x, id: x.areaKey }))} empty="No requests yet." cols={[
        { h: "Area", r: (x: any) => x.label ?? x.areaKey },
        { h: "Country", r: (x: any) => x.countryCode },
        { h: "People", r: (x: any) => x.uniqueUsers },
        { h: "Requests", r: (x: any) => x.requests },
        { h: "By role", r: (x: any) => Object.entries(x.byRole ?? {}).map(([k, v]) => `${k.toLowerCase()} ${v}`).join(", ") },
        { h: "Last", r: (x: any) => (x.lastAtMs ? when(x.lastAtMs) : "—") },
        { h: "Rides now", r: (x: any) => <Pill tone={x.onNow ? "ok" : "grey"}>{x.onNow ? "On" : "Off"}</Pill> },
      ]} />
    </Panel>
  </>;
}
