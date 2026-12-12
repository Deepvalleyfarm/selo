import { useEffect, useMemo, useState } from "react";
import { callAdmin } from "../lib/data";
import { can, useSession } from "../lib/session";
import { Page, Panel, Pill, Table } from "../lib/ui";

/**
 * Zones & cities, in three steps: 1) choose a country (the ones set up in the Global Franchise Control Centre, Zambia
 * first), 2) choose one of its cities (the main cities are listed already), 3) add the zones to activate in that city.
 * Server: functions/src/geozones/countries.ts and admin.ts. A city goes live with its first active zone.
 */
type Counts = { active: number; inactive: number };
interface Zone { id: string; name: string; type: string; centroid: { lat: number; lng: number }; radius_m: number; is_active: boolean; boundary_source?: string; centre_approximate?: boolean;
  delivery_fee_tier: string | null; rider_counts: Counts }
interface Country { code: string; name: string; operating_status: string; main_cities: number; cities_listed: number; cities_set_up: number; cities_active: number; zones: number; zones_active: number }
interface City { id: string | null; key: string; name: string; region: string; centroid: { lat: number; lng: number }; radius_m: number; set_up: boolean; is_active: boolean;
  main: boolean; zones: Zone[]; suggestions: string[] }
interface ImportReport { features: number; matched: { zone: string; feature: string; areaKm2: number }[]; unmatched: { feature: string; geometry: string }[];
  rejected: { feature: string; zone?: string; reason: string }[]; duplicates: { feature: string; zone: string }[];
  centroidHints: { zone: string; feature: string; offsetM: number }[]; dryRun: boolean }
interface SeedReport { provinces: number; cities: number; zonesCreated: string[]; zonesUpdated: string[]; zonesUnchanged: number; legacyLinked: string[] }
type NewZone = { name: string; lat: string; lng: string; error?: string };

const TYPES = ["CBD", "suburb", "township", "compound", "peri_urban"];
const SOURCE: Record<string, string> = { osm: "OpenStreetMap", official: "Official", manual: "Drawn by hand", centroid_radius: "Centre + radius" };
const err = (e: unknown) => String((e as { message?: string })?.message ?? e).replace(/^FirebaseError:\s*/, "");
const tone = (s: string) => s === "active" ? "ok" : s === "pilot" ? "info" : s === "suspended" ? "red" : "grey";
const blankEdit = { id: "", name: "", type: "suburb", lat: "", lng: "", radiusM: "2000", tier: "", active: true, boundary: "" };

