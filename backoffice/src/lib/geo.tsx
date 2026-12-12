/**
 * Shared country / city / zone pick lists for every back-office screen. They come from what is already set up on
 * the platform (Countries & tax in the Global Franchise Control Centre, and Zones & cities), so nobody types a code.
 */
import { useEffect, useState } from "react";
import { callAdmin } from "./data";

export interface GeoCountry { code: string; name: string; currency: string; operating_status: string; cities_active: number }
export interface GeoZone { id: string; name: string; is_active: boolean }
export interface GeoCity { id: string; name: string; country_code: string; province_id: string; province: string | null; is_active: boolean; zones: GeoZone[] }
export interface GeoOptions { countries: GeoCountry[]; cities: GeoCity[] }

let cache: Promise<GeoOptions> | null = null;
/** One fetch per page load, shared by every picker. */
export function loadGeo(fresh = false): Promise<GeoOptions> {
  if (!cache || fresh) cache = callAdmin<GeoOptions>("admin_geoOptions", {}).catch(() => { cache = null; return { countries: [], cities: [] }; });
  return cache;
}

export function useGeo() {
  const [g, setG] = useState<GeoOptions | null>(null);
  useEffect(() => { let on = true; loadGeo().then((r) => on && setG(r)); return () => { on = false; }; }, []);
  return {
    loaded: g !== null,
    countries: g?.countries ?? [],
    cities: (cc?: string, activeOnly = false) => (g?.cities ?? []).filter((c) => (!cc || c.country_code === cc) && (!activeOnly || c.is_active)),
    zones: (cityId?: string, cc?: string, activeOnly = false) => (g?.cities ?? []).filter((c) => (!cityId || c.id === cityId) && (!cc || c.country_code === cc))
      .flatMap((c) => c.zones.filter((z) => !activeOnly || z.is_active).map((z) => ({ ...z, cityId: c.id, cityName: c.name }))),
    country: (cc: string) => g?.countries.find((c) => c.code === cc),
  };
}

type Sel = { id?: string; value: string; onChange: (v: string) => void; disabled?: boolean; style?: React.CSSProperties; "aria-label"?: string };

/** Countries set up on the platform. `all` adds an "All" option with value "". */
export function CountrySelect({ all, ...p }: Sel & { all?: string }) {
  const g = useGeo();
  const known = g.countries.some((c) => c.code === p.value);
  return <select id={p.id} aria-label={p["aria-label"] ?? "Country"} value={p.value} disabled={p.disabled} style={p.style} onChange={(e) => p.onChange(e.target.value)}>
    {all !== undefined && <option value="">{all}</option>}
    {!g.loaded && p.value && <option value={p.value}>{p.value}</option>}
    {g.loaded && p.value && !known && <option value={p.value}>{p.value} (not set up)</option>}
    {g.countries.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.code})</option>)}
  </select>;
}

/** Cities from Zones & cities for a country (active ones only unless `includeInactive`). Value is the city id, or the
 *  city name with `byName` for screens that store names. */
export function CitySelect({ countryCode, all, includeInactive, byName, ...p }: Sel & { countryCode?: string; all?: string; includeInactive?: boolean; byName?: boolean }) {
  const g = useGeo();
  const list = g.cities(countryCode, !includeInactive);
  const key = (c: GeoCity) => (byName ? c.name : c.id);
  const known = list.some((c) => key(c) === p.value);
  return <select id={p.id} aria-label={p["aria-label"] ?? "City"} value={p.value} disabled={p.disabled} style={p.style} onChange={(e) => p.onChange(e.target.value)}>
    <option value="">{all ?? (list.length ? "Choose a city…" : g.loaded ? "No active cities — add zones in Zones & cities" : "Loading…")}</option>
    {p.value && !known && <option value={p.value}>{p.value}</option>}
    {list.map((c) => <option key={c.id} value={key(c)}>{c.name}{c.province ? ` · ${c.province}` : ""}{c.is_active ? "" : " (no active zones)"}</option>)}
  </select>;
}

/** Tick-box list of zones (grouped by city) for screens that take several zone ids. */
export function ZoneMultiPick({ value, onChange, countryCode, disabled }: { value: string[]; onChange: (ids: string[]) => void; countryCode?: string; disabled?: boolean }) {
  const g = useGeo();
  const cities = g.cities(countryCode).filter((c) => c.zones.length);
  const unknown = value.filter((id) => !cities.some((c) => c.zones.some((z) => z.id === id)));
  const flip = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  if (g.loaded && !cities.length && !unknown.length) return <span style={{ color: "var(--mute)" }}>No zones set up yet — add them in Zones & cities.</span>;
  return <div style={{ maxHeight: 220, overflow: "auto", border: "1px solid var(--line)", borderRadius: 8, padding: "6px 10px" }}>
    {cities.map((c) => <div key={c.id}><b style={{ fontSize: 12 }}>{c.name}</b>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 14px" }}>{c.zones.map((z) => <label key={z.id} className="check">
        <input type="checkbox" disabled={disabled} checked={value.includes(z.id)} onChange={() => flip(z.id)} />{z.name}{z.is_active ? "" : " (off)"}</label>)}</div></div>)}
    {unknown.length > 0 && <div><b style={{ fontSize: 12 }}>Not in Zones & cities</b>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 14px" }}>{unknown.map((id) => <label key={id} className="check">
        <input type="checkbox" disabled={disabled} checked onChange={() => flip(id)} />{id}</label>)}</div></div>}
  </div>;
}
