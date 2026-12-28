import { useEffect, useState } from "react";
import { getDownloadURL, ref } from "firebase/storage";
import { callAdmin } from "../../lib/data";
import { isDemo, storage } from "../../lib/firebase";
import { Drawer, Kpi, Panel, StatePill, Table, useAction } from "../../lib/ui";
import { QuoteTable } from "../../lib/QuoteTable";

/**
 * Franchise Phases 5–6 in the Global Franchise Control Centre: partner applications and activation, partner
 * organisations, agreement templates and agreements, commission schedules, earnings, payouts and reconciliation.
 * Server: functions/src/franchise/partners.ts and commissions.ts (every rule is enforced there).
 */
const K = (n?: number | null) => n == null ? "—" : `K${(n / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (ms?: number | null) => ms ? new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—";
const mute = { color: "var(--mute)" };

/* ------------------------------------------------------------------ applications */

export function Applications({ sa, role }: { sa: boolean; role: string }) {
  const [rows, setRows] = useState<any[] | null>(null), [open, setOpen] = useState<string | null>(null), [filter, setFilter] = useState("open"), [register, setRegister] = useState<any>(null), [regWeb, setRegWeb] = useState(false);
  const load = () => callAdmin("admin_partnerApplications", {}).then((r: any) => setRows(r.applications));
  useEffect(() => { load(); }, []);
  const OPEN = ["WEB_RECEIVED", "WEB_APPROVED", "WEB_PAID", "DRAFT", "SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED", "APPROVED_IN_PRINCIPLE", "AGREEMENT_ACCEPTED"];
  const shown = (rows ?? []).filter((r) => filter === "all" || (filter === "open" ? OPEN.includes(r.status) : filter === "website" ? r.channel === "website" : r.status === filter));
  return <>
    <Panel title="Partner applications" right={<span className="toolbar">{sa && <button className="btn" onClick={() => setRegWeb(true)}>Register partner</button>}
      <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value)}>
      <option value="open">In progress</option><option value="website">From the website</option><option value="DRAFT">Drafts</option><option value="WEB_ACTIVATED">Partner live (simplified)</option><option value="ACTIVATED">Activated</option><option value="REJECTED">Rejected</option><option value="all">All</option></select></span>}>
      <p style={mute}>Partners apply on selonachipa.com, or a Super Admin registers them here. Open an application to verify its documents and approve all or some of the
        business modules and territories: the applicant is emailed the fees from the fee rule and a payment link. When they pay (or a Super Admin records a payment made another way)
        the partner is set up automatically and emailed their login details for the partner dashboard.</p>
      <Table<any> rows={shown} onRow={(r) => setOpen(r.id)} empty={rows ? "No applications." : "Loading…"} cols={[
        { h: "Applicant", r: (r) => <><b>{r.business || r.applicant}</b><div style={mute}>{r.business ? r.applicant : "Individual"}{r.channel === "gfcc" ? ` · registered by ${r.registeredBy}` : ""}
          {r.channel === "website" ? <> · <span className="pill info">Website {r.webRef}</span></> : null}</div>
          {r.flags?.length > 0 && <div style={{ color: "var(--wn, #b26a00)" }}>⚑ {r.flags.join(" ")}</div>}</> },
        { h: "Territories", r: (r) => <>{(r.territoryNames ?? r.cities ?? []).join(", ")}{r.modules?.length ? <div style={mute}>{r.modules.map((m: string) => MODULE_LABEL[m] ?? m).join(", ")}</div> : null}</> },
        { h: "Checks", r: (r) => ["identity", "business", "suitability"].map((c) => `${c[0].toUpperCase()}${c.slice(1)}: ${r.checks[c]}`).join(" · ") },
        { h: "Submitted", r: (r) => day(r.createdAtMs) }, { h: "Status", r: (r) => <StatePill s={r.status} /> }]} />
    </Panel>
    {open && <ApplicationDrawer id={open} sa={sa} role={role} onClose={() => setOpen(null)} reload={load} onEdit={(a) => { setOpen(null); setRegister(a); }} />}
    {register && <RegisterDrawer draft={register} onClose={() => setRegister(null)} reload={load} />}
    {regWeb && <RegisterWeb onClose={() => setRegWeb(false)} reload={load} />}
  </>;
}

/**
 * The owner is picked from active SeloNaChipa accounts: search by number or name, then the account's name, email,
 * NRC or passport, number and address are filled in (the lookup is audited).
 */
function OwnerPicker({ countryCode, value, onPick }: { countryCode: string; value: string; onPick: (o: any) => void }) {
  const [q, setQ] = useState(value), [rows, setRows] = useState<any[]>([]), [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const [chosen, setChosen] = useState(value);
  useEffect(() => {
    if (q.trim().length < 3 || q === chosen) { setRows([]); setOpen(false); return; }
    const t = setTimeout(() => { setBusy(true); callAdmin("admin_partnerOwnerSearch", { q, countryCode }).then((r: any) => { setRows(r.users); setOpen(true); setErr(null); })
      .catch((e) => setErr(String(e?.message ?? e))).finally(() => setBusy(false)); }, 300);
    return () => clearTimeout(t);
  }, [q, countryCode]);
  const pick = (u: any) => { setOpen(false); setChosen(u.msisdn); setQ(u.msisdn); callAdmin("admin_partnerOwner", { uid: u.uid }).then((r: any) => onPick(r.owner)).catch((e) => setErr(String(e?.message ?? e))); };
  return <div className="field" style={{ position: "relative", minWidth: 280 }}>
    <label htmlFor="rg-owner">Owner's SeloNaChipa account</label>
    <input id="rg-owner" role="combobox" aria-expanded={open} aria-controls="rg-owner-list" autoComplete="off" value={q} placeholder="Type a number or name (at least 3 characters)"
      onChange={(e) => setQ(e.target.value)} onFocus={() => rows.length && setOpen(true)} />
    {busy && <small style={mute}>Searching…</small>}
    {err && <small style={{ color: "var(--err, #b00020)" }}>{err}</small>}
    {open && <ul id="rg-owner-list" role="listbox" style={{ position: "absolute", top: "100%", left: 0, right: 0, zIndex: 20, background: "var(--card, #fff)", border: "1px solid var(--line, #ddd)",
      borderRadius: 8, margin: 0, padding: 4, listStyle: "none", maxHeight: 260, overflowY: "auto", boxShadow: "0 6px 18px #0002" }}>
      {rows.length ? rows.map((u) => <li key={u.uid} role="option" aria-selected={false} tabIndex={0} onClick={() => pick(u)} onKeyDown={(e) => e.key === "Enter" && pick(u)}
        style={{ padding: "8px 10px", cursor: "pointer", borderRadius: 6 }}><b>{u.msisdn}</b> · {u.fullName || "—"} <span style={mute}>({String(u.role).toLowerCase()})</span></li>)
        : <li style={{ padding: 8, ...mute }}>No active account matches. The owner must register in the SeloNaChipa app first.</li>}
    </ul>}
  </div>;
}

const MODULE_LABEL: Record<string, string> = { restaurants: "Restaurants", restaurant_ops: "Restaurant Operations", logistics: "Logistics", automotive: "Automotive", real_estate: "Real Estate" };
const MODULE_HELP: Record<string, string> = { restaurants: "restaurant orders (buyer fees)", restaurant_ops: "restaurants' own fees; needs Restaurants", logistics: "delivery, parcels, courier, rides",
  automotive: "vehicle sales, car services (10% commission) and car hire (listing fees, rental commission)", real_estate: "property commission where payments are on" };

/** GFCC registration: a draft saved as often as needed, then submitted (the same checks, quote and territory hold as a self-service application). */
function RegisterDrawer({ draft, onClose, reload }: { draft: any; onClose: () => void; reload: () => void }) {
  const [ts, setTs] = useState<any>(null);
  const [f, setF] = useState<any>(() => ({ countryCode: draft.countryCode ?? "ZM", ownerMsisdn: draft.personal?.msisdn ?? "", fullName: draft.personal?.fullName ?? "", nationalId: draft.personal?.nationalId ?? "", idType: draft.personal?.idType ?? "",
    ownerAddress: draft.personal?.address ?? "", ownerPicked: !!draft.personal?.msisdn,
    email: draft.personal?.email ?? "", legalName: draft.business?.legalName ?? "", tradingName: draft.business?.tradingName ?? "", entityType: draft.business?.entityType ?? "company",
    registrationNumber: draft.business?.registrationNumber ?? "", tpin: draft.business?.tpin ?? "", address: draft.business?.address ?? "", territoryIds: draft.territoryIds ?? [], primaryTerritoryId: draft.primaryTerritoryId ?? "",
    modules: draft.modules ?? [], payoutWallet: draft.payoutWallet ?? "", operatingPlan: draft.operatingPlan ?? "", staffCount: String(draft.staffing?.staffCount ?? ""), officeAddress: draft.staffing?.officeAddress ?? "",
    supportCapacity: draft.staffing?.supportCapacity ?? "", parentOrgId: draft.parentOrgId ?? "", billingStart: draft.billingStartMs ? new Date(draft.billingStartMs).toISOString().slice(0, 10) : "",
    durationMonths: String(draft.selection?.durationMonths ?? ""), categoryId: draft.selection?.categoryId ?? "", contacts: draft.additional?.contacts ?? "", existingBusinesses: draft.additional?.existingBusinesses ?? "", notes: draft.additional?.notes ?? "" }));
  const { busy, run, Msg } = useAction();
  useEffect(() => { callAdmin("admin_territories", {}).then(setTs); }, []);
  const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  const toggle = (k: "territoryIds" | "modules", v: string) => set(k, f[k].includes(v) ? f[k].filter((x: string) => x !== v) : [...f[k], v]);
  const terr = (ts?.territories ?? []).filter((t: any) => t.countryCode === f.countryCode && t.status === "active");
  const payload = (submit: boolean) => ({ applicationId: draft.id, submit, countryCode: f.countryCode, ownerMsisdn: f.ownerMsisdn, territoryIds: f.territoryIds, primaryTerritoryId: f.primaryTerritoryId || f.territoryIds[0],
    modules: f.modules, payoutWallet: f.payoutWallet, personal: { fullName: f.fullName, nationalId: f.nationalId, idType: f.idType, email: f.email, address: f.ownerAddress },
    business: { legalName: f.legalName, tradingName: f.tradingName, entityType: f.entityType, registrationNumber: f.registrationNumber, tpin: f.tpin, address: f.address },
    operatingPlan: f.operatingPlan, staffing: { staffCount: Number(f.staffCount) || 0, officeAddress: f.officeAddress, supportCapacity: f.supportCapacity }, parentOrgId: f.parentOrgId || null,
    billingStartMs: f.billingStart ? Date.parse(f.billingStart) : null, durationMonths: f.durationMonths ? Number(f.durationMonths) : null, categoryId: f.categoryId || null,
    additional: { contacts: f.contacts, existingBusinesses: f.existingBusinesses, notes: f.notes } });
  const fld = (k: string, label: string, props: Record<string, unknown> = {}) => <div className="field"><label htmlFor={`rg-${k}`}>{label}</label><input id={`rg-${k}`} value={f[k]} onChange={(e) => set(k, e.target.value)} {...props} /></div>;
  return <Drawer title={draft.id ? "Edit partner registration" : "Register partner"} onClose={onClose}><div className="form">
    <p style={mute}>The owner must already have a SeloNaChipa account (their number is verified there). After you submit, the owner uploads their ID and business documents in the partner portal.</p>
    <h4>Country and owner</h4>
    <div className="toolbar"><div className="field"><label htmlFor="rg-cc">Country of operation</label><select id="rg-cc" value={f.countryCode} onChange={(e) => setF({ ...f, countryCode: e.target.value, territoryIds: [], primaryTerritoryId: "" })}>
      {(ts?.countries ?? [{ code: "ZM", name: "Zambia" }]).map((c: any) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></div>
      <OwnerPicker countryCode={f.countryCode} value={f.ownerMsisdn} onPick={(o: any) => setF({ ...f, ownerPicked: true, ownerMsisdn: o.msisdn, fullName: o.fullName, email: o.email,
        nationalId: o.idNumber, idType: o.idType, ownerAddress: o.address, address: f.address || o.address, payoutWallet: f.payoutWallet || o.payoutWallet, tpin: f.tpin || o.tpin || "" })} />
      {fld("fullName", "Owner's full name")}</div>
    <div className="toolbar">{fld("nationalId", f.idType ? `${f.idType} number` : "NRC or passport number")}{fld("email", "Owner's email", { type: "email" })}</div>
    <div className="field"><label htmlFor="rg-ownerAddress">Owner's address</label><input id="rg-ownerAddress" value={f.ownerAddress} onChange={(e) => set("ownerAddress", e.target.value)} /></div>
    {f.ownerPicked && <p style={mute}>Filled in from the owner's SeloNaChipa account. Check them and correct anything out of date.</p>}
    <h4>Business</h4>
    <div className="toolbar">{fld("legalName", "Legal name")}{fld("tradingName", "Trading name (shown to customers)")}
      <div className="field"><label htmlFor="rg-et">Entity type</label><select id="rg-et" value={f.entityType} onChange={(e) => set("entityType", e.target.value)}><option value="company">Company</option><option value="sole_trader">Sole trader</option><option value="individual">Individual</option></select></div></div>
    <div className="toolbar">{fld("registrationNumber", "Registration number (PACRA)")}{fld("tpin", "Tax ID (TPIN)")}{fld("address", "Address")}</div>
    <h4>Territories</h4>
    {!terr.length && <p style={mute}>No active territories in this country yet.</p>}
    <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 16px" }}>{terr.map((t: any) => <label key={t.id} className="check" style={{ flexDirection: "row" }}>
      <input type="checkbox" checked={f.territoryIds.includes(t.id)} onChange={() => toggle("territoryIds", t.id)} />{t.name} <span style={mute}>({t.type}{t.operator?.name ? `, run by ${t.operator.name}` : ""})</span></label>)}</div>
    {f.territoryIds.length > 1 && <div className="field"><label htmlFor="rg-pt">Primary territory</label><select id="rg-pt" value={f.primaryTerritoryId} onChange={(e) => set("primaryTerritoryId", e.target.value)}>
      <option value="">Choose…</option>{f.territoryIds.map((id: string) => <option key={id} value={id}>{terr.find((t: any) => t.id === id)?.name ?? id}</option>)}</select></div>}
    <h4>Business modules</h4>
    <p style={mute}>What the partner may operate and earn on. Module fees come from the country's fee rule (Fee rules & quote).</p>
    <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 16px" }}>{Object.entries(MODULE_LABEL).map(([id, label]) => <label key={id} className="check" style={{ flexDirection: "row" }}>
      <input type="checkbox" checked={f.modules.includes(id)} onChange={() => toggle("modules", id)} />{label} <span style={mute}>— {MODULE_HELP[id]}</span></label>)}</div>
    <h4>Subscription and payouts</h4>
    <div className="toolbar">{fld("payoutWallet", "Payout mobile money number")}{fld("billingStart", "Billing start", { type: "date" })}{fld("durationMonths", "Duration (months, optional)", { type: "number", min: 1, size: 4 })}{fld("categoryId", "Partner category id (optional)")}</div>
    {fld("parentOrgId", "Parent partner organisation id (optional)")}
    <h4>Operating plan and staffing</h4>
    <div className="field"><label htmlFor="rg-op">Operating plan (at least 50 characters)</label><textarea id="rg-op" rows={4} value={f.operatingPlan} onChange={(e) => set("operatingPlan", e.target.value)} /></div>
    <div className="toolbar">{fld("staffCount", "Staff", { type: "number", min: 0, size: 4 })}{fld("officeAddress", "Office address")}{fld("supportCapacity", "Support capacity")}</div>
    <h4>Additional details</h4>
    <div className="toolbar">{fld("contacts", "Other contacts")}{fld("existingBusinesses", "Existing businesses")}</div>
    <div className="field"><label htmlFor="rg-nt">Internal notes</label><textarea id="rg-nt" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></div>
    <div className="toolbar">
      <button className="btn ghost" disabled={busy} onClick={async () => { const r: any = await run("admin_partnerRegister", payload(false), "Draft saved."); if (r) { draft.id = r.applicationId; reload(); } }}>Save draft</button>
      <button className="btn" disabled={busy} onClick={async () => { const r: any = await run("admin_partnerRegister", payload(true), "Submitted: territories held and quote locked. The owner uploads documents in the partner portal."); if (r) { reload(); onClose(); } }}>Submit registration</button>
    </div><Msg />
  </div></Drawer>;
}

function KycLink({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null), [err, setErr] = useState<string | null>(null);
  if (isDemo || !storage) return <span style={mute}>{path.split("/").pop()}</span>;
  return url ? <a href={url} target="_blank" rel="noreferrer">Open</a> : <button className="link" onClick={() => getDownloadURL(ref(storage!, path)).then(setUrl).catch(() => setErr("Compliance only"))}>{err ?? "View"}</button>;
}

const money = (minor: number, cur = "ZMW") => `${cur} ${((minor ?? 0) / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const STEP: Record<string, string> = { WEB_RECEIVED: "1 · Review documents and approve", WEB_APPROVED: "2 · Waiting for payment", WEB_PAID: "3 · Paid: setting up", WEB_ACTIVATED: "4 · Partner live", REJECTED: "Rejected" };

/**
 * An application from the selonachipa.com form or registered here by a Super Admin. Simplified flow:
 * verify each document → approve all or some modules and territories (fees from the fee rule, payment link emailed) →
 * paid by the link, or recorded here by a Super Admin → the partner is set up and emailed their login details.
 */
function WebsiteApplication({ a, sa, role, done }: { a: any; sa: boolean; role: string; done: () => void }) {
  const [docs, setDocs] = useState<Record<string, string> | null>(null), [note, setNote] = useState(""), [opt, setOpt] = useState<any>(null);
  const [mods, setMods] = useState<string[]>(a.modules ?? []), [ters, setTers] = useState<string[]>([]), [months, setMonths] = useState<number | null>(null), [quote, setQuote] = useState<any>(null);
  const [docNote, setDocNote] = useState<Record<string, string>>({}), [pay, setPay] = useState({ method: "bank_transfer", reference: "", note: "" }), [link, setLink] = useState<string | null>(null);
  const { busy, run, Msg } = useAction();
  const can = sa || ["country_director", "compliance", "operations"].includes(role);
  const LABEL: Record<string, string> = { idDocument: "ID (NRC / passport)", businessCertificate: "Company registration" };
  const loadOpt = () => callAdmin("admin_webApplication_options", { applicationId: a.id }).then((o: any) => { setOpt(o); setTers((t) => t.length ? t : o.territories.filter((x: any) => x.requested && x.open).map((x: any) => x.id)); });
  useEffect(() => { if (can && a.status === "WEB_RECEIVED") loadOpt().catch(() => undefined); }, [a.id, a.status]);
  useEffect(() => { setQuote(null); }, [mods.join(), ters.join(), months]);
  const p = a.payment, act = a.activation ?? {};
  const toggle = (xs: string[], x: string, set: (v: string[]) => void) => set(xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);
  const docsOk = opt && opt.documents.every((d: any) => d.check?.result === "verified");
  return <div className="stack">
    <div className="card" style={{ background: "#FFF7F8", padding: 12 }}>
      <b>{a.source === "admin" ? "Registered in the back office" : "From the website"} · {a.webRef}</b> · <StatePill s={a.status} /> <span style={mute}>{STEP[a.status] ?? ""}</span>
      <p style={{ margin: "6px 0" }}>{a.personal.fullName}{a.business?.legalName ? ` · ${a.business.legalName}` : " · individual"} · <a href={`mailto:${a.personal.email}`}>{a.personal.email}</a> · {a.personal.msisdn}</p>
      <p style={{ margin: "6px 0" }}>Country {a.countryCode} · cities applied for: {(a.cityNames ?? []).join(", ")} · modules applied for: {(a.modules ?? []).map((m: string) => MODULE_LABEL[m] ?? m).join(", ")}</p>
      {a.message && <p style={{ ...mute, margin: "6px 0" }}>“{a.message}”</p>}
      <p style={{ ...mute, margin: "6px 0" }}>Received email: {a.confirmationEmail?.sent ? "sent" : "not sent (check Payment, SMS & email providers)"}</p>
    </div>

    <h4>1. Documents</h4>
    <p>{docs ? Object.entries(docs).map(([k, u]) => <a key={k} className="btn sm out" href={u} target="_blank" rel="noreferrer" style={{ marginRight: 8 }}>Open {LABEL[k] ?? k}</a>)
      : <button className="btn sm out" onClick={() => callAdmin("admin_webApplication_documents", { applicationId: a.id }).then((r: any) => setDocs(r.documents)).catch((e) => alert(e.message))}>Open documents</button>}</p>
    <Table<any> rows={(opt?.documents ?? Object.keys(a.kyc ?? {}).map((k) => ({ key: k, label: LABEL[k] ?? k, check: a.docChecks?.[k] ?? null })))} empty="No documents." cols={[
      { h: "Document", r: (d) => d.label },
      { h: "Check", r: (d) => d.check ? <><StatePill s={d.check.result} /> <span style={mute}>{d.check.by}{d.check.note ? ` · ${d.check.note}` : ""}</span></> : <span style={mute}>Not checked</span> },
      { h: "", r: (d) => can && a.status === "WEB_RECEIVED" ? <span className="toolbar"><input placeholder="Note (needed if not acceptable)" value={docNote[d.key] ?? ""} onChange={(e) => setDocNote({ ...docNote, [d.key]: e.target.value })} />
        <button className="btn sm" disabled={busy} onClick={async () => { if (await run("admin_webApplication_verifyDoc", { applicationId: a.id, document: d.key, result: "verified", note: docNote[d.key] ?? "" }, "Marked verified.")) { loadOpt(); done(); } }}>Verified</button>
        <button className="btn sm out" disabled={busy} onClick={async () => { if (await run("admin_webApplication_verifyDoc", { applicationId: a.id, document: d.key, result: "rejected", note: docNote[d.key] ?? "" }, "Marked not acceptable.")) { loadOpt(); done(); } }}>Not acceptable</button></span> : null }]} />

    {can && a.status === "WEB_RECEIVED" && opt && <>
      <h4>2. Approve modules and territories</h4>
      <div><b style={{ fontSize: 13 }}>Business modules (applied for)</b><div className="toolbar">{opt.modules.map((m: any) => <label key={m.id} className="check" style={{ flexDirection: "row" }}>
        <input type="checkbox" checked={mods.includes(m.id)} onChange={() => toggle(mods, m.id, setMods)} />{m.label}</label>)}</div></div>
      <div><b style={{ fontSize: 13 }}>Territories in {a.countryCode}</b><div className="toolbar" style={{ flexWrap: "wrap" }}>{opt.territories.map((t: any) => <label key={t.id} className="check" style={{ flexDirection: "row", opacity: t.open ? 1 : .5 }}
        title={t.open ? "" : "Not open: unpublished, inactive or already run by a partner"}><input type="checkbox" disabled={!t.open} checked={ters.includes(t.id)} onChange={() => toggle(ters, t.id, setTers)} />
        {t.name}{t.requested ? " ★" : ""}{t.open ? "" : " (not open)"}</label>)}</div>
        <div style={mute}>★ applied for. Cities applied for that aren't territories yet must be set up in Territories & operators before they can be approved.</div></div>
      {opt.durations.length > 1 && <div className="field"><label htmlFor="dur">Subscription term</label><select id="dur" value={months ?? ""} onChange={(e) => setMonths(Number(e.target.value) || null)}>
        <option value="">Default (12 months)</option>{opt.durations.map((d: any) => <option key={d.months} value={d.months}>{d.label}</option>)}</select></div>}
      <div className="toolbar"><button className="btn out" disabled={busy || !mods.length || !ters.length} onClick={async () => setQuote(await run("admin_webApplication_quote", { applicationId: a.id, modules: mods, territoryIds: ters, durationMonths: months }, "Fees calculated from the fee rule in force."))}>Show the fees</button></div>
      {quote && <div className="card" style={{ padding: 10 }}>{quote.problems?.length ? <div className="banner err">{quote.problems.join(" ")}</div> : null}
        {quote.lines.map((l: any, i: number) => <div key={i} style={{ display: "flex", justifyContent: "space-between" }}><span>{l.name}</span><span>{money(l.totalNgwee, quote.currency)}</span></div>)}
        <hr /><div style={{ display: "flex", justifyContent: "space-between" }}><span>Application fee</span><b>{money(quote.applicationFeeNgwee, quote.currency)}</b></div>
        <div style={{ display: "flex", justifyContent: "space-between" }}><span>Territory subscription · {quote.durationLabel}</span><b>{money(quote.subscriptionNgwee, quote.currency)}</b></div>
        <div style={{ display: "flex", justifyContent: "space-between" }}><span>Total the applicant pays</span><b>{money(quote.totalNgwee, quote.currency)}</b></div></div>}
      <div className="field"><label htmlFor="web-note">Note (added to the email; required to reject)</label><input id="web-note" value={note} onChange={(e) => setNote(e.target.value)} /></div>
      {!docsOk && <div className="banner">Verify every document before approving.</div>}
      <div className="toolbar">
        <button className="btn" disabled={busy || !docsOk || !mods.length || !ters.length} onClick={async () => { const r: any = await run("admin_webApplication_decide", { applicationId: a.id, decision: "approve", modules: mods, territoryIds: ters, durationMonths: months, note },
          "Approved: the approval email with the fees and the payment link was sent."); if (r) { setLink(r.payUrl); done(); } }}>Approve and email the payment link</button>
        <button className="btn out" disabled={busy || note.trim().length < 5} onClick={async () => { if (await run("admin_webApplication_decide", { applicationId: a.id, decision: "reject", note }, "Rejected: the applicant was emailed.")) done(); }}>Reject</button>
      </div></>}

    {p && <>
      <h4>{a.status === "WEB_APPROVED" ? "3. Payment" : "Payment"}</h4>
      <p>Approved {(a.approvedModules ?? []).map((m: string) => MODULE_LABEL[m] ?? m).join(", ")} in {(a.approvedTerritoryNames ?? []).join(", ")} by {a.webDecision?.by} ·
        approval email {a.webDecision?.emailed ? "sent" : "NOT sent"}</p>
      <p>Application fee {money(p.applicationFeeNgwee, p.currency)} + territory subscription {money(p.subscriptionNgwee, p.currency)} ({p.durationLabel}) = <b>{money(p.totalNgwee, p.currency)}</b> · <StatePill s={p.status} />
        {p.status === "AWAITING" ? <span style={mute}> · link valid until {day(p.expiresMs)}</span> : null}</p>
      {p.paid && <p>Paid {money(p.paid.amountNgwee, p.currency)} on {day(p.paid.atMs)} · {String(p.paid.method).replace(/_/g, " ")} · {p.paid.reference}{p.paid.by !== "payment" ? ` · recorded by ${p.paid.by}` : ""}</p>}
      {link && <div className="banner ok">Payment link (also emailed): <a href={link} target="_blank" rel="noreferrer">{link}</a></div>}
      {can && a.status === "WEB_APPROVED" && p.status === "AWAITING" && <button className="btn sm out" disabled={busy} onClick={async () => { const r: any = await run("admin_webApplication_resendPaymentLink", { applicationId: a.id }, "A new payment link was emailed (the old one no longer works)."); if (r) setLink(r.payUrl); }}>Email a new payment link</button>}
      {sa && a.status === "WEB_APPROVED" && p.status === "AWAITING" && <div className="card" style={{ padding: 10, marginTop: 8 }}>
        <b>Record a payment received another way</b><p style={mute}>Super Admin only. The full amount ({money(p.totalNgwee, p.currency)}). The partner is then set up and emailed their login details.</p>
        <div className="toolbar">
          <div className="field"><label htmlFor="pm">Method</label><select id="pm" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
            <option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="mobile_money">Mobile money (company line)</option><option value="cheque">Cheque</option><option value="other">Other</option></select></div>
          <div className="field"><label htmlFor="pr">Receipt / bank / transaction reference</label><input id="pr" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></div>
          <div className="field"><label htmlFor="pn">Note</label><input id="pn" value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} /></div>
        </div>
        <button className="btn" disabled={busy || pay.reference.trim().length < 3} onClick={async () => { if (!confirm(`Record ${money(p.totalNgwee, p.currency)} received by ${pay.method.replace(/_/g, " ")} (${pay.reference}) and set the partner up?`)) return;
          const r: any = await run("admin_webApplication_recordPayment", { applicationId: a.id, amountNgwee: p.totalNgwee, ...pay }, "Payment recorded."); if (r) done(); }}>Record payment and set up the partner</button>
      </div>}
    </>}

    {(a.status === "WEB_PAID" || a.status === "WEB_ACTIVATED") && <>
      <h4>{a.status === "WEB_PAID" ? "4. Setting up" : "Partner"}</h4>
      {act.error && <div className="banner err">Setup stopped: {act.error}</div>}
      <p>Account: {act.uid ? (act.accountCreated ? "new SeloNaChipa account (temporary PIN, reset at first sign-in)" : "existing SeloNaChipa account (their own PIN)") : "—"} · organisation {act.orgId ?? "—"}
        {act.address ? <> · <a href={`https://${act.address}`} target="_blank" rel="noreferrer">{act.address}</a></> : null}</p>
      <p>Modules {(act.modules ?? []).map((m: string) => MODULE_LABEL[m] ?? m).join(", ") || "—"} · referral code {act.referralCode ?? "—"} · agreement {act.agreementId ? "issued (the partner accepts it in their dashboard)" : act.agreementId === null ? "NOT issued: no approved agreement template for this country; issue one from Agreements" : "—"}
        {act.territoriesSkipped?.length ? ` · not assigned (succession or another operator): ${act.territoriesSkipped.join(", ")}` : ""}</p>
      <p>Welcome email with login details: {act.welcomeSent ? `sent ${day(act.welcomeAtMs)}` : "NOT sent (check the email provider)"}</p>
      <div className="toolbar">
        {sa && a.status === "WEB_PAID" && <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_webApplication_activate", { applicationId: a.id }, "The partner is set up.")) done(); }}>Finish setting up</button>}
        {sa && a.status === "WEB_ACTIVATED" && <button className="btn out" disabled={busy} onClick={async () => { const r: any = await run("admin_webApplication_resendWelcome", { applicationId: a.id }, "Welcome email sent again."); if (r) done(); }}>
          Send the welcome email again{act.accountCreated ? " (new temporary PIN if not yet changed)" : ""}</button>}
      </div></>}
    <Msg />
  </div>;
}

/** Super Admin: register a partner with the same details and documents as the website form; it then follows the same review. */
function RegisterWeb({ onClose, reload }: { onClose: () => void; reload: () => void }) {
  const [land, setLand] = useState<any>(null), [f, setF] = useState<any>({ fullName: "", businessName: "", email: "", phone: "", countryCode: "ZM", modules: [] as string[], cities: [] as string[], message: "" });
  const [idFile, setIdFile] = useState<File | null>(null), [regFile, setRegFile] = useState<File | null>(null);
  const { busy, run, Msg } = useAction();
  useEffect(() => { callAdmin("site_landing", {}).then((r: any) => setLand(r?.countries ? r : { countries: [], modules: [] })).catch(() => setLand({ countries: [], modules: [] })); }, []);
  const b64 = (file: File | null) => new Promise<string | null>((res, rej) => { if (!file) return res(null); if (file.size > 5 * 1024 * 1024) return rej(new Error(`${file.name} is larger than 5 MB.`));
    const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error("Couldn't read the file.")); r.readAsDataURL(file); });
  const country = land?.countries.find((c: any) => c.code === f.countryCode);
  const tog = (k: string, v: string) => setF({ ...f, [k]: f[k].includes(v) ? f[k].filter((x: string) => x !== v) : [...f[k], v] });
  return <Drawer title="Register a partner" onClose={onClose}>
    <p style={mute}>Same details and documents as the website form. The applicant is emailed a confirmation, and the application then goes through the same review: verify documents, approve modules and territories, payment, setup.</p>
    {!land ? <p>Loading…</p> : <div className="form">
      <div className="toolbar"><div className="field"><label htmlFor="rf">Full names *</label><input id="rf" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></div>
        <div className="field"><label htmlFor="rb">Business name (if any)</label><input id="rb" value={f.businessName} onChange={(e) => setF({ ...f, businessName: e.target.value })} /></div></div>
      <div className="toolbar"><div className="field"><label htmlFor="re">Email *</label><input id="re" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
        <div className="field"><label htmlFor="rp">Contact number *</label><input id="rp" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="+260 97 1234567" /></div></div>
      <div><b style={{ fontSize: 13 }}>Business modules *</b><div className="toolbar">{land.modules.map((m: any) => <label key={m.id} className="check" style={{ flexDirection: "row" }}><input type="checkbox" checked={f.modules.includes(m.id)} onChange={() => tog("modules", m.id)} />{m.label}</label>)}</div></div>
      <div className="field"><label htmlFor="rc">Country *</label><select id="rc" value={f.countryCode} onChange={(e) => setF({ ...f, countryCode: e.target.value, cities: [] })}>{land.countries.map((c: any) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></div>
      <div><b style={{ fontSize: 13 }}>Cities *</b><div className="toolbar" style={{ flexWrap: "wrap" }}>{(country?.cities ?? []).map((c: any) => <label key={c.name} className="check" style={{ flexDirection: "row" }}><input type="checkbox" checked={f.cities.includes(c.name)} onChange={() => tog("cities", c.name)} />{c.name}</label>)}</div></div>
      <div className="toolbar"><div className="field"><label htmlFor="ri">ID (NRC or passport) *</label><input id="ri" type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setIdFile(e.target.files?.[0] ?? null)} /></div>
        <div className="field"><label htmlFor="rr">Company registration{f.businessName.trim() ? " *" : ""}</label><input id="rr" type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setRegFile(e.target.files?.[0] ?? null)} /></div></div>
      <div className="field"><label htmlFor="rm">Notes</label><textarea id="rm" rows={2} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></div>
      <button className="btn" disabled={busy} onClick={async () => { try { const r: any = await run("admin_webApplication_register", { ...f, idFile: await b64(idFile), registrationFile: await b64(regFile) }, "Registered: it is now in the list for review.");
        if (r) { reload(); onClose(); } } catch (e) { alert((e as Error).message); } }}>Register</button>
    </div>}
    <Msg />
  </Drawer>;
}

function ApplicationDrawer({ id, sa, role, onClose, reload, onEdit }: { id: string; sa: boolean; role: string; onClose: () => void; reload: () => void; onEdit: (a: any) => void }) {
  const [d, setD] = useState<any>(null), [tpls, setTpls] = useState<any[]>([]);
  const [f, setF] = useState<any>({ note: "", message: "", reason: "", templateId: "", negotiated: "", negotiatedReason: "", arrangement: "", pendingReason: "" });
  const [dec, setDec] = useState<Record<string, string>>({});
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_partnerApplication", { applicationId: id }).then(setD);
  const approver = sa || role === "country_director";
  useEffect(() => { load(); if (approver) callAdmin("admin_agreementTemplates", {}).then((r: any) => setTpls(r.templates.filter((t: any) => ["approved", "pending_legal_review"].includes(t.status)))); }, [id]);
  const act = async (name: string, data: Record<string, unknown>, ok: string) => { if (await run(name, { applicationId: id, ...data }, ok)) { load(); reload(); } };
  if (!d) return <Drawer title="Application" onClose={onClose}><p>Loading…</p></Drawer>;
  const a = d.application, reviewing = ["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED"].includes(a.status);
  const compliance = sa || role === "compliance", operations = sa || role === "operations";
  if (a.channel === "website") return <Drawer title={a.business?.legalName || a.personal?.fullName || "Application"} onClose={onClose}>
    <WebsiteApplication a={{ ...a, id }} sa={sa} role={role} done={() => { load(); reload(); }} /></Drawer>;
  return <Drawer title={a.business?.legalName || a.personal?.fullName || "Application"} onClose={onClose}>
    <p><StatePill s={a.status} /> · territories {a.territoryNames.join(", ")}{a.reservation?.expiresMs ? ` · held until ${day(a.reservation.expiresMs)}` : ""}</p>
    {a.status === "DRAFT" && <p><button className="btn" onClick={() => onEdit({ ...a, id })}>Continue the registration</button></p>}
    {a.channel === "gfcc" && <p style={mute}>Registered from the GFCC by {a.registeredBy?.email} — they can't approve or activate it.</p>}
    {a.flags?.length > 0 && <div className="banner">{a.flags.map((x: string) => <div key={x}>⚑ {x}</div>)}</div>}
    {(a.modules?.length > 0 || a.payoutWallet) && <p>Modules: {(a.modules ?? []).map((m: string) => MODULE_LABEL[m] ?? m).join(", ") || "—"} · payout {a.payoutWallet ?? "—"}{a.business?.tradingName ? ` · trading as ${a.business.tradingName}` : ""}{a.business?.entityType ? ` · ${a.business.entityType.replace("_", " ")}` : ""}</p>}
    <h4>Applicant</h4>
    <p>{a.personal.fullName}{a.personal.nationalId ? ` · NRC ${a.personal.nationalId}` : ""} · {a.personal.msisdn ?? "—"} · {a.personal.email || "no email"}</p>
    <p>{a.business.legalName} · PACRA {a.business.registrationNumber} · TPIN {a.business.tpin || "—"} · {a.business.address}</p>
    <h4>Documents</h4>
    <Table<any> rows={Object.entries(a.kyc ?? {}).map(([k, p]) => ({ id: k, path: p as string }))} empty="No documents." cols={[{ h: "Document", r: (x) => x.id }, { h: "", r: (x) => <KycLink path={x.path} /> }]} />
    <h4>Fees and quote</h4>
    {d.quote ? <QuoteTable q={d.quote} decisions={a.decisions} lineMoney={a.lineMoney} /> : <p style={mute}>No quote on this application (submitted before quoting was introduced).</p>}
    {a.fees && <p>Due with the application: {K(a.fees.payable)} · paid {K(a.fees.paid)} (processing fee {K(a.fees.applicationFeePaid)}, non-refundable; subscription deposit {K(a.fees.depositPaid)})
      · held {K(a.fees.depositHeld)} · applied to invoice {K(a.fees.depositApplied)} · refunded {K(a.fees.depositRefunded)} · <StatePill s={a.fees.status} /></p>}
    {d.payments?.length > 0 && <Table<any> rows={d.payments} cols={[{ h: "Payment", r: (p) => p.id }, { h: "Paid", r: (p) => day(p.paidAtMs) }, { h: "Amount", r: (p) => K(p.amountNgwee) },
      { h: "Processing fee", r: (p) => K(p.applicationFeeNgwee) }, { h: "Deposit", r: (p) => K(p.depositNgwee) }, { h: "Quote", r: (p) => p.quoteRef }, { h: "Returned", r: (p) => p.overpaidNgwee ? K(p.overpaidNgwee) : "" }]} />}
    {a.refunds?.length > 0 && <><h4>Refunds</h4><Table<any> rows={a.refunds.map((r: any) => ({ id: r.reference, ...r }))} cols={[{ h: "Refund", r: (r) => r.reference }, { h: "When", r: (r) => day(r.atMs) },
      { h: "Amount", r: (r) => K(r.amountNgwee) }, { h: "Lines", r: (r) => r.lineIds.length }, { h: "Original payments", r: (r) => (r.paymentReferences ?? []).join(", ") }, { h: "Reason", r: (r) => r.reason }]} /></>}
    {(a.quoteHistory ?? []).map((h: any, i: number) => <div key={i} style={mute}>Quote {h.from} → {h.to}: {h.reason}</div>)}
    <h4>Operating plan</h4><p style={{ whiteSpace: "pre-wrap" }}>{a.operatingPlan}</p>
    <p style={mute}>Staff {a.staffing?.staffCount ?? 0} · office {a.staffing?.officeAddress || "—"} · support {a.staffing?.supportCapacity || "—"}</p>
    <h4>Checks</h4>
    <Table<any> rows={["identity", "business", "suitability"].map((c) => ({ id: c, ...a.checks[c] }))} cols={[
      { h: "Check", r: (c) => c.id }, { h: "Result", r: (c) => <StatePill s={c.result} /> }, { h: "By", r: (c) => c.by ? `${c.by}, ${day(c.atMs)}` : "—" }, { h: "Note", r: (c) => c.note || "" },
      { h: "", r: (c) => reviewing && ((c.id === "suitability" && operations) || (c.id !== "suitability" && compliance)) && <span>
        <button className="link" disabled={busy} onClick={() => act("admin_partnerApplication_check", { check: c.id, result: "verified", note: f.note }, "Recorded.")}>Verified</button>{" · "}
        <button className="link" disabled={busy} onClick={() => act("admin_partnerApplication_check", { check: c.id, result: "failed", note: f.note }, "Recorded.")}>Failed</button></span> }]} />
    {reviewing && <div className="field"><label htmlFor="cn">Check note (required for a failure)</label><input id="cn" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>}
    {a.infoRequests?.length > 0 && <><h4>Information requests</h4>{a.infoRequests.map((r: any) => <p key={r.id}><b>{r.message}</b><br /><span style={mute}>{r.response ? `Answer: ${r.response}` : "Waiting for the applicant"}</span></p>)}</>}
    {reviewing && (compliance || operations) && <div className="toolbar"><div className="field" style={{ flex: 1 }}><label htmlFor="ir">Ask the applicant for more information</label><input id="ir" value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></div>
      <button className="btn ghost" style={{ alignSelf: "end" }} disabled={busy || f.message.length < 10} onClick={() => act("admin_partnerApplication_requestInfo", { message: f.message }, "Sent to the applicant.")}>Send request</button></div>}
    {approver && ["SUBMITTED", "UNDER_REVIEW"].includes(a.status) && <><h4>Approve in principle</h4>
      <p style={mute}>Creates the partner organisation (onboarding), the subscription invoice and the agreement to accept. Territories are assigned only at activation.</p>
      <div className="toolbar">
        <div className="field"><label htmlFor="tp">Agreement template</label><select id="tp" value={f.templateId} onChange={(e) => setF({ ...f, templateId: e.target.value })}><option value="">Choose…</option>
          {tpls.map((t) => <option key={t.id} value={t.id}>{t.version} — {t.status === "approved" ? "approved by counsel" : "pilot (pending legal review)"}</option>)}</select></div>
        <div className="field"><label htmlFor="ng">Negotiated annual fee (K, optional)</label><input id="ng" type="number" min={0} size={10} value={f.negotiated} onChange={(e) => setF({ ...f, negotiated: e.target.value })} /></div>
        {f.negotiated && <div className="field"><label htmlFor="nr">Reason</label><input id="nr" value={f.negotiatedReason} onChange={(e) => setF({ ...f, negotiatedReason: e.target.value })} placeholder="Pilot partner" /></div>}
      </div>
      {d.quote && <><p style={mute}>Decide each selection. Rejected selections are refunded now (their share of the subscription fee paid with the application); pending ones stay held and separate until decided.
        The first invoice is built from the approved lines at the quoted amounts.</p>
        <Table<any> rows={d.quote.lines.filter((l: any) => !l.componentId || (dec[l.territoryId] ?? "approved") === "approved").map((l: any) => ({ id: l.lineId, ...l }))} cols={[
          { h: "Territory", r: (l) => l.componentId ? "" : l.territoryName }, { h: "Component", r: (l) => l.componentLabel }, { h: "Total", r: (l) => K(l.total) },
          { h: "Decision", r: (l) => <select aria-label={`Decision for ${l.lineId}`} value={dec[l.lineId] ?? "approved"} onChange={(e) => setDec({ ...dec, [l.lineId]: e.target.value })}>
            <option value="approved">Approve</option><option value="rejected">Reject</option>{!l.componentId && <option value="pending">Keep pending</option>}</select> }]} /></>}
      {!feesOk(a) && <div className="banner err">The applicant hasn't paid what is due with the application yet.</div>}
      <button className="btn" disabled={busy || !f.templateId || !feesOk(a)} onClick={() => act("admin_partnerApplication_approve", { templateId: f.templateId, negotiatedNgwee: f.negotiated ? Math.round(Number(f.negotiated) * 100) : null, negotiatedReason: f.negotiatedReason, decisions: dec }, "Approved in principle. The applicant can now accept the agreement.")}>Approve in principle</button></>}
    {sa && ["APPROVED_IN_PRINCIPLE", "AGREEMENT_ACCEPTED"].includes(a.status) && Object.entries(a.decisions ?? {}).some(([k, v]) => v === "pending" && !k.includes("~")) && <><h4>Pending territories</h4>
      <div className="field"><label htmlFor="pr">Reason (for a rejection)</label><input id="pr" value={f.pendingReason} onChange={(e) => setF({ ...f, pendingReason: e.target.value })} /></div>
      {Object.entries(a.decisions).filter(([k, v]) => v === "pending" && !k.includes("~")).map(([t]) => <p key={t}>{d.quote?.lines.find((l: any) => l.lineId === t)?.territoryName ?? t}:{" "}
        {a.status === "APPROVED_IN_PRINCIPLE" && <><button className="link" disabled={busy} onClick={() => act("admin_partnerApplication_decidePending", { territoryId: t, decision: "approved" }, "Approved: invoice and agreement reissued.")}>Approve (reissues invoice and agreement)</button>{" · "}</>}
        <button className="link" disabled={busy || f.pendingReason.length < 5} onClick={() => act("admin_partnerApplication_decidePending", { territoryId: t, decision: "rejected", reason: f.pendingReason }, "Rejected and refunded.")}>Reject and refund</button></p>)}</>}
    {sa && ["APPROVED_IN_PRINCIPLE", "AGREEMENT_ACCEPTED"].includes(a.status) && <><h4>Activate</h4>
      <p style={mute}>Needs the accepted agreement and all checks verified. If the first invoice isn't paid, record the approved payment arrangement (operating access still waits for payment).</p>
      {d.agreement && <p>Agreement {d.agreement.templateVersion}: <StatePill s={d.agreement.status} />{d.agreement.pilot ? " · pilot" : ""}</p>}
      <div className="field"><label htmlFor="pa">Payment arrangement (only if unpaid)</label><input id="pa" value={f.arrangement} onChange={(e) => setF({ ...f, arrangement: e.target.value })} /></div>
      <button className="btn" disabled={busy} onClick={() => act("admin_partner_activate", { paymentArrangement: f.arrangement }, "Partner activated: territories assigned.")}>Activate partner</button></>}
    {sa && reviewing && <><h4>Reject</h4><div className="toolbar"><div className="field" style={{ flex: 1 }}><label htmlFor="rj">Reason (shown to the applicant)</label><input id="rj" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
      <button className="btn ghost" style={{ alignSelf: "end" }} disabled={busy || f.reason.length < 5} onClick={() => act("admin_partnerApplication_reject", { reason: f.reason }, "Rejected.")}>Reject</button></div></>}
    <Msg />
    <h4>History</h4>
    {(a.history ?? []).map((h: any, i: number) => <div key={i} style={mute}>{new Date(h.atMs).toLocaleString("en-GB")} · {h.status} · {h.by} {h.note ? `— ${h.note}` : ""}</div>)}
  </Drawer>;
}

const feesOk = (a: any) => !a.fees || ["PAID", "NOT_REQUIRED"].includes(a.fees.status);

/* ------------------------------------------------------------------ approved partners: payments */

const PAY_LABEL: Record<string, string> = { AWAITING_PAYMENT: "Awaiting payment", LINK_EXPIRED: "Awaiting payment (link expired)", PAID_SETTING_UP: "Paid · setting up", PAID: "Paid" };

/**
 * Approved partners and their payment: awaiting payment (request mobile money, email a new link, or a Super Admin records a
 * payment made another way) or paid (organisation, territories, agreement, login details and onboarding pack sent).
 */
function PartnerPayments({ sa }: { sa: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null), [filter, setFilter] = useState("awaiting"), [open, setOpen] = useState<any>(null);
  const [wallet, setWallet] = useState(""), [pay, setPay] = useState({ method: "bank_transfer", reference: "", note: "" });
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_webApplication_payments", {}).then((r: any) => setRows(r.rows)).catch(() => setRows([]));
  useEffect(() => { load(); }, []);
  const shown = (rows ?? []).filter((r) => filter === "all" || (filter === "awaiting" ? r.paymentStatus.startsWith("AWAITING") || r.paymentStatus === "LINK_EXPIRED" : r.paymentStatus.startsWith("PAID")));
  const awaiting = (rows ?? []).filter((r) => !r.paymentStatus.startsWith("PAID"));
  const pick = (r: any) => { setOpen(r); setWallet(r.phone ?? ""); setPay({ method: "bank_transfer", reference: "", note: "" }); };
  const after = async (res: unknown) => { if (res) { await load(); setOpen(null); } };
  return <Panel title="Approved partners: payments" right={<select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value)}>
    <option value="awaiting">Awaiting payment ({awaiting.length})</option><option value="paid">Paid</option><option value="all">All</option></select>}>
    <p style={mute}>Applications approved in Partner applications. Once paid, the partner is attached to their organisation with the approved territories and agreement, and emailed
      their login details, the dashboard address and the onboarding pack.</p>
    <Table<any> rows={shown} onRow={pick} empty={rows ? (filter === "awaiting" ? "Nobody is waiting to pay." : "None yet.") : "Loading…"} cols={[
      { h: "Partner", r: (r) => <><b>{r.name}</b><div style={mute}>{r.contact} · {r.phone} · {r.webRef}</div></> },
      { h: "Approved", r: (r) => <>{r.territories.join(", ")}<div style={mute}>{r.modules.map((m: string) => MODULE_LABEL[m] ?? m).join(", ")}</div></> },
      { h: "Amount", r: (r) => money(r.totalNgwee, r.currency) },
      { h: "Status", r: (r) => <><StatePill s={PAY_LABEL[r.paymentStatus] ?? r.paymentStatus} />{r.pendingRequest ? <div style={mute}>Payment request on their phone</div> : null}
        {r.setupError ? <div style={{ color: "var(--er, #b00020)" }}>Setup stopped</div> : null}</> },
      { h: "", r: (r) => r.paid ? <span style={mute}>{day(r.paid.atMs)} · {String(r.paid.method).replace(/_/g, " ")}</span> : <span style={mute}>approved {day(r.approvedAtMs)}</span> }]} />
    {open && <Drawer title={open.name} onClose={() => setOpen(null)}>
      <p><StatePill s={PAY_LABEL[open.paymentStatus] ?? open.paymentStatus} /> · {open.webRef} · approved by {open.approvedBy}</p>
      <p>{open.contact} · <a href={`mailto:${open.email}`}>{open.email}</a> · {open.phone}</p>
      <p>Territories: {open.territories.join(", ")} · modules: {open.modules.map((m: string) => MODULE_LABEL[m] ?? m).join(", ")}</p>
      <p>Application fee {money(open.applicationFeeNgwee, open.currency)} + territory subscription {money(open.subscriptionNgwee, open.currency)} = <b>{money(open.totalNgwee, open.currency)}</b></p>
      {!open.paymentStatus.startsWith("PAID") && <>
        {open.linkExpiresMs && <p style={mute}>Payment link {open.linkExpiresMs < Date.now() ? "expired" : "valid until"} {day(open.linkExpiresMs)}.</p>}
        <button className="btn out" disabled={busy} onClick={async () => after(await run("admin_webApplication_resendPaymentLink", { applicationId: open.id }, "A new payment link was emailed."))}>Email a new payment link</button>
        {sa && <>
          <h4>Request payment by mobile money</h4>
          <p style={mute}>Sends a payment prompt for the full amount to this number. The partner approves it on their phone; the setup and welcome email follow automatically.</p>
          <div className="toolbar"><div className="field"><label htmlFor="pw">Mobile money number</label><input id="pw" value={wallet} onChange={(e) => setWallet(e.target.value)} /></div>
            <button className="btn" disabled={busy || !wallet.trim()} onClick={async () => { const r: any = await run("admin_webApplication_requestPayment", { applicationId: open.id, wallet },
              "Payment request sent. It shows here as paid once they approve it."); if (r) load(); }}>Send payment request</button></div>
          <h4>Record a payment received another way</h4>
          <div className="toolbar">
            <div className="field"><label htmlFor="pm2">Method</label><select id="pm2" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
              <option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="mobile_money">Mobile money (company line)</option><option value="cheque">Cheque</option><option value="other">Other</option></select></div>
            <div className="field"><label htmlFor="pr2">Receipt / bank / transaction reference</label><input id="pr2" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></div>
            <div className="field"><label htmlFor="pn2">Note</label><input id="pn2" value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} /></div>
          </div>
          <button className="btn" disabled={busy || pay.reference.trim().length < 3} onClick={async () => { if (!confirm(`Record ${money(open.totalNgwee, open.currency)} received by ${pay.method.replace(/_/g, " ")} (${pay.reference}) and set the partner up?`)) return;
            after(await run("admin_webApplication_recordPayment", { applicationId: open.id, amountNgwee: open.totalNgwee, ...pay }, "Payment recorded. The partner is set up and has been emailed their login details and onboarding pack.")); }}>
            Record payment and set up the partner</button></>}
        {!sa && <p style={mute}>Only a Super Admin can request or record payments.</p>}
      </>}
      {open.paymentStatus.startsWith("PAID") && <>
        <p>Paid {money(open.paid.amountNgwee, open.currency)} on {day(open.paid.atMs)} · {String(open.paid.method).replace(/_/g, " ")} · {open.paid.reference}</p>
        <p>Organisation {open.orgId ?? "—"}{open.address ? <> · <a href={`https://${open.address}`} target="_blank" rel="noreferrer">{open.address}</a></> : null} · agreement {open.agreementId ? "issued" : "not issued (no approved template)"} ·
          login details {open.welcomeSent ? "emailed with the onboarding pack" : "NOT emailed"}</p>
        {open.setupError && <div className="banner err">Setup stopped: {open.setupError}</div>}
        <div className="toolbar">
          {sa && open.paymentStatus === "PAID_SETTING_UP" && <button className="btn" disabled={busy} onClick={async () => after(await run("admin_webApplication_activate", { applicationId: open.id }, "The partner is set up."))}>Finish setting up</button>}
          {sa && open.paymentStatus === "PAID" && <button className="btn out" disabled={busy} onClick={async () => after(await run("admin_webApplication_resendWelcome", { applicationId: open.id }, "Login details and onboarding pack emailed again."))}>Email login details and pack again</button>}
          {open.orgId && <button className="btn out" disabled={busy} onClick={async () => { const r: any = await run("admin_webApplication_pack", { applicationId: open.id }, "Onboarding pack downloaded.");
            if (r) { const bin = atob(r.base64), b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
              const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([b], { type: "application/pdf" })); a.download = r.filename; a.click(); } }}>Download onboarding pack</button>}
        </div></>}
      <Msg />
    </Drawer>}
  </Panel>;
}