export default function Zones() {
  const { admin } = useSession();
  const editable = can(admin, "operations");
  const [countries, setCountries] = useState<Country[]>([]);
  const [cc, setCc] = useState("ZM");
  const [cities, setCities] = useState<City[] | null>(null);
  const [seeded, setSeeded] = useState(true);
  const [cityKey, setCityKey] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const loadCountries = () => callAdmin<{ countries: Country[] }>("admin_geoCountries", {}).then((r) => {
    setCountries(r.countries);
    if (r.countries.length && !r.countries.some((c) => c.code === cc)) setCc(r.countries[0].code);
  }).catch((e) => setMsg({ ok: false, text: err(e) }));
  const loadCountry = (code = cc) => callAdmin<{ cities: City[]; seeded: boolean }>("admin_geoCountry", { countryCode: code })
    .then((r) => { setCities(r.cities); setSeeded(r.seeded); }).catch((e) => { setCities([]); setMsg({ ok: false, text: err(e) }); });
  const reload = () => Promise.all([loadCountries(), loadCountry()]);
  useEffect(() => { loadCountries(); }, []);
  useEffect(() => { setCities(null); setCityKey(null); setQ(""); setMsg(null); loadCountry(cc); }, [cc]);

  const country = countries.find((c) => c.code === cc);
  const city = cities?.find((c) => c.key === cityKey) ?? null;
  const shown = (cities ?? []).filter((c) => !q.trim() || `${c.name} ${c.region}`.toLowerCase().includes(q.trim().toLowerCase()));

  const run = async <T,>(fn: () => Promise<T>, ok: (r: T) => string) => {
    setBusy(true); setMsg(null);
    try { const r = await fn(); setMsg({ ok: true, text: ok(r) }); await reload(); return r; }
    catch (e) { setMsg({ ok: false, text: err(e) }); return null; } finally { setBusy(false); }
  };

  return <Page title="Zones & cities" sub="1 Choose a country · 2 Choose a city · 3 Add the zones to activate. Zones decide which riders see which jobs; a city goes live with its first active zone.">
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}

    <Panel title="1. Country">
      <div className="picks">{countries.map((c) => <button key={c.code} className={`k pick${c.code === cc ? " on" : ""}`} onClick={() => setCc(c.code)} aria-pressed={c.code === cc}>
        <small>{c.code}</small><b>{c.name}</b>
        <em>{c.cities_active} of {c.cities_listed} cities live · {c.zones_active} zones</em>
        <Pill tone={tone(c.operating_status)}>{c.operating_status}</Pill></button>)}</div>
      {!countries.length && <p className="hint">Loading countries…</p>}
      <p className="hint">Countries come from the Global Franchise Control Centre (Countries & tax). Setting up cities and zones doesn't open a country: sign-up, SMS and payments still follow its operating status.</p>
    </Panel>

    {country && <Panel title={`2. City in ${country.name}`} right={<input aria-label="Find a city" placeholder="Find a city" value={q} onChange={(e) => setQ(e.target.value)} size={16} />}>
      {cc === "ZM" && !seeded && <div className="banner">Zambia's zones haven't been seeded yet. {editable ? "Seed them below (Advanced) before adding cities." : "Ask an operations admin to seed them."}</div>}
      {cities === null ? <p className="hint">Loading cities…</p> : <Table rows={shown.map((c) => ({ ...c, id: c.key }))} empty={`No cities for ${country.name} yet. Add one below.`}
        onRow={(c) => setCityKey(c.key)} cols={[
          { h: "City", r: (c) => <><b>{c.name}</b>{c.key === cityKey && <> <Pill tone="info">open</Pill></>}</> },
          { h: "Region", r: (c) => c.region || "—" },
          { h: "Zones", r: (c) => c.zones.length ? `${c.zones.filter((z) => z.is_active).length} active of ${c.zones.length}` : "—" },
          { h: "Status", r: (c) => c.is_active ? <Pill tone="ok">Live</Pill> : c.set_up ? <Pill tone="warn">No active zones</Pill> : <Pill tone="grey">Not set up</Pill> },
          { h: "", r: (c) => <button className="link" onClick={(e) => { e.stopPropagation(); setCityKey(c.key); }}>{c.zones.length ? "Manage zones" : "Add zones"}</button> }]} />}
      {editable && <AddCity cc={cc} country={country.name} regions={[...new Set((cities ?? []).map((c) => c.region).filter(Boolean))]} busy={busy}
        onAdd={(d) => run(() => callAdmin<{ id: string; created: boolean; name: string }>("admin_geoCityAdd", { countryCode: cc, ...d }),
          (r) => { setCityKey(r.id); return r.created ? `${r.name} added. Now add the zones to activate in it.` : `${r.name} is already set up.`; })} />}
    </Panel>}

    {country && city && <CityZones key={city.key} cc={cc} city={city} editable={editable} busy={busy} setBusy={setBusy} setMsg={setMsg} reload={reload} />}

    {editable && country && <details className="panel" style={{ padding: "12px 16px" }}><summary><b>Advanced</b>: seed Zambia, import boundaries</summary>
      <Advanced cc={cc} city={city} run={run} busy={busy} /></details>}
  </Page>;
}

