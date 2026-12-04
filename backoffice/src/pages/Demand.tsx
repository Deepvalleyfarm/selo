import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { Kpi, Page, Panel, Pill, Table } from "../lib/ui";

type Count = { id: string; label: string; unassigned: number; active: number };
type ZoneRow = { zoneId: string; name: string; cityId: string; level: string; active: number; unassigned: number; ready: number; new15: number; new30: number; new60: number;
  availableRiders: number; incomingRiders: number; score: number; usual: number; demandPerRider: number; breakdown: Count[] };
type Intel = {
  generatedAtMs: number; filter: string; filters: { id: string; label: string }[]; cities: string[]; cityId: string | null; hours: number;
  totals: { active: number; unassigned: number; ready: number; new15: number; new30: number; new60: number; availableRiders: number; incomingRiders: number; parcels: number; parcelsUnassigned: number };
  byGroup: { id: string; label: string; active: number; unassigned: number; score: number }[];
  byCategory: { name: string; active: number; unassigned: number; group: string }[];
  sources: Record<string, number>; zones: ZoneRow[];
  trend: { hour: string; avgUnassigned: number; avgActive: number; newDeliveries: number; avgRiders: number }[];
};

const LEVEL: Record<string, { tone: "ok" | "warn" | "red" | "info"; label: string; colour: string }> = {
  low: { tone: "ok", label: "Low", colour: "#16A34A" }, moderate: { tone: "warn", label: "Moderate", colour: "#EAB308" },
  high: { tone: "warn", label: "High", colour: "#F97316" }, very_high: { tone: "red", label: "Very high", colour: "#DC2626" },
};
const SOURCE: Record<string, string> = { marketplace_order: "Marketplace orders", restaurant_order: "Restaurant orders", customer_parcel: "Customer parcels",
  merchant_parcel: "Merchant & business parcels", partner_parcel: "Partner API parcels" };
const hourLabel = (h: string) => `${h.slice(6, 8)}/${h.slice(4, 6)} ${h.slice(8, 10)}:00`;

/** Unassigned deliveries (bars) against available riders (line) per hour. */
function Trend({ points }: { points: Intel["trend"] }) {
  const max = Math.max(1, ...points.map((p) => Math.max(p.avgUnassigned, p.avgRiders, p.newDeliveries)));
  const W = 760, H = 170, bw = W / Math.max(1, points.length);
  const y = (v: number) => H - (v / max) * (H - 14);
  const line = points.map((p, i) => `${i ? "L" : "M"}${(i + .5) * bw},${y(p.avgRiders)}`).join(" ");
  return <div style={{ overflowX: "auto" }}>
    <svg viewBox={`0 0 ${W} ${H + 22}`} style={{ width: "100%", minWidth: 420, height: "auto" }} role="img" aria-label="Hourly unassigned deliveries and available riders">
      {points.map((p, i) => <g key={p.hour}>
        <rect x={i * bw + bw * .15} y={y(p.avgUnassigned)} width={bw * .7} height={H - y(p.avgUnassigned)} rx={2} fill="#F97316" opacity={.85}><title>{`${hourLabel(p.hour)} · ${p.avgUnassigned} waiting on average · ${p.newDeliveries} new · ${p.avgRiders} riders`}</title></rect>
        {(points.length <= 24 || i % Math.ceil(points.length / 12) === 0) && <text x={(i + .5) * bw} y={H + 15} fontSize={10} textAnchor="middle" fill="currentColor" opacity={.6}>{p.hour.slice(8, 10)}h</text>}
      </g>)}
      <path d={line} fill="none" stroke="#2563EB" strokeWidth={2} />
    </svg>
    <div style={{ display: "flex", gap: 16, fontSize: 12, opacity: .8 }}><span><b style={{ color: "#F97316" }}>■</b> Average unassigned deliveries</span><span><b style={{ color: "#2563EB" }}>—</b> Average available riders</span></div>
  </div>;
}

