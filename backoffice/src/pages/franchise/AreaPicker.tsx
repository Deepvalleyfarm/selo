import { useEffect, useState } from "react";
import { callAdmin } from "../../lib/data";

/** Area keys as the server stores them: country:ZM, province:<id>, city:<id>, zone:<id> (functions/src/franchise/scope.ts). */
type Zone = { id: string; name: string };
type City = { id: string; name: string; zones?: Zone[] };
type Hier = { country?: { code: string; name: string }; provinces: { id: string; name: string; cities: City[] }[] };

export function useHierarchy() {
  const [h, setH] = useState<Hier | null>(null);
  useEffect(() => { callAdmin<Hier>("admin_geoHierarchy", {}).then(setH).catch(() => setH({ provinces: [] })); }, []);
  return h;
}

export function areaLabel(h: Hier | null, key: string) {
  const [kind, id] = key.split(":");
  if (kind === "country") return h?.country?.code === id ? h.country.name : id;
  for (const p of h?.provinces ?? []) {
    if (kind === "province" && p.id === id) return p.name;
    for (const c of p.cities) {
      if (kind === "city" && c.id === id) return c.name;
      const z = c.zones?.find((x) => x.id === id);
      if (kind === "zone" && z) return `${z.name} (${c.name})`;
    }
  }
  return key;
}

/** Tick a whole country, province, city or zone. Choosing a larger area covers everything inside it. */
export function AreaPicker({ value, onChange, zones = true }: { value: string[]; onChange: (v: string[]) => void; zones?: boolean }) {
  const h = useHierarchy();
  const [open, setOpen] = useState<string | null>(null);
  if (!h) return <p style={{ color: "var(--mute)" }}>Loading areas…</p>;
  const has = (k: string) => value.includes(k);
  const flip = (k: string) => onChange(has(k) ? value.filter((x) => x !== k) : [...value, k]);
  const Box = ({ k, label }: { k: string; label: string }) => <label className="check"><input type="checkbox" checked={has(k)} onChange={() => flip(k)} />{label}</label>;
  const cc = h.country?.code ?? "ZM";
  return <div className="areapick">
    <Box k={`country:${cc}`} label={`${h.country?.name ?? cc} (whole country)`} />
    {h.provinces.map((p) => <div key={p.id} style={{ marginLeft: 16 }}>
      <Box k={`province:${p.id}`} label={p.name} />
      <div style={{ marginLeft: 16, display: "flex", flexWrap: "wrap", gap: "2px 14px" }}>
        {p.cities.map((c) => <span key={c.id}>
          <Box k={`city:${c.id}`} label={c.name} />
          {zones && !!c.zones?.length && <button type="button" className="link" style={{ marginLeft: 6 }} onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? "hide zones" : `${c.zones.length} zones`}</button>}
        </span>)}
      </div>
      {p.cities.filter((c) => open === c.id).map((c) => <div key={c.id} style={{ marginLeft: 32, display: "flex", flexWrap: "wrap", gap: "2px 14px" }}>
        {c.zones!.map((z) => <Box key={z.id} k={`zone:${z.id}`} label={z.name} />)}
      </div>)}
    </div>)}
    {value.length > 0 && <p style={{ color: "var(--mute)", margin: "6px 0 0" }}>Selected: {value.map((k) => areaLabel(h, k)).join(", ")}</p>}
  </div>;
}