function AddCity({ cc, country, regions, busy, onAdd }: { cc: string; country: string; regions: string[]; busy: boolean; onAdd: (d: Record<string, unknown>) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: "", region: "", lat: "", lng: "", radiusKm: "8" });
  if (!open) return <p style={{ marginBottom: 0 }}><button className="btn out" onClick={() => setOpen(true)}>Add a city that isn't listed</button></p>;
  return <div style={{ marginTop: 12 }}>
    <div className="toolbar">
      <div className="field"><label htmlFor="cn">City name</label><input id="cn" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} size={16} /></div>
      <div className="field"><label htmlFor="cr">{cc === "ZM" ? "Province" : "Region"}</label><input id="cr" list="regions" value={f.region} onChange={(e) => setF({ ...f, region: e.target.value })} size={14} />
        <datalist id="regions">{regions.map((r) => <option key={r} value={r} />)}</datalist></div>
      <div className="field"><label htmlFor="cla">Latitude (optional)</label><input id="cla" value={f.lat} onChange={(e) => setF({ ...f, lat: e.target.value })} size={9} /></div>
      <div className="field"><label htmlFor="clo">Longitude (optional)</label><input id="clo" value={f.lng} onChange={(e) => setF({ ...f, lng: e.target.value })} size={9} /></div>
      <div className="field"><label htmlFor="crk">Radius (km)</label><input id="crk" value={f.radiusKm} onChange={(e) => setF({ ...f, radiusKm: e.target.value })} size={4} /></div>
    </div>
    <div className="toolbar" style={{ marginTop: 8 }}>
      <button className="btn" disabled={busy || f.name.trim().length < 2} onClick={async () => { const r = await onAdd({ name: f.name.trim(), region: f.region.trim(),
        ...(f.lat && f.lng ? { lat: Number(f.lat), lng: Number(f.lng) } : {}), radiusKm: Number(f.radiusKm) }); if (r) { setF({ name: "", region: "", lat: "", lng: "", radiusKm: "8" }); setOpen(false); } }}>Add city</button>
      <button className="btn out" onClick={() => setOpen(false)}>Cancel</button>
      <span className="hint">Leave the centre blank to find {f.name || "the city"} in {country} on the map.</span>
    </div>
  </div>;
}

