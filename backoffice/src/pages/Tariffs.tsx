import { useEffect, useMemo, useState } from "react";
import { callAdmin } from "../lib/data";
import { Kpi, Page, Panel, Pill, Table } from "../lib/ui";
import { CountrySelect, useGeo, ZoneMultiPick } from "../lib/geo";

/**
 * Delivery tariffs (Configuration). Super Admin publishes vehicle tariffs that feed the EXISTING delivery fee calculation;
 * finance/operations prepare drafts. Nothing reaches checkout until published. Server: functions/src/tariffs-admin.ts.
 */
/** Categories that carry parcels (functions/src/tariffs.ts PARCEL_CATEGORY_IDS). Others carry marketplace orders only. */
const PARCEL_CATEGORY_IDS = ["motorbike", "van", "small_truck", "medium_truck", "heavy_truck"];
type Cat = { id: string; label: string; vehicles: string[]; maxKg: number; baseFee: number; perKm: number; minFee: number; platformPct: number; fuelType: "petrol" | "diesel";
  litresPer100Km: number; maintenancePerKm: number; tyresPerKm: number; depreciationPerKm: number; otherPerKm: number; labourPerHour: number; avgSpeedKmh: number; active: boolean };
type Surcharges = { extendedFromKm: number; extendedPerKm: number; difficultAccessFee: number; difficultAccessZoneIds: string[]; heavyFromKg: number; heavyPerKg: number;
  additionalStopFee: number; waitingFreeMin: number; waitingPerMin: number; loadingFee: number };
type Draft = { scope: { marketplace: boolean; parcels: boolean }; categories: Cat[]; surcharges: Surcharges; returnTripFactor: number };
type Est = { km: number; operatingKm: number; feeNgwee: number; riderPayoutNgwee: number; platformNgwee: number; socialFundNgwee: number; fuelNgwee: number; vehicleCostNgwee: number; labourNgwee: number;
  operatingCostNgwee: number; riderMarginNgwee: number; sustainable: boolean; costCoverPct: number };
type Assessment = { id: string; label: string; active: boolean; fuelPerKmNgwee: number; rows: Est[]; insufficientAt: number[] }[];
type State = { canPublish: boolean; draft: Draft; draftIsProposal: boolean; draftMeta: { updatedBy?: string; updatedAt?: number }; problems: string[];
  published: (Draft & { version: number; publishedBy?: string; publishedAt?: number; effectiveFromMs: number; reason?: string }) | null; scheduled: any; legacy: Record<string, number>;
  fuel: { petrol: number; diesel: number; isDefault: boolean; updatedBy: string | null; updatedAt: number | null }; assessment: Assessment; publishedAssessment: Assessment | null;
  comparison: { id: string; label: string; legacy: boolean; current: { baseFee: number; perKm: number; minFee: number; platformPct: number; source: string }; proposed: { baseFee: number; perKm: number; minFee: number; platformPct: number };
    at10km: { currentNgwee: number; proposedNgwee: number } }[];
  history: { id: string; version: number; status: string; publishedBy: string; publishedAt: number | null; effectiveFromMs: number | null; reason: string; categories: Partial<Cat>[]; previous: any }[];
  fuelHistory: { id: string; petrol: number; diesel: number; previous: { petrol: number; diesel: number } | null; by: string; at: number | null; reason: string }[]; weightBands: string[] };

