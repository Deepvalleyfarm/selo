import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { onChildAdded, onChildChanged, onChildRemoved, onValue, ref } from "firebase/database";
import { callAdmin, useCollection } from "../lib/data";
import { rtdb as rtdbAll } from "../lib/firebase";
import { k, maskMsisdn } from "../lib/format";
import { mapsFailed, mapsKey } from "../lib/gmaps";
import { can, useSession } from "../lib/session";
import { Page, Panel, Pill, StatePill, Table } from "../lib/ui";
import GoogleLiveMap from "./livemap/GoogleLiveMap";
import SvgLiveMap from "./livemap/SvgLiveMap";
import { ago, applyLive, clock, isStale, keep, statusLabel, type CityPayload, type Cluster, type CountryPayload, type LiveEntry, type MapCity,
  type MapRider, type MapZone, type StatusFilter } from "./livemap/model";

type View = "city" | "country";
type Counts = { active: number; on_delivery: number; inactive: number };
interface HierCity extends MapCity { zones: MapZone[] }
const POLL_MS = 15_000, FLUSH_MS = 3_000, CARD_REFRESH_MS = 60_000;
const errText = (e: unknown) => String((e as { message?: string })?.message ?? e).replace(/^FirebaseError:\s*/, "");

export default function Riders() {
  const { admin } = useSession();
  // Area-limited admins can't read the live channel (it carries every city); they poll the area-filtered API instead.
  const rtdb = admin?.scoped ? null : rtdbAll;
  const [view, setView] = useState<View>("city");
  const [cities, setCities] = useState<HierCity[]>([]);
  // Country first (as on Zones & cities); the city list is that country's activated cities only.
  const [countries, setCountries] = useState<{ code: string; name: string; cities_active: number }[]>([]);
  const [cc, setCc] = useState("ZM");
  const [loadedCc, setLoadedCc] = useState<string | null>(null);
  const [cityId, setCityId] = useState("lusaka");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [zoneId, setZoneId] = useState("");
  const [q, setQ] = useState("");
  const [city, setCity] = useState<MapCity | null>(null);
  const [zones, setZones] = useState<MapZone[]>([]);
  const [riders, setRiders] = useState<Record<string, MapRider>>({});
  const [country, setCountry] = useState<{ riders: MapRider[]; clusters: Cluster[]; cities: MapCity[] }>({ riders: [], clusters: [], cities: [] });
  const [selected, setSelected] = useState<string | null>(null);
  const [trail, setTrail] = useState<{ lat: number; lng: number }[] | null>(null);
  const [live, setLive] = useState<"live" | "polling">(rtdb ? "live" : "polling");
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [useGoogle, setUseGoogle] = useState(!!mapsKey && !mapsFailed());
  const [, tick] = useState(0);
  const viewport = useRef<{ bbox: string; zoom: number } | null>(null);

  // Countries set up under Zones & cities (with how many cities are activated in each).
  useEffect(() => {
    callAdmin<{ countries: { code: string; name: string; cities_active: number }[] }>("admin_geoCountries", {})
      .then((r) => setCountries(r.countries)).catch(() => setCountries([{ code: "ZM", name: "Zambia", cities_active: 1 }]));
  }, []);
  // Cities for the selector (and the zone list): the chosen country's activated cities, exactly as on Zones & cities.
  useEffect(() => {
    callAdmin<{ provinces: { cities: HierCity[] }[] }>("admin_geoHierarchy", { countryCode: cc })
      .then((h) => {
        const active = h.provinces.flatMap((p) => p.cities).filter((c) => (c.is_active ?? c.isActive) !== false);
        setCities(active); setLoadedCc(cc);
        setCityId((cur) => active.some((c) => c.id === cur) ? cur : active[0]?.id ?? "");
      })
      .catch((e) => setError(errText(e)));
  }, [cc]);
  const countryName = countries.find((c) => c.code === cc)?.name ?? (cc === "ZM" ? "Zambia" : cc);
  const activeIds = useMemo(() => cities.map((c) => c.id), [cities]);

  /* ---------------------------------------------------------------- city view */
  const loadCity = useCallback(async () => {
    if (!cityId) { setCity(null); setZones([]); setRiders({}); return; }
    try {
      const all: MapRider[] = []; let after: string | null = null; let first: CityPayload | null = null;
      for (let page = 0; page < 5; page++) { // up to 5 000 riders
        const r: CityPayload = await callAdmin<CityPayload>("admin_mapCity", { cityId, status: "all", ...(after ? { after } : {}) });
        first ??= r; all.push(...r.riders); after = r.next; if (!after) break;
      }
      setCity(first!.city); setZones(first!.zones);
      setRiders(Object.fromEntries(all.map((r) => [r.rider_id, r])));
      setUpdatedAt(first!.at); setError("");
    } catch (e) { setError(errText(e)); }
  }, [cityId]);

  useEffect(() => {
    if (view !== "city") return;
    setRiders({}); setSelected(null); setTrail(null); setZoneId("");
    loadCity();
    if (!cityId) return;
    let polling: ReturnType<typeof setInterval> | null = null;
    const startPolling = () => { if (!polling) polling = setInterval(loadCity, POLL_MS); setLive("polling"); };
    const stopPolling = () => { if (polling) clearInterval(polling); polling = null; setLive("live"); };
    if (!rtdb) { startPolling(); return () => { if (polling) clearInterval(polling); }; }
    // Realtime: child events on map/city/{cityId} are buffered and applied every 3 s, so 500 moving riders don't re-render 500 times a second.
    const pending = new Map<string, LiveEntry | null>();
    const node = ref(rtdb, `map/city/${cityId}`);
    const put = (s: { key: string | null; val: () => unknown }) => { if (s.key) pending.set(s.key, s.val() as LiveEntry); };
    const unsub = [onChildAdded(node, put), onChildChanged(node, put), onChildRemoved(node, (s) => { if (s.key) pending.set(s.key, null); }),
      onValue(ref(rtdb, ".info/connected"), (s) => (s.val() === true ? stopPolling() : startPolling()))];
    const flush = setInterval(() => {
      if (!pending.size) return;
      const batch = [...pending]; pending.clear();
      setRiders((cur) => { const next = { ...cur };
        for (const [id, e] of batch) { if (!e) continue; if (!Number.isFinite(e.la) || !Number.isFinite(e.ln)) continue; next[id] = applyLive(cur[id], id, e); }
        return next; });
      setUpdatedAt(new Date().toISOString());
    }, FLUSH_MS);
    // Names, vehicles and last-online details come from the API; refresh them every minute.
    const cards = setInterval(loadCity, CARD_REFRESH_MS);
    return () => { unsub.forEach((u) => u()); clearInterval(flush); clearInterval(cards); if (polling) clearInterval(polling); };
  }, [view, cityId, loadCity]);

  /* ------------------------------------------------------------- country view */
  const loadCountry = useCallback(async () => {
    try {
      const v = viewport.current;
      if (loadedCc !== cc) return;
      if (!activeIds.length) { setCountry({ riders: [], clusters: [], cities: [] }); return; }
      const r = await callAdmin<CountryPayload>("admin_mapCountry", { status, cityIds: activeIds, ...(v ? { bbox: v.bbox, zoom: v.zoom } : { zoom: 6 }) });
      setCountry({ riders: r.riders, clusters: r.clusters, cities: r.cities.filter((c) => activeIds.includes(c.id)) }); setUpdatedAt(r.at); setError("");
    } catch (e) { setError(errText(e)); }
  }, [status, activeIds, loadedCc, cc]);
  useEffect(() => {
    if (view !== "country") return;
    setSelected(null); setTrail(null); loadCountry();
    const t = setInterval(loadCountry, POLL_MS);
    // The server refreshes map/country every minute; reload when it changes.
    const off = rtdb ? onValue(ref(rtdb, "map/country/at"), () => loadCountry()) : () => undefined;
    setLive(rtdb ? "live" : "polling");
    return () => { clearInterval(t); off(); };
  }, [view, loadCountry]);

  // Re-render every 30 s so "x min ago" and stale badges stay true without new data.
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);

  const onViewport = useCallback((v: { bbox: string; zoom: number }) => { viewport.current = v; if (view === "country") loadCountry(); }, [view, loadCountry]);

  /* ---------------------------------------------------------------- derived */
  const all = useMemo(() => Object.values(riders), [riders]);
  const shown = useMemo(() => (view === "city" ? all.filter((r) => keep(r, status, zoneId, q)) : country.riders.filter((r) => keep(r, status, "", q))), [view, all, country.riders, status, zoneId, q]);
  const zoneCounts = useMemo(() => {
    const c: Record<string, Counts> = {};
    for (const r of all.filter((x) => keep(x, status, "", q))) { if (!r.zone_id) continue; const x = c[r.zone_id] ??= { active: 0, on_delivery: 0, inactive: 0 };
      if (r.status === "online") x.active++; else if (r.status === "on_delivery") x.on_delivery++; else x.inactive++; }
    return c;
  }, [all, status, q]);
  const totals = useMemo(() => {
    const src = view === "city" ? all : country.cities.map((c) => c.rider_counts).filter(Boolean) as Counts[];
    if (view === "city") return { online: all.filter((r) => r.status === "online").length, on_delivery: all.filter((r) => r.status === "on_delivery").length, offline: all.filter((r) => r.status === "offline").length };
    return (src as Counts[]).reduce((a, c) => ({ online: a.online + c.active, on_delivery: a.on_delivery + c.on_delivery, offline: a.offline + c.inactive }), { online: 0, on_delivery: 0, offline: 0 });
  }, [view, all, country.cities]);
  const zoneName = (id: string | null) => zones.find((z) => z.id === id)?.name ?? (id ? id.replace(/-/g, " ") : "outside any zone");
  const sel = shown.find((r) => r.rider_id === selected) ?? all.find((r) => r.rider_id === selected) ?? country.riders.find((r) => r.rider_id === selected) ?? null;
  const mapZones = zoneId ? zones.filter((z) => z.id === zoneId) : zones;
  const staleCount = all.filter((r) => isStale(r)).length;

  useEffect(() => { setTrail(null); }, [selected]);
  const openCity = (id: string) => { setCityId(id); setView("city"); };

  const MapView = useGoogle ? GoogleLiveMap : SvgLiveMap;
  const cityList = cities;
  // Country view frames the activated cities of the chosen country (Zambia's outline when none are known yet).
  const countryBounds = useMemo(() => {
    if (!cities.length) return null;
    const lat = cities.map((c) => c.centroid.lat), lng = cities.map((c) => c.centroid.lng), pad = 0.6;
    return { south: Math.min(...lat) - pad, north: Math.max(...lat) + pad, west: Math.min(...lng) - pad, east: Math.max(...lng) + pad };
  }, [cities]);

  return <Page title="Riders & live map"
    sub={`${totals.online} online · ${totals.on_delivery} on delivery · ${totals.offline} inactive${view === "city" && city ? ` in ${city.name}, ${countryName}` : ` in ${countryName}`}`}
    right={<span className={`livemap-mode ${live}`} title={live === "live" ? "Positions stream in (batched every 3 s)" : "Realtime unavailable: refreshing every 15 s"}>
      <i />{live === "live" ? "Live" : "Polling every 15 s"}{updatedAt ? ` · ${ago(updatedAt)}` : ""}</span>}>
    <div className="livemap-bar toolbar">
      <div className="seg" role="tablist" aria-label="Map view">
        {(["city", "country"] as View[]).map((v) => <button key={v} role="tab" aria-selected={view === v} className={view === v ? "on" : ""} onClick={() => setView(v)}>{v === "city" ? "City" : "Country"}</button>)}
      </div>
      <select aria-label="Country" value={cc} onChange={(e) => { setCc(e.target.value); setSelected(null); setZoneId(""); }}>
        {(countries.length ? countries : [{ code: "ZM", name: "Zambia", cities_active: 0 }]).map((c) =>
          <option key={c.code} value={c.code}>{c.name}{c.cities_active ? ` · ${c.cities_active} active cit${c.cities_active === 1 ? "y" : "ies"}` : " · no active cities"}</option>)}
      </select>
      {view === "city" && <select aria-label="City" value={cityId} disabled={!cityList.length} onChange={(e) => setCityId(e.target.value)}>
        {cityList.length ? cityList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>) : <option value="">No active cities</option>}
      </select>}
      <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
        <option value="all">All riders</option><option value="active">Active (online + on delivery)</option><option value="inactive">Inactive (last known)</option>
      </select>
      {view === "city" && <select aria-label="Zone" value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
        <option value="">All zones</option>{zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
      </select>}
      <input type="search" aria-label="Search riders" placeholder="Search name, phone, plate…" value={q} onChange={(e) => setQ(e.target.value)} />
      <span className="livemap-legend"><i style={{ background: "#16A34A" }} />Online <i style={{ background: "#2563EB" }} />On delivery <i style={{ background: "#9CA3AF" }} />Inactive (last position)
        {staleCount > 0 && <> <i className="stale" />Stale ({staleCount})</>}</span>
    </div>
    {error && <div className="banner err">{error}</div>}

    <div className={`livemap${sel ? " has-card" : ""}`}>
      <aside className="livemap-zones" aria-label={view === "city" ? "Zones" : "Cities"}>
        {view === "city" ? <>
          <h3>Zones <small>{zones.length}</small></h3>
          {zoneId && <button className="link" onClick={() => setZoneId("")}>Show all zones</button>}
          <ul>{zones.map((z) => { const c = zoneCounts[z.id];
            return <li key={z.id}><button className={zoneId === z.id ? "on" : ""} onClick={() => setZoneId(zoneId === z.id ? "" : z.id)}>
              <span>{z.name}{z.is_active === false && <em> · off</em>}</span>
              <span className="zc">{c ? <><b className="o">{c.active}</b><b className="d">{c.on_delivery}</b><b className="x">{c.inactive}</b></> : <b className="x">0</b>}</span>
            </button></li>; })}
            {!cityList.length && loadedCc === cc && <li className="empty">No activated cities in {countryName} yet. Add and activate zones under Zones &amp; cities.</li>}
            {!!cityList.length && !zones.length && <li className="empty">No zones in this city yet. Add them under Zones &amp; cities.</li>}</ul>
        </> : <>
          <h3>Cities</h3>
          <ul>{country.cities.map((c) => { const n = c.rider_counts;
            return <li key={c.id}><button onClick={() => openCity(c.id)}><span>{c.name}{(c.is_active ?? c.isActive) === false && <em> · inactive</em>}</span>
              <span className="zc">{n ? <><b className="o">{n.active}</b><b className="d">{n.on_delivery}</b><b className="x">{n.inactive}</b></> : null}</span></button></li>; })}
            {!country.cities.length && <li className="empty">No activated cities in {countryName} yet. Add and activate zones under Zones &amp; cities.</li>}</ul>
          <p className="hint">Zoom in to an area (level 10+) to see individual riders.</p>
        </>}
      </aside>

      <div className="livemap-map">
        <MapView view={view} city={view === "city" ? city : null} zones={view === "city" ? mapZones : []} zoneCounts={zoneCounts} riders={shown}
          clusters={view === "country" ? country.clusters : []} cities={view === "country" ? country.cities : []} selected={selected} trail={trail}
          bounds={countryBounds} onSelect={setSelected} onCity={openCity} onViewport={onViewport} onFail={() => setUseGoogle(false)} />
      </div>

      {sel && <RiderCard r={sel} zone={zoneName(sel.zone_id)} onClose={() => setSelected(null)} trailOn={!!trail}
        onTrail={async (on) => {
          if (!on) { setTrail(null); return; }
          try { const t = await callAdmin<{ points: [number, number, number, string, string | null][] }>("admin_riderTrail", { riderId: sel.rider_id });
            setTrail(t.points.map(([lat, lng]) => ({ lat, lng }))); if (!t.points.length) setError("No trail recorded for this rider in the last 8 hours."); }
          catch (e) { setError(errText(e)); }
        }} />}
    </div>

    {view === "city" && <Panel title={`Riders in view (${shown.length})`}>
      <Table rows={shown.slice(0, 200).map((r) => ({ ...r, id: r.rider_id }))} onRow={(r) => setSelected(r.rider_id)} empty="No riders match these filters."
        cols={[{ h: "Rider", r: (r) => <b>{r.name}</b> }, { h: "Status", r: (r) => <StatusPill r={r} /> }, { h: "Zone", r: (r) => zoneName(r.zone_id) },
          { h: "Phone", r: (r) => r.phone_masked ?? "—" }, { h: "Vehicle", r: (r) => [r.vehicle, r.plate].filter(Boolean).join(" · ") || "—" },
          { h: "Last seen", r: (r) => r.is_last_known ? `Last online ${clock(r.last_online_at)}` : ago(r.last_seen_at) }]} />
    </Panel>}

    {admin?.role !== "dispatcher" && <AllRiders canSee={can(admin, "operations", "finance", "compliance", "support", "analyst")} />}
  </Page>;
}

