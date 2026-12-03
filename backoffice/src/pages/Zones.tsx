import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { can, useSession } from "../lib/session";
import { Page, Panel, Pill, Table } from "../lib/ui";

type Counts = { active: number; inactive: number };
interface Zone { id: string; name: string; type: string; centroid: { lat: number; lng: number }; radius_m: number; is_active: boolean; boundary_source?: string;
  delivery_fee_tier: string | null; rider_counts: Counts }
interface City { id: string; name: string; is_active: boolean; zones: Zone[]; rider_counts: Counts }
interface Province { id: string; name: string; is_active: boolean; cities: City[] }
interface ImportReport { features: number; matched: { zone: string; feature: string; areaKm2: number }[]; unmatched: { feature: string; geometry: string }[];
  rejected: { feature: string; zone?: string; reason: string }[]; duplicates: { feature: string; zone: string }[];
  centroidHints: { zone: string; feature: string; offsetM: number }[]; dryRun: boolean }
interface SeedReport { provinces: number; cities: number; zonesCreated: string[]; zonesUpdated: string[]; zonesUnchanged: number; legacyLinked: string[] }

const TYPES = ["CBD", "suburb", "township", "compound", "peri_urban"];
const blank = { id: "", name: "", type: "suburb", lat: "", lng: "", radiusM: "2000", tier: "", active: true, boundary: "" };
const SOURCE: Record<string, string> = { osm: "OpenStreetMap", official: "Official", manual: "Drawn by hand", centroid_radius: "Centre + radius" };
const err = (e: unknown) => String((e as { message?: string })?.message ?? e).replace(/^FirebaseError:\s*/, "");