/* ------------------------------------------------------------------ partner organisations */

export function Partners({ sa, role }: { sa: boolean; role: string }) {
  const [rows, setRows] = useState<any[] | null>(null), [form, setForm] = useState<any>(null), [wallet, setWallet] = useState<any>(null), [statusForm, setStatusForm] = useState<any>(null);
  const [onb, setOnb] = useState<string | null>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_partnerOrgs", {}).then((r: any) => setRows(r.orgs));
  useEffect(() => { load(); }, []);
  return <>
    <PartnerPayments sa={sa} />
    <Programme sa={sa} />
    <Panel title="Territory Partner organisations" right={sa && <button className="btn" onClick={() => setForm({ name: "", legalName: "", ownerMsisdn: "", countryCode: "ZM" })}>Create partner organisation</button>}>
      <p style={mute}>Normally created by approving an application. A Super Admin can create one directly (interim); it still needs an accepted agreement and a paid subscription before it can operate.</p>
      <Table<any> rows={rows ?? []} empty={rows ? "No partner organisations yet." : "Loading…"} cols={[
        { h: "Partner", r: (o) => <><b>{o.name}</b>{o.interim && <span className="pill" style={{ marginLeft: 6 }}>interim</span>}<div style={mute}>{o.id}</div></> },
        { h: "Status", r: (o) => <StatePill s={o.status} /> },
        { h: "Support contacts", r: (o) => o.pendingSupport ? <>Change waiting: {o.pendingSupport.phone} {o.pendingSupport.email}
          {(sa || role === "operations") && <> <button className="link" disabled={busy} onClick={async () => { if (await run("admin_partnerProfile_approve", { orgId: o.id, approve: true }, "Approved.")) load(); }}>Approve</button>
            {" · "}<button className="link" disabled={busy} onClick={async () => { if (await run("admin_partnerProfile_approve", { orgId: o.id, approve: false }, "Rejected.")) load(); }}>Reject</button></>}</> : o.support ? `${o.support.phone} ${o.support.email ?? ""}` : "—" },
        { h: "", r: (o) => <><button className="link" onClick={() => setOnb(o.id)}>Modules, code & customers</button>{sa && <>{" · "}<button className="link" onClick={() => setWallet({ orgId: o.id, name: o.name, msisdn: "", reason: "" })}>Payout wallet</button>
          {o.status !== "onboarding" && <>{" · "}<button className="link" onClick={() => setStatusForm({ orgId: o.id, name: o.name, current: o.status, status: o.status === "active" ? "suspended" : "active", reason: "" })}>Status</button></>}</>}</> }]} />
      <Msg />
    </Panel>
    {form && <Drawer title="Create partner organisation" onClose={() => setForm(null)}><div className="form">
      <div className="field"><label htmlFor="pn">Name</label><input id="pn" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
      <div className="field"><label htmlFor="pl">Registered (legal) name</label><input id="pl" value={form.legalName} onChange={(e) => setForm({ ...form, legalName: e.target.value })} /></div>
      <div className="field"><label htmlFor="po">Owner's SeloNaChipa number</label><input id="po" value={form.ownerMsisdn} onChange={(e) => setForm({ ...form, ownerMsisdn: e.target.value })} /></div>
      <p style={mute}>The owner signs in to the Business portal with that number and PIN. Their number becomes the payout wallet; change it under Payout wallet.</p>
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_partnerOrg_create", form, "Created. Issue an agreement under Agreements, then assign territories.")) { setForm(null); load(); } }}>Create</button><Msg />
    </div></Drawer>}
    {statusForm && <Drawer title={`Partner status — ${statusForm.name}`} onClose={() => setStatusForm(null)}><div className="form">
      <p style={mute}>Changing status never moves territories — use Succession & takeover for that. An exited partner keeps read-only access to its own statements and can still be paid commission it earned.
        Reactivating restores only its own history, never a territory another operator now runs.</p>
      <div className="field"><label htmlFor="ss">New status (now {statusForm.current})</label><select id="ss" value={statusForm.status} onChange={(e) => setStatusForm({ ...statusForm, status: e.target.value })}>
        <option value="active">Active</option><option value="suspended">Suspended</option><option value="exited">Exited</option></select></div>
      <div className="field"><label htmlFor="sr2">Reason</label><input id="sr2" value={statusForm.reason} onChange={(e) => setStatusForm({ ...statusForm, reason: e.target.value })} /></div>
      <button className="btn" disabled={busy} onClick={async () => { const r: any = await run("admin_partnerOrg_setStatus", statusForm, "Status changed.");
        if (r) { setStatusForm(null); load(); } }}>Save</button><Msg />
    </div></Drawer>}
    {onb && <OnboardingDrawer orgId={onb} sa={sa} role={role} others={(rows ?? []).filter((o) => o.id !== onb && o.status === "active")} onClose={() => setOnb(null)} />}
    {wallet && <Drawer title={`Payout wallet — ${wallet.name}`} onClose={() => setWallet(null)}><div className="form">
      <p style={mute}>Commission payouts go only to this number. Verify the change with the owner first; the partner is notified.</p>
      <div className="field"><label htmlFor="wm">Mobile money number</label><input id="wm" value={wallet.msisdn} onChange={(e) => setWallet({ ...wallet, msisdn: e.target.value })} /></div>
      <div className="field"><label htmlFor="wr">How was this verified?</label><input id="wr" value={wallet.reason} onChange={(e) => setWallet({ ...wallet, reason: e.target.value })} /></div>
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_partnerPayoutWallet_set", wallet, "Payout wallet changed.")) setWallet(null); }}>Save</button><Msg />
    </div></Drawer>}
  </>;
}

