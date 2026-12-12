import { useState } from "react";
import { useGeo, type GeoCity } from "../../lib/geo";

/** Area keys as the server stores them: country:ZM, province:<id>, city:<id>, zone:<id> (functions/src/franchise/scope.ts). */
type Province = { id: string; name: string; cities: GeoCity[] };
type Country = { code: string; name: string; provinces: Province[] };
type Hier = { countries: Country[] };

/** Country › province › city › zone, from the countries and Zones & cities already set up on the platform. */
export function useHierarchy(): Hier | null {
  const g = useGeo();
  if (!g.loaded) return null;
  return { countries: g.countries.map((c) => {
    const provinces: Province[] = [];
    for (const city of g.cities(c.code)) {
      const pid = city.province ? city.province_id : "other";
      let p = provinces.find((x) => x.id === pid);
      if (!p) provinces.push(p = { id: pid, name: city.province ?? "Other cities", cities: [] });
      p.cities.push(city);
    }
    return { code: c.code, name: c.name, provinces: provinces.sort((a, b) => a.name.localeCompare(b.name)) };
  }) };
}

export function areaLabel(h: Hier | null, key: string) {
  const [kind, id] = key.split(":");
  for (const co of h?.countries ?? []) {
    if (kind === "country" && co.code === id) return co.name;
    for (const p of co.provinces) {
      if (kind === "province" && p.id === id) return p.name;
      for (const c of p.cities) {
        if (kind === "city" && c.id === id) return c.name;
        const z = c.zones.find((x) => x.id === id);
        if (kind === "zone" && z) return `${z.name} (${c.name})`;
      }
    }
  }
  return key;
}

/** Tick a whole country, province, city or zone. Choosing a larger area covers everything inside it.
 *  With `countryCode`, only that country's areas are offered. */
export function AreaPicker({ value, onChange, zones = true, countryCode }: { value: string[]; onChange: (v: string[]) => void; zones?: boolean; countryCode?: string }) {
  const h = useHierarchy();
  const [open, setOpen] = useState<string | null>(null);
  if (!h) return <p style={{ color: "var(--mute)" }}>Loading areas…</p>;
  const has = (k: string) => value.includes(k);
  const flip = (k: string) => onChange(has(k) ? value.filter((x) => x !== k) : [...value, k]);
  const Box = ({ k, label }: { k: string; label: string }) => <label className="check"><input type="checkbox" checked={has(k)} onChange={() => flip(k)} />{label}</label>;
  const list = h.countries.filter((c) => !countryCode || c.code === countryCode);
  if (!list.length) return <p style={{ color: "var(--mute)" }}>No areas for this country yet. Add its cities and zones under Zones & cities.</p>;
  return <div className="areapick">
    {list.map((co) => <div key={co.code}>
      <Box k={`country:${co.code}`} label={`${co.name} (whole country)`} />
      {!co.provinces.length && <p style={{ color: "var(--mute)", margin: "2px 0 6px 16px" }}>No cities set up yet in Zones & cities.</p>}
      {co.provinces.map((p) => <div key={p.id} style={{ marginLeft: 16 }}>
        {p.id === "other" ? <b style={{ fontSize: 12 }}>{p.name}</b> : <Box k={`province:${p.id}`} label={p.name} />}
        <div style={{ marginLeft: 16, display: "flex", flexWrap: "wrap", gap: "2px 14px" }}>
          {p.cities.map((c) => <span key={c.id}>
            <Box k={`city:${c.id}`} label={c.name} />
            {zones && c.zones.length > 0 && <button type="button" className="link" style={{ marginLeft: 6 }} onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? "hide zones" : `${c.zones.length} zones`}</button>}
          </span>)}
        </div>
        {p.cities.filter((c) => open === c.id).map((c) => <div key={c.id} style={{ marginLeft: 32, display: "flex", flexWrap: "wrap", gap: "2px 14px" }}>
          {c.zones.map((z) => <Box key={z.id} k={`zone:${z.id}`} label={z.name} />)}
        </div>)}
      </div>)}
    </div>)}
    {value.length > 0 && <p style={{ color: "var(--mute)", margin: "6px 0 0" }}>Selected: {value.map((k) => areaLabel(h, k)).join(", ")}</p>}
  </div>;
}