export default function Zones() {
  const { admin } = useSession();
  const editable = can(admin, "operations");
  const [provinces, setProvinces] = useState<Province[]>([]);
  const [seeded, setSeeded] = useState(true);
  const [cityId, setCityId] = useState("lusaka");
  const [f, setF] = useState(blank);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [geo, setGeo] = useState<{ name: string; text: string } | null>(null);
  const [source, setSource] = useState("osm");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [seedRep, setSeedRep] = useState<SeedReport | null>(null);

  const load = () => callAdmin<{ seeded: boolean; provinces: Province[] }>("admin_geoHierarchy", {})
    .then((h) => { setProvinces(h.provinces); setSeeded(h.seeded); }).catch((e) => setMsg({ ok: false, text: err(e) }));
  useEffect(() => { load(); }, []);
  const cities = provinces.flatMap((p) => p.cities.map((c) => ({ ...c, province: p.name })));
  const city = cities.find((c) => c.id === cityId) ?? cities[0];

  const run = async <T,>(fn: () => Promise<T>, ok: (r: T) => string) => {
    setBusy(true); setMsg(null);
    try { const r = await fn(); setMsg({ ok: true, text: ok(r) }); await load(); return r; }
    catch (e) { setMsg({ ok: false, text: err(e) }); return null; } finally { setBusy(false); }
  };
  const save = () => run(() => callAdmin<{ id: string }>("admin_geoSaveZone", { ...(f.id ? { id: f.id } : {}), cityId: city.id, name: f.name, type: f.type, lat: Number(f.lat), lng: Number(f.lng),
    radiusM: Number(f.radiusM), deliveryFeeTier: f.tier || null, isActive: f.active, ...(f.boundary.trim() ? { boundaryGeojson: f.boundary.trim() } : {}) }),
    () => { const n = f.name; setF(blank); return `Saved ${n}. Riders in ${city.name} can activate it now.`; });
  const toggle = (z: Zone) => run(() => callAdmin("admin_geoSaveZone", { id: z.id, cityId: city.id, name: z.name, type: z.type, lat: z.centroid.lat, lng: z.centroid.lng,
    radiusM: z.radius_m, isActive: !z.is_active }), () => `${z.name} is now ${z.is_active ? "inactive" : "active"}.`);
  const seed = async () => { const r = await run(() => callAdmin<SeedReport>("admin_geoSeed", {}),
    (r) => `Seed finished: ${r.zonesCreated.length} zones added, ${r.zonesUpdated.length} updated, ${r.zonesUnchanged} unchanged.`); if (r) setSeedRep(r); };
  const importGeo = async (dryRun: boolean) => { if (!geo) return;
    const r = await run(() => callAdmin<ImportReport>("admin_geoImportBoundaries", { geojson: geo.text, cityId: city.id, source, dryRun }),
      (r) => dryRun ? `Preview: ${r.matched.length} of ${r.features} features match a zone. Nothing saved yet.` : `Imported ${r.matched.length} boundaries.`);
    if (r) setReport(r); };

  return <Page title="Zones & cities" sub="Country › Province › City › Zone. Zones decide which riders see which jobs; deactivating one doesn't affect accepted orders.">
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    {!seeded && <div className="banner">The zone hierarchy hasn't been seeded yet. {editable ? "Use “Seed Lusaka Province zones” below." : "Ask an operations admin to seed it."}</div>}

    <div className="kpis">{provinces.map((p) => <div className="k" key={p.id}><small>{p.name}</small>
      <b>{p.cities.reduce((a, c) => a + c.zones.length, 0)} zones</b>
      <em className={p.is_active ? "up" : ""}>{p.cities.length} {p.cities.length === 1 ? "city" : "cities"}{p.is_active ? "" : " · not live yet"}</em></div>)}</div>

    <Panel title={city ? `${city.name} · ${city.zones.length} zones` : "Zones"} right={<select aria-label="City" value={city?.id ?? ""} onChange={(e) => { setCityId(e.target.value); setReport(null); }}>
      {cities.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.province}){c.is_active ? "" : " · inactive"}</option>)}</select>}>
      <Table rows={city?.zones ?? []} empty="No zones in this city yet." cols={[
        { h: "Zone", r: (z) => <b>{z.name}</b> }, { h: "Type", r: (z) => z.type.replace("_", "-") }, { h: "Tier", r: (z) => z.delivery_fee_tier ?? "—" },
        { h: "Centre", r: (z) => <span className="mono">{z.centroid.lat.toFixed(4)}, {z.centroid.lng.toFixed(4)}</span> },
        { h: "Area", r: (z) => z.boundary_source && z.boundary_source !== "centroid_radius" ? <Pill tone="info">{SOURCE[z.boundary_source] ?? z.boundary_source}</Pill> : `${(z.radius_m / 1000).toFixed(1)} km radius` },
        { h: "Riders", r: (z) => `${z.rider_counts.active} active · ${z.rider_counts.inactive} inactive` },
        { h: "Status", r: (z) => z.is_active ? <Pill tone="ok">Active</Pill> : <Pill tone="grey">Inactive</Pill> },
        { h: "", r: (z) => editable && <button className="link" disabled={busy} onClick={() => toggle(z)}>{z.is_active ? "Deactivate" : "Activate"}</button> },
        { h: " ", r: (z) => editable && <button className="link" onClick={() => setF({ id: z.id, name: z.name, type: z.type, lat: String(z.centroid.lat), lng: String(z.centroid.lng),
          radiusM: String(z.radius_m), tier: z.delivery_fee_tier ?? "", active: z.is_active, boundary: "" })}>Edit</button> }]} />
    </Panel>

    {editable && city && <div className="cols">
      <Panel title={f.id ? `Edit ${f.name}` : `Add a zone in ${city.name}`}>
        <div className="toolbar">
          <div className="field"><label htmlFor="zn">Name</label><input id="zn" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} size={18} /></div>
          <div className="field"><label htmlFor="zt">Type</label><select id="zt" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{TYPES.map((t) => <option key={t} value={t}>{t.replace("_", "-")}</option>)}</select></div>
          <div className="field"><label htmlFor="zla">Latitude</label><input id="zla" value={f.lat} onChange={(e) => setF({ ...f, lat: e.target.value })} size={9} placeholder="-15.4167" /></div>
          <div className="field"><label htmlFor="zlo">Longitude</label><input id="zlo" value={f.lng} onChange={(e) => setF({ ...f, lng: e.target.value })} size={9} placeholder="28.2833" /></div>
          <div className="field"><label htmlFor="zr">Radius (m)</label><input id="zr" value={f.radiusM} onChange={(e) => setF({ ...f, radiusM: e.target.value })} size={6} /></div>
          <div className="field"><label htmlFor="zti">Fee tier</label><select id="zti" value={f.tier} onChange={(e) => setF({ ...f, tier: e.target.value })}><option value="">—</option>{["A", "B", "C", "D", "E"].map((t) => <option key={t}>{t}</option>)}</select></div>
          <div className="field"><label htmlFor="za">Active</label><input id="za" type="checkbox" style={{ width: 18, height: 18, margin: "8px 0" }} checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /></div>
        </div>
        <div className="field" style={{ marginTop: 8 }}><label htmlFor="zb">Boundary (optional GeoJSON Polygon / MultiPolygon, lng-lat)</label>
          <textarea id="zb" rows={3} value={f.boundary} onChange={(e) => setF({ ...f, boundary: e.target.value })} placeholder='{"type":"Polygon","coordinates":[[[28.27,-15.42],…]]}' /></div>
        <div className="toolbar" style={{ marginTop: 8 }}>
          <button className="btn" disabled={busy || !f.name || !f.lat || !f.lng} onClick={save}>Save zone</button>
          {f.id && <button className="btn out" onClick={() => setF(blank)}>Cancel</button>}
          <span className="hint">Saved through the API: the centre must be in Zambia, radius 200 m – 20 km, names unique per city.</span>
        </div>
      </Panel>

      <Panel title="Seed and boundaries">
        <p className="hint" style={{ marginTop: 0 }}>Seeding adds or updates the 43 Lusaka Province zones (plus Kafue and Chongwe) and the province/city hierarchy. Safe to run again: unchanged zones are left alone and imported boundaries are kept.</p>
        <button className="btn" disabled={busy} onClick={seed}>Seed Lusaka Province zones</button>
        {seedRep && <p className="hint">Added: {seedRep.zonesCreated.join(", ") || "none"} · Updated: {seedRep.zonesUpdated.join(", ") || "none"} · Linked old zones: {seedRep.legacyLinked.join(", ") || "none"}</p>}
        <hr />
        <p className="hint">Import zone boundaries from a GeoJSON FeatureCollection (e.g. an OpenStreetMap or HDX export). Features are matched to {city.name} zones by name; nothing new is created. Preview first.</p>
        <div className="toolbar">
          <input type="file" accept=".geojson,.json,application/geo+json,application/json" aria-label="GeoJSON file"
            onChange={async (e) => { const file = e.target.files?.[0]; setReport(null); setGeo(file ? { name: file.name, text: await file.text() } : null); }} />
          <select aria-label="Boundary source" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="osm">OpenStreetMap</option><option value="official">Official</option><option value="manual">Manual</option></select>
          <button className="btn out" disabled={busy || !geo} onClick={() => importGeo(true)}>Preview</button>
          <button className="btn" disabled={busy || !geo || !report?.dryRun || !report.matched.length} onClick={() => importGeo(false)}>Import {report?.dryRun ? report.matched.length : ""} boundaries</button>
        </div>
        {report && <ImportResult r={report} />}
      </Panel>
    </div>}
  </Page>;
}

