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
  const [rows, setRows] = useState<any[] | null>(null), [open, setOpen] = useState<string | null>(null), [filter, setFilter] = useState("open");
  const load = () => callAdmin("admin_partnerApplications", {}).then((r: any) => setRows(r.applications));
  useEffect(() => { load(); }, []);
  const OPEN = ["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED", "APPROVED_IN_PRINCIPLE", "AGREEMENT_ACCEPTED"];
  const shown = (rows ?? []).filter((r) => filter === "all" || (filter === "open" ? OPEN.includes(r.status) : r.status === filter));
  return <>
    <Panel title="Territory Partner applications" right={<select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value)}>
      <option value="open">In progress</option><option value="ACTIVATED">Activated</option><option value="REJECTED">Rejected</option><option value="all">All</option></select>}>
      <p style={mute}>Applicants apply in the Business portal. Compliance verifies identity and business, operations assesses suitability, and a Super Admin approves in principle, then activates once the agreement is accepted and the first invoice is paid.</p>
      <Table<any> rows={shown} onRow={(r) => setOpen(r.id)} empty={rows ? "No applications." : "Loading…"} cols={[
        { h: "Applicant", r: (r) => <><b>{r.business}</b><div style={mute}>{r.applicant}</div></> }, { h: "Territories", r: (r) => r.territoryNames.join(", ") },
        { h: "Checks", r: (r) => ["identity", "business", "suitability"].map((c) => `${c[0].toUpperCase()}${c.slice(1)}: ${r.checks[c]}`).join(" · ") },
        { h: "Submitted", r: (r) => day(r.createdAtMs) }, { h: "Status", r: (r) => <StatePill s={r.status} /> }]} />
    </Panel>
    {open && <ApplicationDrawer id={open} sa={sa} role={role} onClose={() => setOpen(null)} reload={load} />}
  </>;
}

function KycLink({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null), [err, setErr] = useState<string | null>(null);
  if (isDemo || !storage) return <span style={mute}>{path.split("/").pop()}</span>;
  return url ? <a href={url} target="_blank" rel="noreferrer">Open</a> : <button className="link" onClick={() => getDownloadURL(ref(storage!, path)).then(setUrl).catch(() => setErr("Compliance only"))}>{err ?? "View"}</button>;
}

