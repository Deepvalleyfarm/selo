import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { Panel, Table, useAction } from "../lib/ui";

const K = (n?: number) => `K ${((n ?? 0) / 100).toLocaleString("en-ZM", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (ms?: number | null) => (ms ? new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const ngwee = (k: string) => Math.round(Number(k || 0) * 100);
const kwacha = (n?: number) => (n ? String(n / 100) : "");

/**
 * Inter-town logistics configuration (Logistics Phase 6): hubs, transport operators, line-haul routes and the service
 * switch. Off until SeloNaChipa names its first operator: routes start as drafts and nothing is bookable until an
 * active operator, two active hubs and an active route exist and the service is switched on.
 */
export function IntertownPanel({ ops, fin }: { ops: boolean; fin: boolean }) {
  const [d, setD] = useState<any>(null), [hub, setHub] = useState<any>(null), [op, setOp] = useState<any>(null), [rt, setRt] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_intertownOverview", {}).then(setD).catch(() => setD(null));
  useEffect(() => { load(); }, []);
  if (!d) return <Panel title="Inter-town logistics"><div className="empty">Loading…</div></Panel>;
  const hubName = (id: string) => d.hubs.find((h: any) => h.hubId === id)?.name ?? id;
  const opName = (id: string) => d.operators.find((o: any) => o.operatorId === id)?.name ?? id;
  const save = async (fn: string, body: any, ok: string, close: () => void) => { if (await run(fn, body, ok)) { close(); load(); } };
  return <>
    <Panel title="Inter-town logistics" right={ops && <button className={`btn sm ${d.enabled ? "out danger" : ""}`} disabled={busy}
      onClick={async () => { if (!confirm(d.enabled ? "Stop new inter-town bookings? Parcels already moving continue." : "Open inter-town bookings to customers on active routes?")) return; await run("admin_intertownToggle", { enabled: !d.enabled }, "Saved."); load(); }}>
      {d.enabled ? "Switch off" : "Switch on"}</button>}>
      <Msg />
      <p className={d.enabled ? "" : "mute"}>{d.enabled ? "On: customers can book active routes." : "Off (configuration only). Set up hubs, an operator and a route; a route starts as a draft. Switch on once the first operator is confirmed."}</p>
      <div className="kpis">{[["Hubs", d.hubs.filter((h: any) => h.status === "active").length], ["Operators", d.operators.filter((o: any) => o.status === "active").length],
        ["Active routes", d.routes.filter((r: any) => r.status === "active").length], ["Manifests open", d.manifests.filter((m: any) => m.status !== "CLOSED").length], ["Exceptions", d.exceptions.length]]
        .map(([l, v]) => <div className="kpi" key={l as string}><span>{l}</span><b>{v}</b></div>)}</div>
    </Panel>
    <Panel title="Hubs" right={ops && <button className="btn sm" onClick={() => setHub({ name: "", lat: "", lng: "", address: "", phone: "", hours: "", staffPhones: "", status: "inactive" })}>Add hub</button>}>
      {hub && <div className="card stack">
        <div className="grid3"><label>Name<input value={hub.name} onChange={(e) => setHub({ ...hub, name: e.target.value })} /></label>
          <label>Location (lat, lng)<input value={hub.lat && hub.lng ? `${hub.lat}, ${hub.lng}` : hub.loc ?? ""} placeholder="-12.965, 28.635" onChange={(e) => { const [a, b] = e.target.value.split(",").map((x) => x.trim()); setHub({ ...hub, loc: e.target.value, lat: a, lng: b }); }} /></label>
          <label>Address<input value={hub.address} onChange={(e) => setHub({ ...hub, address: e.target.value })} /></label>
          <label>Phone<input value={hub.phone ?? ""} onChange={(e) => setHub({ ...hub, phone: e.target.value })} /></label><label>Hours<input value={hub.hours ?? ""} onChange={(e) => setHub({ ...hub, hours: e.target.value })} /></label>
          <label>Status<select value={hub.status} onChange={(e) => setHub({ ...hub, status: e.target.value })}><option value="inactive">inactive</option><option value="active">active</option></select></label></div>
        <label>Hub staff — SeloNaChipa phone numbers, comma separated<input value={hub.staffPhones} onChange={(e) => setHub({ ...hub, staffPhones: e.target.value })} placeholder="0977…, 0966…" /></label>
        {hub.staffUids?.length ? <span className="mute">{hub.staffUids.length} staff already on the hub are kept.</span> : null}
        <div className="row"><button className="btn sm" disabled={busy} onClick={() => save("admin_hubSave", { ...hub, lat: Number(hub.lat), lng: Number(hub.lng), staffPhones: String(hub.staffPhones).split(",") }, "Hub saved.", () => setHub(null))}>Save</button>
          <button className="btn out sm" onClick={() => setHub(null)}>Cancel</button></div></div>}
      <Table<any> rows={d.hubs.map((h: any) => ({ ...h, id: h.hubId }))} empty="No hubs yet." cols={[
        { h: "Hub", r: (h) => <><b>{h.name}</b><div className="mute">{h.address} · {h.city}</div></> }, { h: "Staff", r: (h) => (h.staffUids ?? []).length }, { h: "Hours", r: (h) => h.hours },
        { h: "Status", r: (h) => h.status }, { h: "", r: (h) => ops && <button className="link" onClick={() => setHub({ ...h, staffPhones: "" })}>Edit</button> }]} />
    </Panel>
    <Panel title="Transport operators" right={ops && <button className="btn sm" onClick={() => setOp({ name: "", contactName: "", phone: "", payoutWallet: "", registrationNo: "", vehicles: "", staffPhones: "", status: "pending" })}>Add operator</button>}>
      {op && <div className="card stack"><div className="grid3">
        <label>Company name<input value={op.name} onChange={(e) => setOp({ ...op, name: e.target.value })} /></label><label>Registration no.<input value={op.registrationNo ?? ""} onChange={(e) => setOp({ ...op, registrationNo: e.target.value })} /></label>
        <label>Contact person<input value={op.contactName ?? ""} onChange={(e) => setOp({ ...op, contactName: e.target.value })} /></label><label>Phone<input value={op.phone ?? ""} onChange={(e) => setOp({ ...op, phone: e.target.value })} /></label>
        <label>Payout mobile money wallet<input value={op.payoutWallet ?? ""} onChange={(e) => setOp({ ...op, payoutWallet: e.target.value })} /></label>
        <label>Status<select value={op.status} onChange={(e) => setOp({ ...op, status: e.target.value })}>{["pending", "active", "suspended"].map((s) => <option key={s}>{s}</option>)}</select></label></div>
        <label>Vehicles — plate:type:capacity kg, comma separated<input value={typeof op.vehicles === "string" ? op.vehicles : (op.vehicles ?? []).map((v: any) => `${v.plate}:${v.type}:${v.capacityKg}`).join(", ")} onChange={(e) => setOp({ ...op, vehicles: e.target.value })} placeholder="ABC 1234:Truck:3000" /></label>
        <label>Operator staff who can open manifests — phone numbers<input value={op.staffPhones} onChange={(e) => setOp({ ...op, staffPhones: e.target.value })} /></label>
        <div className="row"><button className="btn sm" disabled={busy} onClick={() => save("admin_operatorSave", { ...op, staffPhones: String(op.staffPhones).split(","),
          vehicles: (typeof op.vehicles === "string" ? op.vehicles.split(",").filter((x: string) => x.trim()).map((x: string) => { const [plate, type, cap] = x.split(":").map((y) => y.trim()); return { plate, type, capacityKg: Number(cap) }; }) : op.vehicles) },
          "Operator saved.", () => setOp(null))}>Save</button><button className="btn out sm" onClick={() => setOp(null)}>Cancel</button></div></div>}
      <Table<any> rows={d.operators.map((o: any) => ({ ...o, id: o.operatorId }))} empty="No operators yet. Add one once SeloNaChipa names it." cols={[
        { h: "Operator", r: (o) => <><b>{o.name}</b><div className="mute">{o.contactName} · {o.phone}</div></> }, { h: "Vehicles", r: (o) => (o.vehicles ?? []).length },
        { h: "Earned", r: (o) => K(o.earnedNgwee) }, { h: "Balance", r: (o) => K(o.balanceNgwee) }, { h: "Paid out", r: (o) => K(o.paidOutNgwee) }, { h: "Status", r: (o) => o.status },
        { h: "", r: (o) => <div className="row">{ops && <button className="link" onClick={() => setOp({ ...o, staffPhones: "" })}>Edit</button>}
          {fin && (o.balanceNgwee ?? 0) > 0 && <button className="link" onClick={async () => { if (confirm(`Pay ${K(o.balanceNgwee)} to ${o.payoutWallet}?`)) { await run("admin_operatorPayout", { operatorId: o.operatorId }, "Payout sent."); load(); } }}>Pay out</button>}</div> }]} />
    </Panel>
    <Panel title="Line-haul routes" right={ops && <button className="btn sm" disabled={d.hubs.length < 2 || !d.operators.length}
      onClick={() => setRt({ originHubId: "", destHubId: "", operatorId: "", base: "", perKg: "", operatorSharePct: "70", transitHours: "", schedule: "", status: "draft" })}>Add route</button>}>
      {rt && <div className="card stack"><div className="grid3">
        <label>From hub<select value={rt.originHubId} onChange={(e) => setRt({ ...rt, originHubId: e.target.value })}><option value="">Choose…</option>{d.hubs.map((h: any) => <option key={h.hubId} value={h.hubId}>{h.name}</option>)}</select></label>
        <label>To hub<select value={rt.destHubId} onChange={(e) => setRt({ ...rt, destHubId: e.target.value })}><option value="">Choose…</option>{d.hubs.map((h: any) => <option key={h.hubId} value={h.hubId}>{h.name}</option>)}</select></label>
        <label>Operator<select value={rt.operatorId} onChange={(e) => setRt({ ...rt, operatorId: e.target.value })}><option value="">Choose…</option>{d.operators.map((o: any) => <option key={o.operatorId} value={o.operatorId}>{o.name}</option>)}</select></label>
        <label>Base price (K)<input inputMode="decimal" value={rt.base} onChange={(e) => setRt({ ...rt, base: e.target.value })} /></label>
        <label>Per kg (K, × the weight band's maximum)<input inputMode="decimal" value={rt.perKg} onChange={(e) => setRt({ ...rt, perKg: e.target.value })} /></label>
        <label>Operator's share (%)<input inputMode="decimal" value={rt.operatorSharePct} onChange={(e) => setRt({ ...rt, operatorSharePct: e.target.value })} /></label>
        <label>Transit time (hours)<input inputMode="decimal" value={rt.transitHours} onChange={(e) => setRt({ ...rt, transitHours: e.target.value })} /></label>
        <label>Departures<input value={rt.schedule} onChange={(e) => setRt({ ...rt, schedule: e.target.value })} placeholder="Mon, Wed, Fri 07:00" /></label>
        <label>Status<select value={rt.status} onChange={(e) => setRt({ ...rt, status: e.target.value })}>{["draft", "active", "suspended"].map((s) => <option key={s}>{s}</option>)}</select></label></div>
        <p className="mute">Customer price = first-mile delivery + this line-haul + last-mile delivery + the usual service fee. The operator's share is paid when the manifest is closed with the parcel received.</p>
        <div className="row"><button className="btn sm" disabled={busy} onClick={() => save("admin_routeSave", { ...rt, baseNgwee: ngwee(rt.base), perKgNgwee: ngwee(rt.perKg), operatorSharePct: Number(rt.operatorSharePct), transitHours: Number(rt.transitHours) },
          "Route saved.", () => setRt(null))}>Save</button><button className="btn out sm" onClick={() => setRt(null)}>Cancel</button></div></div>}
      <Table<any> rows={d.routes.map((r: any) => ({ ...r, id: r.routeId }))} empty="No routes yet." cols={[
        { h: "Route", r: (r) => <><b>{hubName(r.originHubId)} → {hubName(r.destHubId)}</b><div className="mute">{r.schedule}</div></> }, { h: "Operator", r: (r) => opName(r.operatorId) },
        { h: "Price", r: (r) => `${K(r.baseNgwee)} + ${K(r.perKgNgwee)}/kg` }, { h: "Operator share", r: (r) => `${r.operatorSharePct}%` }, { h: "Transit", r: (r) => `${r.transitHours} h` }, { h: "Status", r: (r) => r.status },
        { h: "", r: (r) => ops && <button className="link" onClick={() => setRt({ ...r, base: kwacha(r.baseNgwee), perKg: kwacha(r.perKgNgwee), operatorSharePct: String(r.operatorSharePct), transitHours: String(r.transitHours) })}>Edit</button> }]} />
    </Panel>
    <Panel title="Manifests and exceptions">
      <Table<any> rows={d.manifests.map((m: any) => ({ ...m, id: m.manifestId }))} empty="No manifests yet." cols={[
        { h: "Manifest", r: (m) => m.manifestId }, { h: "Route", r: (m) => { const r = d.routes.find((x: any) => x.routeId === m.routeId); return r ? `${hubName(r.originHubId)} → ${hubName(r.destHubId)}` : m.routeId; } },
        { h: "Operator", r: (m) => opName(m.operatorId) }, { h: "Parcels", r: (m) => `${m.received}/${m.parcels}` }, { h: "Status", r: (m) => m.status.toLowerCase() },
        { h: "Departed", r: (m) => when(m.departedAt) }, { h: "Closed", r: (m) => when(m.closedAt) },
        { h: "Reconciliation", r: (m) => m.reconciliation ? <span className={m.reconciliation.missing.length ? "bad" : ""}>{m.reconciliation.missing.length} missing · {m.reconciliation.damaged.length} damaged</span> : "" }]} />
      {d.exceptions.length > 0 && <><h4>Open exceptions</h4><Table<any> rows={d.exceptions.map((x: any) => ({ ...x, id: x.parcelId }))} cols={[
        { h: "Parcel", r: (x) => x.parcelId }, { h: "Problem", r: (x) => <span className="bad">{x.exception}</span> }, { h: "Status", r: (x) => x.status }, { h: "Manifest", r: (x) => x.manifestId },
        { h: "", r: (x) => ops && <div className="row">{[["found", "Found"], ["lost", "Lost (dispute)"], ["accept_damage", "Accept damage"]].map(([o, l]) =>
          <button key={o} className="link" onClick={async () => { const reason = prompt("What happened? (audited)"); if (!reason) return; await run("admin_intertownResolve", { parcelId: x.parcelId, outcome: o, reason }, "Resolved."); load(); }}>{l}</button>)}</div> }]} /></>}
    </Panel>
  </>;
}