function StatusPill({ r }: { r: MapRider }) {
  return <>{r.status === "on_delivery" ? <Pill tone="info">On delivery</Pill> : r.status === "online" ? <Pill tone="ok">Online</Pill> : <Pill tone="grey">Inactive</Pill>}
    {isStale(r) && <> <Pill tone="warn">Stale</Pill></>}</>;
}

function RiderCard({ r, zone, onClose, onTrail, trailOn }: { r: MapRider; zone: string; onClose: () => void; onTrail: (on: boolean) => void; trailOn: boolean }) {
  const [phone, setPhone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showTrail, setShowTrail] = useState(trailOn);
  useEffect(() => { setPhone(null); setShowTrail(false); }, [r.rider_id]);
  return <aside className="livemap-card" aria-label={`Rider ${r.name}`}>
    <div className="lc-head"><div><b>{r.name}</b><div><StatusPill r={r} /></div></div><button className="link" aria-label="Close" onClick={onClose}>✕</button></div>
    <dl>
      <dt>Status</dt><dd>{statusLabel(r.status)}{isStale(r) ? ` · no GPS for ${ago(r.last_seen_at).replace(" ago", "")}` : ""}</dd>
      <dt>{r.is_last_known ? "Last online" : "Zone"}</dt>
      <dd>{r.is_last_known ? `In ${zone} at ${clock(r.last_online_at)} (${ago(r.last_online_at)})` : zone}</dd>
      {!r.is_last_known && <><dt>Last ping</dt><dd>{ago(r.last_seen_at)}</dd></>}
      <dt>Vehicle</dt><dd>{[r.vehicle, r.plate].filter(Boolean).join(" · ") || "—"}</dd>
      <dt>Phone</dt><dd>{phone ? <a href={`tel:${phone}`}>{phone}</a> : <>{r.phone_masked ?? "—"} <button className="link" disabled={busy}
        onClick={async () => { setBusy(true); try { setPhone((await callAdmin<{ msisdn: string | null }>("admin_revealRiderPhone", { riderId: r.rider_id })).msisdn ?? "Not on file"); } finally { setBusy(false); } }}>
        Show number</button></>}</dd>
      <dt>Position</dt><dd className="mono">{r.lat.toFixed(5)}, {r.lng.toFixed(5)}</dd>
    </dl>
    {phone && <p className="hint">Revealing a number is recorded in the audit log.</p>}
    <label className="lc-trail"><input type="checkbox" checked={showTrail} onChange={(e) => { setShowTrail(e.target.checked); onTrail(e.target.checked); }} /> Show trail (last 8 h)</label>
  </aside>;
}

