import { useState } from "react";
import { call, type BranchRow } from "../api";
import type { Ctx } from "../main";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** Branches: hours, open/closed, kitchen stations and preparation time. Head office opens new branches. */
export function Branches({ orgId, detail, perms, headOffice, reload }: Ctx) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const mine = headOffice ? detail.branches : detail.branches.filter((b) => detail.me.branchIds.includes(b.branchId));
  const run = async (name: string, data: Record<string, unknown>, ok: string) => {
    setMsg(null);
    try { await call(name, { orgId, ...data }); setMsg({ ok: true, text: ok }); reload(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  return <>
    <h2>Branches</h2>
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    {mine.map((b) => <BranchCard key={b.branchId} b={b} canEdit={perms.has("branches.manage")} run={run} />)}
    {headOffice && perms.has("branches.manage") && <NewBranch brands={detail.brands} run={run} />}
  </>;
}

function BranchCard({ b, canEdit, run }: { b: BranchRow; canEdit: boolean; run: (n: string, d: Record<string, unknown>, ok: string) => Promise<void> }) {
  const [hours, setHours] = useState(b.hours ?? {});
  const [stations, setStations] = useState((b.stations ?? ["Kitchen"]).join(", "));
  const [prep, setPrep] = useState(String(b.prepMinutes ?? 20));
  return <div className="card">
    <div className="row between"><h3>{b.name}</h3><span className={`pill ${b.status}`}>{b.status === "active" ? "Open" : "Closed"}</span></div>
    <p className="small mute">{[b.address, b.city].filter(Boolean).join(", ")} · {(b.serviceModes ?? []).join(" and ")}</p>
    <table className="tbl week-hours"><tbody>{DAYS.map((d) => { const h = hours[d]; return <tr key={d}><td>{d}</td>
      <td>{h ? <><input type="time" disabled={!canEdit} value={h.open} onChange={(e) => setHours({ ...hours, [d]: { ...h, open: e.target.value } })} /> – <input type="time" disabled={!canEdit} value={h.close} onChange={(e) => setHours({ ...hours, [d]: { ...h, close: e.target.value } })} /></> : <span className="mute">Closed</span>}</td>
      <td>{canEdit && <button className="link" onClick={() => setHours({ ...hours, [d]: h ? null : { open: "08:00", close: "21:00" } })}>{h ? "Close this day" : "Open this day"}</button>}</td></tr>; })}</tbody></table>
    {canEdit && <div className="row">
      <button className="btn sm" onClick={() => run("branch_upsert", { branchId: b.branchId, brandId: b.brandId, name: b.name, address: b.address, city: b.city, serviceModes: b.serviceModes, hours, status: b.status }, "Hours saved.")}>Save hours</button>
      <button className="btn out sm" onClick={() => run("branch_upsert", { branchId: b.branchId, brandId: b.brandId, name: b.name, address: b.address, city: b.city, serviceModes: b.serviceModes, hours, status: b.status === "active" ? "closed" : "active" }, b.status === "active" ? "Branch closed to new orders." : "Branch open.")}>{b.status === "active" ? "Close branch" : "Open branch"}</button>
    </div>}
    <h4>Kitchen</h4>
    <div className="row"><label>Stations (comma-separated)<input disabled={!canEdit} value={stations} onChange={(e) => setStations(e.target.value)} placeholder="Grill, Fryer, Drinks" /></label>
      <label>Preparation time (min)<input className="tiny" disabled={!canEdit} inputMode="numeric" value={prep} onChange={(e) => setPrep(e.target.value.replace(/\D/g, ""))} /></label>
      {canEdit && <button className="btn sm" onClick={() => run("merchant_stations", { branchId: b.branchId, stations: stations.split(",").map((s) => s.trim()).filter(Boolean), prepMinutes: Number(prep) }, "Kitchen settings saved.")}>Save kitchen</button>}</div>
  </div>;
}

function NewBranch({ brands, run }: { brands: { brandId: string; name: string }[]; run: (n: string, d: Record<string, unknown>, ok: string) => Promise<void> }) {
  const [f, setF] = useState({ name: "", address: "", city: "", brandId: brands[0]?.brandId ?? "", delivery: true, collection: true });
  return <div className="card"><h3>Open a new branch</h3>
    <div className="grid3">
      <label>Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Woodlands" /></label>
      <label>Address<input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
      <label>Town<input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></label>
      {brands.length > 1 && <label>Brand<select value={f.brandId} onChange={(e) => setF({ ...f, brandId: e.target.value })}>{brands.map((b) => <option key={b.brandId} value={b.brandId}>{b.name}</option>)}</select></label>}
      <label className="inline"><input type="checkbox" checked={f.delivery} onChange={(e) => setF({ ...f, delivery: e.target.checked })} /> Delivery</label>
      <label className="inline"><input type="checkbox" checked={f.collection} onChange={(e) => setF({ ...f, collection: e.target.checked })} /> Collection</label>
    </div>
    <button className="btn" onClick={() => run("branch_upsert", { name: f.name, address: f.address, city: f.city, brandId: f.brandId,
      serviceModes: [f.delivery && "delivery", f.collection && "collection"].filter(Boolean), hours: Object.fromEntries(DAYS.map((d) => [d, { open: "08:00", close: "21:00" }])) }, "Branch opened. Set its hours and stations below.")}>Open branch</button>
  </div>;
}
