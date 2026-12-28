import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { callAdmin } from "../lib/data";
import { km, when } from "../lib/format";
import { useSession } from "../lib/session";
import { Kpi, Panel, Pill, Table, useAction } from "../lib/ui";

/**
 * Automotive Services Marketplace (Automotive Phase 5): provider verification (with 10-minute document links and the
 * high-voltage EV qualification), jobs, disputes (partial or full refund), settings and country switches. Commission
 * is 10% unless a policy is approved under Car Hire & Fleet → Pricing (stream "Automotive service commission").
 */
const SUB = ["Providers", "Jobs", "Disputes", "EV stations", "Settings"] as const;
type Sub = (typeof SUB)[number];
const words = (s: unknown) => String(s ?? "—").replace(/_/g, " ").toLowerCase();
const tone = (s: string) => (["VERIFIED", "SETTLED", "PAID", "IN_PROGRESS"].includes(s) ? "ok" : ["PENDING", "REQUESTED", "OPEN_ROADSIDE", "QUOTED", "AWAITING_PAYMENT", "AWAITING_APPROVAL", "COMPLETED_BY_PROVIDER"].includes(s) ? "warn" : ["REJECTED", "SUSPENDED", "DISPUTED"].includes(s) ? "red" : "grey") as "ok" | "warn" | "red" | "grey";
const S = ({ s }: { s?: string }) => <Pill tone={tone(s ?? "")}>{words(s)}</Pill>;
const DOCS: Record<string, string> = { idFront: "ID · front", idBack: "ID · back", registration: "Company registration", tradeCertificate: "Trade certificate", premises: "Premises", hvQualification: "High-voltage (EV) qualification" };

export default function Services() {
  const { tab = "" } = useParams();
  const go = useNavigate();
  const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const sub: Sub = (SUB as readonly string[]).find((t) => slug(t) === tab) as Sub ?? "Providers";
  const setSub = (t: Sub) => go(t === "Providers" ? "/auto-services" : `/auto-services/${slug(t)}`);
  return <>
    <h2 style={{ margin: "4px 0 10px" }}>{sub === "EV stations" ? "Electrification · EV charging" : "Automotive Services & Electrification"}</h2>
    <div className="banner"><div>Automotive services stay <b>off</b> per country until a Super Admin opens them; online payments have a separate switch. Customer money is held until they confirm the work.
      SeloNaChipa earns <b>10%</b> of the price before tax, taken from the provider. Partner and referrer shares come out of it. A policy approved in <b>Car Hire &amp; Fleet → Pricing</b> (Automotive service commission) replaces the 10%.</div></div>
    <div className="tabs" role="tablist">{SUB.map((t) => <button key={t} role="tab" aria-selected={sub === t} className={sub === t ? "on" : ""} onClick={() => setSub(t)}>{t}</button>)}</div>
    {sub === "Providers" && <Providers />}
    {sub === "Jobs" && <Jobs disputes={false} />}
    {sub === "Disputes" && <Jobs disputes />}
    {sub === "EV stations" && <Stations />}
    {sub === "Settings" && <Settings />}
  </>;
}