const K = (n: number) => `K${(n / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (ms?: number | null) => ms ? new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
const TABS = [["draft", "Tariffs & publish"], ["preview", "Fee preview"], ["costs", "Operating costs"], ["economics", "Delivery economics"], ["history", "History"], ["fuel", "Fuel prices"]] as const;
const PRICE: [keyof Cat, string, number][] = [["maxKg", "Max load (kg)", 1], ["baseFee", "Base (K)", 0.5], ["perKm", "Per km (K)", 0.1], ["minFee", "Minimum (K)", 0.5], ["platformPct", "Platform %", 0.5]];
const COST: [keyof Cat, string, number][] = [["litresPer100Km", "L / 100 km", 0.1], ["maintenancePerKm", "Maint. K/km", 0.05], ["tyresPerKm", "Tyres K/km", 0.05], ["depreciationPerKm", "Deprec. K/km", 0.05],
  ["otherPerKm", "Other K/km", 0.05], ["labourPerHour", "Labour K/h", 1], ["avgSpeedKmh", "Speed km/h", 1]];
const SUR: [keyof Surcharges, string, string][] = [["extendedFromKm", "Long distance from (km)", "0 = off"], ["extendedPerKm", "Long distance, per extra km (K)", "charged before payment"],
  ["difficultAccessFee", "Hard-to-reach drop-off (K)", "zones listed below"], ["heavyFromKg", "Heavy parcel from (kg)", ""], ["heavyPerKg", "Heavy parcel, per kg above (K)", "parcels; replaces the current heavy fee"],
  ["additionalStopFee", "Extra stop (K)", "configured, not charged yet"], ["waitingFreeMin", "Free waiting (min)", "configured, not charged yet"], ["waitingPerMin", "Waiting, per minute (K)", "configured, not charged yet"],
  ["loadingFee", "Loading assistance (K)", "configured, not charged yet"]];
const num = (v: string) => (v.trim() === "" ? NaN : Number(v));
/** Which country's tariffs this page shows (Zambia's platform tariffs, or a launch country's own, in its currency). */
let CC = "ZM";
const call = <T = any,>(name: string, data: Record<string, unknown>) => callAdmin<T>(name, { ...data, countryCode: CC });

export default function Tariffs() {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("draft");
  const [s, setS] = useState<State | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cc, setCc] = useState("ZM");
  const geo = useGeo();
  const load = () => call<State>("admin_tariffs", {}).then((r) => { setS(r); setDraft(structuredClone(r.draft)); setDirty(false); }).catch((e) => setErr(String(e?.message ?? e)));
  useEffect(() => { CC = cc; setS(null); load(); }, [cc]);
  const act = async (name: string, data: Record<string, unknown>, done: string) => {
    setBusy(true); setErr(null); setOk(null);
    try { const r: any = await call(name, data); setOk(typeof done === "string" ? done : ""); await load(); return r; }
    catch (e) { setErr(String((e as Error).message ?? e)); return null; } finally { setBusy(false); }
  };
  const edit = (i: number, k: keyof Cat, v: unknown) => { setDraft((d) => d && { ...d, categories: d.categories.map((c, j) => (j === i ? { ...c, [k]: v } : c)) }); setDirty(true); };
  const editSur = (k: keyof Surcharges, v: unknown) => { setDraft((d) => d && { ...d, surcharges: { ...d.surcharges, [k]: v } }); setDirty(true); };
  const addCategory = () => { setDraft((d) => d && { ...d, categories: [...d.categories, { id: `category_${d.categories.length + 1}`, label: "New category", vehicles: [], maxKg: 50, baseFee: 0, perKm: 0, minFee: 0,
    platformPct: 8, fuelType: "petrol", litresPer100Km: 0, maintenancePerKm: 0, tyresPerKm: 0, depreciationPerKm: 0, otherPerKm: 0, labourPerHour: 0, avgSpeedKmh: 25, active: false }] }); setDirty(true); };
  const live = s?.published;

  return <Page title="Delivery tariffs" sub="Base fee, rate per km and minimum per vehicle category, fed into the existing delivery price calculation. Changes reach checkout only when a Super Admin publishes them."
    right={<><CountrySelect value={cc} onChange={setCc} />
      <button className="btn ghost" style={{ marginLeft: 8 }} onClick={load}>Reload</button></>}>
    {cc !== "ZM" && s && <div className="banner warn" role="status"><span>{geo.country(cc)?.name ?? cc}: amounts on this page are in <b>{(s as any).currency}</b> (where it says K, read {(s as any).currency}).
      These tariffs apply to deliveries and parcels in this country only. Without a published set the country's base and per-km fees apply.</span></div>}
    {s && <div className={`banner ${live ? "ok" : "warn"}`} role="status"><span>
      {live ? <>Vehicle tariffs <b>v{live.version}</b> are live for {[live.scope.marketplace && "marketplace orders", live.scope.parcels && "parcels"].filter(Boolean).join(" and ")} since {when(live.effectiveFromMs)} · published by {live.publishedBy ?? "—"}{live.reason ? ` · “${live.reason}”` : ""}</>
        : <>Vehicle tariffs are <b>not live</b>. Checkout uses the current platform fee for every vehicle: marketplace K{s.legacy.deliveryBaseFee} + K{s.legacy.deliveryFeePerKm}/km, parcels K{s.legacy.parcelBaseFee} + K{s.legacy.parcelPerKmRate}/km (min K{s.legacy.parcelMinFee}).</>}
      {s.scheduled && <> · v{s.scheduled.version} scheduled from {when(s.scheduled.effectiveFromMs)}</>}
    </span></div>}
    {err && <div className="banner err" role="alert">{err}</div>}
    {ok && <div className="banner ok">{ok}</div>}
    <div className="tabs" role="tablist">{TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>

    {s && draft && tab === "draft" && <>
      <Panel title={s.draftIsProposal ? "Recommended starting tariffs (draft — not live)" : "Draft (not live until published)"}
        right={<span style={{ fontSize: 12, fontWeight: 400, opacity: .75 }}>{s.draftMeta.updatedBy ? `Last saved by ${s.draftMeta.updatedBy} · ${when(s.draftMeta.updatedAt)}` : "Not saved yet"}{dirty ? " · unsaved changes" : ""}</span>}>
        {s.draftIsProposal && <p style={{ fontSize: 13, marginTop: 0 }}>These are the proposed values for approval. Edit them, save the draft, check the preview and operating costs, then publish.</p>}
        <div className="tablewrap"><table>
          <thead><tr><th>Active</th><th>Category</th><th>Rider vehicles</th><th>Parcels</th>{PRICE.map(([, h]) => <th key={h}>{h}</th>)}<th>At 10 km</th></tr></thead>
          <tbody>{draft.categories.map((c, i) => <tr key={i}>
            <td><input type="checkbox" checked={c.active} onChange={(e) => edit(i, "active", e.target.checked)} aria-label={`${c.label} active`} /></td>
            <td><input value={c.label} onChange={(e) => edit(i, "label", e.target.value)} aria-label="Category name" style={{ width: 130 }} />
              <div style={{ fontSize: 11, opacity: .6 }}>{s.draft.categories.some((x) => x.id === c.id) ? c.id : <input value={c.id} onChange={(e) => edit(i, "id", e.target.value)} aria-label="Category id" style={{ width: 120 }} />}</div></td>
            <td><input value={c.vehicles.join(", ")} onChange={(e) => edit(i, "vehicles", e.target.value.split(",").map((v) => v.trim()).filter(Boolean))} aria-label="Rider vehicles" style={{ width: 150 }} /></td>
            <td title="Parcels go by motorbike, van or truck only">{PARCEL_CATEGORY_IDS.includes(c.id) ? "Yes" : "No"}</td>
            {PRICE.map(([k, h, step]) => <td key={k}><input type="number" min={0} step={step} value={Number.isFinite(c[k] as number) ? String(c[k]) : ""} onChange={(e) => edit(i, k, num(e.target.value))} aria-label={`${c.label} ${h}`} style={{ width: 80 }} /></td>)}
            <td>{K(Math.max(c.minFee * 100, Math.round((c.baseFee + 10 * c.perKm) * 100)))}</td>
          </tr>)}</tbody>
        </table></div>
        <div className="toolbar" style={{ marginTop: 10 }}><button className="btn ghost" onClick={addCategory}>Add category</button>
          <label className="check" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><input type="checkbox" checked={draft.scope.marketplace} onChange={(e) => { setDraft({ ...draft, scope: { ...draft.scope, marketplace: e.target.checked } }); setDirty(true); }} /> Apply to marketplace orders</label>
          <label className="check" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><input type="checkbox" checked={draft.scope.parcels} onChange={(e) => { setDraft({ ...draft, scope: { ...draft.scope, parcels: e.target.checked } }); setDirty(true); }} /> Apply to parcels</label></div>
        <p style={{ fontSize: 12, opacity: .75 }}>Parcels go by motorbike, van or truck only (the Parcels column). Bicycle, car, SUV and pickup prices apply to marketplace orders. Passenger rides have their own prices per car type (Safety → Rides).</p>
        <p style={{ fontSize: 12, opacity: .75 }}>Fee = the higher of the minimum and base + km × rate, rounded to the ngwee (the existing formula). Platform % is the platform's share of the delivery fee; the rider gets the rest less the Social Fund. Orders already placed keep the fee and split they were sold with.</p>
      </Panel>
      <Panel title="Operating cost assumptions (estimates for the cost check; never charged)">
        <div className="tablewrap"><table>
          <thead><tr><th>Category</th><th>Fuel</th>{COST.map(([, h]) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{draft.categories.map((c, i) => <tr key={i}><td>{c.label}</td>
            <td><select value={c.fuelType} onChange={(e) => edit(i, "fuelType", e.target.value)} aria-label={`${c.label} fuel`}><option value="petrol">Petrol</option><option value="diesel">Diesel</option></select></td>
            {COST.map(([k, h, step]) => <td key={k}><input type="number" min={0} step={step} value={Number.isFinite(c[k] as number) ? String(c[k]) : ""} onChange={(e) => edit(i, k, num(e.target.value))} aria-label={`${c.label} ${h}`} style={{ width: 76 }} /></td>)}
          </tr>)}</tbody>
        </table></div>
        <div className="field" style={{ maxWidth: 360, marginTop: 10 }}><label htmlFor="rtf">Return journey factor (0–1, share of the trip assumed driven back empty)</label>
          <input id="rtf" type="number" min={0} max={1} step={0.1} value={draft.returnTripFactor} onChange={(e) => { setDraft({ ...draft, returnTripFactor: num(e.target.value) }); setDirty(true); }} /></div>
      </Panel>
      <Panel title="Surcharges (shown to the buyer before payment and recorded on the order)">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 12 }}>
          {SUR.map(([k, l, note]) => <div className="field" key={k}><label htmlFor={`s-${k}`}>{l}</label>
            <input id={`s-${k}`} type="number" min={0} step={0.5} value={Number.isFinite(draft.surcharges[k] as number) ? String(draft.surcharges[k]) : ""} onChange={(e) => editSur(k, num(e.target.value))} />
            {note && <small style={{ opacity: .65 }}>{note}</small>}</div>)}
          <div className="field" style={{ gridColumn: "1 / -1" }}><label>Hard-to-reach zones</label>
            <ZoneMultiPick countryCode={cc} value={draft.surcharges.difficultAccessZoneIds} onChange={(ids) => editSur("difficultAccessZoneIds", ids)} /></div>
        </div>
      </Panel>
      <Panel title="Check and save">
        {s.problems.length > 0 && !dirty && <div className="banner err"><b>Fix before publishing:</b><ul style={{ margin: "4px 0 0 18px" }}>{s.problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
        <div className="toolbar"><button className="btn" disabled={busy || !dirty} onClick={() => act("admin_tariffs_saveDraft", { draft }, "Draft saved. It is not live.")}>Save draft</button>
          <button className="btn ghost" disabled={busy || !dirty} onClick={() => { setDraft(structuredClone(s.draft)); setDirty(false); }}>Discard changes</button></div>
      </Panel>
      <Panel title="Compared with what checkout charges now">
        <Table rows={s.comparison} cols={[{ h: "Category", r: (r) => r.label }, { h: "Now", r: (r) => `K${r.current.baseFee} + K${r.current.perKm}/km${r.current.minFee ? `, min K${r.current.minFee}` : ""} · ${r.current.platformPct}%` },
          { h: "Source now", r: (r) => <span style={{ fontSize: 12 }}>{r.current.source}</span> }, { h: "Draft", r: (r) => `K${r.proposed.baseFee} + K${r.proposed.perKm}/km, min K${r.proposed.minFee} · ${r.proposed.platformPct}%` },
          { h: "10 km now → draft", r: (r) => <span>{K(r.at10km.currentNgwee)} → <b>{K(r.at10km.proposedNgwee)}</b></span> }]} />
      </Panel>
      <PublishPanel s={s} dirty={dirty} busy={busy} act={act} />
    </>}
    {s && draft && tab === "preview" && <Preview s={s} draft={draft} dirty={dirty} />}
    {s && tab === "costs" && <Costs a={s.assessment} live={s.publishedAssessment} fuel={s.fuel} />}
    {s && tab === "economics" && <Economics />}
    {s && tab === "history" && <History s={s} />}
    {s && tab === "fuel" && <Fuel s={s} busy={busy} act={act} />}
  </Page>;
}

function PublishPanel({ s, dirty, busy, act }: { s: State; dirty: boolean; busy: boolean; act: (n: string, d: Record<string, unknown>, ok: string) => Promise<any> }) {
  const [reason, setReason] = useState("");
  const [at, setAt] = useState("");
  const [confirm, setConfirm] = useState<"publish" | "disable" | null>(null);
  if (!s.canPublish) return <Panel title="Publish"><p style={{ fontSize: 13 }}>Only a Super Admin can publish or switch off tariffs. Save your draft and ask a Super Admin to review it.</p></Panel>;
  const blocked = dirty ? "Save the draft first." : s.problems.length ? "Fix the problems listed above first." : reason.trim().length < 5 ? "Give a reason (at least 5 characters)." : null;
  return <Panel title="Publish (Super Admin)">
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
      <div className="field"><label htmlFor="reason">Reason for the change (recorded in the history)</label><input id="reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Approved by the board, fuel up 8%" /></div>
      <div className="field"><label htmlFor="eff">Effective from (leave empty for now)</label><input id="eff" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></div>
    </div>
    {confirm === null && <div className="toolbar"><button className="btn" disabled={busy || !!blocked} title={blocked ?? ""} onClick={() => setConfirm("publish")}>Publish draft…</button>
      {s.published && <button className="btn ghost" disabled={busy || reason.trim().length < 5} onClick={() => setConfirm("disable")}>Switch off vehicle tariffs…</button>}
      {blocked && <small style={{ alignSelf: "center", opacity: .7 }}>{blocked}</small>}</div>}
    {confirm === "publish" && <div className="banner warn">New orders and parcels will be priced with these tariffs {at ? `from ${new Date(at).toLocaleString("en-GB")}` : "immediately"}. Orders already placed keep their price and rider payout. Continue?
      <div className="toolbar" style={{ marginTop: 8 }}><button className="btn" disabled={busy} onClick={async () => { await act("admin_tariffs_publish", { reason, effectiveFromMs: at ? new Date(at).getTime() : null }, at ? "Published and scheduled." : "Published. New checkouts use the new tariffs."); setConfirm(null); setReason(""); }}>Yes, publish</button>
        <button className="btn ghost" onClick={() => setConfirm(null)}>Cancel</button></div></div>}
    {confirm === "disable" && <div className="banner warn">Checkout goes back to the platform-wide base and per-km fee for every vehicle. Paid orders keep theirs. Continue?
      <div className="toolbar" style={{ marginTop: 8 }}><button className="btn" disabled={busy} onClick={async () => { await act("admin_tariffs_disable", { reason }, "Vehicle tariffs switched off."); setConfirm(null); setReason(""); }}>Yes, switch off</button>
        <button className="btn ghost" onClick={() => setConfirm(null)}>Cancel</button></div></div>}
  </Panel>;
}

function Preview({ s, draft, dirty }: { s: State; draft: Draft; dirty: boolean }) {
  const [km, setKm] = useState("8");
  const [band, setBand] = useState("");
  const [hard, setHard] = useState(false);
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = () => call("admin_tariffs_preview", { km: num(km), weightBand: band || undefined, difficultAccess: hard, draft }).then((x) => { setR(x); setErr(null); }).catch((e) => setErr(String(e?.message ?? e)));
  useEffect(() => { run(); }, []);
  return <Panel title={`Fee preview · ${dirty ? "unsaved draft" : "draft"} through the live calculators`}>
    <div className="toolbar">
      <div className="field"><label htmlFor="pkm">Road distance (km)</label><input id="pkm" type="number" min={0} step={0.1} value={km} onChange={(e) => setKm(e.target.value)} /></div>
      <div className="field"><label htmlFor="pband">Parcel weight</label><select id="pband" value={band} onChange={(e) => setBand(e.target.value)}><option value="">Not a parcel / light</option>{s.weightBands.map((b) => <option key={b}>{b}</option>)}</select></div>
      <label className="check" style={{ alignSelf: "end", display: "inline-flex", alignItems: "center", gap: 6, paddingBottom: 8 }}><input type="checkbox" checked={hard} onChange={(e) => setHard(e.target.checked)} /> Hard-to-reach drop-off</label>
      <button className="btn" style={{ alignSelf: "end" }} onClick={run}>Calculate</button>
    </div>
    {err && <div className="banner err">{err}</div>}
    {r && <Table rows={r.rows} cols={[{ h: "Category", r: (x: any) => <span>{x.label}{!x.active && <> <Pill tone="grey">inactive</Pill></>}</span> },
      { h: "Order delivery fee", r: (x: any) => <b>{K(x.marketplace.deliveryNgwee)}</b> }, { h: "Rider gets", r: (x: any) => K(x.marketplace.riderPayoutNgwee) },
      { h: "Platform", r: (x: any) => K(x.marketplace.platformNgwee) }, { h: "Social Fund", r: (x: any) => K(x.marketplace.socialFundNgwee) },
      { h: "Parcel total (incl. service fee)", r: (x: any) => K(x.parcel.totalNgwee) },
      { h: "Est. operating cost", r: (x: any) => K(x.estimate.operatingCostNgwee) },
      { h: "Cost check", r: (x: any) => x.estimate.sustainable ? <Pill tone="ok">covers costs ({x.estimate.costCoverPct}%)</Pill> : <Pill tone="red">below cost ({x.estimate.costCoverPct}%)</Pill> }]} />}
    <p style={{ fontSize: 12, opacity: .75 }}>Calculated by the same functions checkout uses. Operating cost is an estimate from the category's assumptions and fuel prices, including the return journey factor.</p>
  </Panel>;
}

function Costs({ a, live, fuel }: { a: Assessment; live: Assessment | null; fuel: State["fuel"] }) {
  const [which, setWhich] = useState<"draft" | "live">("draft");
  const rows = which === "live" && live ? live : a;
  const flagged = rows.filter((r) => r.active && r.insufficientAt.length);
  return <Panel title="Is each category priced above its operating cost?" right={live ? <div className="seg">{(["draft", "live"] as const).map((k) => <button key={k} className={which === k ? "on" : ""} onClick={() => setWhich(k)}>{k === "draft" ? "Draft" : "Published"}</button>)}</div> : undefined}>
    {flagged.length > 0 ? <div className="banner warn">Rider payout is below the estimated operating cost for {flagged.map((f) => `${f.label} (at ${f.insufficientAt.join(", ")} km)`).join("; ")}. Prices are never changed automatically.</div>
      : <div className="banner ok">Every active category covers its estimated operating cost at 3, 8, 15 and 30 km.</div>}
    <Table rows={rows} cols={[{ h: "Category", r: (r) => r.label }, { h: "Fuel / km", r: (r) => K(r.fuelPerKmNgwee) },
      ...[0, 1, 2, 3].map((i) => ({ h: `${rows[0]?.rows[i]?.km ?? ""} km: fee · payout · cost`, r: (r: Assessment[number]) => { const e = r.rows[i];
        return <span>{K(e.feeNgwee)} · {K(e.riderPayoutNgwee)} · {K(e.operatingCostNgwee)} <Pill tone={e.sustainable ? "ok" : "red"}>{e.costCoverPct}%</Pill></span>; } }))]} />
    <p style={{ fontSize: 12, opacity: .75 }}>Fuel per km = litres per 100 km ÷ 100 × price (petrol K{fuel.petrol}, diesel K{fuel.diesel}{fuel.isDefault ? ", default" : ""}). Cost = fuel + maintenance + tyres + depreciation + other for the trip and the empty return share, plus driver time (+10 min handling). % = rider payout ÷ estimated cost.</p>
  </Panel>;
}

function Economics() {
  const today = new Date().toISOString().slice(0, 10), monthAgo = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const [f, setF] = useState({ from: monthAgo, to: today, categoryId: "", status: "all", cityId: "", riderUid: "" });
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { callAdmin("admin_deliveryEconomics", { fromMs: Date.parse(`${f.from}T00:00:00`), toMs: Date.parse(`${f.to}T23:59:59`), categoryId: f.categoryId || undefined, status: f.status, cityId: f.cityId || undefined, riderUid: f.riderUid || undefined })
    .then((x) => { setD(x); setErr(null); }).catch((e) => setErr(String(e?.message ?? e))); }, [f]);
  const t = d?.totals;
  return <>
    <Panel><div className="toolbar">
      <div className="field"><label htmlFor="ef">From</label><input id="ef" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
      <div className="field"><label htmlFor="et">To</label><input id="et" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
      <div className="field"><label htmlFor="ec">Vehicle</label><select id="ec" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}><option value="">All vehicles</option><option value="legacy">Before vehicle tariffs</option>{(d?.categories ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></div>
      <div className="field"><label htmlFor="es">Status</label><select id="es" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="all">All</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option><option value="active">In progress</option></select></div>
      <div className="field"><label htmlFor="ea">Area</label><select id="ea" value={f.cityId} onChange={(e) => setF({ ...f, cityId: e.target.value })}><option value="">All areas</option>{(d?.cities ?? []).map((c: string) => <option key={c} value={c}>{c}</option>)}</select></div>
      <div className="field"><label htmlFor="er">Rider id</label><input id="er" value={f.riderUid} onChange={(e) => setF({ ...f, riderUid: e.target.value.trim() })} placeholder="optional" /></div>
    </div>{err && <div className="banner err">{err}</div>}{d?.truncated && <div className="banner warn">Over 4,000 records in this period; narrow the dates for exact totals.</div>}</Panel>
    {t && <div className="kpis"><Kpi label="Paid deliveries" value={t.deliveries} note={`${t.completed} completed · ${t.cancelled} cancelled`} /><Kpi label="Delivery charges" value={K(t.chargesNgwee)} />
      <Kpi label="Rider payouts" value={K(t.payoutsNgwee)} /><Kpi label="Platform delivery revenue" value={K(t.platformRevenueNgwee)} tone="up" /></div>}
    {d && <Panel title="By vehicle category">
      <Table rows={d.byCategory} empty="No deliveries in this period." cols={[{ h: "Category", r: (r: any) => r.label }, { h: "Deliveries", r: (r: any) => r.deliveries }, { h: "Avg charge", r: (r: any) => K(r.avgChargeNgwee) },
        { h: "Avg km", r: (r: any) => r.avgKm }, { h: "Avg payout", r: (r: any) => K(r.avgPayoutNgwee) }, { h: "Est. fuel / op. cost", r: (r: any) => r.estimated ? `${K(r.estFuelNgwee)} / ${K(r.estOperatingNgwee)}` : "—" },
        { h: "Platform revenue", r: (r: any) => K(r.platformRevenueNgwee) }, { h: "Delivery % of goods", r: (r: any) => r.deliveryPctOfGoods == null ? "—" : `${r.deliveryPctOfGoods}%` },
        { h: "Unpaid & cancelled", r: (r: any) => r.unpaidCancelled ? `${r.unpaidCancelled} (delivery ${r.unpaidDeliveryPctOfGoods ?? "—"}% of goods)` : "0" },
        { h: "Check", r: (r: any) => r.payoutBelowEstimate ? <Pill tone="red">payout below est. cost</Pill> : <Pill tone="ok">ok</Pill> }]} />
      <p style={{ fontSize: 12, opacity: .75 }}>Charges and payouts come from each order's own record. Fuel and operating costs are estimates from the current assumptions. "Unpaid & cancelled" is a proxy for checkout abandonment, not proof that price caused it.</p>
    </Panel>}
    {d && <Panel title="Rider utilisation (completed deliveries)">
      <Table rows={d.riders.map((r: any) => ({ ...r, id: r.uid }))} empty="No completed deliveries." cols={[{ h: "Rider", r: (r: any) => r.name }, { h: "Vehicle", r: (r: any) => r.vehicle ?? "—" },
        { h: "Deliveries", r: (r: any) => r.deliveries }, { h: "Per day", r: (r: any) => r.perDay }, { h: "Avg km", r: (r: any) => r.avgKm }, { h: "Earned", r: (r: any) => K(r.earningsNgwee) }]} />
    </Panel>}
  </>;
}

function History({ s }: { s: State }) {
  const [open, setOpen] = useState<string | null>(null);
  const row = useMemo(() => s.history.find((h) => h.id === open), [open, s.history]);
  return <>
    <Panel title="Tariff versions">
      <Table rows={s.history} onRow={(r) => setOpen(r.id)} empty="Nothing published yet. Checkout uses the platform-wide fee."
        cols={[{ h: "Version", r: (r) => `v${r.version}` }, { h: "Status", r: (r) => <Pill tone={r.status === "published" ? "ok" : r.status === "scheduled" ? "info" : "grey"}>{r.status}</Pill> },
          { h: "By", r: (r) => r.publishedBy }, { h: "Published", r: (r) => when(r.publishedAt) }, { h: "Effective", r: (r) => when(r.effectiveFromMs) }, { h: "Reason", r: (r) => r.reason }]} />
    </Panel>
    {row && <Panel title={`v${row.version} · previous and new values`} right={<button className="btn ghost" onClick={() => setOpen(null)}>Close</button>}>
      <p style={{ fontSize: 13 }}>Previous: {row.previous?.kind === "legacy" ? `platform-wide fee K${row.previous.deliveryBaseFee} + K${row.previous.deliveryFeePerKm}/km (parcels K${row.previous.parcelBaseFee} + K${row.previous.parcelPerKmRate}/km)` : row.previous ? `vehicle tariffs v${row.previous.version}` : "—"}</p>
      <Table rows={row.categories.map((c) => ({ ...c, id: c.id ?? "" }))} empty="No categories (tariffs switched off)." cols={[{ h: "Category", r: (c) => c.label }, { h: "Base", r: (c) => `K${c.baseFee}` },
        { h: "Per km", r: (c) => `K${c.perKm}` }, { h: "Minimum", r: (c) => `K${c.minFee}` }, { h: "Platform %", r: (c) => `${c.platformPct}%` }, { h: "Active", r: (c) => (c.active ? "Yes" : "No") }]} />
    </Panel>}
  </>;
}

function Fuel({ s, busy, act }: { s: State; busy: boolean; act: (n: string, d: Record<string, unknown>, ok: string) => Promise<any> }) {
  const [petrol, setPetrol] = useState(String(s.fuel.petrol));
  const [diesel, setDiesel] = useState(String(s.fuel.diesel));
  const [reason, setReason] = useState("");
  return <>
    <Panel title="Fuel price assumptions" right={<span style={{ fontSize: 12, fontWeight: 400, opacity: .75 }}>{s.fuel.updatedBy ? `Updated by ${s.fuel.updatedBy} · ${when(s.fuel.updatedAt)}` : "Default values"}</span>}>
      <p style={{ fontSize: 13, marginTop: 0 }}>Used only for the operating-cost estimates. Changing them never changes a published tariff or an order.</p>
      <div className="toolbar">
        <div className="field"><label htmlFor="fp">Petrol (K per litre)</label><input id="fp" type="number" min={0} step={0.01} value={petrol} onChange={(e) => setPetrol(e.target.value)} disabled={!s.canPublish} /></div>
        <div className="field"><label htmlFor="fd">Diesel (K per litre)</label><input id="fd" type="number" min={0} step={0.01} value={diesel} onChange={(e) => setDiesel(e.target.value)} disabled={!s.canPublish} /></div>
        <div className="field" style={{ minWidth: 260 }}><label htmlFor="fr">Reason / source</label><input id="fr" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. ERB price review, 1 Dec" disabled={!s.canPublish} /></div>
        {s.canPublish ? <button className="btn" style={{ alignSelf: "end" }} disabled={busy} onClick={() => act("admin_fuelPrices_update", { petrol: num(petrol), diesel: num(diesel), reason }, "Fuel prices saved. Cost estimates updated.")}>Save fuel prices</button>
          : <small style={{ alignSelf: "end", opacity: .7 }}>Only a Super Admin can change fuel prices.</small>}
      </div>
    </Panel>
    <Panel title="Fuel price history">
      <Table rows={s.fuelHistory} empty="No changes yet." cols={[{ h: "When", r: (r) => when(r.at) }, { h: "Petrol", r: (r) => `${r.previous ? `K${r.previous.petrol} → ` : ""}K${r.petrol}` },
        { h: "Diesel", r: (r) => `${r.previous ? `K${r.previous.diesel} → ` : ""}K${r.diesel}` }, { h: "By", r: (r) => r.by }, { h: "Reason", r: (r) => r.reason || "—" }]} />
    </Panel>
  </>;
}