/** Per-country partner programme: attribution and referral commission switches (default off), orphan policy, windows. */
function Programme({ sa }: { sa: boolean }) {
  const [cc, setCc] = useState("ZM"), [d, setD] = useState<any>(null), [f, setF] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const [err, setErr] = useState<string | null>(null);
  const load = () => callAdmin("admin_partnerProgramme", { countryCode: cc }).then((r: any) => { setErr(null); setD(r); setF({ ...r.settings }); })
    .catch((e: any) => setErr(e?.message ?? "Couldn't load the programme settings."));
  useEffect(() => { load(); }, [cc]);
  if (err) return <Panel title="Partner referral programme"><div className="banner err">{err}</div></Panel>;
  if (!d || !f) return <Panel title="Partner referral programme"><p style={mute}>Loading…</p></Panel>;
  const s = d.settings;
  return <Panel title="Partner referral programme" right={<select aria-label="Country" value={cc} onChange={(e) => setCc(e.target.value)}>{["ZM", "MW", "BW", "ZW", "NA", "MZ", "TZ", "KE", "UG"].map((c) => <option key={c}>{c}</option>)}</select>}>
    <p style={mute}>Each active partner gets a referral code, link and QR code. A customer is linked to the first valid partner code they use when their account is created, and stays linked.
      Customers of a partner that leaves go to its successor; with no successor they follow the policy below.</p>
    <p>Attribution: <StatePill s={s.attributionEnabled ? "on" : "off"} /> · Referral commission: <StatePill s={s.commissionEnabled ? "on" : "off"} /> · Partners manage customers: <StatePill s={s.partnerManageEnabled ? "on" : "off"} /> · No successor: {s.orphanPolicy === "platform" ? "customers stay with SeloNaChipa" : "the next partner in the customer's territory"}
      {" "}· late code {s.lateClaimHours} h · links count {s.linkWindowDays} days · rotated codes work {s.rotationGraceDays} days</p>
    {sa && <div className="form">
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        <label className="check" style={{ flexDirection: "row" }}><input type="checkbox" checked={f.attributionEnabled} onChange={(e) => setF({ ...f, attributionEnabled: e.target.checked, commissionEnabled: e.target.checked && f.commissionEnabled, partnerManageEnabled: e.target.checked && f.partnerManageEnabled })} />Link new customers to partners</label>
        <label className="check" style={{ flexDirection: "row" }}><input type="checkbox" checked={f.commissionEnabled} disabled={!f.attributionEnabled} onChange={(e) => setF({ ...f, commissionEnabled: e.target.checked })} />Pay referral commission</label>
        <label className="check" style={{ flexDirection: "row" }}><input type="checkbox" checked={!!f.partnerManageEnabled} disabled={!f.attributionEnabled} onChange={(e) => setF({ ...f, partnerManageEnabled: e.target.checked })} />Partners manage their customers (KYC, suspend)</label></div>
      <div className="toolbar">
        <div className="field"><label htmlFor="op">Customers of a partner that leaves with no successor</label><select id="op" value={f.orphanPolicy} onChange={(e) => setF({ ...f, orphanPolicy: e.target.value })}>
          <option value="platform">Stay with SeloNaChipa (recommended)</option><option value="territory_partner">Go to the next partner activated in their territory</option></select></div>
        <div className="field"><label htmlFor="lh">Late code (hours)</label><input id="lh" type="number" min={0} max={720} size={4} value={f.lateClaimHours} onChange={(e) => setF({ ...f, lateClaimHours: Number(e.target.value) })} /></div>
        <div className="field"><label htmlFor="lw">Link counts (days)</label><input id="lw" type="number" min={1} max={30} size={4} value={f.linkWindowDays} onChange={(e) => setF({ ...f, linkWindowDays: Number(e.target.value) })} /></div>
        <div className="field"><label htmlFor="rg">Rotated code works (days)</label><input id="rg" type="number" min={0} max={90} size={4} value={f.rotationGraceDays} onChange={(e) => setF({ ...f, rotationGraceDays: Number(e.target.value) })} /></div>
      </div>
      {f.commissionEnabled && !s.commissionEnabled && <div className="banner">Switching on referral commission pays real money to partners. Set referral rates in the commission schedule (Commissions & payouts) first.</div>}
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_partnerProgramme_save", { countryCode: cc, settings: f }, "Saved.")) load(); }}>Save programme settings</button><Msg /></div>}
  </Panel>;
}

/** One partner's modules (with history), referral codes, customers awaiting review, and customer transfers. */
function OnboardingDrawer({ orgId, sa, role, others, onClose }: { orgId: string; sa: boolean; role: string; others: any[]; onClose: () => void }) {
  const [d, setD] = useState<any>(null), [f, setF] = useState<any>({ reason: "", moduleId: "", action: "suspend", note: "", toOrgId: "", type: "portfolio", uids: "", evidence: "", fraud: false });
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_partnerOnboarding", { orgId }).then(setD).catch((e) => setD({ error: String(e?.message ?? e) }));
  useEffect(() => { load(); }, [orgId]);
  if (!d) return <Drawer title="Partner" onClose={onClose}><p>Loading…</p></Drawer>;
  if (d.error) return <Drawer title="Partner" onClose={onClose}><div className="banner err">{d.error}</div></Drawer>;
  const o = d.org;
  return <Drawer title={`${o.tradingName ?? o.name} — modules, code & customers`} onClose={onClose}>
    <p><StatePill s={o.status} /> · {o.countryCode} · {d.customers} linked customers</p>
    <h4>Business modules</h4>
    {o.modules == null ? <p style={mute}>Activated before business modules: holds every stream.</p>
      : <p>{o.modules.map((m: string) => MODULE_LABEL[m] ?? m).join(", ") || "None"}{o.suspendedModules?.length ? ` · suspended: ${o.suspendedModules.map((m: string) => MODULE_LABEL[m] ?? m).join(", ")}` : ""}</p>}
    {sa && o.modules != null && <div className="toolbar">
      <div className="field"><label htmlFor="mm">Module</label><select id="mm" value={f.moduleId} onChange={(e) => setF({ ...f, moduleId: e.target.value })}><option value="">Choose…</option>
        {Object.entries(MODULE_LABEL).map(([id, l]) => <option key={id} value={id}>{l}</option>)}</select></div>
      <div className="field"><label htmlFor="ma">Change</label><select id="ma" value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })}><option value="suspend">Suspend</option><option value="reinstate">Reinstate</option><option value="remove">Remove</option></select></div>
      <div className="field" style={{ flex: 1 }}><label htmlFor="mr">Reason</label><input id="mr" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
      <button className="btn ghost" style={{ alignSelf: "end" }} disabled={busy || !f.moduleId || f.reason.length < 10} onClick={async () => { if (await run("admin_partnerModule_change", { orgId, moduleId: f.moduleId, action: f.action, reason: f.reason }, "Module changed from now.")) load(); }}>Apply</button></div>}
    {sa && <p style={mute}>Adding a module is priced: issue a variation (new quote, invoice and agreement) under Agreements.</p>}
    {d.moduleHistory.map((h: any, i: number) => <div key={i} style={mute}>{day(h.fromMs)} · {(h.modules ?? ["all streams"]).map((m: string) => MODULE_LABEL[m] ?? m).join(", ")} · {h.reason} · {h.by}</div>)}
    <h4>Referral code</h4>
    {o.referral ? <p><b style={{ fontFamily: "monospace", fontSize: 18 }}>{o.referral.display}</b> · <a href={o.referral.link} target="_blank" rel="noreferrer">{o.referral.link}</a>
      {sa && <>{" · "}<button className="link" disabled={busy} onClick={async () => { const reason = prompt("Why rotate this code? (at least 10 characters)") ?? ""; if (reason && await run("admin_partnerCode_rotate", { orgId, reason }, "New code issued; the old one keeps working for the grace period.")) load(); }}>Rotate code</button></>}</p>
      : <p style={mute}>Issued at activation.</p>}
    {d.codes.length > 1 && <Table<any> rows={d.codes.map((c: any) => ({ id: c.code, ...c }))} cols={[{ h: "Code", r: (c) => c.display }, { h: "Field agent", r: (c) => c.staffUid ? "yes" : "" },
      { h: "Status", r: (c) => <StatePill s={c.status} /> }, { h: "Works until", r: (c) => c.validUntilMs ? day(c.validUntilMs) : "" }]} />}
    <h4>Customers held for review</h4>
    <Table<any> rows={d.review.map((r: any) => ({ id: r.uid, ...r }))} empty="Nothing to review." cols={[{ h: "Customer", r: (r) => `${r.name} ${r.phone}` }, { h: "Joined as", r: (r) => r.role },
      { h: "Why", r: (r) => String(r.reason).replace(/_/g, " ") }, { h: "", r: (r) => (sa || role === "compliance") && <span>
        <button className="link" disabled={busy || f.note.length < 5} onClick={async () => { if (await run("admin_partnerAttribution_review", { uid: r.uid, decision: "clear", note: f.note }, "Cleared: earns from now.")) load(); }}>Clear</button>{" · "}
        <button className="link" disabled={busy || f.note.length < 5} onClick={async () => { if (await run("admin_partnerAttribution_review", { uid: r.uid, decision: "unlink", note: f.note }, "Unlinked.")) load(); }}>Unlink</button></span> }]} />
    {d.review.length > 0 && <div className="field"><label htmlFor="rn">Review note</label><input id="rn" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>}
    {sa && <><h4>Move customers</h4>
      <p style={mute}>Earnings move only from today. Lines already released for payout are never reopened. A correction for fraud also reverses this partner's unreleased lines for those customers.</p>
      <div className="toolbar">
        <div className="field"><label htmlFor="tt">Type</label><select id="tt" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="portfolio">Portfolio transfer (all customers)</option><option value="correction">Correction (listed customers)</option></select></div>
        <div className="field"><label htmlFor="to">To</label><select id="to" value={f.toOrgId} onChange={(e) => setF({ ...f, toOrgId: e.target.value })}><option value="">SeloNaChipa (no partner)</option>
          {others.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div></div>
      {f.type === "correction" && <><div className="field"><label htmlFor="tu">Customer ids (one per line)</label><textarea id="tu" rows={3} value={f.uids} onChange={(e) => setF({ ...f, uids: e.target.value })} /></div>
        <div className="field"><label htmlFor="te">Evidence</label><input id="te" value={f.evidence} onChange={(e) => setF({ ...f, evidence: e.target.value })} /></div>
        <label className="check" style={{ flexDirection: "row" }}><input type="checkbox" checked={f.fraud} onChange={(e) => setF({ ...f, fraud: e.target.checked })} />The original link was fraudulent</label></>}
      <div className="field"><label htmlFor="tr">Reason</label><input id="tr" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
      <button className="btn ghost" disabled={busy || f.reason.length < 10} onClick={async () => { if (await run("admin_partnerCustomers_transfer", { type: f.type, fromOrgId: orgId, toOrgId: f.toOrgId || null,
        uids: f.type === "correction" ? f.uids.split(/\s+/).filter(Boolean) : [], reason: f.reason, evidence: f.evidence, fraud: f.fraud }, "Customers moved.")) load(); }}>Move customers</button></>}
    <Msg />
  </Drawer>;
}