function Providers() {
  const [st, setSt] = useState("PENDING"), [d, setD] = useState<any>(null), [open, setOpen] = useState<any>(null), [links, setLinks] = useState<any>({});
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_svc_providers", { status: st || undefined }).then(setD).catch((e) => setD({ providers: [], error: (e as Error).message }));
  useEffect(() => { setD(null); load(); }, [st]);
  const view = (p: any) => { setOpen(p); callAdmin("admin_svc_providers", { status: p.status, uid: p.uid }).then((r: any) => setLinks(r.docLinks ?? {})).catch(() => setLinks({})); };
  const decide = async (status: string) => {
    let note = "", ev = false;
    if (status !== "VERIFIED") { const r = prompt("Reason (the provider sees this; at least 5 characters):"); if (!r || r.trim().length < 5) return; note = r.trim(); }
    else ev = !!open.docs.includes("hvQualification") && confirm("Also mark as qualified for high-voltage (EV) work? Only if the qualification document checks out.");
    if (await run("admin_svc_providerDecide", { uid: open.uid, status, note, evQualified: ev }, "Saved and the provider was notified.")) { setOpen(null); load(); }
  };
  return <>
    <Msg />
    <Panel title="Service providers" right={<select value={st} onChange={(e) => setSt(e.target.value)}>{["PENDING", "VERIFIED", "REJECTED", "SUSPENDED", "DRAFT", ""].map((s) => <option key={s} value={s}>{s ? words(s) : "all"}</option>)}</select>}>
      {!d ? <div className="empty">Loading…</div> : <Table<any> rows={d.providers.map((p: any) => ({ id: p.uid, ...p }))} onRow={view} empty={d.error ?? "No providers in this state."} cols={[
        { h: "Provider", r: (r) => <>{r.name}<div className="mute">{r.town} · {r.countryCode}</div></> },
        { h: "Services", r: (r) => (r.categories ?? []).map(words).join(", ") },
        { h: "Mobile / roadside", r: (r) => `${r.mobile ? "mobile" : "—"} / ${r.roadside ? "roadside" : "—"}` },
        { h: "EV", r: (r) => r.evQualified ? <Pill tone="ok">qualified</Pill> : "—" },
        { h: "Status", r: (r) => <S s={r.status} /> }]} />}
    </Panel>
    {open && <Panel title={`Provider: ${open.name}`} right={<div className="row">
      {open.status !== "VERIFIED" && <button className="btn sm" disabled={busy} onClick={() => decide("VERIFIED")}>Verify</button>}
      {open.status === "PENDING" && <button className="btn sm out danger" disabled={busy} onClick={() => decide("REJECTED")}>Reject</button>}
      {open.status === "VERIFIED" && <button className="btn sm out danger" disabled={busy} onClick={() => decide("SUSPENDED")}>Suspend</button>}
      <button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      <h4>Documents (links last 10 minutes)</h4>
      <ul>{Object.entries(links).map(([k, u]) => <li key={k}>{u ? <a href={u as string} target="_blank" rel="noreferrer">{DOCS[k] ?? k}</a> : DOCS[k] ?? k}</li>)}</ul>
      <p className="mute">Documents are checked by eye. Mark EV-qualified only with a valid high-voltage qualification.</p>
    </Panel>}
  </>;
}

function Jobs({ disputes }: { disputes: boolean }) {
  const [st, setSt] = useState(disputes ? "DISPUTED" : ""), [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_svc_jobs", { state: st || undefined }).then(setD).catch((e) => setD({ jobs: [], error: (e as Error).message }));
  useEffect(() => { setD(null); load(); }, [st]);
  const decide = async (j: any) => {
    const note = prompt("Decision (both sides see this; at least 10 characters):"); if (!note || note.trim().length < 10) return;
    const v = prompt(`Refund to the customer from ${km(j.paid?.totalMinor, j.currency)} paid for the work (0 = provider keeps all). Amount in ${j.currency}:`, "0"); if (v === null) return;
    if (await run("admin_svc_disputeDecide", { id: j.id, refundMinor: Math.round(Number(v) * 100), note: note.trim() }, "Decided and settled.")) load();
  };
  return <>
    <Msg />
    <Panel title={disputes ? "Disputed jobs" : "Service jobs"} right={!disputes ? <select value={st} onChange={(e) => setSt(e.target.value)}>{["", "REQUESTED", "OPEN_ROADSIDE", "QUOTED", "AWAITING_PAYMENT", "PAID", "IN_PROGRESS", "COMPLETED_BY_PROVIDER", "SETTLED", "CANCELLED"].map((s) => <option key={s} value={s}>{s ? words(s) : "all"}</option>)}</select> : undefined}>
      {!d ? <div className="empty">Loading…</div> : <Table<any> rows={d.jobs} empty={d.error ?? "No jobs."} cols={[
        { h: "Job", r: (r) => <>{r.id}<div className="mute">{when(r.createdAtMs)} · {words(r.mode)}</div></> },
        { h: "Service", r: (r) => words(r.category) },
        { h: "Customer / provider", r: (r) => <>{r.customerName}<div className="mute">{r.providerName ?? "finding roadside help"}</div></> },
        { h: "Paid", r: (r) => km(r.paid?.totalMinor, r.currency) },
        { h: disputes ? "Dispute" : "State", r: (r) => disputes ? <>{r.dispute?.reason}<div className="mute">by {r.dispute?.by}</div></> : <S s={r.state} /> },
        ...(disputes ? [{ h: "", r: (r: any) => r.state === "DISPUTED" ? <button className="btn sm" disabled={busy} onClick={() => decide(r)}>Decide</button> : null }] : [])]} />}
    </Panel>
  </>;
}

function Settings() {
  const { admin } = useSession();
  const [d, setD] = useState<any>(null), [cc, setCc] = useState("");
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_svc_config", {}).then(setD).catch((e) => setD({ error: (e as Error).message }));
  useEffect(() => { load(); }, []);
  if (!d) return <div className="empty">Loading…</div>;
  if (d.error) return <div className="empty">{d.error}</div>;
  const c = d.config, isSuper = admin?.role === "super_admin";
  const save = async (x: any, ok = "Saved.") => { if (await run("admin_svc_configSave", x, ok)) load(); };
  const countries = [...new Set([...Object.keys(c.countries ?? {}), ...Object.keys(c.payments ?? {}), "ZM"])].sort();
  return <>
    <Msg />
    {!isSuper && <div className="banner"><div>Only a Super Admin can change these settings.</div></div>}
    <div className="kpis"><Kpi label="Provider must reply" value={`${c.respondHours} h`} /><Kpi label="Roadside offer window" value={`${c.roadsideMinutes} min`} /><Kpi label="Roadside reach" value={`${c.roadsideKm} km`} /><Kpi label="Customer confirms within" value={`${c.acceptHours} h`} /></div>
    <Panel title="Countries">
      <Table<any> rows={countries.map((x) => ({ id: x }))} cols={[
        { h: "Country", r: (r) => r.id },
        { h: "Services", r: (r) => <label style={{ display: "inline-flex", gap: 6 }}><input type="checkbox" disabled={!isSuper || busy} checked={c.countries?.[r.id] === true} onChange={(e) => confirm(`${e.target.checked ? "Open" : "Close"} services in ${r.id}?`) && save({ countries: { [r.id]: e.target.checked } })} />{c.countries?.[r.id] ? "open" : "off"}</label> },
        { h: "Online payments", r: (r) => <label style={{ display: "inline-flex", gap: 6 }}><input type="checkbox" disabled={!isSuper || busy} checked={c.payments?.[r.id] === true} onChange={(e) => confirm(`${e.target.checked ? "Take" : "Stop"} online service payments in ${r.id}?`) && save({ payments: { [r.id]: e.target.checked } })} />{c.payments?.[r.id] ? "on" : "off"}</label> }]} />
      <div className="row"><input placeholder="Add country (e.g. MW)" value={cc} maxLength={2} onChange={(e) => setCc(e.target.value.toUpperCase())} />
        <button className="btn sm out" disabled={!isSuper || busy || !/^[A-Z]{2}$/.test(cc)} onClick={() => save({ countries: { [cc]: false } })}>Add (off)</button></div>
    </Panel>
    <Panel title="Commission">
      <p>{d.defaultCommissionPct ?? 10}% of the price before tax on every quotation, unless a policy below applies. Jobs already quoted keep their terms.</p>
      {(d.commissionDiffers ?? []).length > 0 && <div className="banner"><div>{d.commissionDiffers.length === 1 ? "One approved policy differs" : `${d.commissionDiffers.length} approved policies differ`} from {d.defaultCommissionPct}%. Retire {d.commissionDiffers.length === 1 ? "it" : "them"} in Car Hire &amp; Fleet → Pricing to charge {d.defaultCommissionPct}%.</div></div>}
      <Table<any> rows={d.commissionPolicies ?? []} empty="No policy. The 10% applies everywhere." cols={[
        { h: "Country", r: (r) => r.countryCode ?? "all" }, { h: "Service", r: (r) => r.categoryId ? words(r.categoryId) : "all" },
        { h: "Commission", r: (r) => `${r.pct}%${r.fixedMinor ? ` + ${km(r.fixedMinor, null)}` : ""}${r.minMinor != null ? `, at least ${km(r.minMinor, null)}` : ""}${r.maxMinor != null ? `, at most ${km(r.maxMinor, null)}` : ""}` },
        { h: "From", r: (r) => when(r.effectiveFromMs) }]} />
    </Panel>
    <Panel title="Categories shown to customers">
      <div className="row" style={{ flexWrap: "wrap" }}>{d.categories.map((x: any) => <label key={x.id} style={{ display: "inline-flex", gap: 4, marginRight: 12 }}>
        <input type="checkbox" disabled={!isSuper || busy} checked={!(c.hidden ?? []).includes(x.id)} onChange={(e) => save({ hidden: e.target.checked ? (c.hidden ?? []).filter((h: string) => h !== x.id) : [...(c.hidden ?? []), x.id] })} />{x.name}</label>)}</div>
    </Panel>
  </>;
}

function Stations() {
  const [v, setV] = useState("false"), [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_ev_stations", { verified: v === "" ? undefined : v === "true" }).then(setD).catch((e) => setD({ stations: [], error: (e as Error).message }));
  useEffect(() => { setD(null); load(); }, [v]);
  const decide = async (id: string, verified: boolean) => { if (await run("admin_ev_stationDecide", { id, verified }, verified ? "Verified: shown to drivers." : "Hidden from drivers.")) load(); };
  return <>
    <Msg />
    <div className="banner"><div>Charging stations added by their owners. Verify location and connectors before they're shown. Status comes from owners and driver reports with their time; there's no live charger feed (that needs a charging provider).</div></div>
    <Panel title="Charging stations" right={<select value={v} onChange={(e) => setV(e.target.value)}><option value="false">to verify</option><option value="true">verified</option><option value="">all</option></select>}>
      {!d ? <div className="empty">Loading…</div> : <Table<any> rows={d.stations} empty={d.error ?? "No stations."} cols={[
        { h: "Station", r: (r) => <>{r.name}<div className="mute">{r.town} · <a href={`https://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lng}#map=17/${r.lat}/${r.lng}`} target="_blank" rel="noreferrer">map</a></div></> },
        { h: "Connectors", r: (r) => r.connectors.map((c: any) => `${c.count}× ${c.type} ${c.powerKw} kW`).join(", ") },
        { h: "Access", r: (r) => words(r.access) }, { h: "Status", r: (r) => <>{words(r.status)}<div className="mute">{r.reportedBy ?? ""} {r.reportedAtMs ? when(r.reportedAtMs) : ""}</div></> },
        { h: "", r: (r) => r.verified ? <button className="btn sm out" disabled={busy} onClick={() => decide(r.id, false)}>Hide</button> : <button className="btn sm" disabled={busy} onClick={() => decide(r.id, true)}>Verify</button> }]} />}
    </Panel>
  </>;
}
