import { useEffect, useState } from "react";
import { ref, uploadBytes } from "firebase/storage";
import { auth, storage } from "../../lib/firebase";
import { call, download, K, signOutNow, when } from "../api";
import { Msg, Pill, useMsg } from "../components";
import { QuoteTable } from "../../lib/QuoteTable";
import QRCode from "qrcode";

/**
 * Territory Partner portal (franchise Phases 5–6) inside the Business portal: same SeloNaChipa number and PIN.
 * Server: functions/src/franchise/partners.ts and commissions.ts — every call checks membership, role and territory.
 */
const day = (ms?: number | null) => (ms ? new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const APP_STATUS: Record<string, string> = { SUBMITTED: "Submitted", UNDER_REVIEW: "Under review", INFO_REQUESTED: "We need more information", APPROVED_IN_PRINCIPLE: "Approved in principle — accept the agreement",
  AGREEMENT_ACCEPTED: "Agreement accepted — pay the first invoice", ACTIVATED: "Active", REJECTED: "Not approved", WITHDRAWN: "Withdrawn", DECLINED: "Declined by you" };
const CLOSED = ["ACTIVATED", "REJECTED", "WITHDRAWN", "DECLINED"];
const STREAM_LABEL: Record<string, string> = { marketplace: "Marketplace", restaurant: "Restaurant orders", restaurant_ops: "Restaurant fees", delivery: "Delivery", parcel: "Parcels", courier: "Courier",
  mobility: "Rides", automotive: "Vehicle sales and car hire", advertising: "Advertising", property: "Property" };
const MODULE_LABEL: Record<string, string> = { restaurants: "Restaurants", restaurant_ops: "Restaurant Operations", logistics: "Logistics", automotive: "Automotive", real_estate: "Real Estate" };
const streamList = (xs: string[]) => xs.map((x) => STREAM_LABEL[x] ?? x).join(", ");

/** Home-screen block: partner organisations, applications in progress, and the way to apply. */
export function PartnerHome({ onOpen }: { onOpen: (orgId: string) => void }) {
  const [mine, setMine] = useState<any>(null), [apps, setApps] = useState<any[] | null>(null), [applying, setApplying] = useState(false);
  const load = () => Promise.all([call("partner_mine").then(setMine), call("partner_applicationMine").then((r: any) => setApps(r.applications))]).catch(() => { setMine({ orgs: [] }); setApps([]); });
  useEffect(() => { load(); }, []);
  // On the partner's own address (https://<name>.selonachipa.com) their workspace opens straight away for the owner and staff.
  useEffect(() => {
    const h = location.hostname.toLowerCase().split(".");
    const here = h.length === 3 && !["www", "merchant"].includes(h[0]) && !location.hostname.endsWith(".web.app") ? h[0] : null;
    const o = here ? mine?.orgs?.find((x: any) => x.slug === here) : null;
    if (o) onOpen(o.orgId);
  }, [mine]);
  if (!mine || !apps) return null;
  const open = apps.filter((a) => !CLOSED.includes(a.status));
  return <>
    {(mine.orgs.length > 0 || apps.length > 0) && <h3>Territory Partner</h3>}
    {mine.orgs.map((o: any) => <div className="card row between" key={o.orgId}>
      <div><b>{o.name}</b><div className="small mute">Territory Partner · {o.role.replace(/_/g, " ")} · {o.status}{o.slug ? <> · <a href={`https://${o.slug}.selonachipa.com`}>{o.slug}.selonachipa.com</a></> : null}</div></div>
      <button className="btn sm" onClick={() => onOpen(o.orgId)}>Open</button></div>)}
    {apps.map((a) => <Application key={a.id} a={a} reload={load} />)}
    {!open.length && (applying ? <Apply onDone={() => { setApplying(false); load(); }} /> : <button className="btn out" onClick={() => setApplying(true)}>Apply to become a Territory Partner</button>)}
  </>;
}

function Application({ a, reload }: { a: any; reload: () => void }) {
  const { m, run } = useMsg();
  const [answer, setAnswer] = useState("");
  const pendingInfo = a.infoRequests.find((r: any) => !r.response);
  return <div className="card stack">
    <div className="row between"><b>Application · {a.territoryNames.join(", ")}</b><Pill s={APP_STATUS[a.status] ?? a.status} /></div>
    <div className="small mute">Submitted {day(a.createdAtMs)}{a.reservation?.expiresMs && !["ACTIVATED", "REJECTED", "WITHDRAWN"].includes(a.status) ? ` · territory held until ${day(a.reservation.expiresMs)}` : ""}</div>
    <div className="small">Checks: identity {a.checks.identity}, business {a.checks.business}, suitability {a.checks.suitability}</div>
    {a.decisionReason && <div className="banner err">{a.decisionReason}</div>}
    {a.channel === "gfcc" && ["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED"].includes(a.status) && <RegisteredDocuments a={a} reload={reload} />}
    {pendingInfo && <div className="stack"><div className="banner">{pendingInfo.message}</div>
      <textarea rows={3} value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Your answer" />
      <button className="btn sm" onClick={() => run(async () => { await call("partner_applicationRespond", { applicationId: a.id, infoRequestId: pendingInfo.id, response: answer }); reload(); }, "Sent.")}>Send answer</button></div>}
    {a.quoteRef && <ApplicationFees a={a} reload={reload} />}
    {["APPROVED_IN_PRINCIPLE", "AGREEMENT_ACCEPTED"].includes(a.status) && <p className="small">Open your partner organisation above to read and accept the agreement{a.fees?.depositHeld ? " (the subscription fee you paid with the application is then applied to your first invoice)" : " and pay the first invoice"}.</p>}
    {a.status === "APPROVED_IN_PRINCIPLE" && <button className="link" onClick={() => confirm("Decline the appointment? The subscription fee you paid with the application is refunded; the processing fee is not.") && run(async () => { await call("partner_applicationDecline", { applicationId: a.id }); reload(); }, "Declined. Any subscription fee paid is being refunded.")}>Decline the appointment</button>}
    {["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED"].includes(a.status) && <button className="link" onClick={() => confirm("Withdraw this application? The territory hold is released and any subscription fee paid is refunded (the processing fee is not).") && run(async () => { await call("partner_applicationWithdraw", { applicationId: a.id }); reload(); }, "Withdrawn.")}>Withdraw</button>}
    <details><summary className="small">History</summary>{a.history.map((h: any, i: number) => <div key={i} className="small">{when(h.atMs)} · {APP_STATUS[h.status] ?? h.status}{h.note ? ` — ${h.note}` : ""}</div>)}</details>
    <Msg m={m} /></div>;
}

/** A partner registered by SeloNaChipa (GFCC) uploads its own ID and business documents here, from its own account. */
function RegisteredDocuments({ a, reload }: { a: any; reload: () => void }) {
  const { m, run } = useMsg();
  const docs: [string, string][] = [["idDocument", "Your ID (NRC or passport)"], ["businessCertificate", "Business registration certificate"], ["selfie", "A photo of you"]];
  return <div className="stack"><div className="small">SeloNaChipa registered you as a partner{a.modules?.length ? ` for ${a.modules.map((x: string) => MODULE_LABEL[x] ?? x).join(", ")}` : ""}. Upload your documents so compliance can verify you.</div>
    {docs.map(([k, label]) => <label key={k} className="row between small"><span>{label} {a.documents?.includes(k) ? "✓ uploaded" : ""}</span>
      <input type="file" accept="image/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) run(async () => { const path = await upload(k, f); await call("partner_applicationDocuments", { applicationId: a.id, kyc: { [k]: path } }); reload(); }, "Uploaded."); }} /></label>)}
    <Msg m={m} /></div>;
}

/** The application's quote, what is due, payment by mobile money, decisions and refunds. Amounts always come from the server. */
function ApplicationFees({ a, reload }: { a: any; reload: () => void }) {
  const [d, setD] = useState<any>(null), [wallet, setWallet] = useState(""), [show, setShow] = useState(false);
  const { m, run } = useMsg();
  const load = () => call("partner_applicationQuote", { applicationId: a.id }).then(setD).catch(() => setD(null));
  useEffect(() => { load(); }, [a.id, a.status]);
  if (!d?.quote) return null;
  const f = d.fees, due = f ? f.payable - f.paid : 0, canPay = ["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED"].includes(a.status) && due > 0;
  return <div className="stack">
    {d.requoted && <div className="banner">Your quote expired and was recalculated with the current fees. Check the new amount before paying.</div>}
    {f && f.payable > 0 && <div className="small">Due with the application: <b>{K(f.payable)}</b> · paid {K(f.paid)}{f.depositHeld ? ` · subscription fee held ${K(f.depositHeld)}` : ""}{f.depositRefunded ? ` · refunded ${K(f.depositRefunded)}` : ""}</div>}
    {canPay && (f.pendingPayment ? <div className="banner">Approve the payment prompt on your phone. This page updates once it's paid.</div> : <div className="row">
      <input placeholder="Mobile money number" value={wallet} onChange={(e) => setWallet(e.target.value)} />
      <button className="btn sm" onClick={() => run(async () => { const r: any = await call("partner_applicationPay", { applicationId: a.id, quoteRef: d.quote.ref, walletMsisdn: wallet });
        if (r.requoted) { await load(); throw new Error(r.message); } reload(); load(); }, "Payment requested. Approve it on your phone.")}>Pay {K(due)}</button></div>)}
    {(d.refunds ?? []).map((r: any) => <div key={r.reference} className="small">Refund {K(r.amountNgwee)} · {r.reason} · {day(r.atMs)} (quote {r.quoteRef})</div>)}
    <button className="link" onClick={() => setShow(!show)}>{show ? "Hide" : "Show"} quote {d.quote.ref}</button>
    {show && <QuoteTable q={d.quote} decisions={d.decisions} />}
    <Msg m={m} /></div>;
}

async function upload(kind: string, file: File) {
  const uid = auth?.currentUser?.uid;
  if (!uid || !storage) throw new Error("Sign in again.");
  if (!file.type.startsWith("image/")) throw new Error("Upload a photo (JPG or PNG).");
  if (file.size > 5 * 1024 * 1024) throw new Error("Photos must be under 5 MB.");
  const path = `kyc/${uid}/partner_${kind}_${Date.now()}.${file.type.split("/")[1] || "jpg"}`;
  await uploadBytes(ref(storage, path), file, { contentType: file.type });
  return path;
}

/** A Territory Partner referral link (?tpref=CODE) survives sign-in: kept for this browser until the application is sent. */
function referralFromLink(): { code: string; source: string } {
  let code = "";
  try { code = new URLSearchParams(location.search).get("tpref")?.trim().toUpperCase() ?? ""; } catch { /* no URL */ }
  if (code) {
    try { if (localStorage.getItem("tpref") !== code) { localStorage.setItem("tpref", code); call("tp_linkVisit", { code }).catch(() => undefined); } } catch { call("tp_linkVisit", { code }).catch(() => undefined); }
    return { code, source: "link" };
  }
  try { code = localStorage.getItem("tpref") ?? ""; } catch { /* private mode */ }
  return { code, source: code ? "link" : "" };
}
referralFromLink();

function Apply({ onDone }: { onDone: () => void }) {
  const [refd] = useState(referralFromLink);
  const [referral, setReferral] = useState(refd.code);
  const [ts, setTs] = useState<any[] | null>(null);
  const [f, setF] = useState<any>({ territoryIds: [], fullName: "", nationalId: "", email: "", legalName: "", registrationNumber: "", tpin: "", address: "", operatingPlan: "", staffCount: "", supportCapacity: "", officeAddress: "" });
  const [kyc, setKyc] = useState<Record<string, string>>({});
  const { m, run } = useMsg();
  const [opts, setOpts] = useState<Record<string, any>>({});
  const [sel, setSel] = useState<{ componentIds: string[]; durationMonths: string; categoryId: string }>({ componentIds: [], durationMonths: "", categoryId: "" });
  const [quote, setQuote] = useState<any>(null);
  useEffect(() => { call("partner_publicTerritories").then((r: any) => { setTs(r.territories); setOpts(r.quoteOptions ?? {}); }).catch(() => setTs([])); }, []);
  const cc = ts?.find((t) => f.territoryIds.includes(t.id))?.countryCode;
  const o = cc ? opts[cc] : null;
  // The itemised quote refreshes whenever territories, components, duration or category change (priced on the server).
  useEffect(() => {
    if (!f.territoryIds.length) { setQuote(null); return; }
    const h = setTimeout(() => call("partner_quote", { territoryIds: f.territoryIds, componentIds: sel.componentIds, durationMonths: sel.durationMonths ? Number(sel.durationMonths) : undefined, categoryId: sel.categoryId || undefined })
      .then((r: any) => setQuote(r)).catch((e: any) => setQuote({ problems: [e.message] })), 350);
    return () => clearTimeout(h);
  }, [f.territoryIds.join(), sel.componentIds.join(), sel.durationMonths, sel.categoryId]);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const doc = (k: string, label: string) => <label>{label}{kyc[k] ? <span className="small ok"> ✓ uploaded</span> : null}
    <input type="file" accept="image/*" onChange={(e) => { const file = e.target.files?.[0]; if (file) run(async () => { const p = await upload(k, file); setKyc((x) => ({ ...x, [k]: p })); }); }} /></label>;
  return <div className="card stack"><h3>Apply to become a Territory Partner</h3>
    <p className="small mute">A Territory Partner runs SeloNaChipa in an area: recruiting and supporting sellers and riders. You pay an annual subscription and earn a share of the platform's revenue in your territory.
      Applying doesn't give you any rights: SeloNaChipa checks your identity, business and plan first, then issues an agreement.</p>
    <b>Territory</b>
    {!ts ? <p className="mute">Loading…</p> : !ts.length ? <p className="mute">No territories are open for applications right now.</p> :
      <div className="stack">{ts.map((t) => <label key={t.id} className={`check ${f.territoryIds.includes(t.id) ? "on" : ""}`}>
        <input type="checkbox" disabled={t.reserved} checked={f.territoryIds.includes(t.id)} onChange={(e) => setF({ ...f, territoryIds: e.target.checked ? [...f.territoryIds, t.id] : f.territoryIds.filter((x: string) => x !== t.id) })} />
        {t.name} <span className="small mute">({t.type}{t.marketCategory ? `, size ${t.marketCategory}` : ""}{t.exclusive ? ", exclusive" : ""}){t.indicativeFeeNgwee != null ? ` · from ${K(t.indicativeFeeNgwee)} a year before tax` : ""}{t.reserved ? " · being considered for another applicant" : ""}</span></label>)}</div>}
    {o && (o.components.length > 0 || o.durations.length > 1 || o.categories.length > 0) && <>
      {o.components.length > 0 && <><b>Business components</b><div className="stack">{o.components.map((c: any) => <label key={c.id} className={`check ${sel.componentIds.includes(c.id) ? "on" : ""}`}>
        <input type="checkbox" checked={sel.componentIds.includes(c.id)} onChange={(e) => setSel({ ...sel, componentIds: e.target.checked ? [...sel.componentIds, c.id] : sel.componentIds.filter((x) => x !== c.id) })} />{c.label}
          {c.streams?.length ? <span className="small mute"> · operate and earn on {streamList(c.streams)}</span> : null}</label>)}</div>
        {o.baseStreams?.length > 0 && <div className="small mute">Included with territory rights: {streamList(o.baseStreams)}. You earn commission only on what your subscription covers.</div>}</>}
      <div className="grid3">
        {o.durations.length > 1 && <label>Subscription duration<select value={sel.durationMonths} onChange={(e) => setSel({ ...sel, durationMonths: e.target.value })}>
          {o.durations.map((d: any) => <option key={d.months} value={d.months === 12 ? "" : d.months}>{d.label}{d.discountPct ? ` (−${d.discountPct}%)` : ""}</option>)}</select></label>}
        {o.categories.length > 0 && <label>Partner category<select value={sel.categoryId} onChange={(e) => setSel({ ...sel, categoryId: e.target.value })}><option value="">Choose…</option>
          {o.categories.map((c: any) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>}
      </div></>}
    {quote && (quote.quote ? <div className="stack"><b>Your quote</b><QuoteTable q={quote.quote} /></div> : quote.problems?.length ? <div className="banner">{quote.problems.join(" ")}</div> : null)}
    <b>You</b>
    <div className="grid3"><label>Full name (as on your NRC)<input value={f.fullName} onChange={set("fullName")} /></label><label>NRC or passport number<input value={f.nationalId} onChange={set("nationalId")} /></label>
      <label>Email<input type="email" value={f.email} onChange={set("email")} /></label></div>
    <b>Your business</b>
    <div className="grid3"><label>Registered name<input value={f.legalName} onChange={set("legalName")} /></label><label>PACRA registration number<input value={f.registrationNumber} onChange={set("registrationNumber")} /></label>
      <label>TPIN<input value={f.tpin} onChange={set("tpin")} /></label><label>Business address<input value={f.address} onChange={set("address")} /></label></div>
    <b>Documents (photos, under 5 MB)</b>
    <div className="grid3">{doc("idDocument", "NRC or passport")}{doc("selfie", "Selfie holding your NRC")}{doc("businessCertificate", "PACRA certificate")}</div>
    <b>Your plan</b>
    <label>How will you grow SeloNaChipa in this territory? (sellers, riders, marketing, support)<textarea rows={4} value={f.operatingPlan} onChange={set("operatingPlan")} /></label>
    <div className="grid3"><label>Staff<input inputMode="numeric" value={f.staffCount} onChange={(e) => setF({ ...f, staffCount: e.target.value.replace(/\D/g, "") })} /></label>
      <label>Office address<input value={f.officeAddress} onChange={set("officeAddress")} /></label><label>Support you'll offer (hours, channels)<input value={f.supportCapacity} onChange={set("supportCapacity")} /></label></div>
    <b>Referred by someone?</b>
    <label>Their SeloNaChipa referral code (optional)<input value={referral} maxLength={20} onChange={(e) => setReferral(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} />
      <span className="small mute">The person who introduced you may earn a commission from SeloNaChipa if you become an active partner. It doesn't change your fees. Only the first code recorded counts.</span></label>
    <Msg m={m} />
    <div className="row"><button className="btn" disabled={!quote?.quote} onClick={() => run(async () => { await call("partner_applicationSubmit", { territoryIds: f.territoryIds,
      quoteRef: quote?.quote?.ref, componentIds: sel.componentIds, durationMonths: sel.durationMonths ? Number(sel.durationMonths) : undefined, categoryId: sel.categoryId || undefined,
      referralCode: referral || undefined, referralSource: referral ? (referral === refd.code && refd.source ? refd.source : "code") : undefined,
      personal: { fullName: f.fullName, nationalId: f.nationalId, email: f.email }, business: { legalName: f.legalName, registrationNumber: f.registrationNumber, tpin: f.tpin, address: f.address }, kyc,
      operatingPlan: f.operatingPlan, staffing: { staffCount: Number(f.staffCount || 0), supportCapacity: f.supportCapacity, officeAddress: f.officeAddress } }); try { localStorage.removeItem("tpref"); } catch { /* private mode */ } onDone(); }, "Application sent.")}>Submit application</button>
      <button className="btn out" onClick={onDone}>Cancel</button></div></div>;
}

/* ------------------------------------------------------------------ workspace */

const NAV: [string, string, string][] = [["overview", "Overview", "view_territories"], ["agreements", "Agreement", "view_territories"], ["subscription", "Subscription", "view_subscription"],
  ["customers", "My customers", "view_territories"], ["referral", "Referral code & QR", "view_territories"],
  ["earnings", "Earnings & payouts", "view_earnings"], ["team", "Team", "manage_team"], ["profile", "Support contacts", "edit_profile"]];

export function PartnerWorkspace({ orgId, onBack }: { orgId: string; onBack: () => void }) {
  const [o, setO] = useState<any>(null), [err, setErr] = useState<string | null>(null), [page, setPage] = useState("overview");
  const load = () => call("partner_overview", { orgId }).then(setO).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [orgId]);
  if (err) return <main className="center"><div className="card narrow"><p className="banner err">{err}</p><button className="btn out" onClick={onBack}>Back</button></div></main>;
  if (!o) return <main className="center"><div className="card narrow"><p>Loading…</p></div></main>;
  const perms = new Set<string>(o.permissions);
  const pages = NAV.filter(([, , p]) => perms.has(p));
  const ws = { orgId, o, perms, reload: load };
  return <div className="shell">
    <aside className="side"><div className="brand"><span className="dot" /><div><b>{o.org.name}</b><small>Territory Partner · {o.role.replace(/_/g, " ")}</small></div></div>
      <nav>{pages.map(([id, label]) => <a key={id} href="#" className={page === id ? "on" : ""} onClick={(e) => { e.preventDefault(); setPage(id); }}>{label}</a>)}</nav>
      <div className="side-foot"><button className="link" onClick={onBack}>Switch account</button><button className="link" onClick={signOutNow}>Sign out</button></div></aside>
    <section className="main">
      {o.org.status === "onboarding" && <div className="banner">Onboarding: accept your agreement and pay the first invoice. SeloNaChipa then activates your territory.</div>}
      {page === "overview" && <Overview {...ws} />}{page === "agreements" && <Agreements {...ws} />}{page === "subscription" && <Subscription {...ws} />}
      {page === "customers" && <Customers {...ws} />}{page === "referral" && <Referral {...ws} />}
      {page === "earnings" && <Earnings {...ws} />}{page === "team" && <TeamPage {...ws} />}{page === "profile" && <Profile {...ws} />}
    </section></div>;
}
type Ws = { orgId: string; o: any; perms: Set<string>; reload: () => void };

function Overview({ o, orgId }: Ws) {
  const { m, run } = useMsg();
  return <div className="stack"><h2>Overview</h2>
    <div className="card row between"><div><b>Your onboarding pack</b><div className="small mute">How to set up your support and staff, and onboard buyers, sellers, agents and drivers with your referral code.</div></div>
      <button className="btn sm" onClick={() => run(async () => { const r: any = await call("partner_manage_pack", { orgId }); saveBase64(r.filename, r.base64, "application/pdf"); }, "")}>Download (PDF)</button></div>
    <Msg m={m} />
    <div className="card"><b>Territories</b>{o.territories.map((t: any) => <div key={t.id} className="row between"><span>{t.name} <span className="small mute">({t.type}{t.exclusive ? ", exclusive" : ""})</span></span>
      <Pill s={t.operatingAccess ? "Operating" : `Not operating (${t.accessReason.replace(/_/g, " ")})`} />
      {t.operatingAccess && t.streams && <div className="small mute" style={{ flexBasis: "100%" }}>Your subscription covers: {streamList(t.streams) || "nothing yet"}</div>}</div>)}</div>
    {o.performance && <div className="card"><b>Last {o.performance.days} days in your territories</b>
      <div className="grid3"><div><div className="small mute">Transactions</div><b>{o.performance.transactions}</b></div><div><div className="small mute">Qualifying platform revenue</div><b>{K(o.performance.qualifyingRevenueNgwee)}</b></div></div>
      <div className="small mute">{Object.entries(o.performance.byStream).map(([k, v]) => `${k} ${K(v as number)}`).join(" · ") || "No revenue yet."}</div></div>}
    {o.earnings && <div className="card"><b>Earnings</b><div className="grid3"><div><div className="small mute">Pending (hold period)</div><b>{K(o.earnings.pendingNgwee)}</b></div>
      <div><div className="small mute">Withdrawable</div><b>{K(o.earnings.withdrawableNgwee)}</b></div><div><div className="small mute">Paid to you</div><b>{K(o.earnings.paidNgwee)}</b></div></div></div>}
  </div>;
}

/**
 * My customers: people who joined with your code, link or QR. Names and masked numbers only; nothing here can be exported.
 * A field agent sees the customers they signed up; support searches one at a time; finance sees totals.
 */
const SEGMENTS: [string, string][] = [["", "Everyone"], ["buyer", "Buyers"], ["seller", "Sellers"], ["rider", "Riders & drivers"], ["restaurant", "Restaurants"], ["agent", "Agents"]];
const KYC_LABEL: Record<string, string> = { VERIFIED: "Verified", SUBMITTED: "Waiting for review", PENDING: "Waiting for review", DOCUMENTS_REQUESTED: "Documents requested", REJECTED: "Rejected", NOT_REQUIRED: "Not needed" };
const ACCT_LABEL: Record<string, string> = { ACTIVE: "Active", PENDING: "Awaiting verification", SUSPENDED: "Suspended" };

function Customers({ orgId }: Ws) {
  const [d, setD] = useState<any>(null), [q, setQ] = useState(""), [seg, setSeg] = useState(""), [open, setOpen] = useState<string | null>(null);
  const load = (search = q, segment = seg) => call("partner_customers", { orgId, search, segment }).then(setD).catch((e) => setD({ error: e.message }));
  useEffect(() => { load(); }, [orgId, seg]);
  if (!d) return <p>Loading…</p>;
  if (d.error) return <p className="banner err">{d.error}</p>;
  return <div className="stack"><h2>My customers</h2>
    <div className="grid3"><div className="card"><div className="small mute">Customers linked to you</div><b>{d.total}</b></div>
      <div className="card"><div className="small mute">Active</div><b>{d.byStatus.active}</b></div><div className="card"><div className="small mute">Being reviewed</div><b>{d.byStatus.review}</b></div></div>
    <p className="small mute">Everyone who joined with your referral code, link or QR code: buyers, sellers, riders and drivers, restaurants and agents. Open a customer to see their
      verification and, where your role and business modules allow, verify their documents, ask for documents, or suspend the account. Names and the last digits of numbers only; customer data can't be exported.</p>
    <div className="row" style={{ flexWrap: "wrap" }}>{SEGMENTS.map(([id, label]) => <button key={id} className={`btn sm ${seg === id ? "" : "out"}`} onClick={() => setSeg(id)}>
      {label}{id && d.bySegment ? ` (${d.bySegment[id] ?? 0})` : ""}</button>)}</div>
    {d.role !== "finance" && <div className="row"><input placeholder={d.role === "support" ? "Name or last 3 digits" : "Search by name or last digits"} value={q} onChange={(e) => setQ(e.target.value)} />
      <button className="btn sm" onClick={() => load(q)}>Search</button></div>}
    {d.note && <div className="banner">{d.note}</div>}
    {d.customers.length > 0 && <table className="table"><thead><tr><th>Name</th><th>Number</th><th>Type</th><th>Verification</th><th>Account</th><th>Since</th><th>Signed up by</th></tr></thead>
      <tbody>{d.customers.map((c: any) => <tr key={c.uid} onClick={() => setOpen(c.uid)} style={{ cursor: "pointer" }}>
        <td>{c.name}</td><td>{c.phone}</td><td>{String(c.role).toLowerCase()}</td><td><Pill s={KYC_LABEL[c.kycStatus] ?? c.kycStatus ?? "—"} /></td>
        <td><Pill s={ACCT_LABEL[c.accountStatus] ?? c.accountStatus ?? "—"} /></td><td>{day(c.sinceMs)}</td><td>{c.staffName ?? ""}</td></tr>)}</tbody></table>}
    {!d.customers.length && !d.note && d.role !== "finance" && <p className="small mute">No customers here yet. Share your referral code from "Referral code & QR".</p>}
    {open && <CustomerCard orgId={orgId} uid={open} onClose={() => setOpen(null)} onChanged={() => load()} />}
  </div>;
}

/** One customer: verification, documents (owner and manager), commission from them, and the actions allowed. */
function CustomerCard({ orgId, uid, onClose, onChanged }: { orgId: string; uid: string; onClose: () => void; onChanged: () => void }) {
  const [d, setD] = useState<any>(null), [act, setAct] = useState<any>(null), [why, setWhy] = useState("");
  const { m, run } = useMsg();
  const load = () => Promise.all([call("partner_manage_detail", { orgId, uid }), call("partner_customerActivity", { orgId, uid }).catch(() => null)])
    .then(([x, a]) => { setD(x); setAct(a); }).catch((e) => setD({ error: e.message }));
  useEffect(() => { setD(null); setWhy(""); load(); }, [uid]);
  if (!d) return <div className="card"><p>Loading…</p></div>;
  if (d.error) return <div className="card"><p className="banner err">{d.error}</p><button className="link" onClick={onClose}>Close</button></div>;
  const c = d.customer, can = (a: string) => d.actions.includes(a);
  const doIt = (fn: string, data: Record<string, unknown>, ok: string) => run(async () => { await call(fn, { orgId, uid, ...data }); setWhy(""); await load(); onChanged(); }, ok);
  return <div className="card stack">
    <div className="row between"><b>{c.name} · {c.phone}</b><button className="link" onClick={onClose}>Close</button></div>
    <div className="grid3"><div><div className="small mute">Type</div><b>{String(c.role).toLowerCase()}</b></div>
      <div><div className="small mute">Verification</div><Pill s={KYC_LABEL[c.kycStatus] ?? c.kycStatus ?? "—"} />{c.kycReason && <div className="small mute">{c.kycReason}</div>}
        {c.kycDecidedBy && <div className="small mute">Decided by {String(c.kycDecidedBy).replace(/^partner:/, "")}</div>}</div>
      <div><div className="small mute">Account</div><Pill s={ACCT_LABEL[c.accountStatus] ?? c.accountStatus} />{c.suspendReason && <div className="small mute">{c.suspendReason}</div>}</div></div>
    {d.id && <div className="small">ID: {d.id.type ?? "—"} {d.id.number ?? ""}</div>}
    {d.documents?.length > 0 && <div className="row" style={{ flexWrap: "wrap" }}>{d.documents.map((x: any) => x.url
      ? <a key={x.name} className="btn sm out" href={x.url} target="_blank" rel="noreferrer">Open {x.name.replace(/_/g, " ")}</a>
      : <span key={x.name} className="small mute">{x.name}: not available</span>)}<span className="small mute">Links work for 15 minutes; every view is recorded.</span></div>}
    {d.actions.length > 0 ? <div className="stack">
      {(can("kyc_reject") || can("kyc_request_documents") || can("suspend")) && <label>Reason or message to the customer<input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Please upload a clear photo of the back of your NRC" /></label>}
      <div className="row" style={{ flexWrap: "wrap" }}>
        {can("kyc_approve") && <button className="btn sm" onClick={() => doIt("partner_manage_kyc", { action: "approve", reason: why }, "Verified. The customer has been told.")}>Approve verification</button>}
        {can("kyc_request_documents") && <button className="btn sm out" onClick={() => doIt("partner_manage_kyc", { action: "request_documents", reason: why }, "Sent. The customer can upload from the app.")}>Ask for documents</button>}
        {can("kyc_reject") && <button className="btn sm out" onClick={() => doIt("partner_manage_kyc", { action: "reject", reason: why }, "Rejected. The customer has been told why.")}>Reject</button>}
        {can("suspend") && <button className="btn sm out" onClick={() => confirm(`Suspend ${c.name}? They'll be signed out and can't use SeloNaChipa until reactivated.`) && doIt("partner_manage_account", { suspend: true, reason: why }, "Suspended.")}>Suspend account</button>}
        {can("reactivate") && <button className="btn sm" onClick={() => doIt("partner_manage_account", { suspend: false }, "Reactivated.")}>Reactivate</button>}
      </div></div> : null}
    {d.reason && <p className="small mute">{d.reason}</p>}
    <Msg m={m} />
    {act && <div><b className="small">Commission from this customer</b>{act.activity.length ? act.activity.map((x: any, i: number) => <div key={i} className="row between small">
      <span>{day(x.createdAtMs)} · {STREAM_LABEL[x.stream] ?? x.stream}</span><span>{x.amountNgwee != null ? K(x.amountNgwee) : ""} · {x.status}</span></div>)
      : <p className="small mute">No commission from this customer yet.</p>}</div>}
  </div>;
}

/** Referral code, link and QR code. Field agents get their own code so the customers they sign up are shown as theirs. */
function Referral({ orgId }: Ws) {
  const [d, setD] = useState<any>(null), [qr, setQr] = useState<string | null>(null);
  useEffect(() => { call("partner_referralKit", { orgId }).then(async (r: any) => { setD(r); const link = (r.mine ?? r)?.link; if (link) setQr(await QRCode.toDataURL(link, { width: 480, margin: 2 })); }).catch((e) => setD({ error: e.message })); }, [orgId]);
  if (!d) return <p>Loading…</p>;
  if (d.error) return <p className="banner err">{d.error}</p>;
  if (!d.code) return <div className="stack"><h2>Referral code & QR</h2><p className="banner">{d.note}</p></div>;
  const k = d.mine ?? d;
  return <div className="stack"><h2>Referral code & QR</h2>
    <p className="small mute">Anyone who signs up with this code, link or QR code — buyers, sellers, riders, drivers and agents — is linked to you for good, and you earn on their transactions in your business modules{d.modules ? ` (${d.modules.map((x: string) => MODULE_LABEL[x] ?? x).join(", ")})` : ""}. The first code a person uses counts; later codes are ignored.</p>
    <div className="card stack" style={{ alignItems: "center" }}>
      <div style={{ font: "600 28px ui-monospace, monospace", letterSpacing: 2 }}>{k.display}</div>
      {qr && <img src={qr} alt={`QR code for ${k.link}`} width={240} height={240} />}
      <div className="small"><a href={k.link} target="_blank" rel="noreferrer">{k.link}</a></div>
      <div className="row">{qr && <a className="btn sm" href={qr} download={`SeloNaChipa-partner-${k.code}.png`}>Download QR (PNG)</a>}
        <button className="btn sm out" onClick={() => navigator.clipboard?.writeText(k.link)}>Copy link</button></div>
      {d.mine && <div className="small mute">This is your own field-agent code. The organisation code is {d.display}.</div>}
    </div>
    <div className="card"><b>Last 30 days</b><div className="grid3"><div><div className="small mute">Link opened</div><b>{d.funnel30d.clicks}</b></div><div><div className="small mute">New customers</div><b>{d.funnel30d.signups}</b></div></div></div>
  </div>;
}

/** Save a base64 file returned by the server (the Word copy of an agreement). */
function saveBase64(name: string, base64: string, type: string) {
  const bin = atob(base64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([bytes], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

function Agreements({ orgId, reload }: Ws) {
  const [d, setD] = useState<any>(null), [read, setRead] = useState<string | null>(null), [name, setName] = useState(""), [ok, setOk] = useState(false), [emailTo, setEmailTo] = useState("");
  const { m, run } = useMsg();
  const load = () => call("partner_agreements", { orgId }).then(setD);
  useEffect(() => { load(); }, []);
  if (!d) return <p>Loading…</p>;
  const a = d.agreements.find((x: any) => x.id === read);
  return <div className="stack"><h2>Agreement</h2>
    {d.agreements.map((x: any) => <div className="card row between" key={x.id}><div><b>{x.kind === "variation" ? "Variation" : "Territorial Franchise and Platform Operating Agreement"}</b>
      <div className="small mute">{x.territoryNames.join(", ")} · version {x.templateVersion} · issued {day(x.issuedAtMs)}{x.acceptedAtMs ? ` · accepted ${day(x.acceptedAtMs)}` : ""}{x.pilot ? " · pilot, pending legal review" : ""}</div></div>
      <div className="row"><Pill s={x.status} /><button className="btn sm out" onClick={() => setRead(x.id)}>Read</button></div></div>)}
    {a && <div className="card stack">
      {a.pilot && <div className="banner">This pilot agreement hasn't been approved by SeloNaChipa's legal counsel yet. {a.refundPromise}</div>}
      <pre className="agreement" style={{ whiteSpace: "pre-wrap", maxHeight: 420, overflow: "auto", font: "inherit" }}>{a.text}</pre>
      <div className="row wrap">
        <button className="btn sm out" onClick={() => run(async () => { const r = await call("partner_agreement_docx", { orgId, agreementId: a.id }); saveBase64(r.filename, r.base64, r.contentType); }, "Word copy downloaded.")}>Download Word (.docx)</button>
        <button className="btn sm out" onClick={() => download(`agreement-${a.id}.txt`, a.text, "text/plain")}>Download text</button>
        <button className="btn sm out" onClick={() => run(async () => { const r = await call("partner_agreement_email", { orgId, agreementId: a.id, to: emailTo.split(/[\s,;]+/).filter(Boolean) }); setEmailTo(""); return r; }, "Emailed with the Word copy attached.")}>Email a copy</button>
        <input className="sm" style={{ minWidth: 220 }} value={emailTo} onChange={(e) => setEmailTo(e.target.value)} placeholder="To: your account email, or addresses (owner/finance)" aria-label="Email addresses" />
        <span className="small mute">Fingerprint {a.contentHash.slice(0, 16)}…</span></div>
      {a.status !== "ISSUED" && <Msg m={m} />}
      {a.status === "ISSUED" && d.canAccept && <div className="stack">
        <label className="check"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />I have read this agreement and accept it on behalf of the organisation.</label>
        <label>Type your full name, as verified<input value={name} onChange={(e) => setName(e.target.value)} /></label>
        <Msg m={m} />
        <button className="btn" disabled={!ok || name.trim().length < 3} onClick={() => run(async () => { await call("partner_agreementAccept", { orgId, agreementId: a.id, contentHash: a.contentHash, confirm: true, fullName: name }); load(); reload(); }, "Accepted. A copy is kept with your acceptance record.")}>Accept agreement</button>
        {m && !m.ok && /sign in again/i.test(m.text) && <button className="link" onClick={signOutNow}>Sign out and sign in again</button>}
      </div>}
      {a.status === "ISSUED" && !d.canAccept && <p className="small mute">Only the organisation's owner can accept the agreement.</p>}
    </div>}
  </div>;
}

function Subscription({ orgId, perms }: Ws) {
  const [d, setD] = useState<any>(null), [wallet, setWallet] = useState("");
  const { m, run } = useMsg();
  const load = () => call("partner_subscription", { orgId }).then(setD);
  useEffect(() => { load(); }, []);
  if (!d) return <p>Loading…</p>;
  return <div className="stack"><h2>Subscription</h2><Msg m={m} />
    {d.subscriptions.map((s: any) => <div className="card stack" key={s.id}>
      <div className="row between"><b>Annual subscription</b><Pill s={s.status} /></div>
      <div className="small mute">{s.startMs ? `Term ${day(s.termStartMs ?? s.startMs)} – ${day(s.expiresMs)}` : "Starts when the first invoice is paid."}</div>
      {s.invoices.map((i: any) => <div key={i.id} className="card">
        <div className="row between"><b>Invoice {i.number}</b><Pill s={i.status} /></div>
        {i.lines.map((l: any, k: number) => <div key={k} className="row between small"><span>{l.name} <span className="mute">({l.note})</span></span><span>{K(l.amount)}</span></div>)}
        {i.discounts.map((x: any, k: number) => <div key={k} className="row between small"><span>{x.label}</span><span>−{K(x.amount)}</span></div>)}
        {i.negotiated && <div className="row between small"><span>Agreed fee</span><span>{K(i.negotiated.amount)}</span></div>}
        {i.taxNgwee > 0 && <div className="row between small"><span>{i.taxLabel || "Tax"}</span><span>{K(i.taxNgwee)}</span></div>}
        <div className="row between"><b>Total</b><b>{K(i.totalNgwee)}</b></div>
        <div className="small mute">Paid {K(i.paidNgwee)} · due {day(i.dueMs)}</div>
        {perms.has("pay_subscription") && i.paidNgwee < i.totalNgwee && <div className="row">
          <input inputMode="tel" placeholder="Mobile money number" value={wallet} onChange={(e) => setWallet(e.target.value)} />
          <button className="btn sm" onClick={() => run(async () => { await call("partner_payInvoice", { orgId, subscriptionId: s.id, invoiceId: i.id, walletMsisdn: wallet }); }, "Check your phone and approve the payment.")}>Pay {K(i.totalNgwee - i.paidNgwee)}</button></div>}
      </div>)}
    </div>)}
    {!d.subscriptions.length && <p className="mute">No subscription yet.</p>}
  </div>;
}

function Earnings({ orgId, perms }: Ws) {
  const [d, setD] = useState<any>(null), [month, setMonth] = useState(new Date().toISOString().slice(0, 7)), [st, setSt] = useState<any>(null);
  const { m, run } = useMsg();
  const load = () => call("partner_earnings", { orgId }).then(setD);
  useEffect(() => { load(); }, []);
  useEffect(() => { call("partner_statement", { orgId, month }).then(setSt).catch(() => setSt(null)); }, [month]);
  if (!d) return <p>Loading…</p>;
  const e = d.earnings, s = d.schedule;
  return <div className="stack"><h2>Earnings & payouts</h2><Msg m={m} />
    <div className="card grid3">{[["Pending", e.pendingNgwee, `held ${s?.holdDays ?? 14} days for refunds and disputes`], ["On hold (dispute)", e.heldNgwee, ""], ["Withdrawable", e.withdrawableNgwee, ""],
      ["Payout in progress", e.requestedNgwee, ""], ["Paid to you", e.paidNgwee, ""], ["Reversed (refunds)", e.reversedNgwee, ""]].map(([l, v, n]) => <div key={l as string}><div className="small mute">{l}</div><b>{K(v as number)}</b>{n && <div className="small mute">{n}</div>}</div>)}</div>
    {d.share30d && <div className="card"><b>Last 30 days: who earns what</b>
      <div className="grid3"><div><div className="small mute">Platform revenue from your territories and customers</div><b>{K(d.share30d.platformRevenueNgwee)}</b><div className="small mute">{d.share30d.transactions} transactions</div></div>
        <div><div className="small mute">Your share</div><b>{K(d.share30d.partnerShareNgwee)}</b></div><div><div className="small mute">SeloNaChipa's share</div><b>{K(d.share30d.platformShareNgwee)}</b></div></div></div>}
    {s && <p className="small mute">Your share: {Object.entries(s.ratesPct).map(([k, v]) => `${k} ${v}%`).join(", ")} of qualifying platform revenue{s.parentOverrideEnabled ? `; ${s.parentOverridePct}% override on subordinate territories run by another partner` : ""}. Minimum payout {K(s.minPayoutNgwee)}.</p>}
    {perms.has("request_payout") && <div className="card row between"><div><b>Withdraw</b><div className="small mute">Paid by mobile money to {d.payoutWallet ? `the registered number ending ${d.payoutWallet.slice(-3)}` : "— no payout number registered yet, contact SeloNaChipa"}. SeloNaChipa finance approves each payout.</div></div>
      <button className="btn sm" disabled={!d.payoutWallet || e.withdrawableNgwee <= 0} onClick={() => run(async () => { const r = await call("partner_payoutRequest", { orgId }); load(); return r; }, "Payout requested.")}>Request {K(e.withdrawableNgwee)}</button></div>}
    {d.payouts.length > 0 && <div className="card"><b>Payouts</b>{d.payouts.map((p: any) => <div key={p.id} className="row between small"><span>{day(p.requestedAtMs)} · {K(p.amountNgwee)}{p.withholdingNgwee ? ` (net ${K(p.netNgwee)} after ${K(p.withholdingNgwee)} withholding tax)` : ""}</span><Pill s={p.status} /></div>)}</div>}
    <div className="card stack"><div className="row between"><b>Monthly statement</b><input type="month" value={month} onChange={(x) => setMonth(x.target.value)} /></div>
      {st && <><div className="small">Earned {K(st.summary.earnedNgwee)} · reversed {K(st.summary.reversedNgwee)} · net {K(st.summary.netNgwee)} · paid out {K(st.summary.paidNgwee)}</div>
        {st.summary.share && <div className="small mute">Platform revenue {K(st.summary.share.platformRevenueNgwee)}: your share {K(st.summary.share.partnerShareNgwee)}, SeloNaChipa {K(st.summary.share.platformShareNgwee)}</div>}
        {perms.has("export") && <button className="btn sm out" onClick={() => run(async () => { const r = await call("partner_statement", { orgId, month, format: "csv" }); download(`statement-${month}.csv`, r.csv); })}>Download CSV</button>}</>}</div>
    <div className="card"><b>Recent commission</b>{d.lines.slice(0, 40).map((l: any) => <div key={l.id} className="row between small">
      <span>{day(l.createdAtMs)} · {l.kind === "parent_override" ? "override" : l.kind} · {l.stream}{l.reversedNgwee ? ` · ${K(l.reversedNgwee)} reversed` : ""}</span><span>{K(l.amountNgwee)} <Pill s={l.status} /></span></div>)}
      {!d.lines.length && <p className="small mute">No commission yet. Commission is earned only while you have operating access to a territory.</p>}</div>
  </div>;
}

const ROLES = ["manager", "finance", "support", "field_agent"];
function TeamPage({ orgId, o }: Ws) {
  const [d, setD] = useState<any>(null), [f, setF] = useState<any>({ msisdn: "", role: "field_agent", territoryIds: [] as string[] });
  const { m, run } = useMsg();
  const load = () => call("partner_team", { orgId }).then(setD);
  useEffect(() => { load(); }, []);
  if (!d) return <p>Loading…</p>;
  const tName = (id: string) => o.territories.find((t: any) => t.id === id)?.name ?? id;
  return <div className="stack"><h2>Team</h2><Msg m={m} />
    <div className="card">{d.members.map((x: any) => <div key={x.uid} className="row between"><span><b>{x.name || x.msisdn}</b> <span className="small mute">{x.role.replace(/_/g, " ")} · {x.territoryIds.map(tName).join(", ") || "all"} · {x.status}</span></span>
      {x.role !== "owner" && x.status === "active" && <button className="link" onClick={() => run(async () => { await call("partner_teamRemove", { orgId, uid: x.uid }); load(); }, "Removed.")}>Remove</button>}</div>)}</div>
    <div className="card stack"><b>Add or change a staff member</b><p className="small mute">They sign in with their own SeloNaChipa number and PIN. You can only give roles below your own and territories you hold.</p>
      <div className="grid3"><label>SeloNaChipa number<input inputMode="tel" value={f.msisdn} onChange={(e) => setF({ ...f, msisdn: e.target.value })} /></label>
        <label>Role<select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{ROLES.map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}</select></label></div>
      <div>{d.myTerritoryIds.map((id: string) => <label key={id} className="check"><input type="checkbox" checked={f.territoryIds.includes(id)} onChange={(e) => setF({ ...f, territoryIds: e.target.checked ? [...f.territoryIds, id] : f.territoryIds.filter((x: string) => x !== id) })} />{tName(id)}</label>)}</div>
      <button className="btn sm" onClick={() => run(async () => { await call("partner_teamSave", { orgId, ...f }); load(); }, "Saved.")}>Save</button></div>
  </div>;
}

function Profile({ orgId, o, reload }: Ws) {
  const cur = o.org.pendingSupport ?? o.org.support ?? {};
  const [f, setF] = useState<any>({ officeAddress: cur.officeAddress ?? "", phone: cur.phone ?? "", whatsapp: cur.whatsapp ?? "", email: cur.email ?? "", hours: cur.hours ?? "" });
  const { m, run } = useMsg();
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return <div className="stack"><h2>Support contacts</h2>
    <p className="small mute">Shown to sellers, riders and buyers in your territory. SeloNaChipa approves changes before they go live.</p>
    {o.org.pendingSupport && <div className="banner">Changes waiting for SeloNaChipa's approval.</div>}
    <div className="grid3"><label>Office address<input value={f.officeAddress} onChange={set("officeAddress")} /></label><label>Support phone<input value={f.phone} onChange={set("phone")} /></label>
      <label>WhatsApp<input value={f.whatsapp} onChange={set("whatsapp")} /></label><label>Email<input value={f.email} onChange={set("email")} /></label><label>Hours<input value={f.hours} onChange={set("hours")} placeholder="Mon–Sat 08:00–17:00" /></label></div>
    <Msg m={m} /><button className="btn sm" onClick={() => run(async () => { await call("partner_profileSave", { orgId, support: f }); reload(); }, "Sent for approval.")}>Save</button></div>;
}