function CityZones({ cc, city, editable, busy, setBusy, setMsg, reload }: { cc: string; city: City; editable: boolean; busy: boolean; setBusy: (b: boolean) => void;
  setMsg: (m: { ok: boolean; text: string } | null) => void; reload: () => Promise<unknown> }) {
  const [rows, setRows] = useState<NewZone[]>([]);
  const [type, setType] = useState("suburb");
  const [bulk, setBulk] = useState("");
  const [edit, setEdit] = useState(blankEdit);
  const taken = useMemo(() => new Set([...city.zones.map((z) => z.name.toLowerCase()), ...rows.map((r) => r.name.toLowerCase())]), [city.zones, rows]);
  const addNames = (names: string[]) => setRows((rs) => [...rs, ...names.map((n) => n.trim()).filter((n, i, a) => n.length >= 2 && a.indexOf(n) === i && !taken.has(n.toLowerCase()))
    .map((name) => ({ name, lat: "", lng: "" }))]);

  /** The city is written on its first zone; each zone is then saved in turn and its centre picked by the server. */
  const saveAll = async () => {
    setBusy(true); setMsg(null);
    try {
      const cityId = city.id ?? (await callAdmin<{ id: string }>("admin_geoCityAdd", { countryCode: cc, key: city.key })).id;
      const left: NewZone[] = []; let ok = 0, approx = 0, fixed = 0;
      for (const r of rows) {
        try {
          const res = await callAdmin<{ placed?: string; approximate?: boolean }>("admin_geoSaveZone", { cityId, name: r.name, type, isActive: true, ...(r.lat.trim() && r.lng.trim() ? { lat: Number(r.lat), lng: Number(r.lng) } : {}) });
          ok++; if (res?.approximate) approx++; if (res?.placed === "corrected") fixed++;
        } catch (e) { left.push({ ...r, error: err(e) }); }
      }
      setRows(left);
      setMsg({ ok: !left.length, text: `${ok} zone${ok === 1 ? "" : "s"} added and activated in ${city.name}.`
        + (fixed ? ` ${fixed} typed centre${fixed === 1 ? " was" : "s were"} corrected (swapped or missing minus sign).` : "")
        + (approx ? ` ${approx} placed automatically (approximate centre, marked "approx." below; refine with Edit if needed).` : "")
        + (left.length ? ` ${left.length} need attention below.` : "") });
      await reload();
    } catch (e) { setMsg({ ok: false, text: err(e) }); } finally { setBusy(false); }
  };
  const act = async (fn: () => Promise<unknown>, text: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg({ ok: true, text }); await reload(); } catch (e) { setMsg({ ok: false, text: err(e) }); } finally { setBusy(false); }
  };
  const toggle = (z: Zone) => act(() => callAdmin("admin_geoSaveZone", { id: z.id, cityId: city.id, name: z.name, type: z.type,
    radiusM: z.radius_m, isActive: !z.is_active }), `${z.name} is now ${z.is_active ? "inactive" : "active"}.`);
  const saveEdit = () => act(() => callAdmin("admin_geoSaveZone", { id: edit.id, cityId: city.id, name: edit.name, type: edit.type, ...(edit.lat.trim() && edit.lng.trim() ? { lat: Number(edit.lat), lng: Number(edit.lng) } : {}),
    radiusM: Number(edit.radiusM), deliveryFeeTier: edit.tier || null, isActive: edit.active, ...(edit.boundary.trim() ? { boundaryGeojson: edit.boundary.trim() } : {}) }),
    `Saved ${edit.name}.`).then(() => setEdit(blankEdit));
  const suggestions = city.suggestions.filter((s) => !taken.has(s.toLowerCase()));

  return <>
    <Panel title={`3. Zones in ${city.name}`} right={city.is_active ? <Pill tone="ok">Live</Pill> : city.set_up ? <Pill tone="warn">No active zones</Pill> : <Pill tone="grey">Not set up</Pill>}>
      <Table rows={city.zones} empty={`No zones in ${city.name} yet. Add the zones you want to activate below.`} cols={[
        { h: "Zone", r: (z) => <><b>{z.name}</b>{z.centre_approximate && <> <Pill tone="grey">approx.</Pill></>}</> }, { h: "Type", r: (z) => z.type.replace("_", "-") }, { h: "Tier", r: (z) => z.delivery_fee_tier ?? "—" },
        { h: "Area", r: (z) => z.boundary_source && z.boundary_source !== "centroid_radius" ? <Pill tone="info">{SOURCE[z.boundary_source] ?? z.boundary_source}</Pill> : `${(z.radius_m / 1000).toFixed(1)} km radius` },
        { h: "Riders", r: (z) => `${z.rider_counts.active} active · ${z.rider_counts.inactive} inactive` },
        { h: "Status", r: (z) => z.is_active ? <Pill tone="ok">Active</Pill> : <Pill tone="grey">Inactive</Pill> },
        { h: "", r: (z) => editable && <button className="link" disabled={busy} onClick={() => toggle(z)}>{z.is_active ? "Deactivate" : "Activate"}</button> },
        { h: " ", r: (z) => editable && <button className="link" onClick={() => setEdit({ id: z.id, name: z.name, type: z.type, lat: String(z.centroid.lat), lng: String(z.centroid.lng),
          radiusM: String(z.radius_m), tier: z.delivery_fee_tier ?? "", active: z.is_active, boundary: "" })}>Edit</button> }]} />
    </Panel>

    {editable && <div className="cols">
      <Panel title={`Add zones to activate in ${city.name}`}>
        {!!suggestions.length && <>
          <p className="hint" style={{ marginTop: 0 }}>Known areas of {city.name}: tap to add.</p>
          <div className="chips">{suggestions.map((s) => <button key={s} className="chip" onClick={() => addNames([s])}>+ {s}</button>)}</div>
        </>}
        <div className="toolbar" style={{ marginTop: 10 }}>
          <div className="field" style={{ flex: 1 }}><label htmlFor="bz">Zone names (one per line or comma-separated)</label>
            <textarea id="bz" rows={2} value={bulk} onChange={(e) => setBulk(e.target.value)} placeholder={city.suggestions[0] ? `${city.suggestions[0]}, …` : "e.g. City Centre, Airport"} /></div>
          <button className="btn out" disabled={!bulk.trim()} onClick={() => { addNames(bulk.split(/[\n,]+/)); setBulk(""); }}>Add to list</button>
        </div>
        {!!rows.length && <>
          <div className="tablewrap" style={{ marginTop: 10 }}><table><thead><tr><th>Zone</th><th>Latitude</th><th>Longitude</th><th></th></tr></thead><tbody>
            {rows.map((r, i) => <tr key={r.name}>
              <td><b>{r.name}</b>{r.error && <div className="hint" style={{ color: "var(--red, #b42318)" }}>{r.error}</div>}</td>
              <td><input aria-label={`${r.name} latitude`} value={r.lat} size={9} placeholder="auto" onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, lat: e.target.value } : x))} /></td>
              <td><input aria-label={`${r.name} longitude`} value={r.lng} size={9} placeholder="auto" onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, lng: e.target.value } : x))} /></td>
              <td><button className="link" onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button></td></tr>)}
          </tbody></table></div>
          <div className="toolbar" style={{ marginTop: 8 }}>
            <div className="field"><label htmlFor="zt">Type</label><select id="zt" value={type} onChange={(e) => setType(e.target.value)}>{TYPES.map((t) => <option key={t} value={t}>{t.replace("_", "-")}</option>)}</select></div>
            <button className="btn" disabled={busy} onClick={saveAll}>Add and activate {rows.length} zone{rows.length === 1 ? "" : "s"}</button>
          </div>
        </>}
        <p className="hint">Leave the centre blank: each zone's latitude and longitude are picked automatically (map lookup, else an approximate point inside {city.name}) and the zone is activated straight away. A typed centre that is swapped or missing its minus sign is corrected.
          {!city.set_up && ` ${city.name} is added to ${cc === "ZM" ? "Zambia" : "this country"} with its first zone.`}</p>
      </Panel>

      <Panel title={edit.id ? `Edit ${edit.name}` : "Edit a zone"}>
        {!edit.id ? <p className="hint" style={{ marginTop: 0 }}>Choose “Edit” on a zone to change its centre, radius, fee tier or boundary.</p> : <>
          <div className="toolbar">
            <div className="field"><label htmlFor="en">Name</label><input id="en" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} size={16} /></div>
            <div className="field"><label htmlFor="et">Type</label><select id="et" value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value })}>{TYPES.map((t) => <option key={t} value={t}>{t.replace("_", "-")}</option>)}</select></div>
            <div className="field"><label htmlFor="ela">Latitude</label><input id="ela" value={edit.lat} onChange={(e) => setEdit({ ...edit, lat: e.target.value })} size={9} /></div>
            <div className="field"><label htmlFor="elo">Longitude</label><input id="elo" value={edit.lng} onChange={(e) => setEdit({ ...edit, lng: e.target.value })} size={9} /></div>
            <div className="field"><label htmlFor="er">Radius (m)</label><input id="er" value={edit.radiusM} onChange={(e) => setEdit({ ...edit, radiusM: e.target.value })} size={6} /></div>
            <div className="field"><label htmlFor="eti">Fee tier</label><select id="eti" value={edit.tier} onChange={(e) => setEdit({ ...edit, tier: e.target.value })}><option value="">—</option>{["A", "B", "C", "D", "E"].map((t) => <option key={t}>{t}</option>)}</select></div>
            <div className="field"><label htmlFor="ea">Active</label><input id="ea" type="checkbox" style={{ width: 18, height: 18, margin: "8px 0" }} checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /></div>
          </div>
          <div className="field" style={{ marginTop: 8 }}><label htmlFor="eb">Boundary (optional GeoJSON Polygon / MultiPolygon, lng-lat)</label>
            <textarea id="eb" rows={3} value={edit.boundary} onChange={(e) => setEdit({ ...edit, boundary: e.target.value })} placeholder='{"type":"Polygon","coordinates":[[[28.27,-15.42],…]]}' /></div>
          <div className="toolbar" style={{ marginTop: 8 }}>
            <button className="btn" disabled={busy || !edit.name} onClick={saveEdit}>Save zone</button>
            <button className="btn out" onClick={() => setEdit(blankEdit)}>Cancel</button>
            <span className="hint">Radius 200 m – 20 km; names unique per city.</span>
          </div>
        </>}
      </Panel>
    </div>}
  </>;
}