function ApplicationDrawer({ id, sa, role, onClose, reload }: { id: string; sa: boolean; role: string; onClose: () => void; reload: () => void }) {
  const [d, setD] = useState<any>(null), [tpls, setTpls] = useState<any[]>([]);
  const [f, setF] = useState<any>({ note: "", message: "", reason: "", templateId: "", negotiated: "", negotiatedReason: "", arrangement: "", pendingReason: "" });
  const [dec, setDec] = useState<Record<string, string>>({});
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_partnerApplication", { applicationId: id }).then(setD);
  useEffect(() => { load(); if (sa) callAdmin("admin_agreementTemplates", {}).then((r: any) => setTpls(r.templates.filter((t: any) => ["approved", "pending_legal_review"].includes(t.status)))); }, [id]);
  const act = async (name: string, data: Record<string, unknown>, ok: string) => { if (await run(name, { applicationId: id, ...data }, ok)) { load(); reload(); } };
  if (!d) return <Drawer title="Application" onClose={onClose}><p>Loading…</p></Drawer>;
  const a = d.application, reviewing = ["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED"].includes(a.status);
  const compliance = sa || role === "compliance", operations = sa || role === "operations";
  return <Drawer title={a.business.legalName} onClose={onClose}>
    <p><StatePill s={a.status} /> · territories {a.territoryNames.join(", ")}{a.reservation?.expiresMs ? ` · held until ${day(a.reservation.expiresMs)}` : ""}</p>
    <h4>Applicant</h4>
    <p>{a.personal.fullName} · NRC {a.personal.nationalId} · {a.personal.msisdn ?? "—"} · {a.personal.email || "no email"}</p>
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
    {sa && ["SUBMITTED", "UNDER_REVIEW"].includes(a.status) && <><h4>Approve in principle</h4>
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

/* ------------------------------------------------------------------ partner organisations */

export function Partners({ sa, role }: { sa: boolean; role: string }) {
  const [rows, setRows] = useState<any[] | null>(null), [form, setForm] = useState<any>(null), [wallet, setWallet] = useState<any>(null), [statusForm, setStatusForm] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_partnerOrgs", {}).then((r: any) => setRows(r.orgs));
  useEffect(() => { load(); }, []);
  return <>
    <Panel title="Territory Partner organisations" right={sa && <button className="btn" onClick={() => setForm({ name: "", legalName: "", ownerMsisdn: "", countryCode: "ZM" })}>Create partner organisation</button>}>
      <p style={mute}>Normally created by approving an application. A Super Admin can create one directly (interim); it still needs an accepted agreement and a paid subscription before it can operate.</p>
      <Table<any> rows={rows ?? []} empty={rows ? "No partner organisations yet." : "Loading…"} cols={[
        { h: "Partner", r: (o) => <><b>{o.name}</b>{o.interim && <span className="pill" style={{ marginLeft: 6 }}>interim</span>}<div style={mute}>{o.id}</div></> },
        { h: "Status", r: (o) => <StatePill s={o.status} /> },
        { h: "Support contacts", r: (o) => o.pendingSupport ? <>Change waiting: {o.pendingSupport.phone} {o.pendingSupport.email}
          {(sa || role === "operations") && <> <button className="link" disabled={busy} onClick={async () => { if (await run("admin_partnerProfile_approve", { orgId: o.id, approve: true }, "Approved.")) load(); }}>Approve</button>
            {" · "}<button className="link" disabled={busy} onClick={async () => { if (await run("admin_partnerProfile_approve", { orgId: o.id, approve: false }, "Rejected.")) load(); }}>Reject</button></>}</> : o.support ? `${o.support.phone} ${o.support.email ?? ""}` : "—" },
        { h: "", r: (o) => sa && <><button className="link" onClick={() => setWallet({ orgId: o.id, name: o.name, msisdn: "", reason: "" })}>Payout wallet</button>
          {o.status !== "onboarding" && <>{" · "}<button className="link" onClick={() => setStatusForm({ orgId: o.id, name: o.name, current: o.status, status: o.status === "active" ? "suspended" : "active", reason: "" })}>Status</button></>}</> }]} />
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
    {wallet && <Drawer title={`Payout wallet — ${wallet.name}`} onClose={() => setWallet(null)}><div className="form">
      <p style={mute}>Commission payouts go only to this number. Verify the change with the owner first; the partner is notified.</p>
      <div className="field"><label htmlFor="wm">Mobile money number</label><input id="wm" value={wallet.msisdn} onChange={(e) => setWallet({ ...wallet, msisdn: e.target.value })} /></div>
      <div className="field"><label htmlFor="wr">How was this verified?</label><input id="wr" value={wallet.reason} onChange={(e) => setWallet({ ...wallet, reason: e.target.value })} /></div>
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_partnerPayoutWallet_set", wallet, "Payout wallet changed.")) setWallet(null); }}>Save</button><Msg />
    </div></Drawer>}
  </>;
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

const STREAMS = ["marketplace", "restaurant", "delivery", "parcel", "courier", "advertising"];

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
      <button className="btn" onClick={() => setForm({ ratesPct: Object.fromEntries(STREAMS.map((k) => [k, String(rec_?.ratesPct?.[k] ?? 20)])), deductibleCostPct: "0", parentOverridePct: "10", parentOverrideEnabled: true, holdDays: "14", minPayout: "100", withholdingTaxPct: "0", note: "" })}>New version</button></span>}>
      <p style={mute}>Partners earn a share of <b>qualifying platform revenue</b> (what SeloNaChipa actually earned and collected in their territory, less deductible costs) only while they have operating access. Never from buyers, subscriptions or recruitment. A parent territory's partner may earn an override on a subordinate territory run by another partner, paid from SeloNaChipa's share.
        Recommended start: 20% per stream, 10% parent override, 14-day hold, K100 minimum payout.</p>
      <Table<any> rows={s?.schedules ?? []} empty={s ? "No schedule yet — no commission is earned until one is in force." : "Loading…"} cols={[
        { h: "Version", r: (x) => <><b>{x.id}</b>{s.current === x.id && <span className="pill" style={{ marginLeft: 6 }}>in force</span>}</> },
        { h: "Effective", r: (x) => `${day(x.effectiveFromMs)}${x.effectiveToMs ? ` – ${day(x.effectiveToMs)}` : ""}` },
        { h: "Rates", r: (x) => STREAMS.map((k) => `${k} ${x.ratesPct[k]}%`).join(" · ") },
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
      <div className="toolbar">
        <div className="field"><label htmlFor="dc">Deductible costs %</label><input id="dc" type="number" min={0} max={30} size={4} value={form.deductibleCostPct} onChange={(e) => setForm({ ...form, deductibleCostPct: e.target.value })} /></div>
        <div className="field"><label htmlFor="po">Parent override %</label><input id="po" type="number" min={0} max={20} size={4} value={form.parentOverridePct} onChange={(e) => setForm({ ...form, parentOverridePct: e.target.value })} /></div>
        <div className="field"><label htmlFor="hd">Hold (days)</label><input id="hd" type="number" min={0} max={90} size={4} value={form.holdDays} onChange={(e) => setForm({ ...form, holdDays: e.target.value })} /></div>
        <div className="field"><label htmlFor="mp">Minimum payout (K)</label><input id="mp" type="number" min={0} size={6} value={form.minPayout} onChange={(e) => setForm({ ...form, minPayout: e.target.value })} /></div>
        <div className="field"><label htmlFor="wt">Withholding tax %</label><input id="wt" type="number" min={0} max={40} size={4} value={form.withholdingTaxPct} onChange={(e) => setForm({ ...form, withholdingTaxPct: e.target.value })} /></div>
      </div>
      <label className="check"><input type="checkbox" checked={form.parentOverrideEnabled} onChange={(e) => setForm({ ...form, parentOverrideEnabled: e.target.checked })} />Pay parent overrides</label>
      <div className="field"><label htmlFor="nt">Note</label><input id="nt" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></div>
      <p style={mute}>Takes effect now. Commission already earned keeps the schedule it was earned under.</p>
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_commissionSchedule_save", { countryCode: "ZM", ratesPct: Object.fromEntries(STREAMS.map((k) => [k, Number(form.ratesPct[k])])),
        deductibleCostPct: Number(form.deductibleCostPct), parentOverridePct: Number(form.parentOverridePct), parentOverrideEnabled: form.parentOverrideEnabled, holdDays: Number(form.holdDays),
        minPayoutNgwee: Math.round(Number(form.minPayout) * 100), withholdingTaxPct: Number(form.withholdingTaxPct), note: form.note }, "Schedule saved.")) { setForm(null); load(); } }}>Save schedule</button><Msg />
    </div></Drawer>}
    {detail && <Drawer title={`${detail.name} — commission`} onClose={() => setDetail(null)}>
      <Table<any> rows={detail.lines} empty="No lines." cols={[{ h: "Date", r: (l) => day(l.createdAtMs) }, { h: "Kind", r: (l) => l.kind }, { h: "Stream", r: (l) => l.stream ?? "—" },
        { h: "Source", r: (l) => `${l.sourceKind}:${l.sourceId}` }, { h: "Rate", r: (l) => l.ratePct != null ? `${l.ratePct}% of ${K(l.qualifyingNgwee)}` : "—" }, { h: "Amount", r: (l) => K(l.amountNgwee) },
        { h: "Status", r: (l) => <StatePill s={l.status} /> }]} />
    </Drawer>}
  </>;
}
