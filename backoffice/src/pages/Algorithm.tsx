import { useEffect, useState } from "react";
import { orderBy, limit } from "firebase/firestore";
import { callAdmin, useCollection, useDoc } from "../lib/data";
import { when } from "../lib/format";
import { can, useSession } from "../lib/session";
import { Kpi, Page, Panel, Pill, Table, useAction } from "../lib/ui";

const SIGNALS: [string, string][] = [["watchTimeRatio", "Watch time"], ["like", "Like"], ["share", "Share"], ["enquiry", "Enquiry"], ["save", "Save"],
  ["notInterested", "Not interested"], ["categoryMatch", "Category match"], ["sellerEngagement", "Seller engagement"]];
const DEFAULT: Record<string, number> = { watchTimeRatio: 0.30, like: 0.20, share: 0.18, enquiry: 0.15, save: 0.08, notInterested: -0.25, categoryMatch: 0.05, sellerEngagement: 0.04 };

/** Pillar 3 control room: versioned cohort weights, tuning log, A/B variants, rollback and the guardrails. */
export default function Algorithm() {
  const { admin } = useSession();
  const cur = useDoc("algorithmState/current");
  const versions = useCollection("algorithmState", [orderBy("version", "desc"), limit(40)], "versions").rows.filter((v) => v.id !== "current");
  const guard = useDoc("platformConfig/guardrails");
  const [tab, setTab] = useState("cohorts");
  const { busy, run, Msg } = useAction();
  const cohorts = Object.values((cur?.cohorts ?? {}) as Record<string, any>).sort((a, b) => a.cohortId - b.cohortId);
  const ops = can(admin, "operations");
  const fmt = (v: number, d: number) => <span style={{ color: v > d + 1e-4 ? "var(--ok)" : v < d - 1e-4 ? "var(--brand)" : undefined, fontWeight: v !== d ? 700 : 400 }}>{v?.toFixed(3)}</span>;
  return <Page title="Discovery algorithm" sub={`Version ${cur?.version ?? "—"} · ${cur?.reason ?? ""} · ${when(cur?.updatedAt)} · auto-tunes every 6 h and weekly`}
    right={<div className="seg">{[["cohorts", "Cohorts"], ["ab", "A/B test"], ["history", "Version history"], ["guardrails", "Guardrails"], ["market", "Cars & Property feed"]].map(([k, l]) =>
      <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>}>
    <div className="kpis">
      <Kpi label="Active cohorts" value={cohorts.length} note="k-means, re-clustered weekly" />
      <Kpi label="Algorithm versions" value={cur?.version ?? 0} note="every change kept, replayable" />
      <Kpi label="A/B traffic" value="10%" note="4 variants × 2.5%" />
      <Kpi label="Daily cap" value={`${guard?.sessionCapMinutes ?? 145} min`} note={guard?.enabled === false ? "guardrails OFF" : `notice at ${guard?.warnAtMinutes ?? 130} min`} tone={guard?.enabled === false ? "dn" : "up"} />
    </div>
    <Msg />
    {tab === "cohorts" && <Panel title="Ranking weights and retrieval mix per cohort (green = tuned up, red = tuned down from PRD default)">
      <Table rows={cohorts.map((c) => ({ ...c, id: String(c.cohortId) }))} empty="No cohorts yet — they appear after the first weekly re-cluster." cols={[
        { h: "Cohort", r: (c) => <b>#{c.cohortId}</b> },
        ...SIGNALS.map(([k, n]) => ({ h: n, r: (c: any) => fmt(c.weights?.[k], DEFAULT[k]) })),
        { h: "Mix: cohort / trend / new / explore", r: (c) => <span className="mono">{["cohort", "trending", "recent", "exploration"].map((k) => Math.round((c.mix?.[k] ?? 0) * 100)).join(" / ")}%</span> },
        { h: "Category share", r: (c) => Object.entries(c.categoryShare ?? {}).map(([k, v]) => `${k} ×${Number(v).toFixed(2)}`).join(", ") || "—" },
        { h: "Type boost", r: (c) => c.typeBoost?.until && c.typeBoost.until > Date.now() ? `video ×${c.typeBoost.video} · photo ×${c.typeBoost.photo}` : "—" }]} />
    </Panel>}
    {tab === "ab" && <Panel title="Weekly A/B test: winner replaces current weights if it beats control by 2% on sessions and conversion">
      <Table rows={(cur?.variants ?? []).map((v: any, i: number) => ({ ...v, id: `v${i}` }))} cols={[
        { h: "Variant", r: (v) => <b>{v.id}</b> }, { h: "Traffic", r: () => "2.5%" }, ...SIGNALS.map(([k, n]) => ({ h: n, r: (v: any) => fmt(v[k], DEFAULT[k]) }))]} />
    </Panel>}
    {tab === "history" && <Panel title="Every algorithm change, newest first">
      <Table rows={versions} cols={[
        { h: "Version", r: (v) => <span className="mono">{v.id}</span> }, { h: "When", r: (v) => when(v.createdAt) }, { h: "Why", r: (v) => v.reason },
        { h: "Changes", r: (v) => <div style={{ display: "grid", gap: 2 }}>{(v.changes ?? []).map((c: any, i: number) =>
          <span key={i}><Pill tone="info">{c.rule}</Pill> {c.cohort !== undefined && `#${c.cohort} `}{c.detail}</span>)}</div> },
        { h: "By", r: (v) => v.createdBy }, { h: "", r: (v) => ops && v.version !== cur?.version && <button className="link" disabled={busy}
          onClick={() => run("admin_rollbackAlgorithm", { versionId: v.id }, `Rolled back to ${v.id} (saved as a new version).`)}>Roll back to this</button> }]} />
    </Panel>}
    {tab === "guardrails" && <Guardrails g={guard} ceo={!!admin?.ceo} canEdit={ops} />}
    {tab === "market" && <MarketWeights canEdit={admin?.role === "super_admin"} />}
  </Page>;
}

function Guardrails({ g, ceo, canEdit }: { g: any; ceo: boolean; canEdit: boolean }) {
  const [e, setE] = useState<Record<string, string>>({});
  const { busy, run, Msg } = useAction();
  const v = (k: string) => e[k] ?? String(g?.[k] ?? "");
  const field = (k: string, label: string, unit: string, hint: string) => <div className="cf" key={k}>
    <span className="lbl">{label}</span><span className="key">{k}</span>
    <div className="inp"><span>{unit}</span><input aria-label={label} value={v(k)} disabled={!canEdit} onChange={(x) => setE({ ...e, [k]: x.target.value })} /></div>
    <span className="meta">{hint}</span></div>;
  return <>
    <div className={`banner ${g?.enabled === false ? "err" : "ok"}`}>Anti-addiction guardrails are <b>{g?.enabled === false ? "OFF" : "ON"}</b>.
      The feed never optimises beyond the daily cap, shows a break notice before it, and offers a gentle budget check — never forced.
      {g?.enabled !== false ? " Turning them off needs a CEO-level override." : ""}</div>
    <Msg />
    <div className="cfg">
      {field("sessionCapMinutes", "Daily optimisation cap", "min", "After this the feed is newest-first, not personalised. Above 145 needs CEO.")}
      {field("warnAtMinutes", "Break notice at", "min", "\"You've been browsing for … minutes\"")}
      {field("budgetMultiplier", "Budget check when enquiries grow", "×", "compared with the window below")}
      {field("budgetWindowWeeks", "Budget check window", "weeks", "")}
    </div>
    {canEdit && <div className="toolbar">
      <button className="btn" disabled={busy || !Object.keys(e).length} onClick={async () => { if (await run("admin_updateGuardrails",
        { changes: Object.fromEntries(Object.entries(e).map(([k, x]) => [k, Number(x)])) }, "Guardrails saved. Apps pick it up on the next feed page.")) setE({}); }}>Save guardrails</button>
      {g?.enabled !== false
        ? <button className="btn out" disabled={busy || !ceo} title={ceo ? "" : "CEO-level override required"}
            onClick={() => run("admin_updateGuardrails", { changes: { enabled: false } }, "Guardrails turned off (CEO override recorded).")}>Turn off guardrails{ceo ? "" : " · CEO only"}</button>
        : <button className="btn ok" disabled={busy} onClick={() => run("admin_updateGuardrails", { changes: { enabled: true } }, "Guardrails back on.")}>Turn guardrails back on</button>}
    </div>}
    <p style={{ color: "var(--mute)" }}>Every change is written to the audit log with the admin's name. Grant the CEO override with <span className="mono">scripts/grant-admin.mjs email super_admin --ceo</span>.</p>
  </>;
}

/** Cars & Property feed (market_feed) ranking weights. Read: super_admin, analyst, operations. Save: super_admin only; the server clamps and audits. */
const MARKET_FIELDS: { k: string; label: string; unit: string; min: number; max: number; step: number; hint: string }[] = [
  { k: "affinity", label: "Buyer interest", unit: "weight", min: 0, max: 1, step: 0.01, hint: "Match to the segment, category, town and price range the buyer engages with" },
  { k: "quality", label: "Listing quality", unit: "weight", min: 0, max: 1, step: 0.01, hint: "Photos, video, verified seller, documents reviewed" },
  { k: "engagement", label: "Popularity", unit: "weight", min: 0, max: 1, step: 0.01, hint: "Saves and views from other buyers" },
  { k: "freshness", label: "Freshness", unit: "weight", min: 0, max: 1, step: 0.01, hint: "How new the listing is" },
  { k: "featured", label: "Featured lift", unit: "weight", min: 0, max: 0.15, step: 0.01, hint: "Paid/featured boost, capped at 0.15 and always labelled" },
  { k: "explore", label: "Exploration", unit: "weight", min: 0, max: 0.3, step: 0.01, hint: "Random variety so buyers see things outside their usual interests" },
  { k: "seenPenalty", label: "Already-seen penalty", unit: "×", min: 0, max: 1, step: 0.05, hint: "How far a listing the buyer saw in the last 3 days drops" },
  { k: "freshnessDays", label: "Freshness window", unit: "days", min: 1, max: 90, step: 1, hint: "After this a listing no longer counts as new" },
  { k: "halfLifeDays", label: "Interest half-life", unit: "days", min: 3, max: 180, step: 1, hint: "How quickly old interests fade" },
  { k: "sameSegmentRun", label: "Max same type in a row", unit: "items", min: 1, max: 5, step: 1, hint: "e.g. 2 = no more than 2 cars in a row" },
  { k: "sellerGap", label: "Gap between same seller", unit: "items", min: 0, max: 8, step: 1, hint: "Spreads one seller's listings apart" },
  { k: "exploreEvery", label: "Explore slot every", unit: "items", min: 0, max: 20, step: 1, hint: "0 turns explore slots off" },
];

function MarketWeights({ canEdit }: { canEdit: boolean }) {
  const [cur, setCur] = useState<Record<string, number> | null>(null);
  const [defs, setDefs] = useState<Record<string, number>>({});
  const [e, setE] = useState<Record<string, string>>({});
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_market_config", {}).then((r: any) => { setCur(r.weights); setDefs(r.defaults ?? {}); setLoadErr(null); })
    .catch((x) => setLoadErr((x as Error).message));
  useEffect(() => { load(); }, []);
  if (loadErr) return <div className="banner err">Couldn't load the feed weights: {loadErr}</div>;
  if (!cur) return <p style={{ color: "var(--mute)" }}>Loading feed weights…</p>;
  const v = (k: string) => e[k] ?? String(cur[k] ?? "");
  const bad = MARKET_FIELDS.filter((f) => e[f.k] !== undefined && (!Number.isFinite(Number(e[f.k])) || Number(e[f.k]) < f.min || Number(e[f.k]) > f.max));
  const save = async (weights: Record<string, number>, ok: string) => { const r = await run("admin_market_config", { weights }, ok); if (r) { setCur((r as any).weights); setE({}); } };
  const changed = MARKET_FIELDS.filter((f) => defs[f.k] !== undefined && Math.abs((cur[f.k] ?? 0) - defs[f.k]) > 1e-9).length;
  return <>
    <div className="banner ok">Ranks the buyer app's <b>Cars &amp; Property</b> feed (cars, homes, land, commercial, rentals). The anti-addiction guardrails (Guardrails tab) still apply to it.
      {changed ? ` ${changed} setting${changed > 1 ? "s" : ""} differ from the defaults.` : " All settings are at their defaults."}</div>
    <Msg />
    <div className="cfg">
      {MARKET_FIELDS.map((f) => <div className="cf" key={f.k}>
        <span className="lbl">{f.label}</span><span className="key">{f.k} · default {defs[f.k] ?? "—"} · {f.min}–{f.max}</span>
        <div className="inp"><span>{f.unit}</span><input aria-label={f.label} type="number" min={f.min} max={f.max} step={f.step} value={v(f.k)} disabled={!canEdit}
          onChange={(x) => setE({ ...e, [f.k]: x.target.value })} /></div>
        <span className="meta" style={bad.includes(f) ? { color: "var(--brand)" } : undefined}>{bad.includes(f) ? `Must be between ${f.min} and ${f.max}.` : f.hint}</span></div>)}
    </div>
    {canEdit ? <div className="toolbar">
      <button className="btn" disabled={busy || !Object.keys(e).length || bad.length > 0}
        onClick={() => save({ ...cur, ...Object.fromEntries(Object.entries(e).map(([k, x]) => [k, Number(x)])) }, "Feed weights saved. The feed uses them within a minute.")}>Save feed weights</button>
      {Object.keys(e).length > 0 && <button className="btn out" disabled={busy} onClick={() => setE({})}>Discard changes</button>}
      <button className="btn out" disabled={busy || !changed} onClick={() => { if (confirm("Reset every Cars & Property feed setting to its default?")) save(defs, "Feed weights reset to the defaults."); }}>Reset to defaults</button>
    </div> : <p style={{ color: "var(--mute)" }}>Only a Super Admin can change these.</p>}
    <p style={{ color: "var(--mute)" }}>Values outside the allowed range are clamped by the server. Every change is written to the audit log (<span className="mono">market_feed_weights_changed</span>).</p>
  </>;
}