function Advanced({ cc, city, run, busy }: { cc: string; city: City | null; run: <T>(fn: () => Promise<T>, ok: (r: T) => string) => Promise<T | null>; busy: boolean }) {
  const [geo, setGeo] = useState<{ name: string; text: string } | null>(null);
  const [source, setSource] = useState("osm");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [seedRep, setSeedRep] = useState<SeedReport | null>(null);
  const seed = async () => { const r = await run(() => callAdmin<SeedReport>("admin_geoSeed", {}),
    (r) => `Seed finished: ${r.zonesCreated.length} zones added, ${r.zonesUpdated.length} updated, ${r.zonesUnchanged} unchanged.`); if (r) setSeedRep(r); };
  const importGeo = async (dryRun: boolean) => { if (!geo || !city?.id) return;
    const r = await run(() => callAdmin<ImportReport>("admin_geoImportBoundaries", { geojson: geo.text, cityId: city.id, source, dryRun }),
      (r) => dryRun ? `Preview: ${r.matched.length} of ${r.features} features match a zone. Nothing saved yet.` : `Imported ${r.matched.length} boundaries.`);
    if (r) setReport(r); };
  return <div style={{ marginTop: 10 }}>
    {cc === "ZM" && <>
      <p className="hint" style={{ marginTop: 0 }}>Seeding adds or updates the 43 Lusaka Province zones (plus Kafue and Chongwe) and Zambia's province/city structure. Safe to run again: unchanged zones are left alone and imported boundaries are kept.</p>
      <button className="btn" disabled={busy} onClick={seed}>Seed Lusaka Province zones</button>
      {seedRep && <p className="hint">Added: {seedRep.zonesCreated.join(", ") || "none"} · Updated: {seedRep.zonesUpdated.join(", ") || "none"} · Linked old zones: {seedRep.legacyLinked.join(", ") || "none"}</p>}
      <hr />
    </>}
    {!city?.id ? <p className="hint">Open a city with zones to import zone boundaries for it.</p> : <>
      <p className="hint">Import zone boundaries for {city.name} from a GeoJSON FeatureCollection (e.g. an OpenStreetMap or HDX export). Features are matched to {city.name}'s zones by name; nothing new is created. Preview first.</p>
      <div className="toolbar">
        <input type="file" accept=".geojson,.json,application/geo+json,application/json" aria-label="GeoJSON file"
          onChange={async (e) => { const file = e.target.files?.[0]; setReport(null); setGeo(file ? { name: file.name, text: await file.text() } : null); }} />
        <select aria-label="Boundary source" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="osm">OpenStreetMap</option><option value="official">Official</option><option value="manual">Manual</option></select>
        <button className="btn out" disabled={busy || !geo} onClick={() => importGeo(true)}>Preview</button>
        <button className="btn" disabled={busy || !geo || !report?.dryRun || !report.matched.length} onClick={() => importGeo(false)}>Import {report?.dryRun ? report.matched.length : ""} boundaries</button>
      </div>
      {report && <ImportResult r={report} />}
    </>}
  </div>;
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