function ImportResult({ r }: { r: ImportReport }) {
  return <div className="import-report">
    <p><b>{r.dryRun ? "Preview" : "Imported"}:</b> {r.features} features · {r.matched.length} matched · {r.unmatched.length} unmatched · {r.rejected.length} rejected · {r.duplicates.length} duplicates</p>
    {!!r.matched.length && <details open={r.dryRun}><summary>Matched ({r.matched.length})</summary><ul>{r.matched.map((m) => <li key={m.zone}>{m.feature} → <b>{m.zone}</b> ({m.areaKm2.toFixed(1)} km²)</li>)}</ul></details>}
    {!!r.rejected.length && <details open><summary>Rejected ({r.rejected.length})</summary><ul>{r.rejected.map((m, i) => <li key={i}>{m.feature}{m.zone ? ` (${m.zone})` : ""}: {m.reason}</li>)}</ul></details>}
    {!!r.unmatched.length && <details><summary>No matching zone ({r.unmatched.length})</summary><ul>{r.unmatched.map((m, i) => <li key={i}>{m.feature} · {m.geometry}</li>)}</ul></details>}
    {!!r.duplicates.length && <details><summary>Duplicates ({r.duplicates.length})</summary><ul>{r.duplicates.map((m, i) => <li key={i}>{m.feature} → {m.zone}</li>)}</ul></details>}
    {!!r.centroidHints.length && <details><summary>Centre hints ({r.centroidHints.length})</summary><ul>{r.centroidHints.map((m, i) => <li key={i}>{m.zone}: point “{m.feature}” is {Math.round(m.offsetM)} m from the stored centre</li>)}</ul></details>}
  </div>;
}
