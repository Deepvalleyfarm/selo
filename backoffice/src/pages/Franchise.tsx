import { useEffect, useMemo, useState } from "react";
import { NavLink, useParams } from "react-router-dom";
import { callAdmin } from "../lib/data";
import { useSession } from "../lib/session";
import { Drawer, Kpi, Page, Panel, StatePill, Table, useAction } from "../lib/ui";
import { AreaPicker, areaLabel, useHierarchy } from "./franchise/AreaPicker";
import { Agreements, Applications, Commissions, Partners } from "./franchise/Partners";
import { Succession } from "./franchise/Succession";
import { CountryConfig, FxReports } from "./franchise/CountryConfig";
import { QuoteTable } from "../lib/QuoteTable";
import { CountrySelect } from "../lib/geo";

/**
 * Global Franchise Control Centre (franchise Phases 3–8; country configuration is Phase 8). Server: functions/src/franchise/admin.ts and buyerFees.ts.
 * Super Admin creates countries, territories, fee rules and subscriptions; finance requests payments; area-limited
 * admins see only territories inside their area (the server filters; this page never widens it).
 */
const K = (n?: number | null) => n == null ? "—" : `K${(n / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (ms?: number | null) => ms ? new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—";
const toNgwee = (k: string) => k.trim() === "" ? null : Math.round(Number(k) * 100);
/** ISO currency per launch country, and symbols people type: a stored "K" for Zambia is read as ZMW. */
const CURRENCY_OF: Record<string, string> = { ZM: "ZMW", MW: "MWK", BW: "BWP", ZW: "USD", NA: "NAD", MZ: "MZN", TZ: "TZS", ZA: "ZAR", KE: "KES", UG: "UGX", AO: "AOA", NG: "NGN" };
const SYMBOLS: Record<string, string> = { K: "ZMW", ZK: "ZMW", MK: "MWK", P: "BWP", $: "USD", US$: "USD", R: "ZAR", N$: "NAD", MT: "MZN", TSH: "TZS", KSH: "KES", USH: "UGX", KZ: "AOA", "₦": "NGN" };
const isoCurrency = (code: string, cur: string) => {
  const c = String(cur ?? "").trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(c)) return c;
  if (!c) return CURRENCY_OF[code] ?? "";
  return SYMBOLS[c] ?? c;
};
/** Why the country can't be saved yet (null = ready). */
const countryProblem = (e: any) => !/^[A-Z]{2}$/.test(e.code) ? "Enter the 2-letter country code (e.g. ZM)."
  : !/^[A-Z]{3}$/.test(e.currency) ? `Enter the 3-letter currency code (e.g. ${CURRENCY_OF[e.code] ?? "ZMW"}), not a symbol.`
  : ["inclusive", "exclusive"].includes(e.tax?.mode) && !(Number(e.tax.ratePct) >= 0 && Number(e.tax.ratePct) <= 50) ? "The tax rate must be between 0 and 50%." : null;
/** Opens a saved country for editing with every field filled (older records may lack tax or policy, or hold a symbol). */
const editable = (c: any) => ({ ...c, currency: isoCurrency(c.code, c.currency), name: c.name ?? c.code, timezone: c.timezone ?? "Africa/Lusaka",
  tax: { mode: "not_configured", ratePct: 0, label: "", ...(c.tax ?? {}) },
  policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, accessDuringGrace: true, reminderDays: [60, 30, 14, 7, 1], ...(c.policy ?? {}) } });
const TABS = [["", "Overview"], ["territories", "Territories"], ["subscriptions", "Subscriptions"], ["fees", "Fee rules & quote"], ["countries", "Countries & tax"], ["country-config", "Country configuration"], ["fx", "FX & consolidated reports"], ["applications", "Partner applications"], ["partners", "Partners"], ["agreements", "Agreements"],
  ["commissions", "Commissions & payouts"], ["succession", "Succession & takeover"], ["notification-fees", "Buyer notification fees"]] as const;
const TYPES = ["country", "province", "city", "zone", "custom"];
const TYPE_FEE: Record<string, string> = { country: "Whole country (K/yr)", province: "A province (K/yr)", city: "A city (K/yr)", zone: "A zone (K/yr)", custom: "Custom area (K/yr)" };
const CATS = ["S", "M", "L", "XL"];
const SUB_STATES = ["PENDING", "ACTIVE", "RENEWAL_DUE", "OVERDUE", "GRACE_PERIOD", "SUSPENDED", "EXPIRED", "TERMINATED"];

/** One filter shared by every franchise tab (kept for the browser session). */
type Filter = { country: string; partner: string; status: string; q: string };
const FKEY = "selo.franchise.filter";
function useFilter(): [Filter, (f: Filter) => void] {
  const [f, setF] = useState<Filter>(() => { try { return { country: "", partner: "", status: "", q: "", ...JSON.parse(sessionStorage.getItem(FKEY) ?? "{}") }; } catch { return { country: "", partner: "", status: "", q: "" }; } });
  return [f, (n) => { setF(n); try { sessionStorage.setItem(FKEY, JSON.stringify(n)); } catch { /* private mode */ } }];
}

export default function Franchise() {
  const { tab = "" } = useParams();
  const { admin } = useSession();
  const [f, setF] = useFilter();
  const [ts, setTs] = useState<any>(null);
  const [subs, setSubs] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => Promise.all([callAdmin("admin_territories", {}).then(setTs), callAdmin("admin_subscriptions", {}).then((r: any) => setSubs(r.subscriptions))]).catch((e) => setErr(String(e?.message ?? e)));
  useEffect(() => { load(); }, []);
  const sa = admin?.role === "super_admin";
  const partners = useMemo(() => [...new Map((subs ?? []).map((s) => [s.partnerOrgId, s.partnerName])).entries()], [subs]);
  const match = (text: string) => !f.q || text.toLowerCase().includes(f.q.toLowerCase());
  const territories = (ts?.territories ?? []).filter((t: any) => (!f.country || t.countryCode === f.country) && (!f.partner || t.operator?.orgId === f.partner)
    && (!f.status || t.subscription?.status === f.status) && match(`${t.name} ${t.operator?.name ?? ""}`));
  const subsF = (subs ?? []).filter((s) => (!f.country || s.countryCode === f.country) && (!f.partner || s.partnerOrgId === f.partner) && (!f.status || s.status === f.status)
    && match(`${s.partnerName} ${s.territories.map((t: any) => t.name).join(" ")}`));
  return <Page title="Global Franchise Control Centre" sub={admin?.scoped ? "Area-limited view: only territories inside your assigned area are shown" : "Countries, territories, operators and annual partner subscriptions"}>
    <div className="tabs" role="tablist">{TABS.map(([k, l]) => <NavLink key={k} role="tab" to={`/franchise${k ? `/${k}` : ""}`} end className={({ isActive }) => isActive ? "on" : ""}>{l}</NavLink>)}</div>
    <div className="toolbar filterbar" aria-label="Filter">
      <div className="field"><label htmlFor="fc">Country</label><select id="fc" value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })}><option value="">All</option>{(ts?.countries ?? []).map((c: any) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></div>
      <div className="field"><label htmlFor="fp">Partner</label><select id="fp" value={f.partner} onChange={(e) => setF({ ...f, partner: e.target.value })}><option value="">All</option>{partners.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></div>
      <div className="field"><label htmlFor="fs">Subscription status</label><select id="fs" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">All</option>{SUB_STATES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</select></div>
      <div className="field"><label htmlFor="fq">Search</label><input id="fq" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Territory or partner" /></div>
      {(f.country || f.partner || f.status || f.q) && <button className="link" style={{ alignSelf: "end" }} onClick={() => setF({ country: "", partner: "", status: "", q: "" })}>Clear</button>}
    </div>
    {err && <div className="banner err">{err}</div>}
    {tab === "" && <Overview />}
    {tab === "territories" && <Territories rows={territories} all={ts?.territories ?? []} countries={ts?.countries ?? []} sa={sa} reload={load} />}
    {tab === "subscriptions" && <Subscriptions rows={subsF} territories={ts?.territories ?? []} sa={sa} finance={sa || admin?.role === "finance"} global={!admin?.scoped} reload={load} />}
    {tab === "fees" && <Fees territories={ts?.territories ?? []} sa={sa} />}
    {tab === "countries" && <Countries rows={ts?.countries ?? []} sa={sa} reload={load} />}
    {tab === "notification-fees" && <NotificationFees sa={sa} />}
    {tab === "country-config" && (ts ? <CountryConfig sa={sa} countries={ts.countries ?? []} /> : null)}
    {tab === "fx" && <FxReports countries={ts?.countries ?? []} role={admin?.role ?? ""} />}
    {tab === "applications" && <Applications sa={sa} role={admin?.role ?? ""} />}
    {tab === "partners" && <Partners sa={sa} role={admin?.role ?? ""} />}
    {tab === "agreements" && <Agreements sa={sa} countries={ts?.countries ?? []} />}
    {tab === "succession" && <Succession sa={sa} role={admin?.role ?? ""} territories={ts?.territories ?? []} />}
    {tab === "commissions" && <Commissions sa={sa} role={admin?.role ?? ""} scoped={!!admin?.scoped} />}
  </Page>;
}

function Overview() {
  const [o, setO] = useState<any>(null);
  useEffect(() => { callAdmin("admin_franchise_overview", {}).then(setO); }, []);
  if (!o) return <div className="empty">Loading…</div>;
  const s = o.subscriptions;
  return <>
    <div className="kpis">
      <Kpi label="Countries" value={o.countries} /><Kpi label="Active territories" value={o.territories} note={`${o.platformManaged} platform-managed`} />
      <Kpi label="Partner-operated" value={o.partnerOperated} note={o.temporaryOperated ? `${o.temporaryOperated} temporary` : undefined} /><Kpi label="Active partners" value={o.activePartners} />
    </div>
    <div className="kpis">
      <Kpi label="Active subscriptions" value={s.active} note={`${s.pending} awaiting payment`} /><Kpi label="Renewal due / overdue" value={`${s.renewalDue} / ${s.overdue}`} tone={s.overdue ? "wn" : undefined} note={`${o.expiringIn30Days} expire within 30 days`} />
      <Kpi label="In grace / suspended" value={`${s.grace} / ${s.suspended}`} tone={s.grace || s.suspended ? "dn" : undefined} /><Kpi label="Subscription revenue received" value={o.subscriptionRevenueNgwee == null ? "Global admins only" : K(o.subscriptionRevenueNgwee)} />
    </div>
    <Panel title="How territories work">
      <p>Every territory always has an operator: new territories start <b>platform-managed</b> by SeloNaChipa, and handing one to a partner closes the previous assignment and opens a new one, so the full history is kept.
        A partner only gets operating access while its subscription is active, renewal-due, overdue or in grace (if the country allows access during grace).</p>
      <p>Partners pay an annual subscription for their territories by mobile money. <b>Buyers never pay a subscription, membership or access fee</b>: the backend refuses any such charge.</p>
      <p style={{ color: "var(--mute)" }}>Not built yet: {o.notYetBuilt.join(", ")}.</p>
    </Panel>
  </>;
}

/* ------------------------------------------------------------------ territories */

function Territories({ rows, all, countries, sa, reload }: { rows: any[]; all: any[]; countries: any[]; sa: boolean; reload: () => void }) {
  const h = useHierarchy();
  const [open, setOpen] = useState<any>(null);
  const [edit, setEdit] = useState<any>(null);
  return <>
    <Panel title={`Territories (${rows.length})`} right={sa && <button className="btn" onClick={() => setEdit({ name: "", type: "city", countryCode: countries[0]?.code ?? "ZM", areaIds: [], marketCategory: "M", exclusive: false, parentTerritoryId: "", subordinatePolicy: "included_in_parent", subordinateFeePct: 50 })}>New territory</button>}>
      <Table rows={rows} onRow={setOpen} empty="No territories yet. A Super Admin creates them here." cols={[
        { h: "Territory", r: (t) => <><b>{t.name}</b>{t.parentTerritoryId && <div style={{ color: "var(--mute)" }}>inside {all.find((p) => p.id === t.parentTerritoryId)?.name}</div>}</> },
        { h: "Type", r: (t) => t.type }, { h: "Areas", r: (t) => t.areaIds.map((k: string) => areaLabel(h, k)).join(", ") },
        { h: "Market", r: (t) => t.marketCategory ?? "—" }, { h: "Rights", r: (t) => t.exclusive ? "Exclusive" : "Non-exclusive" },
        { h: "Operator", r: (t) => t.operator ? <>{t.operator.name}<div style={{ color: "var(--mute)" }}>{t.operator.type} since {day(t.operator.fromMs)}</div></> : "—" },
        { h: "Subscription", r: (t) => t.subscription ? <><StatePill s={t.subscription.status} /><div style={{ color: "var(--mute)" }}>to {day(t.subscription.expiresMs)}</div></> : "—" },
        { h: "Status", r: (t) => <StatePill s={t.status} /> }]} />
    </Panel>
    {open && <TerritoryDrawer t={open} sa={sa} onClose={() => setOpen(null)} onEdit={() => { setEdit({ ...open, parentTerritoryId: open.parentTerritoryId ?? "" }); setOpen(null); }} reload={reload} />}
    {edit && <Drawer title={edit.id ? `Edit ${edit.name}` : "New territory"} onClose={() => setEdit(null)}><TerritoryForm v={edit} all={all} countries={countries} done={() => { setEdit(null); reload(); }} /></Drawer>}
  </>;
}

function TerritoryForm({ v, all, countries, done }: { v: any; all: any[]; countries: any[]; done: () => void }) {
  const [d, setD] = useState(v);
  const { busy, run, Msg } = useAction();
  const set = (k: string, x: unknown) => setD({ ...d, [k]: x });
  const save = async () => { if (await run("admin_territory_save", { ...d, parentTerritoryId: d.parentTerritoryId || null }, "Saved.")) done(); };
  return <div className="form">
    <div className="field"><label htmlFor="tn">Name</label><input id="tn" value={d.name} onChange={(e) => set("name", e.target.value)} /></div>
    <div className="toolbar">
      <div className="field"><label htmlFor="tt">Type</label><select id="tt" value={d.type} onChange={(e) => set("type", e.target.value)}>{TYPES.map((x) => <option key={x}>{x}</option>)}</select></div>
      <div className="field"><label htmlFor="tc">Country</label><select id="tc" value={d.countryCode} onChange={(e) => set("countryCode", e.target.value)}>{countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></div>
      <div className="field"><label htmlFor="tm">Market size</label><select id="tm" value={d.marketCategory ?? ""} onChange={(e) => set("marketCategory", e.target.value || null)}><option value="">—</option>{CATS.map((x) => <option key={x}>{x}</option>)}</select></div>
    </div>
    <div className="field"><label>Areas covered</label><AreaPicker countryCode={d.countryCode} value={d.areaIds} onChange={(x) => set("areaIds", x)} /></div>
    <div className="toolbar">
      <div className="field"><label htmlFor="tp">Inside territory</label><select id="tp" value={d.parentTerritoryId} onChange={(e) => set("parentTerritoryId", e.target.value)}><option value="">None (top level)</option>{all.filter((t) => t.id !== d.id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
      {d.parentTerritoryId && <div className="field"><label htmlFor="ts">When sold with its parent</label><select id="ts" value={d.subordinatePolicy} onChange={(e) => set("subordinatePolicy", e.target.value)}>
        <option value="included_in_parent">Included in the parent's fee</option><option value="charged_separately">Charged separately</option><option value="combined_fee">Combined fee (% of own price)</option></select></div>}
      {d.subordinatePolicy === "combined_fee" && d.parentTerritoryId && <div className="field"><label htmlFor="tpc">% of own price</label><input id="tpc" type="number" min={0} max={100} value={d.subordinateFeePct} onChange={(e) => set("subordinateFeePct", Number(e.target.value))} size={5} /></div>}
    </div>
    <label className="check"><input type="checkbox" checked={d.exclusive} onChange={(e) => set("exclusive", e.target.checked)} />Exclusive rights (no other active exclusive territory may overlap)</label>
    <label className="check"><input type="checkbox" checked={!!d.published} onChange={(e) => set("published", e.target.checked)} />Open for Territory Partner applications (listed in the partner portal)</label>
    {d.published && <label className="check"><input type="checkbox" checked={!!d.publishFee} onChange={(e) => set("publishFee", e.target.checked)} />Show applicants the indicative annual fee</label>}
    <div className="field"><label htmlFor="tr">Partner responsibilities</label><textarea id="tr" rows={3} value={d.terms?.responsibilities ?? ""} onChange={(e) => set("terms", { ...d.terms, responsibilities: e.target.value })} /></div>
    <div className="field"><label htmlFor="tms">Minimum standards</label><textarea id="tms" rows={2} value={d.terms?.minimumStandards ?? ""} onChange={(e) => set("terms", { ...d.terms, minimumStandards: e.target.value })} /></div>
    <p style={{ color: "var(--mute)" }}>A new territory starts platform-managed. Hand it to a partner from the territory's page.</p>
    <button className="btn" disabled={busy || !d.name || !d.areaIds.length} onClick={save}>{d.id ? "Save changes" : "Create territory"}</button>
    <Msg />
  </div>;
}

function TerritoryDrawer({ t, sa, onClose, onEdit, reload }: { t: any; sa: boolean; onClose: () => void; onEdit: () => void; reload: () => void }) {
  const h = useHierarchy();
  const [hist, setHist] = useState<any[] | null>(null);
  const [a, setA] = useState({ operatorType: "partner", orgId: "", reason: "" });
  const { busy, run, Msg } = useAction();
  const loadHist = () => callAdmin("admin_territory_history", { territoryId: t.id }).then((r: any) => setHist(r.assignments));
  useEffect(() => { loadHist(); }, [t.id]);
  return <Drawer title={t.name} onClose={onClose}>
    <dl className="kv">
      <dt>Type</dt><dd>{t.type} · {t.countryCode}</dd><dt>Areas</dt><dd>{t.areaIds.map((k: string) => areaLabel(h, k)).join(", ")}</dd>
      <dt>Market size</dt><dd>{t.marketCategory ?? "—"}</dd><dt>Rights</dt><dd>{t.exclusive ? "Exclusive" : "Non-exclusive"}</dd>
      <dt>Operator</dt><dd>{t.operator?.name ?? "—"} ({t.operatingMode})</dd>
      {t.terms?.responsibilities && <><dt>Responsibilities</dt><dd>{t.terms.responsibilities}</dd></>}
    </dl>
    {sa && <button className="link" onClick={onEdit}>Edit territory</button>}
    <h4>Operator history</h4>
    <Table rows={hist ?? []} empty="Loading…" cols={[{ h: "Operator", r: (x) => x.operatorName }, { h: "Type", r: (x) => x.operatorType }, { h: "From", r: (x) => day(x.fromMs) }, { h: "To", r: (x) => x.toMs ? day(x.toMs) : "current" }, { h: "Reason", r: (x) => x.reason }, { h: "By", r: (x) => x.by }]} />
    {sa && <>
      <h4>Change operator</h4>
      <div className="toolbar">
        <div className="field"><label htmlFor="ao">Operator</label><select id="ao" value={a.operatorType} onChange={(e) => setA({ ...a, operatorType: e.target.value })}><option value="partner">Territory Partner</option><option value="temporary">Temporary operator</option><option value="platform">SeloNaChipa (platform-managed)</option></select></div>
        {a.operatorType !== "platform" && <div className="field"><label htmlFor="ag">Partner organisation ID</label><input id="ag" value={a.orgId} onChange={(e) => setA({ ...a, orgId: e.target.value })} placeholder="org_…" /></div>}
      </div>
      <div className="field"><label htmlFor="ar">Reason (kept in the history)</label><input id="ar" value={a.reason} onChange={(e) => setA({ ...a, reason: e.target.value })} /></div>
      <p style={{ color: "var(--mute)" }}>Takes effect now. The current assignment is closed; the partner gets operating access only once its subscription is paid.</p>
      <button className="btn" disabled={busy || a.reason.trim().length < 5 || (a.operatorType !== "platform" && !a.orgId)} onClick={async () => { if (await run("admin_territory_assign", { territoryId: t.id, ...a }, "Operator changed.")) { loadHist(); reload(); } }}>Change operator</button>
      <Msg />
    </>}
  </Drawer>;
}

/* ------------------------------------------------------------------ subscriptions */

function Subscriptions({ rows, territories, sa, finance, global, reload }: { rows: any[]; territories: any[]; sa: boolean; finance: boolean; global: boolean; reload: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [create, setCreate] = useState(false);
  const { busy, run, Msg } = useAction();
  return <>
    <Panel title={`Subscriptions (${rows.length})`} right={<>
      {global && finance && <button className="btn ghost" disabled={busy} onClick={async () => { const r: any = await run("admin_subscription_reconcile", {}, "Checked."); if (r) reload(); }}>Run status check now</button>}
      {sa && <button className="btn" onClick={() => setCreate(true)}>New subscription</button>}</>}>
      <Msg />
      <Table rows={rows} onRow={(s) => setOpen(s.id)} empty="No subscriptions yet." cols={[
        { h: "Partner", r: (s) => <><b>{s.partnerName}</b><div style={{ color: "var(--mute)" }}>{s.id}</div></> },
        { h: "Territories", r: (s) => s.territories.map((t: any) => t.name).join(", ") },
        { h: "Annual fee", r: (s) => K(s.annualNgwee) }, { h: "Outstanding", r: (s) => s.outstandingNgwee ? <b>{K(s.outstandingNgwee)}</b> : K(0) },
        { h: "Term", r: (s) => s.startMs ? `${day(s.startMs)} – ${day(s.expiresMs)}` : "Starts on payment" }, { h: "Status", r: (s) => <StatePill s={s.status} /> }]} />
    </Panel>
    {open && <SubscriptionDrawer id={open} sa={sa} finance={finance && global} onClose={() => setOpen(null)} reload={reload} />}
    {create && <Drawer title="New subscription" onClose={() => setCreate(false)}><NewSubscription territories={territories} done={() => { setCreate(false); reload(); }} /></Drawer>}
  </>;
}

function NewSubscription({ territories, done }: { territories: any[]; done: () => void }) {
  const partners = [...new Map(territories.filter((t) => t.operator?.type !== "platform" && t.operator?.orgId).map((t) => [t.operator.orgId, t.operator.name])).entries()];
  const [p, setP] = useState(partners[0]?.[0] ?? "");
  const [sel, setSel] = useState<string[]>([]);
  const [neg, setNeg] = useState({ amount: "", reason: "" });
  const [q, setQ] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const mine = territories.filter((t) => t.operator?.orgId === p && !t.subscription);
  useEffect(() => { setSel([]); setQ(null); }, [p]);
  useEffect(() => { if (sel.length) callAdmin("admin_franchise_quote", { territoryIds: sel }).then(setQ).catch(() => setQ(null)); else setQ(null); }, [sel.join()]);
  if (!partners.length) return <p>Assign a territory to a Territory Partner first (Territories → choose a territory → Change operator).</p>;
  return <div className="form">
    <div className="field"><label htmlFor="sp">Partner</label><select id="sp" value={p} onChange={(e) => setP(e.target.value)}>{partners.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></div>
    <div className="field"><label>Territories assigned to this partner without a live subscription</label>
      {mine.length ? mine.map((t) => <label key={t.id} className="check"><input type="checkbox" checked={sel.includes(t.id)} onChange={() => setSel(sel.includes(t.id) ? sel.filter((x) => x !== t.id) : [...sel, t.id])} />{t.name}</label>) : <p style={{ color: "var(--mute)" }}>None available.</p>}</div>
    {q && <Quote q={q} />}
    <div className="toolbar">
      <div className="field"><label htmlFor="na">Negotiated annual fee (K, optional)</label><input id="na" type="number" min={0} value={neg.amount} onChange={(e) => setNeg({ ...neg, amount: e.target.value })} size={10} /></div>
      {neg.amount !== "" && <div className="field" style={{ flex: 1 }}><label htmlFor="nr">Reason for the negotiated fee</label><input id="nr" value={neg.reason} onChange={(e) => setNeg({ ...neg, reason: e.target.value })} /></div>}
    </div>
    <p style={{ color: "var(--mute)" }}>Creates the subscription as PENDING with its first invoice (tax per the country's settings). The term starts when the invoice is paid in full.</p>
    <button className="btn" disabled={busy || !sel.length || (neg.amount !== "" && neg.reason.trim().length < 5)} onClick={async () => {
      if (await run("admin_subscription_create", { partnerOrgId: p, territoryIds: sel, ...(neg.amount !== "" ? { negotiatedNgwee: toNgwee(neg.amount), negotiatedReason: neg.reason } : {}) }, "Subscription created.")) done(); }}>Create subscription and invoice</button>
    <Msg />
  </div>;
}

function SubscriptionDrawer({ id, sa, finance, onClose, reload }: { id: string; sa: boolean; finance: boolean; onClose: () => void; reload: () => void }) {
  const [d, setD] = useState<any>(null);
  const [wallet, setWallet] = useState("");
  const [act, setAct] = useState({ action: "suspend", reason: "" });
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_subscription", { subscriptionId: id }).then(setD);
  useEffect(() => { load(); }, [id]);
  if (!d) return <Drawer title="Subscription" onClose={onClose}><div className="empty">Loading…</div></Drawer>;
  const s = d.subscription;
  const open = d.invoices.find((i: any) => i.status !== "PAID" && i.status !== "VOID");
  return <Drawer title={s.partnerName} onClose={onClose}>
    <dl className="kv">
      <dt>Status</dt><dd><StatePill s={s.status} /></dd><dt>Territories</dt><dd>{s.territories.map((t: any) => t.name).join(", ")}</dd>
      <dt>Annual fee</dt><dd>{K(s.annualNgwee)} · paid {K(s.paidNgwee)} · outstanding {K(s.outstandingNgwee)}</dd>
      <dt>Term</dt><dd>{s.startMs ? `${day(s.startMs)} – ${day(s.expiresMs)}` : "Starts when the first invoice is paid"}</dd>
      {s.renewalMs && <><dt>Renewal due</dt><dd>{day(s.renewalMs)} · grace {s.graceDays} days after expiry</dd></>}
    </dl>
    <h4>Invoices</h4>
    {d.invoices.map((i: any) => <div key={i.id} className="card" style={{ marginBottom: 8 }}>
      <b>{i.number}</b> · {i.term} · <StatePill s={i.status} /> · due {day(i.dueMs)}
      <div className="tablewrap"><table><tbody>
        {i.lines.map((l: any) => <tr key={l.territoryId}><td>{l.name}</td><td style={{ color: "var(--mute)" }}>{l.note}</td><td className="num">{K(l.amount)}</td></tr>)}
        {i.discounts.map((x: any) => <tr key={x.label}><td colSpan={2}>{x.label}</td><td className="num">−{K(x.amount)}</td></tr>)}
        {i.negotiated && <tr><td colSpan={2}>Negotiated fee: {i.negotiated.reason}</td><td className="num">{K(i.negotiated.amount)}</td></tr>}
        {i.taxNgwee > 0 && <tr><td colSpan={2}>{i.taxLabel || "Tax"} ({i.taxMode})</td><td className="num">{K(i.taxNgwee)}</td></tr>}
        <tr><td colSpan={2}><b>Total</b> (paid {K(i.paidNgwee)})</td><td className="num"><b>{K(i.totalNgwee)}</b></td></tr>
      </tbody></table></div>
    </div>)}
    <h4>Payments</h4>
    <Table<any> rows={d.payments} empty="No payments yet." cols={[{ h: "Paid", r: (p) => day(p.paidAtMs) }, { h: "Amount", r: (p) => K(p.amountNgwee) }, { h: "Method", r: (p) => p.method?.replace("_", " ") ?? "mobile money" }, { h: "Reference", r: (p) => p.reference }]} />
    {finance && open && <>
      <h4>Request payment</h4>
      <p>Sends a Lipila mobile money request for the outstanding {K(open.totalNgwee - open.paidNgwee)} on {open.number}. The partner approves it on their phone.</p>
      <div className="toolbar"><div className="field"><label htmlFor="w">Partner's mobile money number</label><input id="w" value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder="097…" /></div>
        <button className="btn" style={{ alignSelf: "end" }} disabled={busy || wallet.length < 9} onClick={() => run("admin_subscription_requestPayment", { subscriptionId: id, invoiceId: open.id, walletMsisdn: wallet }, "Payment request sent. The invoice updates when Lipila confirms.")}>Send request</button></div>
    </>}
    {finance && s.renewalMs && !open && <button className="btn ghost" disabled={busy} onClick={async () => { if (await run("admin_subscription_issueRenewal", { subscriptionId: id }, "Renewal invoice ready.")) load(); }}>Issue renewal invoice</button>}
    {sa && !["TERMINATED", "EXPIRED"].includes(s.status) && <>
      <h4>Suspend, reinstate or terminate</h4>
      <div className="toolbar">
        <div className="field"><label htmlFor="sa">Action</label><select id="sa" value={act.action} onChange={(e) => setAct({ ...act, action: e.target.value })}>
          {s.status !== "SUSPENDED" && <option value="suspend">Suspend</option>}{s.status === "SUSPENDED" && <option value="reinstate">Reinstate</option>}<option value="terminate">Terminate</option></select></div>
        <div className="field" style={{ flex: 1 }}><label htmlFor="sr">Reason</label><input id="sr" value={act.reason} onChange={(e) => setAct({ ...act, reason: e.target.value })} /></div>
      </div>
      {act.action === "terminate" && <p className="banner err">Termination is permanent. The partner loses operating access; the territories stay with their current operator record until reassigned.</p>}
      <button className="btn" disabled={busy || act.reason.trim().length < 5} onClick={async () => { if (await run("admin_subscription_setStatus", { subscriptionId: id, ...act }, "Status changed.")) { load(); reload(); } }}>Apply</button>
    </>}
    <Msg />
    <h4>Status history</h4>
    <Table<any> rows={(s.statusHistory ?? []).map((x: any, i: number) => ({ ...x, id: String(i) })).reverse()} cols={[{ h: "When", r: (x) => day(x.atMs) }, { h: "Status", r: (x) => <StatePill s={x.status} /> }, { h: "By", r: (x) => x.by }, { h: "Reason", r: (x) => x.reason }]} />
  </Drawer>;
}

function Quote({ q }: { q: any }) {
  if (q.problems?.length) return <div className="banner err">{q.problems.join(" ")}</div>;
  return <div className="tablewrap"><table><tbody>
    {q.lines.map((l: any) => <tr key={l.territoryId}><td>{l.name}</td><td style={{ color: "var(--mute)" }}>{l.note}</td><td className="num">{K(l.amount)}</td></tr>)}
    {q.discounts.map((x: any) => <tr key={x.label}><td colSpan={2}>{x.label}</td><td className="num">−{K(x.amount)}</td></tr>)}
    <tr><td colSpan={2}><b>Annual fee before tax</b></td><td className="num"><b>{K(q.total)}</b></td></tr>
  </tbody></table></div>;
}

/* ------------------------------------------------------------------ fee rules */

/** Revenue streams a business component can cover (operating access and commission follow them). */
const STREAM_LABEL: Record<string, string> = { marketplace: "Marketplace", restaurant: "Restaurant orders (buyer fees)", restaurant_ops: "Restaurant fees (restaurant pays)", delivery: "Delivery", parcel: "Parcels",
  courier: "Courier (line-haul)", mobility: "Rides and carpool", automotive: "Vehicle sales and car hire", advertising: "Advertising", property: "Property" };
/** The five partner business modules: fixed component ids and streams (server: functions/src/franchise/modules.ts). Prices are set here per country. */
const MODULE_PRESET = [["restaurants", "Restaurants", ["restaurant"]], ["restaurant_ops", "Restaurant Operations", ["restaurant_ops"]], ["logistics", "Logistics", ["delivery", "parcel", "courier", "mobility"]],
  ["automotive", "Automotive", ["automotive"]], ["real_estate", "Real Estate", ["property"]]] as const;
const fromK = (n: unknown) => (n == null || n === "" ? "" : String(Number(n) / 100));
function Fees({ territories, sa }: { territories: any[]; sa: boolean }) {
  const [rules, setRules] = useState<any[] | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [pick, setPick] = useState<{ componentIds: string[]; durationMonths: string; categoryId: string }>({ componentIds: [], durationMonths: "", categoryId: "" });
  const [q, setQ] = useState<any>(null);
  const [opts, setOpts] = useState<any>(null);
  const [form, setForm] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_feeRules", {}).then((r: any) => setRules(r.rules));
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!sel.length) { setQ(null); return; }
    callAdmin("admin_franchise_quotePreview", { territoryIds: sel, componentIds: pick.componentIds, durationMonths: pick.durationMonths ? Number(pick.durationMonths) : undefined, categoryId: pick.categoryId || undefined })
      .then((r: any) => { setQ(r.quote); setOpts(r.options); }).catch((e) => setQ({ problems: [String(e.message)] }));
  }, [sel.join(), pick.componentIds.join(), pick.durationMonths, pick.categoryId]);
  const blank = () => ({ countryCode: "ZM", effectiveFrom: new Date().toISOString().slice(0, 10), fixedByType: Object.fromEntries(TYPES.map((t) => [t, ""])), byMarketCategory: Object.fromEntries(CATS.map((c) => [c, ""])), bundleMin: "3", bundlePct: "", renewalDiscountPct: "",
    components: [] as any[], compBundleMin: "2", compBundlePct: "", durations: [{ months: "12", label: "1 year", discountPct: "0" }], categories: [] as any[], quoteValidityDays: "14", applicationFee: "", collectAtApplication: false, refundTerms: "" });
  /** A new version starts from an existing rule (rules are never edited). */
  const fromRule = (r: any) => ({ ...blank(), countryCode: r.countryCode, fixedByType: Object.fromEntries(TYPES.map((t) => [t, fromK(r.fixedByType?.[t])])), byMarketCategory: Object.fromEntries(CATS.map((c) => [c, fromK(r.byMarketCategory?.[c])])),
    bundleMin: String(r.bundles?.[0]?.minTerritories ?? 3), bundlePct: r.bundles?.[0] ? String(r.bundles[0].discountPct) : "", renewalDiscountPct: r.renewalDiscountPct ? String(r.renewalDiscountPct) : "",
    components: (r.components ?? []).map((c: any) => ({ id: c.id, label: c.label, active: c.active !== false, streams: c.streams ?? [], mode: c.price.mode, amount: fromK(c.price.amount), pct: c.price.pct != null ? String(c.price.pct) : "",
      byType: Object.fromEntries(TYPES.map((t) => [t, fromK(c.price.byType?.[t])])) })),
    compBundleMin: String(r.componentBundles?.[0]?.minComponents ?? 2), compBundlePct: r.componentBundles?.[0] ? String(r.componentBundles[0].discountPct) : "",
    durations: (r.durations?.length ? r.durations : [{ months: 12, label: "1 year", discountPct: 0 }]).map((d: any) => ({ months: String(d.months), label: d.label, discountPct: String(d.discountPct) })),
    categories: (r.partnerCategories ?? []).map((c: any) => ({ id: c.id, label: c.label, adjustmentPct: String(c.adjustmentPct) })), quoteValidityDays: String(r.quoteValidityDays ?? 14),
    applicationFee: fromK(r.applicationFeeMinor), collectAtApplication: r.collectAtApplication === true, refundTerms: r.refundTerms ?? "" });
  const money = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "").map(([k, v]) => [k, toNgwee(v)]));
  const list = (k: string, row: any) => <button type="button" className="link" onClick={() => setForm({ ...form, [k]: [...form[k], row] })}>Add</button>;
  const edit = (k: string, i: number, patch: any) => setForm({ ...form, [k]: form[k].map((x: any, j: number) => (j === i ? { ...x, ...patch } : x)) });
  const drop = (k: string, i: number) => <button type="button" className="link" onClick={() => setForm({ ...form, [k]: form[k].filter((_: any, j: number) => j !== i) })}>Remove</button>;
  const payload = () => ({ countryCode: form.countryCode.toUpperCase(), effectiveFromMs: new Date(form.effectiveFrom).getTime(), fixedByType: money(form.fixedByType), byMarketCategory: money(form.byMarketCategory),
    bundles: form.bundlePct ? [{ minTerritories: Number(form.bundleMin), discountPct: Number(form.bundlePct) }] : [], renewalDiscountPct: Number(form.renewalDiscountPct || 0),
    components: form.components.map((c: any) => ({ id: c.id, label: c.label, active: c.active, streams: c.streams, price: c.mode === "pct_of_territory" ? { mode: c.mode, pct: Number(c.pct || 0) }
      : c.mode === "by_type" ? { mode: c.mode, byType: money(c.byType) } : { mode: "fixed", amount: toNgwee(c.amount || "0") } })),
    componentBundles: form.compBundlePct ? [{ minComponents: Number(form.compBundleMin), discountPct: Number(form.compBundlePct) }] : [],
    durations: form.durations.map((d: any) => ({ months: Number(d.months), label: d.label, discountPct: Number(d.discountPct || 0) })),
    partnerCategories: form.categories.map((c: any) => ({ id: c.id, label: c.label, adjustmentPct: Number(c.adjustmentPct || 0) })),
    quoteValidityDays: Number(form.quoteValidityDays || 14), applicationFeeMinor: form.applicationFee ? toNgwee(form.applicationFee) : 0, collectAtApplication: form.collectAtApplication, paymentFrequency: "upfront",
    refundTerms: form.refundTerms });
  return <>
    <Panel title="Fee rules" right={sa && <span className="toolbar"><button className="btn ghost" onClick={() => setForm({ ...blank(), recommended: true, byMarketCategory: { S: "15000", M: "30000", L: "60000", XL: "150000" }, bundleMin: "3", bundlePct: "10", renewalDiscountPct: "5" })}>Use recommended starting rule</button>
      <button className="btn" onClick={() => setForm(blank())}>New fee rule</button></span>}>
      <p style={{ color: "var(--mute)" }}>This is the single source of territory subscription pricing: back-office subscriptions, renewals and Territory Partner application quotes all price from the rule in force. Rules are never edited: a new rule takes over from its effective date, and quotes and invoices keep the rule they were priced with. Price order: territory price, then market size, then the fixed fee for the territory type.</p>
      <Table rows={rules ?? []} empty="No fee rules yet." cols={[
        { h: "Effective", r: (r) => `${day(r.effectiveFromMs)}${r.effectiveToMs ? ` – ${day(r.effectiveToMs)}` : ""}` }, { h: "Country", r: (r) => r.countryCode },
        { h: "By type", r: (r) => Object.entries(r.fixedByType ?? {}).map(([k, v]) => `${k} ${K(v as number)}`).join(" · ") || "—" },
        { h: "By market size", r: (r) => Object.entries(r.byMarketCategory ?? {}).map(([k, v]) => `${k} ${K(v as number)}`).join(" · ") || "—" },
        { h: "Discounts", r: (r) => [...(r.bundles ?? []).map((b: any) => `${b.minTerritories}+ territories ${b.discountPct}%`), ...(r.componentBundles ?? []).map((b: any) => `${b.minComponents}+ components ${b.discountPct}%`),
          r.renewalDiscountPct ? `renewal ${r.renewalDiscountPct}%` : ""].filter(Boolean).join(" · ") || "—" },
        { h: "Applications", r: (r) => [(r.components ?? []).map((c: any) => `${c.label} (${(c.streams ?? []).map((st: string) => STREAM_LABEL[st] ?? st).join(", ")})`).join("; "), (r.durations ?? []).map((d: any) => `${d.months}m${d.discountPct ? ` −${d.discountPct}%` : ""}`).join("/"),
          r.partnerCategories?.length ? `${r.partnerCategories.length} categories` : "", r.applicationFeeMinor ? `processing fee ${K(r.applicationFeeMinor)}` : "", r.collectAtApplication ? "collected with application" : "",
          `quotes valid ${r.quoteValidityDays ?? 14}d`].filter(Boolean).join(" · ") },
        { h: "Status", r: (r) => <StatePill s={r.status} /> },
        { h: "", r: (r) => sa && <span className="toolbar"><button className="link" onClick={() => setForm(fromRule(r))}>New version</button>
          {r.status === "active" && <button className="link" disabled={busy} onClick={async () => { if (await run("admin_feeRule_retire", { id: r.id }, "Rule retired.")) load(); }}>Retire</button>}</span> }]} />
      <Msg />
    </Panel>
    <Panel title="Quote">
      <p>Pick territories (and, where the rule offers them, components, a duration and a category) to see exactly what an applicant would be quoted with today's rule.</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 16px" }}>{territories.map((t) => <label key={t.id} className="check"><input type="checkbox" checked={sel.includes(t.id)} onChange={() => setSel(sel.includes(t.id) ? sel.filter((x) => x !== t.id) : [...sel, t.id])} />{t.name}</label>)}</div>
      {opts?.components?.length > 0 && <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 16px" }}><b>Components:</b>{opts.components.map((c: any) => <label key={c.id} className="check"><input type="checkbox" checked={pick.componentIds.includes(c.id)}
        onChange={() => setPick({ ...pick, componentIds: pick.componentIds.includes(c.id) ? pick.componentIds.filter((x) => x !== c.id) : [...pick.componentIds, c.id] })} />{c.label}</label>)}</div>}
      {opts && <div className="toolbar">
        {opts.durations?.length > 1 && <div className="field"><label htmlFor="qd">Duration</label><select id="qd" value={pick.durationMonths} onChange={(e) => setPick({ ...pick, durationMonths: e.target.value })}><option value="">Default</option>{opts.durations.map((d: any) => <option key={d.months} value={d.months}>{d.label}</option>)}</select></div>}
        {opts.categories?.length > 0 && <div className="field"><label htmlFor="qc">Category</label><select id="qc" value={pick.categoryId} onChange={(e) => setPick({ ...pick, categoryId: e.target.value })}><option value="">Choose…</option>{opts.categories.map((c: any) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></div>}
      </div>}
      {q && (q.problems?.length ? <div className="banner err">{q.problems.join(" ")}</div> : <QuoteTable q={q} />)}
    </Panel>
    <QuotesPanel />
    {form && <Drawer title={form.recommended ? "Recommended starting fee rule" : "New fee rule"} onClose={() => setForm(null)}><div className="form">
      {form.recommended && <div className="banner">Recommended start: by market size S K15,000 · M K30,000 · L K60,000 · XL K150,000 a year; 10% off 3 or more territories; 5% off renewals.
        Set smaller territories inside a larger one the same partner holds to "Included in the parent's fee" on the territory. Price the pilot partner by negotiation on the subscription. Review the figures, then save.</div>}
      <div className="toolbar">
        <div className="field"><label htmlFor="frc">Country</label><CountrySelect id="frc" value={form.countryCode} onChange={(v) => setForm({ ...form, countryCode: v })} /></div>
        <div className="field"><label htmlFor="ef">Effective from</label><input id="ef" type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} /></div></div>
      <h4>Fixed annual fee by territory type (K)</h4>
      <p style={{ color: "var(--mute)", marginTop: 0 }}>Amounts, not places: the yearly fee for a territory that covers a whole country, a province, a city, a zone or a custom area. The places themselves come from Zones & cities when you create a territory.</p>
      <div className="toolbar">{TYPES.map((t) => <div key={t} className="field"><label htmlFor={`ft-${t}`}>{TYPE_FEE[t] ?? t}</label><input id={`ft-${t}`} type="number" min={0} size={9} value={form.fixedByType[t]} onChange={(e) => setForm({ ...form, fixedByType: { ...form.fixedByType, [t]: e.target.value } })} /></div>)}</div>
      <h4>Annual fee by market size (K) — used when a territory has a size</h4>
      <div className="toolbar">{CATS.map((c) => <div key={c} className="field"><label htmlFor={`fm-${c}`}>{c}</label><input id={`fm-${c}`} type="number" min={0} size={9} value={form.byMarketCategory[c]} onChange={(e) => setForm({ ...form, byMarketCategory: { ...form.byMarketCategory, [c]: e.target.value } })} /></div>)}</div>
      <h4>Discounts</h4>
      <div className="toolbar">
        <div className="field"><label htmlFor="bm">Bundle from (territories)</label><input id="bm" type="number" min={2} size={4} value={form.bundleMin} onChange={(e) => setForm({ ...form, bundleMin: e.target.value })} /></div>
        <div className="field"><label htmlFor="bp">Bundle discount %</label><input id="bp" type="number" min={0} max={50} size={4} value={form.bundlePct} onChange={(e) => setForm({ ...form, bundlePct: e.target.value })} /></div>
        <div className="field"><label htmlFor="rd">Renewal discount %</label><input id="rd" type="number" min={0} max={50} size={4} value={form.renewalDiscountPct} onChange={(e) => setForm({ ...form, renewalDiscountPct: e.target.value })} /></div>
      </div>
      <h4>Business components (priced per territory, annual)</h4>
      <p style={{ color: "var(--mute)" }}>Partner business modules are components with fixed ids and streams. Set each module's annual fee per territory; Restaurant Operations is sold with Restaurants.{" "}
        <button className="link" type="button" onClick={() => setForm({ ...form, components: [...form.components.filter((c: any) => !MODULE_PRESET.some(([id]) => id === c.id) && !c.streams.some((st: string) => MODULE_PRESET.some(([, , ss]) => (ss as readonly string[]).includes(st)))),
          ...MODULE_PRESET.map(([id, label, streams]) => form.components.find((c: any) => c.id === id) ?? { id, label, active: true, streams: [...streams], mode: "fixed", amount: "", pct: "", byType: Object.fromEntries(TYPES.map((t) => [t, ""])) })] })}>Use the five business modules</button></p>
      {form.components.map((c: any, i: number) => <div key={i} className="toolbar">
        <div className="field"><label>Id</label><input size={10} value={c.id} onChange={(e) => edit("components", i, { id: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} /></div>
        <div className="field"><label>Name</label><input size={16} value={c.label} onChange={(e) => edit("components", i, { label: e.target.value })} /></div>
        <div className="field"><label>Priced</label><select value={c.mode} onChange={(e) => edit("components", i, { mode: e.target.value })}><option value="fixed">Fixed (K)</option><option value="pct_of_territory">% of territory fee</option><option value="by_type">By territory type (K)</option></select></div>
        {c.mode === "fixed" && <div className="field"><label>K a year</label><input type="number" min={0} size={9} value={c.amount} onChange={(e) => edit("components", i, { amount: e.target.value })} /></div>}
        {c.mode === "pct_of_territory" && <div className="field"><label>%</label><input type="number" min={0} max={100} size={4} value={c.pct} onChange={(e) => edit("components", i, { pct: e.target.value })} /></div>}
        {c.mode === "by_type" && TYPES.map((t) => <div key={t} className="field"><label>{t}</label><input type="number" min={0} size={7} value={c.byType[t]} onChange={(e) => edit("components", i, { byType: { ...c.byType, [t]: e.target.value } })} /></div>)}
        <label className="check"><input type="checkbox" checked={c.active} onChange={(e) => edit("components", i, { active: e.target.checked })} />Offered</label>{drop("components", i)}
        <div style={{ flexBasis: "100%" }}><span style={{ color: "var(--mute)" }}>Lets the partner operate and earn commission on:</span>{" "}
          {Object.entries(STREAM_LABEL).map(([st, lab]) => { const other = form.components.find((x: any, j: number) => j !== i && x.streams.includes(st));
            return <label key={st} className="check" title={other ? `Already in ${other.label || other.id}` : ""}><input type="checkbox" disabled={!!other} checked={c.streams.includes(st)}
              onChange={(e) => edit("components", i, { streams: e.target.checked ? [...c.streams, st] : c.streams.filter((x: string) => x !== st) })} />{lab}</label>; })}</div></div>)}
      {form.components.length > 0 && <p style={{ color: "var(--mute)" }}>Streams no component covers come with the territory rights: {Object.entries(STREAM_LABEL).filter(([st]) => !form.components.some((c: any) => c.streams.includes(st))).map(([, l]) => l).join(", ") || "none"}.
        A partner earns commission, and has operating access, only on the streams its subscription covers in each territory.</p>}
      {list("components", { id: "", label: "", active: true, streams: [], mode: "fixed", amount: "", pct: "", byType: Object.fromEntries(TYPES.map((t) => [t, ""])) })}
      <div className="toolbar">
        <div className="field"><label htmlFor="cbm">Component bundle from</label><input id="cbm" type="number" min={2} size={4} value={form.compBundleMin} onChange={(e) => setForm({ ...form, compBundleMin: e.target.value })} /></div>
        <div className="field"><label htmlFor="cbp">Component bundle discount %</label><input id="cbp" type="number" min={0} max={90} size={4} value={form.compBundlePct} onChange={(e) => setForm({ ...form, compBundlePct: e.target.value })} /></div></div>
      <h4>Subscription durations (prices are annual; a duration is charged pro rata, upfront)</h4>
      {form.durations.map((d: any, i: number) => <div key={i} className="toolbar">
        <div className="field"><label>Months</label><input type="number" min={1} max={60} size={4} value={d.months} onChange={(e) => edit("durations", i, { months: e.target.value })} /></div>
        <div className="field"><label>Label</label><input size={12} value={d.label} onChange={(e) => edit("durations", i, { label: e.target.value })} /></div>
        <div className="field"><label>Discount %</label><input type="number" min={0} max={90} size={4} value={d.discountPct} onChange={(e) => edit("durations", i, { discountPct: e.target.value })} /></div>{form.durations.length > 1 && drop("durations", i)}</div>)}
      {list("durations", { months: "", label: "", discountPct: "0" })}
      <h4>Partner subscription categories (optional; applicants must pick one when set)</h4>
      {form.categories.map((c: any, i: number) => <div key={i} className="toolbar">
        <div className="field"><label>Id</label><input size={10} value={c.id} onChange={(e) => edit("categories", i, { id: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} /></div>
        <div className="field"><label>Name</label><input size={16} value={c.label} onChange={(e) => edit("categories", i, { label: e.target.value })} /></div>
        <div className="field"><label>Adjustment % (− discount, + surcharge)</label><input type="number" min={-90} max={100} size={5} value={c.adjustmentPct} onChange={(e) => edit("categories", i, { adjustmentPct: e.target.value })} /></div>{drop("categories", i)}</div>)}
      {list("categories", { id: "", label: "", adjustmentPct: "0" })}
      <h4>Applications</h4>
      <div className="toolbar">
        <div className="field"><label htmlFor="af">Application processing fee (K, non-refundable)</label><input id="af" type="number" min={0} size={9} value={form.applicationFee} onChange={(e) => setForm({ ...form, applicationFee: e.target.value })} /></div>
        <div className="field"><label htmlFor="qv">Quotes valid (days)</label><input id="qv" type="number" min={1} max={90} size={4} value={form.quoteValidityDays} onChange={(e) => setForm({ ...form, quoteValidityDays: e.target.value })} /></div></div>
      <label className="check"><input type="checkbox" checked={form.collectAtApplication} onChange={(e) => setForm({ ...form, collectAtApplication: e.target.checked })} />Collect the subscription fee with the application (held and refunded if not approved)</label>
      <div className="field"><label htmlFor="rt">Refund terms shown on quotes (leave empty for the standard wording)</label><textarea id="rt" rows={3} value={form.refundTerms} onChange={(e) => setForm({ ...form, refundTerms: e.target.value })} /></div>
      <p style={{ color: "var(--mute)" }}>The fee is owed by the Territory Partner, collected by SeloNaChipa by mobile money and recorded as franchise subscription revenue. It is never charged to buyers. Tax follows the country's set-up; quotes are blocked until it is configured.</p>
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_feeRule_save", payload(), "Fee rule saved.")) { setForm(null); load(); } }}>Save fee rule</button>
      <Msg />
    </div></Drawer>}
  </>;
}

/** Stored applicant quotes (most recent first) and application-fee reconciliation. */
function QuotesPanel() {
  const [rows, setRows] = useState<any[] | null>(null), [open, setOpen] = useState<any>(null), [rec, setRec] = useState<any>(null);
  const { busy, Msg } = useAction();
  useEffect(() => { callAdmin("admin_franchise_quotes", {}).then((r: any) => setRows(r.quotes)).catch(() => setRows([])); }, []);
  return <Panel title="Applicant quotes" right={<button className="btn ghost" disabled={busy} onClick={() => callAdmin("admin_franchise_applicationReconcile", {}).then(setRec).catch((e) => setRec({ error: String(e.message) }))}>Reconcile application fees</button>}>
    {rec && (rec.error ? <div className="banner err">{rec.error}</div> : <div className={`banner ${rec.issues.length ? "err" : ""}`}>{rec.applications} applications · collected {K(rec.collectedNgwee)} · refunded {K(rec.refundedNgwee)} · held {K(rec.heldNgwee)}
      {rec.issues.length ? <ul>{rec.issues.map((i: any, k: number) => <li key={k}>{i.applicationId}: {i.problem}</li>)}</ul> : " · everything agrees."}</div>)}
    <Table rows={rows ?? []} empty="No quotes yet." cols={[{ h: "Quote", r: (q) => <button className="link" onClick={() => setOpen(q)}>{q.ref}</button> }, { h: "Issued", r: (q) => day(q.createdAtMs) },
      { h: "Territories", r: (q) => q.territoryNames.join(", ") }, { h: "Duration", r: (q) => q.durationLabel }, { h: "Subscription", r: (q) => K(q.total) }, { h: "Due with application", r: (q) => K(q.payableNow) },
      { h: "Rule", r: (q) => q.ruleVersion?.ruleId }, { h: "Status", r: (q) => <StatePill s={q.status} /> }]} />
    <Msg />
    {open && <Drawer title={`Quote ${open.ref}`} onClose={() => setOpen(null)}><QuoteTable q={open} /></Drawer>}
  </Panel>;
}

/* ------------------------------------------------------------------ countries */

function Countries({ rows, sa, reload }: { rows: any[]; sa: boolean; reload: () => void }) {
  const [e, setE] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const TAX: Record<string, string> = { not_configured: "Not configured — invoicing blocked", none: "No tax", inclusive: "Included in the fee", exclusive: "Added on top of the fee" };
  return <>
    <Panel title="Countries" right={sa && <><button className="btn ghost" style={{ marginRight: 8 }} disabled={busy} onClick={async () => { const r: any = await run("admin_country_seedLaunchSet", {}, "Launch countries checked.");
      if (r) { alert(`Added: ${r.created.join(", ") || "none"}. Already set up: ${r.skipped.join(", ") || "none"}.`); reload(); } }}>Add launch countries</button><button className="btn" onClick={() => setE({ code: "", name: "", currency: "", timezone: "Africa/Lusaka", callingCode: "", tax: { mode: "not_configured", ratePct: 0, label: "" }, policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, accessDuringGrace: true, reminderDays: [60, 30, 14, 7, 1] } })}>Add country</button></>}>
      <Table rows={rows.map((c) => ({ ...c, id: c.code }))} onRow={sa ? (c: any) => setE(editable(c)) : undefined} empty="No countries configured. Zambia is used until one is added." cols={[
        { h: "Country", r: (c) => <><b>{c.name}</b> ({c.code})</> }, { h: "Currency", r: (c) => c.currency },
        { h: "Tax on subscriptions", r: (c) => c.tax?.mode === "not_configured" ? <span className="pill red">{TAX.not_configured}</span> : `${TAX[c.tax?.mode]}${c.tax?.ratePct ? ` · ${c.tax.label || "tax"} ${c.tax.ratePct}%` : ""}` },
        { h: "Renewal / grace", r: (c) => `${c.policy?.renewalDueDays ?? 30} days before expiry · ${c.policy?.graceDays ?? 14} days grace${c.policy?.accessDuringGrace === false ? " (no access)" : ""}` },
        { h: "Reminders (days before)", r: (c) => (c.policy?.reminderDays ?? []).join(", ") },
        { h: "Operating", r: (c) => <StatePill s={c.operatingStatus ?? (c.code === "ZM" ? "active" : "planning")} /> }, { h: "Status", r: (c) => <StatePill s={c.status} /> }]} />
      {sa && <Msg />}
      <p style={{ color: "var(--mute)" }}>Add launch countries creates Malawi, Botswana, Zimbabwe, Namibia, Mozambique, Tanzania, South Africa, Kenya, Uganda, Angola and Nigeria with reference data only (currency, calling code, timezone, language), in planning. Nothing opens there until each is configured under Country configuration and moved to pilot.</p>
    </Panel>
    {e && <Drawer title={e.name || "New country"} onClose={() => setE(null)}><div className="form">
      <div className="toolbar">
        <div className="field"><label htmlFor="cc">Code</label><input id="cc" size={3} value={e.code} disabled={rows.some((r) => r.code === e.code) && !!e.updatedAt} onChange={(x) => { const code = x.target.value.toUpperCase(); setE({ ...e, code, currency: e.currency || CURRENCY_OF[code] || "" }); }} /></div>
        <div className="field"><label htmlFor="cn">Name</label><input id="cn" value={e.name} onChange={(x) => setE({ ...e, name: x.target.value })} /></div>
        <div className="field"><label htmlFor="cu">Currency</label><input id="cu" size={4} maxLength={4} value={e.currency} placeholder={CURRENCY_OF[e.code] ?? "ZMW"} onChange={(x) => setE({ ...e, currency: x.target.value.toUpperCase() })}
          onBlur={() => setE({ ...e, currency: isoCurrency(e.code, e.currency) })} /></div>
      </div>
      <h4>Tax on partner subscriptions</h4>
      {e.code === "ZM" && <button className="btn ghost" type="button" onClick={() => setE({ ...e, tax: { mode: "exclusive", ratePct: 16.5, label: "VAT" } })}>Use recommended Zambia VAT (16.5%, added on top)</button>}
      <p style={{ color: "var(--mute)" }}>Confirm the rate with your tax adviser before saving. Until it is set, subscriptions in this country can't be invoiced.</p>
      <div className="toolbar">
        <div className="field"><label htmlFor="tx">Mode</label><select id="tx" value={e.tax.mode} onChange={(x) => setE({ ...e, tax: { ...e.tax, mode: x.target.value } })}>{Object.entries(TAX).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        {["inclusive", "exclusive"].includes(e.tax.mode) && <><div className="field"><label htmlFor="txl">Label</label><input id="txl" size={6} value={e.tax.label} onChange={(x) => setE({ ...e, tax: { ...e.tax, label: x.target.value } })} placeholder="VAT" /></div>
          <div className="field"><label htmlFor="txr">Rate %</label><input id="txr" type="number" min={0} max={50} step="0.01" size={4} value={e.tax.ratePct} onChange={(x) => setE({ ...e, tax: { ...e.tax, ratePct: Number(x.target.value) } })} /></div></>}
      </div>
      <h4>Renewal and grace</h4>
      <div className="toolbar">
        <div className="field"><label htmlFor="rdd">Renewal due (days before expiry)</label><input id="rdd" type="number" size={4} value={e.policy.renewalDueDays} onChange={(x) => setE({ ...e, policy: { ...e.policy, renewalDueDays: Number(x.target.value) } })} /></div>
        <div className="field"><label htmlFor="idd">Invoice due (days)</label><input id="idd" type="number" size={4} value={e.policy.invoiceDueDays} onChange={(x) => setE({ ...e, policy: { ...e.policy, invoiceDueDays: Number(x.target.value) } })} /></div>
        <div className="field"><label htmlFor="gd">Grace (days after expiry)</label><input id="gd" type="number" size={4} value={e.policy.graceDays} onChange={(x) => setE({ ...e, policy: { ...e.policy, graceDays: Number(x.target.value) } })} /></div>
        <div className="field"><label htmlFor="rm">Reminders (days before)</label><input id="rm" size={14} value={e.policy.reminderDays.join(", ")} onChange={(x) => setE({ ...e, policy: { ...e.policy, reminderDays: x.target.value.split(/[ ,]+/).map(Number).filter((n) => n > 0) } })} /></div>
      </div>
      <label className="check"><input type="checkbox" checked={e.policy.accessDuringGrace} onChange={(x) => setE({ ...e, policy: { ...e.policy, accessDuringGrace: x.target.checked } })} />Partner keeps operating access during grace</label>
      {countryProblem(e) && <p className="small" style={{ color: "var(--red, #c8102e)" }}>{countryProblem(e)}</p>}
      <button className="btn" disabled={busy || !!countryProblem(e)} onClick={async () => { if (await run("admin_country_save", { ...e, currency: isoCurrency(e.code, e.currency) }, "Saved.")) { setE(null); reload(); } }}>Save country</button>
      <Msg />
    </div></Drawer>}
  </>;
}

/* ------------------------------------------------------------------ buyer notification fees */

function NotificationFees({ sa }: { sa: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [e, setE] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_notificationFees", {}).then((r: any) => setRows(r.services));
  useEffect(() => { load(); }, []);
  return <>
    <Panel title="Buyer notification fees">
      <p>Buyers pay only for the goods, delivery and any notification they choose. Each notification fee is shown before the buyer opts in, charged at most once per order or parcel, and listed on the receipt.
        Subscription, membership, access or franchise fees can't be charged to buyers.</p>
      <Table rows={(rows ?? []).map((r) => ({ ...r, id: r.service }))} onRow={sa ? (r) => setE({ service: r.service, label: r.label, free: r.configured?.free ?? false, fee: r.configured ? String((r.configured.feeNgwee ?? 0) / 100) : "1.50", disclosure: r.configured?.disclosure ?? "" }) : undefined} cols={[
        { h: "Notification", r: (r) => <><b>{r.label}</b><div style={{ color: "var(--mute)" }}>{r.purpose}</div></> },
        { h: "Fee", r: (r) => r.configured ? (r.configured.free ? "Free" : K(r.configured.feeNgwee)) : "Platform default (Configuration)" },
        { h: "What the buyer is told", r: (r) => r.configured?.disclosure || "—" }]} />
    </Panel>
    {e && <Drawer title={e.label} onClose={() => setE(null)}><div className="form">
      <label className="check"><input type="checkbox" checked={e.free} onChange={(x) => setE({ ...e, free: x.target.checked })} />Free (no charge, no charge record)</label>
      {!e.free && <div className="field"><label htmlFor="nf">Fee (K)</label><input id="nf" type="number" min={0} max={100} step={0.5} size={6} value={e.fee} onChange={(x) => setE({ ...e, fee: x.target.value })} /></div>}
      {!e.free && <div className="field"><label htmlFor="nd">Disclosure shown before the buyer opts in</label><textarea id="nd" rows={2} value={e.disclosure} onChange={(x) => setE({ ...e, disclosure: x.target.value })} /></div>}
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_notificationFee_save", { service: e.service, free: e.free, feeNgwee: toNgwee(e.fee) ?? 0, disclosure: e.disclosure }, "Saved. Applies to new checkouts within a minute.")) { setE(null); load(); } }}>Save</button>
      <Msg />
    </div></Drawer>}
  </>;
}