export default function Demand() {
  const [filter, setFilter] = useState("all");
  const [hours, setHours] = useState(24);
  const [cityId, setCityId] = useState("");
  const [d, setD] = useState<Intel | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [zone, setZone] = useState<ZoneRow | null>(null);
  const load = (refresh = false) => callAdmin<Intel>("admin_demandIntelligence", { filter, hours, cityId: cityId || undefined, refresh })
    .then((r) => { setD(r); setErr(null); if (!cityId && r.cities.includes("lusaka")) setCityId("lusaka"); }).catch((e) => setErr(String(e?.message ?? e)));
  useEffect(() => { load(); const t = setInterval(load, 60_000); return () => clearInterval(t); }, [filter, hours, cityId]);
  const t = d?.totals;
  const label = d?.filters.find((f) => f.id === filter)?.label ?? "All categories";

  return <Page title="Demand intelligence" sub="Delivery demand across every marketplace category and parcels, against rider supply. Live counts from orders and parcels; refreshed every 2 minutes."
    right={<button className="btn ghost" onClick={() => load(true)}>Refresh now</button>}>
    <Panel>
      <div className="toolbar">
        <div className="field"><label htmlFor="cat">Category</label><select id="cat" value={filter} onChange={(e) => setFilter(e.target.value)}>
          {(d?.filters ?? [{ id: "all", label: "All categories" }]).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          {d && <optgroup label="Single category">{d.byCategory.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}</optgroup>}
        </select></div>
        <div className="field"><label htmlFor="per">History</label><select id="per" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
          {[[6, "Last 6 hours"], [24, "Last 24 hours"], [72, "Last 3 days"], [168, "Last 7 days"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        <div className="field"><label htmlFor="city">Operating location</label><select id="city" value={cityId} onChange={(e) => setCityId(e.target.value)}>
          <option value="">All locations</option>{(d?.cities ?? []).map((c) => <option key={c} value={c}>{c.replace(/-/g, " ").replace(/\b\w/g, (x) => x.toUpperCase())}</option>)}</select></div>
        {d && <span style={{ alignSelf: "end", fontSize: 12, opacity: .7 }}>Updated {new Date(d.generatedAtMs).toLocaleTimeString()}</span>}
      </div>
      {err && <div className="banner err">{err}</div>}
    </Panel>
    {t && <div className="kpis">
      <Kpi label={`Active deliveries · ${label}`} value={t.active} note={`${t.ready} ready for a rider`} />
      <Kpi label="Unassigned" value={t.unassigned} note={`${t.new15} / ${t.new30} / ${t.new60} new in 15 / 30 / 60 min`} tone={t.unassigned > t.availableRiders ? "dn" : "up"} />
      <Kpi label="Riders available" value={t.availableRiders} note={`${t.incomingRiders} incoming · ${(t.unassigned / Math.max(1, t.availableRiders)).toFixed(1)} waiting per rider`} tone={t.availableRiders >= t.unassigned ? "up" : "wn"} />
      <Kpi label="Parcel demand" value={t.parcels} note={`${t.parcelsUnassigned} awaiting a rider`} tone="wn" />
    </div>}
    {d && <Panel title={`Trend · ${label}`}><Trend points={d.trend} /></Panel>}
    {d && <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
      <Panel title="Demand by category group">
        <Table rows={d.byGroup.map((g) => ({ ...g }))} empty="No deliveries right now."
          cols={[{ h: "Group", r: (g) => <a href="#" onClick={(e) => { e.preventDefault(); setFilter(g.id); }}>{g.label}</a> }, { h: "Active", r: (g) => g.active },
            { h: "Unassigned", r: (g) => <b>{g.unassigned}</b> }, { h: "Best zone score", r: (g) => `${g.score}/100` }]} />
      </Panel>
      <Panel title="By category and source">
        <Table rows={d.byCategory.map((c) => ({ ...c, id: c.name }))} empty="No deliveries right now."
          cols={[{ h: "Category", r: (c) => c.name }, { h: "Active", r: (c) => c.active }, { h: "Unassigned", r: (c) => c.unassigned }]} />
        <div style={{ marginTop: 10, fontSize: 13 }}>{Object.entries(d.sources).map(([k, v]) => <div key={k}>{SOURCE[k] ?? k}: <b>{v}</b></div>)}</div>
      </Panel>
    </div>}
    {d && <Panel title={`Zones · ${label}`} right={<span style={{ display: "flex", gap: 8 }}>{Object.values(LEVEL).map((l) => <Pill key={l.label} tone={l.tone}>{l.label}</Pill>)}</span>}>
      <Table rows={d.zones.filter((z) => z.active > 0 || z.availableRiders > 0).map((z) => ({ ...z, id: z.zoneId }))} onRow={setZone} empty="No demand or riders in these zones right now."
        cols={[{ h: "Zone", r: (z) => <span><span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 5, background: LEVEL[z.level]?.colour, marginRight: 6 }} />{z.name}</span> },
          { h: "Level", r: (z) => <Pill tone={LEVEL[z.level]?.tone ?? "info"}>{LEVEL[z.level]?.label ?? z.level}</Pill> },
          { h: "Unassigned", r: (z) => <b>{z.unassigned}</b> }, { h: "Active", r: (z) => z.active }, { h: "New 15/30/60", r: (z) => `${z.new15}/${z.new30}/${z.new60}` },
          { h: "Riders", r: (z) => `${z.availableRiders} + ${z.incomingRiders} incoming` }, { h: "Waiting / rider", r: (z) => z.demandPerRider },
          { h: "Usual (this hour)", r: (z) => z.usual }, { h: "Score", r: (z) => `${z.score}/100` }]} />
    </Panel>}
    {zone && <Panel title={zone.name} right={<button className="btn ghost" onClick={() => setZone(null)}>Close</button>}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 6, fontSize: 14 }}>
        <div>Total unassigned: <b>{zone.unassigned}</b></div>
        {zone.breakdown.map((b) => <div key={b.id}>{b.label}: <b>{b.unassigned}</b> unassigned of {b.active}</div>)}
        <div>Available riders: <b>{zone.availableRiders}</b></div><div>Incoming riders: <b>{zone.incomingRiders}</b></div>
        <div>Opportunity score: <b>{zone.score}/100</b></div>
      </div>
    </Panel>}
  </Page>;
}