/** Account-level list (KYC, wallets, zones) from Firestore, as before. */
function AllRiders({ canSee }: { canSee: boolean }) {
  const riders = useCollection("users").rows.filter((u) => u.role === "RIDER");
  const presence = useCollection("riderPresence").rows;
  const wallets = useCollection("riderWallets").rows;
  if (!canSee) return null;
  const p = (id: string) => presence.find((x) => x.id === id);
  const w = (id: string) => wallets.find((x) => x.id === id);
  return <Panel title={`All riders (${riders.length})`}>
    <Table rows={riders} cols={[
      { h: "Rider", r: (r) => <b>{r.fullName}</b> }, { h: "Mobile", r: (r) => maskMsisdn(r.msisdn) }, { h: "City", r: (r) => r.district },
      { h: "Vehicle", r: (r) => r.vehicle ?? "—" }, { h: "Status", r: (r) => <StatePill s={r.accountStatus} /> },
      { h: "Online", r: (r) => p(r.id)?.isOnline ? <Pill tone="ok">Online</Pill> : <Pill tone="grey">Offline</Pill> },
      { h: "Active", r: (r) => p(r.id)?.activeCount ?? 0 }, { h: "Deliveries", r: (r) => w(r.id)?.completedDeliveries ?? 0 },
      { h: "Tier", r: (r) => w(r.id)?.tier ?? "Starter" }, { h: "Selo Ledger", r: (r) => k(w(r.id)?.availableNgwee) }, { h: "Social Fund", r: (r) => k(w(r.id)?.socialFundNgwee) },
      { h: "Zones", r: (r) => (p(r.id)?.zoneIds ?? []).join(", ") || "—" }]} />
    <p style={{ color: "var(--mute)", margin: "8px 0 0" }}>Admins can view rider zones and ledgers but cannot change a rider's zones or start a withdrawal for them.</p>
  </Panel>;
}

