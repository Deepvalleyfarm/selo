import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { km, when } from "../lib/format";
import { can, useSession } from "../lib/session";
import { Drawer, Kpi, Page, Panel, Pill, StatePill, Table, useAction } from "../lib/ui";

/**
 * Safety Command Centre (SelonaChipa Guardian): every SOS, silent SOS, distress-PIN sign-in, trip SOS and trip check-in
 * from every role, most severe first. Area-limited admins see only their area. Staff actions are server-checked,
 * need a reason, go on the incident's timeline and into the audit log.
 * Also: Guardian settings (switch, SMS caps, retention, emergency numbers) and passenger trips.
 */
type Tab = "incidents" | "trips" | "settings";
const KIND: Record<string, string> = { sos: "SOS", silent_sos: "Silent SOS", distress_pin: "Distress PIN", share: "Shared location", trip_sos: "Trip SOS", journey_check: "Trip check-in" };
const LEVEL_TONE: Record<number, "grey" | "warn" | "red" | "info"> = { 1: "info", 2: "warn", 3: "red", 4: "red" };
const maps = (lat: number, lng: number) => `https://maps.google.com/?q=${Number(lat).toFixed(6)},${Number(lng).toFixed(6)}`;

export default function Safety() {
  const [tab, setTab] = useState<Tab>("incidents");
  return <Page title="Safety Command Centre" sub="Guardian incidents from every role · call the person first, then their contacts · escalate with a reason">
    <div className="tabs">
      {(["incidents", "trips", "settings"] as Tab[]).map((t) => <button key={t} className={`tab ${tab === t ? "on" : ""}`} onClick={() => setTab(t)}>
        {t === "incidents" ? "Incidents" : t === "trips" ? "Passenger trips" : "Guardian settings"}</button>)}
    </div>
    {tab === "incidents" && <Incidents />}
    {tab === "trips" && <Trips />}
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
    <Panel title="Passenger trips" right={cfg && <Pill tone={cfg.enabled ? "ok" : "grey"}>{cfg.enabled ? `On: ${Object.keys(cfg.countries ?? {}).filter((c) => cfg.countries[c]).join(", ") || "no country"}` : "Off"}</Pill>}>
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
  const [confirm, setConfirm] = useState("");
  const [counselRef, setCounselRef] = useState("");
  const [cc, setCc] = useState("ZM");
  const { busy, run, Msg } = useAction();
  const load = () => { callAdmin("admin_guardian_config", {}).then((r) => setCfg(r.config ?? null)).catch(() => setCfg(null)); callAdmin("admin_trip_config", {}).then((r) => setTrips(r.config ?? null)).catch(() => setTrips(null)); };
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
    {trips && <TripSettings cfg={trips} sa={sa} onSaved={load} />}
  </>;
}

function TripSettings({ cfg: initial, sa, onSaved }: { cfg: any; sa: boolean; onSaved: () => void }) {
  const [cfg, setCfg] = useState<any>(initial);
  const [confirm, setConfirm] = useState("");
  const { busy, run, Msg } = useAction();
  const cats: { id: string; seats: number }[] = cfg.categories ?? [];
  return <Panel title="Passenger trips" right={<Pill tone={cfg.enabled ? "ok" : "grey"}>{cfg.enabled ? "On" : "Off"}</Pill>}>
    <Msg />
    <p><small>Trips use the published vehicle tariff. Choose which tariff categories carry passengers and how many seats. Turning trips on is a production change and a financial feature: type TURN ON.</small></p>
    <label><input type="checkbox" checked={cfg.enabled} disabled={!sa} onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })} /> Passenger trips on</label>
    <div>{["ZM", "ZW", "MW", "TZ", "KE"].map((c) => <label key={c} style={{ marginRight: 12 }}><input type="checkbox" checked={cfg.countries?.[c] === true} disabled={!sa}
      onChange={(e) => setCfg({ ...cfg, countries: { ...cfg.countries, [c]: e.target.checked } })} /> {c}</label>)}</div>
    {cats.map((c, k) => <div className="row" key={k} style={{ gap: 8 }}>
      <input value={c.id} disabled={!sa} onChange={(e) => setCfg({ ...cfg, categories: cats.map((x, j) => j === k ? { ...x, id: e.target.value } : x) })} />
      <label>Seats<input type="number" value={c.seats} disabled={!sa} onChange={(e) => setCfg({ ...cfg, categories: cats.map((x, j) => j === k ? { ...x, seats: Number(e.target.value) } : x) })} /></label>
      {sa && <button className="link" onClick={() => setCfg({ ...cfg, categories: cats.filter((_, j) => j !== k) })}>Remove</button>}
    </div>)}
    {sa && <><button className="btn out" onClick={() => setCfg({ ...cfg, categories: [...cats, { id: "", seats: 1 }] })}>Add category</button>
      <div className="grid4">
        <label>Driver search (min)<input type="number" value={cfg.maxSearchMin} onChange={(e) => setCfg({ ...cfg, maxSearchMin: Number(e.target.value) })} /></label>
        <label>Pickup radius (m)<input type="number" value={cfg.arriveRadiusM} onChange={(e) => setCfg({ ...cfg, arriveRadiusM: Number(e.target.value) })} /></label>
        <label>Drop-off radius (m)<input type="number" value={cfg.endRadiusM} onChange={(e) => setCfg({ ...cfg, endRadiusM: Number(e.target.value) })} /></label>
        <label>Passenger confirms within (h)<input type="number" value={cfg.confirmHours} onChange={(e) => setCfg({ ...cfg, confirmHours: Number(e.target.value) })} /></label>
      </div>
      <input placeholder="Type TURN ON when switching trips on" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_trip_config", { set: cfg, confirm }, "Passenger trip settings saved.")) { setConfirm(""); onSaved(); } }}>Save trip settings</button></>}
  </Panel>;
}