/* ------------------------------------------------------------------ agreements and templates */


/** Word (.docx) download and email for an issued agreement or a template: the same file the partner gets. */
function saveBase64(name: string, base64: string, type: string) {
  const bin = atob(base64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([bytes], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
function WordAndEmail({ agreementId, templateId, canEmail }: { agreementId?: string; templateId?: string; canEmail: boolean }) {
  const [to, setTo] = useState(""), [note, setNote] = useState(""), [open, setOpen] = useState(false);
  const { busy, run, Msg } = useAction();
  const ids = agreementId ? { agreementId } : { templateId };
  return <div className="form" style={{ marginTop: 8 }}>
    <div className="toolbar">
      <button className="btn ghost" disabled={busy} onClick={async () => { const r: any = await run("admin_agreement_docx", ids, "Word copy downloaded."); if (r) saveBase64(r.filename, r.base64, r.contentType); }}>Download Word (.docx)</button>
      {canEmail && <button className="btn ghost" onClick={() => setOpen(!open)}>Email…</button>}
    </div>
    {open && <>
      <div className="field"><label htmlFor="em">Send to (up to 10 addresses, comma-separated)</label><input id="em" value={to} onChange={(e) => setTo(e.target.value)} placeholder="partner@example.com, counsel@firm.example" /></div>
      <div className="field"><label htmlFor="en">Message (optional)</label><textarea id="en" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      <button className="btn" disabled={busy || !to.includes("@")} onClick={async () => { const r: any = await run("admin_agreement_email", { ...ids, to: to.split(/[\s,;]+/).filter(Boolean), note },
        "Sent."); if (r) { setOpen(false); setTo(""); setNote(""); } }}>Send with the Word file attached</button>
      <p style={mute}>Sent through the email provider set under Payment, SMS & email providers. Each send is logged on the record and in the audit log.</p></>}
    <Msg />
  </div>;
}

export function Agreements({ sa, countries = [] }: { sa: boolean; countries?: any[] }) {
  const [tplCc, setTplCc] = useState("ZM");
  const ccList = countries.length ? countries : [{ code: "ZM", name: "Zambia" }];
  const [t, setT] = useState<any>(null), [ags, setAgs] = useState<any[] | null>(null), [edit, setEdit] = useState<any>(null), [view, setView] = useState<string | null>(null), [issue, setIssue] = useState<any>(null);
  const [counsel, setCounsel] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => Promise.all([callAdmin("admin_agreementTemplates", {}).then(setT), callAdmin("admin_agreements", {}).then((r: any) => setAgs(r.agreements))]);
  useEffect(() => { load(); }, []);
  return <>
    <Panel title="Agreement templates" right={sa && <span className="toolbar"><button className="btn ghost" onClick={() => setIssue({ orgId: "", territoryIds: "", templateId: "" })}>Issue agreement</button>
      <select aria-label="Template country" value={tplCc} onChange={(e) => setTplCc(e.target.value)}>{ccList.map((c: any) => <option key={c.code} value={c.code}>{c.name}</option>)}</select>
      <button className="btn ghost" disabled={busy} onClick={async () => { if (await run("admin_agreementTemplate_create", { countryCode: tplCc }, "Draft created from the outline of required provisions.")) load(); }}>New outline</button>
      <button className="btn ghost" disabled={busy} onClick={async () => { if (await run("admin_agreementTemplate_create", { countryCode: tplCc, standard: true }, "Draft created from the earlier standard draft.")) load(); }}>Earlier standard draft</button>
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_agreementTemplate_create", { countryCode: tplCc, from: "agreement_v1" }, "Draft created from the Territorial Franchise Agreement (version 1). Its country details fill in for the partner's country. Review it, then send it for legal review.")) load(); }}>Start from the Territorial Franchise Agreement</button></span>}>
      <p style={mute}>Start from the Territorial Franchise and Platform Operating Agreement (version 1, the ZM-1 draft): its country, currency, laws, regulators, tax terms and arbitration adjust to the partner's country when an agreement is issued, using the country details below. Or start from an outline of every provision, for counsel to write. Every template stays a draft until counsel approves it. Sending it for legal review locks the text. Until counsel approves it, it can be issued only to the pilot partner, marked "pending legal review" with the refund promise. Nothing here claims legal enforceability.</p>
      <Table<any> rows={t?.templates ?? []} onRow={(x) => setEdit(x)} empty={t ? "No templates yet." : "Loading…"} cols={[
        { h: "Version", r: (x) => <b>{x.version}</b> }, { h: "Country", r: (x) => ccList.find((c: any) => c.code === x.countryCode)?.name ?? x.countryCode ?? "—" },
        { h: "Title", r: (x) => x.title }, { h: "Source", r: (x) => ({ agreement_v1: "Territorial Franchise Agreement v1", standard_draft: "Earlier standard draft", outline: "Outline", copy: "New version" } as any)[x.source] ?? "—" },
        { h: "Status", r: (x) => <StatePill s={x.status} /> },
        { h: "Counsel", r: (x) => x.legalReview ? `${x.legalReview.counsel}${x.legalReview.firm ? `, ${x.legalReview.firm}` : ""} (${x.legalReview.reviewedOn})` : "—" },
        { h: "Problems", r: (x) => x.problems.length ? <span className="pill red">{x.problems.length}</span> : "none" }]} />
      <Msg />
    </Panel>
    <AgreementCountry countries={ccList} sa={sa} />
    <Panel title="Issued agreements">
      <Table<any> rows={ags ?? []} onRow={(x) => setView(x.id)} empty={ags ? "No agreements issued yet." : "Loading…"} cols={[
        { h: "Partner", r: (x) => x.legalEntity }, { h: "Territories", r: (x) => x.territoryNames.join(", ") }, { h: "Kind", r: (x) => x.kind },
        { h: "Template", r: (x) => `${x.templateVersion}${x.pilot ? " · pilot" : ""}` }, { h: "Issued", r: (x) => day(x.issuedAtMs) }, { h: "Accepted", r: (x) => day(x.acceptedAtMs) },
        { h: "Status", r: (x) => <StatePill s={x.status} /> }]} />
    </Panel>
    {edit && <Drawer title={`Template ${edit.version}`} onClose={() => setEdit(null)}><div className="form">
      <p><StatePill s={edit.status} /> {edit.problems?.length > 0 && <span style={mute}>{edit.problems.join(" ")}</span>}</p>
      <div className="field"><label htmlFor="tt">Title</label><input id="tt" value={edit.title} disabled={edit.status !== "draft"} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></div>
      {edit.sections.map((s: any, i: number) => <div key={i} className="field"><label htmlFor={`s${i}`}>{s.numbered === false ? "" : `${edit.sections.slice(0, i + 1).filter((x: any) => x.numbered !== false).length}. `}{s.heading}{s.provisions.length ? <span style={mute}> ({s.provisions.join(", ")})</span> : null}</label>
        <textarea id={`s${i}`} rows={4} value={s.body} disabled={edit.status !== "draft"} onChange={(e) => { const sections = [...edit.sections]; sections[i] = { ...s, body: e.target.value }; setEdit({ ...edit, sections }); }} /></div>)}
      {sa && edit.status === "draft" && <div className="toolbar">
        <button className="btn" disabled={busy} onClick={async () => { const r: any = await run("admin_agreementTemplate_save", { id: edit.id, title: edit.title, sections: edit.sections }, "Saved."); if (r) { setEdit({ ...edit, problems: r.problems }); load(); } }}>Save draft</button>
        <button className="btn ghost" disabled={busy} onClick={async () => { if (await run("admin_agreementTemplate_submit", { id: edit.id }, "Locked and sent for legal review.")) { setEdit(null); load(); } }}>Send for legal review</button></div>}
      {sa && edit.status === "pending_legal_review" && <>
        <h4>Record counsel's approval</h4>
        <div className="toolbar">
          <div className="field"><label htmlFor="cn">Counsel</label><input id="cn" value={counsel?.counselName ?? ""} onChange={(e) => setCounsel({ ...counsel, counselName: e.target.value })} /></div>
          <div className="field"><label htmlFor="cf">Firm</label><input id="cf" value={counsel?.counselFirm ?? ""} onChange={(e) => setCounsel({ ...counsel, counselFirm: e.target.value })} /></div>
          <div className="field"><label htmlFor="cd">Reviewed on</label><input id="cd" type="date" value={counsel?.reviewedOn ?? ""} onChange={(e) => setCounsel({ ...counsel, reviewedOn: e.target.value })} /></div>
        </div>
        <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_agreementTemplate_approve", { id: edit.id, ...counsel }, "Approved by counsel.")) { setEdit(null); load(); } }}>Record approval</button></>}
      {sa && edit.status !== "draft" && <button className="btn ghost" disabled={busy} onClick={async () => { if (await run("admin_agreementTemplate_create", { countryCode: edit.countryCode, copyOf: edit.id }, "New draft version created.")) { setEdit(null); load(); } }}>New version from this</button>}
      {sa && edit.status !== "retired" && <button className="link" disabled={busy} onClick={async () => { if (await run("admin_agreementTemplate_retire", { id: edit.id }, "Retired.")) { setEdit(null); load(); } }}>Retire</button>}
      <Msg />
      <h4>Word copy</h4>
      <WordAndEmail templateId={edit.id} canEmail={sa} />
    </div></Drawer>}
    {view && <AgreementDrawer id={view} sa={sa} onClose={() => setView(null)} reload={load} />}
    {issue && <Drawer title="Issue an agreement" onClose={() => setIssue(null)}><div className="form">
      <div className="field"><label htmlFor="io">Partner organisation ID</label><input id="io" value={issue.orgId} onChange={(e) => setIssue({ ...issue, orgId: e.target.value })} placeholder="from Partners" /></div>
      <div className="field"><label htmlFor="it">Territory IDs (comma-separated)</label><input id="it" value={issue.territoryIds} onChange={(e) => setIssue({ ...issue, territoryIds: e.target.value })} placeholder="ter_…" /></div>
      <div className="field"><label htmlFor="itp">Template</label><select id="itp" value={issue.templateId} onChange={(e) => setIssue({ ...issue, templateId: e.target.value })}><option value="">Choose…</option>
        {(t?.templates ?? []).filter((x: any) => ["approved", "pending_legal_review"].includes(x.status)).map((x: any) => <option key={x.id} value={x.id}>{x.version} ({x.status.replace(/_/g, " ")})</option>)}</select></div>
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_agreement_issue", { orgId: issue.orgId.trim(), territoryIds: issue.territoryIds.split(/[ ,]+/).filter(Boolean), templateId: issue.templateId }, "Issued. The partner's owner accepts it in the Business portal.")) { setIssue(null); load(); } }}>Issue</button><Msg />
    </div></Drawer>}
  </>;
}

/** The country details the agreement fills in ({{tokens}}): Zambia uses the ZM-1 draft's wording; other countries what is entered here. */
function AgreementCountry({ countries, sa }: { countries: any[]; sa: boolean }) {
  const [cc, setCc] = useState(countries[0]?.code ?? "ZM"), [d, setD] = useState<any>(null), [vals, setVals] = useState<Record<string, string>>({});
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_agreementCountry", { countryCode: cc }).then((r: any) => { setD(r); setVals(Object.fromEntries(r.fields.map((f: any) => [f.key, f.entered]))); }).catch(() => setD(null));
  useEffect(() => { load(); }, [cc]);
  return <Panel title="Country details in the agreement" right={<select aria-label="Agreement country" value={cc} onChange={(e) => setCc(e.target.value)}>{countries.map((c: any) => <option key={c.code} value={c.code}>{c.name}</option>)}</select>}>
    <p style={mute}>When an agreement is issued, these fill in the country-specific parts of the text for a partner in {d?.name ?? cc}: laws, regulators, tax terms and arbitration. The country name and currency ({d?.currency ?? "…"}, {d?.currencyName ?? "…"}) come from Countries & tax.
      {cc === "ZM" ? " Zambia uses the ZM-1 draft's own wording unless you enter something else." : " Nothing is assumed for this country: a blank field shows \"[Counsel to confirm …]\" in the agreement until counsel provides the wording."}
      {" "}Agreements already issued keep their text.</p>
    {d && <>
      {d.open.length > 0 && <p><span className="pill amber">{d.open.length} to confirm</span> <span style={mute}>{d.fields.filter((f: any) => d.open.includes(f.key)).map((f: any) => f.label).join(", ")}</span></p>}
      <div className="tablewrap"><table><thead><tr><th>Detail</th><th>Wording in the agreement</th></tr></thead><tbody>
        {d.fields.map((f: any) => <tr key={f.key}><td style={{ width: "32%" }}><b>{f.label}</b>{f.hint && <div style={mute}>{f.hint}</div>}</td>
          <td>{sa ? <input aria-label={f.label} value={vals[f.key] ?? ""} placeholder={f.default || "[Counsel to confirm]"} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} style={{ width: "100%" }} />
            : <span>{f.renders}</span>}</td></tr>)}
      </tbody></table></div>
      {sa && <div className="toolbar" style={{ marginTop: 8 }}><button className="btn" disabled={busy} onClick={async () => { if (await run("admin_agreementCountry_save", { countryCode: cc, values: vals }, `Saved. New agreements for ${d.name} use these details.`)) load(); }}>Save country details</button></div>}
    </>}
    <Msg />
  </Panel>;
}

function AgreementDrawer({ id, sa, onClose, reload }: { id: string; sa: boolean; onClose: () => void; reload: () => void }) {
  const [d, setD] = useState<any>(null), [reason, setReason] = useState("");
  const { busy, run, Msg } = useAction();
  useEffect(() => { callAdmin("admin_agreement", { agreementId: id }).then(setD); }, [id]);
  if (!d) return <Drawer title="Agreement" onClose={onClose}><p>Loading…</p></Drawer>;
  const a = d.agreement, ev = d.evidence;
  return <Drawer title={`${a.legalEntity} — ${a.kind}`} onClose={onClose}>
    <p><StatePill s={a.status} /> · template {a.templateVersion}{a.pilot ? " · pilot, pending legal review" : ""} · {d.hashMatches ? "text fingerprint matches" : <b style={{ color: "var(--red)" }}>text fingerprint does NOT match</b>}</p>
    {ev && <><h4>Acceptance evidence</h4><p>{ev.typedName} · {new Date(ev.acceptedAtMs).toLocaleString("en-GB")} · {ev.msisdn ?? ""} · IP {ev.ip ?? "—"} · {ev.method}</p>
      <p style={mute}>Fingerprint {ev.contentHash.slice(0, 24)}… · identity check {ev.identityRef ?? "—"}</p></>}
    <h4>Word copy</h4>
    <WordAndEmail agreementId={id} canEmail={true} />
    <h4>Text</h4><pre style={{ whiteSpace: "pre-wrap", maxHeight: 360, overflow: "auto", font: "inherit", background: "var(--soft, #f7f7f9)", padding: 10 }}>{a.text}</pre>
    {sa && ["ACCEPTED", "ACTIVE"].includes(a.status) && <><h4>Material change</h4>
      <p style={mute}>Agreements are never edited. A variation is issued for the partner to accept; the accepted original is kept.</p>
      <div className="field"><label htmlFor="vr">What changes</label><input id="vr" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      <button className="btn ghost" disabled={busy || reason.length < 10} onClick={async () => { if (await run("admin_agreement_issueVariation", { agreementId: id, reason }, "Variation issued.")) { reload(); onClose(); } }}>Issue variation</button></>}
    <Msg />
  </Drawer>;
}

/* ------------------------------------------------------------------ commissions, payouts, settings */

const STREAMS = ["marketplace", "restaurant", "restaurant_ops", "delivery", "parcel", "courier", "mobility", "automotive", "advertising"];

export function Commissions({ sa, role, scoped }: { sa: boolean; role: string; scoped: boolean }) {
  const [s, setS] = useState<any>(null), [o, setO] = useState<any>(null), [p, setP] = useState<any>(null), [rec, setRec] = useState<any>(null), [form, setForm] = useState<any>(null);
  const [detail, setDetail] = useState<any>(null), [settings, setSettings] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const finance = sa || role === "finance";
  const load = () => Promise.all([callAdmin("admin_commissionSchedules", { countryCode: "ZM" }).then(setS),
    !scoped && callAdmin("admin_commissionOverview", {}).then(setO).catch(() => setO(null)),
    !scoped && (finance || role === "analyst") && callAdmin("admin_payouts", {}).then(setP).catch(() => setP(null))]);
  useEffect(() => { load(); }, []);
  if (scoped) return <Panel title="Commissions"><p>Commission totals and payouts are global; area-limited admins can't see them.</p></Panel>;
  const rec_ = s?.recommended;
  return <>
    {o && <div className="kpis">
      <Kpi label="Pending (hold period)" value={K(o.totals.pendingNgwee)} /><Kpi label="On hold (disputes)" value={K(o.totals.heldNgwee)} tone={o.totals.heldNgwee ? "wn" : undefined} />
      <Kpi label="Withdrawable" value={K(o.totals.withdrawableNgwee)} /><Kpi label="Paid out" value={K(o.totals.paidNgwee)} note={`${o.openPayouts} payouts open · ${K(o.totals.reversedNgwee)} reversed`} />
    </div>}
    <Panel title="Commission schedule (Zambia)" right={sa && <span className="toolbar">
      <button className="btn ghost" disabled={busy} onClick={async () => { if (await run("admin_commissionSchedule_save", { countryCode: "ZM", useRecommended: true }, "Recommended schedule in force from now.")) load(); }}>Use recommended schedule</button>
      <button className="btn" onClick={() => setForm({ ratesPct: Object.fromEntries(STREAMS.map((k) => [k, String(rec_?.ratesPct?.[k] ?? 20)])), referralRatesPct: Object.fromEntries(STREAMS.map((k) => [k, ""])), keepPct: "0", deductibleCostPct: "0", parentOverridePct: "10", parentOverrideEnabled: true, holdDays: "14", minPayout: "100", withholdingTaxPct: "0", note: "" })}>New version</button></span>}>
      <p style={mute}>Partners earn a share of <b>qualifying platform revenue</b> (what SeloNaChipa actually earned and collected in their territory, less deductible costs) only while they have operating access. Never from buyers, subscriptions or recruitment. A parent territory's partner may earn an override on a subordinate territory run by another partner, paid from SeloNaChipa's share.
        Recommended start: 20% per stream, 10% parent override, 14-day hold, K100 minimum payout.</p>
      <Table<any> rows={s?.schedules ?? []} empty={s ? "No schedule yet — no commission is earned until one is in force." : "Loading…"} cols={[
        { h: "Version", r: (x) => <><b>{x.id}</b>{s.current === x.id && <span className="pill" style={{ marginLeft: 6 }}>in force</span>}</> },
        { h: "Effective", r: (x) => `${day(x.effectiveFromMs)}${x.effectiveToMs ? ` – ${day(x.effectiveToMs)}` : ""}` },
        { h: "Rates", r: (x) => <>{STREAMS.map((k) => `${k} ${x.ratesPct[k] ?? (k === "restaurant_ops" ? x.ratesPct.restaurant : 0)}%`).join(" · ")}
          <div style={mute}>Referral: {Object.keys(x.referralRatesPct ?? {}).length ? Object.entries(x.referralRatesPct).map(([k, v]) => `${k} ${v}%`).join(" · ") : "same as territory"} · territory keeps {x.territoryShareWhenReferredPct ?? 0}% of referred lines</div></> },
        { h: "Override / hold / minimum", r: (x) => `${x.parentOverrideEnabled ? `${x.parentOverridePct}%` : "off"} · ${x.holdDays} days · ${K(x.minPayoutNgwee)}` },
        { h: "Status", r: (x) => <StatePill s={x.status} /> }]} />
      <Msg />
    </Panel>
    {o && <Panel title="Partner earnings" right={finance && <button className="btn ghost" disabled={busy} onClick={async () => setRec(await run("admin_commissionReconcile", {}, "Reconciliation complete."))}>Reconcile</button>}>
      {rec && <div className={`banner ${rec.ok ? "ok" : "err"}`}>{rec.ok ? `Balanced: ${rec.lines} commission lines and ${rec.payouts} payouts agree with every partner's totals.` : `${rec.mismatches.length} mismatches: ${rec.mismatches.slice(0, 5).map((m: any) => `${m.orgId} ${m.field} expected ${K(m.expected)} recorded ${K(m.recorded)}`).join("; ")}`}</div>}
      <Table<any> rows={o.partners.map((x: any) => ({ ...x, id: x.orgId }))} onRow={(x) => callAdmin("admin_partnerEarnings", { orgId: x.orgId }).then((r: any) => setDetail({ ...r, name: x.name }))} empty="No commission earned yet." cols={[
        { h: "Partner", r: (x) => x.name }, { h: "Pending", r: (x) => K(x.pendingNgwee) }, { h: "Held", r: (x) => K(x.heldNgwee) }, { h: "Withdrawable", r: (x) => K(x.withdrawableNgwee) },
        { h: "Requested", r: (x) => K(x.requestedNgwee) }, { h: "Paid", r: (x) => K(x.paidNgwee) }, { h: "Reversed", r: (x) => K(x.reversedNgwee) }]} />
    </Panel>}
    {p && <Panel title="Payout requests">
      <p style={mute}>Paid by Lipila mobile money to the partner's registered payout wallet, net of withholding tax. Payouts above {K(p.largePayoutNgwee)} need a Super Admin.</p>
      <Table<any> rows={p.payouts} empty="No payout requests." cols={[
        { h: "Partner", r: (x) => x.orgName }, { h: "Requested", r: (x) => day(x.requestedAtMs) }, { h: "Amount", r: (x) => <>{K(x.amountNgwee)}{x.withholdingNgwee ? <div style={mute}>net {K(x.netNgwee)}</div> : null}</> },
        { h: "Wallet", r: (x) => `…${String(x.wallet).slice(-3)}` }, { h: "Status", r: (x) => <><StatePill s={x.status} />{x.lastError && <div style={mute}>{x.lastError}</div>}</> },
        { h: "", r: (x) => finance && (x.status === "REQUESTED" || x.status === "APPROVED") && <span>
          <button className="link" disabled={busy} onClick={async () => { if (await run("admin_payout_decide", { id: x.id, approve: true }, "Sent to Lipila.")) load(); }}>{x.status === "APPROVED" ? "Send again" : "Approve & send"}</button>
          {x.status === "REQUESTED" && <>{" · "}<button className="link" disabled={busy} onClick={async () => { const reason = prompt("Reason for rejecting (shown to the partner)") ?? ""; if (await run("admin_payout_decide", { id: x.id, approve: false, reason }, "Rejected.")) load(); }}>Reject</button></>}</span> }]} />
    </Panel>}
    {sa && <Panel title="Onboarding settings" right={<button className="btn ghost" onClick={() => setSettings({ reservationDays: "14", pilotLimit: "1", refundPromise: "" })}>Edit</button>}>
      <p style={mute}>Territory hold for an application (default 14 days) and how many pilot partners may receive an agreement still pending legal review (recommended: 1).</p>
    </Panel>}
    {settings && <Drawer title="Onboarding settings" onClose={() => setSettings(null)}><div className="form">
      <div className="toolbar"><div className="field"><label htmlFor="rd">Reservation (days)</label><input id="rd" type="number" min={1} max={90} value={settings.reservationDays} onChange={(e) => setSettings({ ...settings, reservationDays: e.target.value })} /></div>
        <div className="field"><label htmlFor="pl">Pilot partners</label><input id="pl" type="number" min={0} max={5} value={settings.pilotLimit} onChange={(e) => setSettings({ ...settings, pilotLimit: e.target.value })} /></div></div>
      <div className="field"><label htmlFor="rp">Pilot refund promise (blank keeps the standard wording)</label><textarea id="rp" rows={3} value={settings.refundPromise} onChange={(e) => setSettings({ ...settings, refundPromise: e.target.value })} /></div>
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_franchiseSettings_save", { reservationDays: Number(settings.reservationDays), pilotLimit: Number(settings.pilotLimit), refundPromise: settings.refundPromise }, "Saved.")) setSettings(null); }}>Save</button><Msg />
    </div></Drawer>}
    {form && <Drawer title="New commission schedule version" onClose={() => setForm(null)}><div className="form">
      <h4>Partner share by stream (% of qualifying revenue)</h4>
      <div className="toolbar">{STREAMS.map((k) => <div key={k} className="field"><label htmlFor={`r-${k}`}>{k}</label><input id={`r-${k}`} type="number" min={0} max={50} size={4} value={form.ratesPct[k]} onChange={(e) => setForm({ ...form, ratesPct: { ...form.ratesPct, [k]: e.target.value } })} /></div>)}</div>
      <h4>Referral share by stream (% of qualifying revenue; blank = the territory rate)</h4>
      <p style={mute}>Paid to the partner a paying customer is linked to, for streams in the modules that partner holds. One partner share per revenue line: a referral share replaces the territory share.</p>
      <div className="toolbar">{STREAMS.map((k) => <div key={k} className="field"><label htmlFor={`rr-${k}`}>{k}</label><input id={`rr-${k}`} type="number" min={0} max={50} size={4} placeholder={form.ratesPct[k]} value={form.referralRatesPct[k]} onChange={(e) => setForm({ ...form, referralRatesPct: { ...form.referralRatesPct, [k]: e.target.value } })} /></div>)}</div>
      <div className="field"><label htmlFor="kp">Territory partner keeps on a referred line (% of its territory share; 0 = nothing)</label><input id="kp" type="number" min={0} max={100} size={4} value={form.keepPct} onChange={(e) => setForm({ ...form, keepPct: e.target.value })} /></div>
      <div className="toolbar">
        <div className="field"><label htmlFor="dc">Deductible costs %</label><input id="dc" type="number" min={0} max={30} size={4} value={form.deductibleCostPct} onChange={(e) => setForm({ ...form, deductibleCostPct: e.target.value })} /></div>
        <div className="field"><label htmlFor="po">Parent override %</label><input id="po" type="number" min={0} max={20} size={4} value={form.parentOverridePct} onChange={(e) => setForm({ ...form, parentOverridePct: e.target.value })} /></div>
        <div className="field"><label htmlFor="hd">Hold (days)</label><input id="hd" type="number" min={0} max={90} size={4} value={form.holdDays} onChange={(e) => setForm({ ...form, holdDays: e.target.value })} /></div>
        <div className="field"><label htmlFor="mp">Minimum payout (K)</label><input id="mp" type="number" min={0} size={6} value={form.minPayout} onChange={(e) => setForm({ ...form, minPayout: e.target.value })} /></div>
        <div className="field"><label htmlFor="wt">Withholding tax %</label><input id="wt" type="number" min={0} max={40} size={4} value={form.withholdingTaxPct} onChange={(e) => setForm({ ...form, withholdingTaxPct: e.target.value })} /></div>
      </div>
      <p style={mute}>Withholding tax applies to every payout, referral and territory commission alike.</p>
      <label className="check"><input type="checkbox" checked={form.parentOverrideEnabled} onChange={(e) => setForm({ ...form, parentOverrideEnabled: e.target.checked })} />Pay parent overrides</label>
      <div className="field"><label htmlFor="nt">Note</label><input id="nt" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></div>
      <p style={mute}>Takes effect now. Commission already earned keeps the schedule it was earned under.</p>
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_commissionSchedule_save", { countryCode: "ZM", ratesPct: Object.fromEntries(STREAMS.map((k) => [k, Number(form.ratesPct[k])])),
        deductibleCostPct: Number(form.deductibleCostPct), parentOverridePct: Number(form.parentOverridePct), parentOverrideEnabled: form.parentOverrideEnabled, holdDays: Number(form.holdDays),
        minPayoutNgwee: Math.round(Number(form.minPayout) * 100), withholdingTaxPct: Number(form.withholdingTaxPct), note: form.note,
        referralRatesPct: Object.fromEntries(STREAMS.filter((k) => form.referralRatesPct[k] !== "").map((k) => [k, Number(form.referralRatesPct[k])])), territoryShareWhenReferredPct: Number(form.keepPct) || 0 }, "Schedule saved.")) { setForm(null); load(); } }}>Save schedule</button><Msg />
    </div></Drawer>}
    {detail && <Drawer title={`${detail.name} — commission`} onClose={() => setDetail(null)}>
      <Table<any> rows={detail.lines} empty="No lines." cols={[{ h: "Date", r: (l) => day(l.createdAtMs) }, { h: "Kind", r: (l) => l.kind }, { h: "Stream", r: (l) => l.stream ?? "—" },
        { h: "Source", r: (l) => `${l.sourceKind}:${l.sourceId}` }, { h: "Rate", r: (l) => l.ratePct != null ? `${l.ratePct}% of ${K(l.qualifyingNgwee)}` : "—" }, { h: "Amount", r: (l) => K(l.amountNgwee) },
        { h: "Status", r: (l) => <StatePill s={l.status} /> }]} />
    </Drawer>}
  </>;
}
