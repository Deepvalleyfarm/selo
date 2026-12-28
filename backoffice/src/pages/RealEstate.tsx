import { useEffect, useState, type ReactNode } from "react";
import { callAdmin } from "../lib/data";
import { download, km, when } from "../lib/format";
import { useSession } from "../lib/session";
import { Kpi, Panel, Pill, Table, useAction } from "../lib/ui";
import { CountrySelect } from "../lib/geo";

/**
 * Real Estate Management Centre. Seller verification and property document review are separate; listing moderation;
 * transactions with escrow decisions (maker-checker); bank payments (maker-checker); disputes; rentals; third-party
 * payables; versioned fees, commission and country switches (draft → a super admin approves, with typed
 * confirmations); reconciliation and CSV reports. Every action calls an admin_re_* callable that checks the role and
 * writes the audit log. Nothing here holds money: the escrow ledger and the authorised partner arrangement do.
 */
const SUB = ["Overview", "Sellers", "Documents", "Moderation", "Transactions", "Disputes", "Rentals", "Payables", "Fees & settings", "Reports"] as const;
type Sub = typeof SUB[number];
const words = (s: unknown) => String(s ?? "—").replace(/_/g, " ").toLowerCase();
type Tone = "ok" | "warn" | "red" | "info" | "fund" | "grey";
const tone = (s: string): Tone =>
  ["APPROVED", "ACTIVE", "SETTLED", "PAID", "CONFIRMED", "REVIEWED", "RESOLVED", "ENDED", "ACTIVE_TENANCY", "VERIFIED"].includes(s) ? "ok"
    : ["PENDING", "PENDING_REVIEW", "PENDING_PAYMENT", "AGREED", "RESERVED", "PART_PAID", "OPEN", "OWED", "REQUESTED", "SUBMITTED", "IN_REVIEW", "INVESTIGATING"].includes(s) ? "info"
      : ["FULLY_PAID", "COMPLETION_PENDING", "BUYER_CONFIRMED", "RELEASE_ELIGIBLE", "UNDER_OFFER", "DECISION_PENDING"].includes(s) ? "fund"
        : ["DISPUTED", "SUSPENDED", "RESTRICTED", "FAILED", "INFO_REQUIRED", "EXPIRED"].includes(s) ? "warn"
          : ["REJECTED"].includes(s) ? "red" : "grey";
const S = ({ s }: { s: string }) => <Pill tone={tone(s)}>{words(s)}</Pill>;
const reasonFor = (msg: string, min = 5) => { const r = prompt(`${msg}\n\nReason (kept in the audit log, at least ${min} characters):`); return r && r.trim().length >= min ? r.trim() : null; };
function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{help && <small className="mute">{help}</small>}</label>;
}
const Cc = ({ cc, set }: { cc: string; set: (v: string) => void }) =>
  <CountrySelect all="All countries" value={cc} onChange={set} />;

export default function RealEstate() {
  const [sub, setSub] = useState<Sub>("Overview");
  return <>
    <StatusBanner />
    <div className="tabs" role="tablist">{SUB.map((t) => <button key={t} role="tab" aria-selected={sub === t} className={sub === t ? "on" : ""} onClick={() => setSub(t)}>{t}</button>)}</div>
    {sub === "Overview" && <Overview go={setSub} />}
    {sub === "Sellers" && <Sellers />}
    {sub === "Documents" && <Documents />}
    {sub === "Moderation" && <Moderation />}
    {sub === "Transactions" && <Transactions />}
    {sub === "Disputes" && <Disputes />}
    {sub === "Rentals" && <Rentals />}
    {sub === "Payables" && <Payables />}
    {sub === "Fees & settings" && <Settings />}
    {sub === "Reports" && <Reports />}
  </>;
}

/** What's actually on: live countries in green; the "off" explanation only while no country is live, or for countries still off. */
function StatusBanner() {
  const [cs, setCs] = useState<{ code: string; enabled: boolean; paymentsEnabled: boolean; escrowConfirmed: boolean }[] | null>(null);
  useEffect(() => { callAdmin<any>("admin_re_overview", {}).then((d) => setCs(d.countries ?? [])).catch(() => setCs(null)); }, []);
  if (!cs) return null;
  const live = cs.filter((c) => c.enabled);
  if (!live.length) return <div className="banner">Real Estate is <b>off</b> in every country until a Super Admin approves a configuration that turns it on. Property payments stay off until the
    country's <b>authorised escrow arrangement</b> is recorded (partner and reference) and confirmed, then payments are enabled separately. Released money needs two different finance approvals.</div>;
  const noPay = live.filter((c) => !c.paymentsEnabled);
  return <div className={`banner ${noPay.length ? "" : "ok"}`}>Real Estate is <b>live</b> in the app in {live.map((c) => c.code).join(", ")}
    {live.some((c) => c.paymentsEnabled) && <>, with property payments on in {live.filter((c) => c.paymentsEnabled).map((c) => c.code).join(", ")}</>}.
    {noPay.length > 0 && <> Payments are still off in {noPay.map((c) => c.code).join(", ")} until the escrow arrangement is confirmed and payments are enabled.</>}
    {" "}Released money needs two different finance approvals.</div>;
}

/* ------------------------------------------------------------------ overview */

function Overview({ go }: { go: (s: Sub) => void }) {
  const [cc, setCc] = useState(""), [d, setD] = useState<any>(null);
  useEffect(() => { setD(null); callAdmin("admin_re_overview", { countryCode: cc || undefined }).then(setD).catch(() => setD({ error: true })); }, [cc]);
  if (!d) return <div className="empty">Loading…</div>;
  if (d.error) return <div className="empty">You don't have access to the Real Estate Management Centre.</div>;
  const sum = (m: Record<string, number> = {}) => Object.values(m).reduce((a, b) => a + b, 0);
  return <>
    <div className="row" style={{ justifyContent: "flex-end" }}>Country <Cc cc={cc} set={setCc} /></div>
    <div className="kpis">
      <Kpi label="Sellers waiting verification" value={d.sellers?.PENDING ?? 0} tone={(d.sellers?.PENDING ?? 0) > 0 ? "wn" : undefined} />
      <Kpi label="Approved sellers" value={d.sellers?.APPROVED ?? 0} note={`${d.verifiedTicks} with the Verified tick`} />
      <Kpi label="Live listings" value={d.listings?.ACTIVE ?? 0} note={`${sum(d.listings)} in total`} />
      <Kpi label="Listings waiting moderation" value={d.listings?.PENDING_REVIEW ?? 0} tone={(d.listings?.PENDING_REVIEW ?? 0) > 0 ? "wn" : undefined} />
      <Kpi label="Property document reviews" value={d.docReviewsWaiting} />
      <Kpi label="Flagged listings / open reports" value={`${d.flaggedListings} / ${d.openReports}`} tone={d.flaggedListings || d.openReports ? "wn" : undefined} />
      <Kpi label="Open disputes" value={d.openDisputes} tone={d.openDisputes ? "wn" : undefined} />
      <Kpi label="Decisions awaiting 2nd approval" value={d.awaitingApproval} tone={d.awaitingApproval ? "wn" : undefined} />
      <Kpi label="Config drafts awaiting approval" value={d.configDraftsPending} />
      <Kpi label="Service payables owed" value={d.payablesOwed} />
    </div>
    <div className="row">
      <button className="btn sm out" onClick={() => go("Sellers")}>Verify sellers</button><button className="btn sm out" onClick={() => go("Moderation")}>Moderate listings</button>
      <button className="btn sm out" onClick={() => go("Transactions")}>Release decisions</button><button className="btn sm out" onClick={() => go("Fees & settings")}>Fees & settings</button>
    </div>
    <Panel title="Money by currency (transactions)">
      <Table<any> rows={Object.entries(d.money ?? {}).map(([cur, m]: any) => ({ id: cur, cur, ...m }))} empty="No property transactions yet." cols={[
        { h: "Currency", r: (r) => r.cur }, { h: "Held now (escrow ledger)", r: (r) => km(r.held, r.cur) }, { h: "Awaiting release", r: (r) => km(r.awaitingRelease, r.cur) },
        { h: "Settled sales (GMV)", r: (r) => km(r.settledGmv, r.cur) }, { h: "Commission earned", r: (r) => km(r.commission, r.cur) }]} />
    </Panel>
    <Panel title="Transactions by status">
      <div className="row">{Object.entries(d.txns ?? {}).map(([s, n]) => <Pill key={s} tone={tone(s)}>{words(s)}: {String(n)}</Pill>)}{!Object.keys(d.txns ?? {}).length && <span className="mute">None yet.</span>}</div>
    </Panel>
    <Panel title="Countries">
      <Table<any> rows={(d.countries ?? []).map((c: any) => ({ id: c.code, ...c }))} cols={[
        { h: "Country", r: (r) => r.code }, { h: "Real Estate", r: (r) => <Pill tone={r.enabled ? "ok" : "grey"}>{r.enabled ? "on" : "off"}</Pill> },
        { h: "Escrow arrangement", r: (r) => r.escrowConfirmed ? <Pill tone="ok">confirmed · {r.escrowPartner}</Pill> : <Pill tone="warn">not confirmed</Pill> },
        { h: "Payments", r: (r) => <Pill tone={r.paymentsEnabled ? "ok" : "grey"}>{r.paymentsEnabled ? "on" : "off"}</Pill> }]} />
    </Panel>
  </>;
}

/* ------------------------------------------------------------------ seller verification (compliance) */

function Sellers() {
  const { admin } = useSession();
  const [st, setSt] = useState("PENDING"), [cc, setCc] = useState(""), [d, setD] = useState<any>(null), [open, setOpen] = useState<any>(null);
  const [docSt, setDocSt] = useState<Record<string, string>>({});
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_re_sellers", { status: st, countryCode: cc || undefined }).then(setD).catch(() => setD({ sellers: [] }));
  useEffect(() => { load(); }, [st, cc]);
  const view = (uid: string) => callAdmin("admin_re_seller", { uid }).then((r: any) => { setOpen(r); setDocSt({ ...(r.seller.docStatus ?? {}) }); }).catch((e) => alert(e.message));
  const decide = async (action: string) => {
    const need = ["reject", "request_info", "suspend", "restrict"].includes(action);
    const note = need ? reasonFor(`${words(action)}: the seller sees this reason.`) : prompt(`${words(action)} this seller? Optional note:`) ?? "";
    if (need && !note) return;
    if (await run("admin_re_sellerDecide", { uid: open.seller.uid, action, note, docStatus: docSt }, "Saved.")) { view(open.seller.uid); load(); }
  };
  if (!d) return <div className="empty">Loading…</div>;
  const o = open?.seller;
  const compliance = ["compliance", "super_admin"].includes(admin?.role ?? "");
  return <>
    <Msg />
    <Panel title={`Real estate sellers (${d.sellers?.length ?? 0})`} right={<div className="row"><Cc cc={cc} set={setCc} />
      <select value={st} onChange={(e) => setSt(e.target.value)}>{["PENDING", "INFO_REQUIRED", "APPROVED", "REJECTED", "SUSPENDED", "RESTRICTED", "EXPIRED", "DRAFT", "ALL"].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select></div>}>
      <Table<any> rows={(d.sellers ?? []).map((x: any) => ({ id: x.uid, ...x }))} onRow={(r) => view(r.uid)} empty="No sellers in this state." cols={[
        { h: "Seller", r: (r) => <>{r.name || r.uid.slice(0, 10)}<div className="mute">{r.kinds.map(words).join(", ")} · {r.town ?? "—"} · {r.countryCode}</div></> },
        { h: "Documents", r: (r) => r.docs.length }, { h: "Checks", r: (r) => r.checks.length ? <Pill tone="warn">{r.checks.length} flags</Pill> : "—" },
        { h: "Submitted", r: (r) => when(r.submittedAtMs) }, { h: "Tick", r: (r) => r.subscription?.status === "ACTIVE" ? <Pill tone="ok">verified tick</Pill> : "—" }, { h: "Status", r: (r) => <S s={r.status} /> }]} />
    </Panel>
    {o && <Panel title={`Seller: ${o.businessName || o.legalName || o.uid}`} right={<div className="row">
      {["PENDING", "INFO_REQUIRED"].includes(o.status) && <button className="btn sm" disabled={busy || !compliance} onClick={() => decide("approve")}>Approve</button>}
      {o.status === "PENDING" && <button className="btn sm out" disabled={busy || !compliance} onClick={() => decide("request_info")}>Request info</button>}
      {["PENDING", "INFO_REQUIRED"].includes(o.status) && <button className="btn sm out danger" disabled={busy || !compliance} onClick={() => decide("reject")}>Reject</button>}
      {o.status === "APPROVED" && <button className="btn sm out danger" disabled={busy || !compliance} onClick={() => decide("restrict")}>Restrict</button>}
      {["APPROVED", "RESTRICTED"].includes(o.status) && <button className="btn sm out danger" disabled={busy || !compliance} onClick={() => decide("suspend")}>Suspend</button>}
      {["SUSPENDED", "RESTRICTED"].includes(o.status) && <button className="btn sm" disabled={busy || !compliance} onClick={() => decide("reinstate")}>Reinstate</button>}
      <button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      {!compliance && <div className="banner">Only Compliance can decide. You can view the profile.</div>}
      <div className="row"><S s={o.status} />{(o.kinds ?? []).map((k: string) => <Pill key={k} tone="info">{words(k)}</Pill>)}{o.decisionNote && <span className="mute">Last note: {o.decisionNote}</span>}</div>
      {(o.checks ?? []).length > 0 && <div className="banner err">Automatic checks: {(o.checks ?? []).map((c: any) => typeof c === "string" ? c : `${words(c.type)}: ${c.detail}`).join(" · ")}</div>}
      <div className="grid2">
        {[["Legal name", o.legalName], ["Business", o.businessName], ["Registration no.", o.registrationNumber], ["Representative", o.representativeName], ["Agency / licence", [o.agencyAffiliation, o.licenceNumber].filter(Boolean).join(" · ")],
          ["Address", o.address], ["Town", o.town], ["Payout number", o.payoutMsisdn], ["Payout changed", o.payoutChangedAtMs ? when(o.payoutChangedAtMs) : "—"], ["ID number (private)", open.private ? open.private.idNumber : "compliance only"]]
          .map(([k, v]) => <div key={k}><div className="mute">{k}</div>{v || "—"}</div>)}
      </div>
      <h4>Verification documents (private; links expire in 15 minutes; viewing is audited)</h4>
      <Table<any> rows={Object.entries(open.documentLinks ?? {}).map(([k, url]) => ({ id: k, k, url }))} empty="No documents uploaded." cols={[
        { h: "Document", r: (r) => <a href={r.url} target="_blank" rel="noreferrer">{words(r.k)}</a> },
        { h: "Status", r: (r) => <select value={docSt[r.k] ?? "IN_REVIEW"} disabled={!compliance} onChange={(e) => setDocSt({ ...docSt, [r.k]: e.target.value })}>{["IN_REVIEW", "VERIFIED", "REJECTED"].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select> }]} />
      <p className="mute">Seller verification confirms identity and business. It is separate from each property's document review and never confirms title.</p>
      <h4>Listings</h4>
      <Table<any> rows={open.listings ?? []} cols={[{ h: "Property", r: (r) => r.title }, { h: "Price", r: (r) => r.priceText }, { h: "Status", r: (r) => <S s={r.status} /> }]} />
      <h4>Transactions</h4>
      <Table<any> rows={open.txns ?? []} cols={[{ h: "No.", r: (r) => r.number }, { h: "Property", r: (r) => r.title }, { h: "Price", r: (r) => r.priceText }, { h: "Status", r: (r) => <S s={r.status} /> }]} />
    </Panel>}
  </>;
}

/* ------------------------------------------------------------------ property document review (compliance) */

function Documents() {
  const [cc, setCc] = useState(""), [d, setD] = useState<any>(null), [open, setOpen] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_re_docReviews", { countryCode: cc || undefined }).then(setD).catch(() => setD({ listings: [] }));
  useEffect(() => { load(); }, [cc]);
  const view = (id: string) => callAdmin("admin_re_listing", { id }).then(setOpen).catch((e) => alert(e.message));
  const decide = async (decision: "REVIEWED" | "REJECTED") => {
    const summary = decision === "REVIEWED" ? prompt("What was reviewed? (shown to buyers, e.g. “Certificate of title checked against the seller's ID”)") ?? "" : "";
    if (decision === "REVIEWED" && summary.trim().length < 5) return;
    const limitations = prompt(decision === "REVIEWED" ? "Limits of this review (shown to buyers). Leave empty for the standard wording." : "Why weren't the documents accepted? (the seller sees this)") ?? "";
    if (decision === "REJECTED" && limitations.trim().length < 5) return;
    if (await run("admin_re_docReview", { id: open.listing.id, decision, summary, limitations }, "Recorded.")) { setOpen(null); load(); }
  };
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <Msg />
    <Panel title={`Property document reviews (${d.listings?.length ?? 0})`} right={<Cc cc={cc} set={setCc} />}>
      <Table<any> rows={d.listings ?? []} onRow={(r) => view(r.id)} empty="No documents waiting." cols={[
        { h: "Property", r: (r) => <>{r.title}<div className="mute">{r.categoryLabel} · {r.town ?? "—"} · {r.countryCode}</div></> }, { h: "Seller", r: (r) => r.seller?.name },
        { h: "Interest", r: (r) => words(r.interest) }, { h: "Documents", r: (r) => r.docKeys.map(words).join(", ") || "—" }, { h: "Requested", r: (r) => when(r.requestedAtMs) }]} />
    </Panel>
    {open && <Panel title={`Documents: ${open.listing.title}`} right={<div className="row">
      <button className="btn sm" disabled={busy} onClick={() => decide("REVIEWED")}>Mark reviewed</button>
      <button className="btn sm out danger" disabled={busy} onClick={() => decide("REJECTED")}>Not accepted</button>
      <button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      <div className="grid2">
        {[["Interest", words(open.listing.interest)], ["Tenure", open.listing.tenure ?? open.listing.specs?.tenure], ["Owner (private)", open.private?.ownerName], ["Exact address (private)", open.private?.exactAddress]]
          .map(([k, v]) => <div key={k}><div className="mute">{k}</div>{v || "—"}</div>)}
      </div>
      <div className="row">{Object.entries(open.documentLinks ?? {}).map(([k, url]: any) => <a key={k} className="btn sm out" href={url} target="_blank" rel="noreferrer">{words(k)}</a>)}
        {!Object.keys(open.documentLinks ?? {}).length && <span className="mute">No links (compliance only) or no documents.</span>}</div>
      <p className="mute">A review is not a title search, survey or legal opinion. Its limits are shown to buyers next to “Documents reviewed”.</p>
    </Panel>}
  </>;
}

/* ------------------------------------------------------------------ listing moderation */

function Moderation() {
  const [view, setView] = useState("pending"), [cc, setCc] = useState(""), [d, setD] = useState<any>(null), [open, setOpen] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_re_moderation", { view, countryCode: cc || undefined }).then(setD).catch(() => setD({ listings: [], reports: [] }));
  useEffect(() => { setD(null); load(); }, [view, cc]);
  const act = async (id: string, action: string) => {
    const need = ["reject", "suspend"].includes(action);
    const note = need ? reasonFor(`${words(action)}: tell the seller what to fix.`) : prompt(`${words(action)}? Optional note:`) ?? "";
    if (need && !note) return;
    if (await run("admin_re_moderate", { id, action, note }, "Done.")) { setOpen(null); load(); }
  };
  return <>
    <Msg />
    <div className="row"><select value={view} onChange={(e) => setView(e.target.value)}><option value="pending">Waiting review</option><option value="flagged">Flagged by checks</option><option value="reports">Buyer reports</option></select><Cc cc={cc} set={setCc} /></div>
    {!d ? <div className="empty">Loading…</div> : view === "reports" ? <Panel title="Open reports">
      <Table<any> rows={d.reports ?? []} empty="No open reports." cols={[
        { h: "Listing", r: (r) => r.listingTitle ?? r.listingId }, { h: "Reason", r: (r) => words(r.reason) }, { h: "Note", r: (r) => r.note || "—" }, { h: "When", r: (r) => when(r.atMs) },
        { h: "", r: (r) => <div className="row"><button className="btn sm out" onClick={() => callAdmin("admin_re_listing", { id: r.listingId }).then(setOpen)}>Open listing</button>
          <button className="btn sm out" disabled={busy} onClick={async () => { const o = prompt("Outcome (audit log):"); if (o && await run("admin_re_reportClose", { id: r.id, outcome: o }, "Closed.")) load(); }}>Close</button></div> }]} />
    </Panel> : <Panel title={`Listings (${d.listings?.length ?? 0})`}>
      <Table<any> rows={d.listings ?? []} onRow={(r) => callAdmin("admin_re_listing", { id: r.id }).then(setOpen)} empty="Nothing waiting." cols={[
        { h: "Property", r: (r) => <>{r.title}<div className="mute">{r.categoryLabel} · {words(r.purpose)} · {r.town ?? "—"}</div></> }, { h: "Price", r: (r) => r.priceText },
        { h: "Seller", r: (r) => <>{r.seller?.name}{r.seller?.verified && <Pill tone="info">verified</Pill>}</> }, { h: "Photos", r: (r) => r.photoCount },
        { h: "Flags", r: (r) => (r.flags ?? []).length ? <Pill tone="warn">{(r.flags ?? []).map((f: any) => words(f.type ?? f)).join(", ")}</Pill> : "—" }, { h: "Status", r: (r) => <S s={r.status} /> }]} />
    </Panel>}
    {open && <Panel title={`Listing: ${open.listing.title}`} right={<div className="row">
      {open.listing.status === "PENDING_REVIEW" && <button className="btn sm" disabled={busy} onClick={() => act(open.listing.id, "approve")}>Approve</button>}
      {["PENDING_REVIEW", "ACTIVE", "PAUSED"].includes(open.listing.status) && <button className="btn sm out danger" disabled={busy} onClick={() => act(open.listing.id, "reject")}>Send back</button>}
      {open.listing.status === "ACTIVE" && <button className="btn sm out danger" disabled={busy} onClick={() => act(open.listing.id, "suspend")}>Suspend</button>}
      {open.listing.status === "SUSPENDED" && <button className="btn sm" disabled={busy} onClick={() => act(open.listing.id, "reinstate")}>Reinstate</button>}
      {(open.listing.flags ?? []).length > 0 && <button className="btn sm out" disabled={busy} onClick={() => act(open.listing.id, "clear_flags")}>Clear flags</button>}
      <button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      <div className="row"><S s={open.listing.status} /><Pill tone="grey">{open.card.categoryLabel}</Pill><Pill tone="grey">{open.card.priceText}</Pill><Pill tone={open.docStatus.reviewed ? "ok" : "grey"}>{open.docStatus.label}</Pill>
        <Pill tone={open.card.pinned ? "info" : "grey"}>{open.card.pinned ? "Exact map pin (verified seller)" : open.card.gps ? "Approximate area on the map" : "No map location"}</Pill>
        {open.card.gps && <a className="btn sm out" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${open.card.gps.lat}&mlon=${open.card.gps.lng}#map=${open.card.pinned ? 18 : 14}/${open.card.gps.lat}/${open.card.gps.lng}`}>View on map</a>}</div>
      <div className="row">{(open.card.photos ?? []).map((u: string | null, i: number) => <ListingPhoto key={u ?? i} url={u} n={i + 1} />)}
        {!(open.card.photos ?? []).length && <div className="banner err">No photos on this listing. Send it back so the seller can add them.</div>}
        {open.card.videoUrl && <a className="btn sm out" href={open.card.videoUrl} target="_blank" rel="noreferrer">Walk-around video</a>}</div>
      <p style={{ whiteSpace: "pre-wrap" }}>{open.listing.description}</p>
      {(open.listing.flags ?? []).length > 0 && <div className="banner err">Automatic checks: {(open.listing.flags ?? []).map((f: any) => `${words(f.type ?? f)}${f.detail ? ` (${f.detail})` : ""}`).join(" · ")}</div>}
      <h4>Offers</h4>
      <Table<any> rows={open.offers ?? []} empty="No offers." cols={[{ h: "Buyer", r: (r) => r.buyerName }, { h: "Amount", r: (r) => km(r.amountMinor, open.listing.currency) }, { h: "Status", r: (r) => <S s={r.status} /> }, { h: "When", r: (r) => when(r.createdAtMs) }]} />
      <h4>Reports</h4>
      <Table<any> rows={open.reports ?? []} empty="No reports." cols={[{ h: "Reason", r: (r) => words(r.reason) }, { h: "Note", r: (r) => r.note || "—" }, { h: "Status", r: (r) => <S s={r.status} /> }]} />
    </Panel>}
  </>;
}

/** A listing photo in review. One that can't load says so (never a blank box) and can be tried again. */
function ListingPhoto({ url, n }: { url: string | null; n: number }) {
  const [failed, setFailed] = useState(!url);
  const box = { width: 120, height: 90, objectFit: "contain" as const, background: "#f4f4f6", borderRadius: 8 };
  if (failed || !url) return <button type="button" className="btn sm out" style={{ ...box, whiteSpace: "normal" }} disabled={!url} onClick={() => setFailed(false)}>Photo {n} didn't load{url ? ". Retry" : ""}</button>;
  return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={`Photo ${n}`} onError={() => setFailed(true)} style={box} /></a>;
}

/* ------------------------------------------------------------------ transactions, escrow decisions, bank payments */

function Transactions() {
  const { admin } = useSession();
  const [st, setSt] = useState("AWAITING_APPROVAL"), [cc, setCc] = useState(""), [d, setD] = useState<any>(null), [open, setOpen] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_re_txns", { status: st, countryCode: cc || undefined }).then(setD).catch(() => setD({ txns: [] }));
  useEffect(() => { setD(null); load(); }, [st, cc]);
  const view = (id: string) => callAdmin("admin_re_txn", { id }).then(setOpen).catch((e) => alert(e.message));
  const finance = ["finance", "super_admin"].includes(admin?.role ?? "");
  const t = open?.txn;
  const after = () => { view(t.id); load(); };
  const propose = async (outcome: "RELEASE" | "PARTIAL" | "REFUND") => {
    let refundMinor: number | undefined;
    if (outcome === "PARTIAL") { const v = prompt(`Refund how much to the buyer (${t.currency})? The rest is released to the seller less commission.`); if (!v) return; refundMinor = Math.round(Number(v) * 100); if (!(refundMinor > 0)) return; }
    const note = reasonFor(`Propose ${words(outcome)}. A different finance user must confirm before any money moves.`, 10);
    if (note && await run("admin_re_decide", { txnId: t.id, outcome, refundMinor, note }, "Proposed. Waiting for a second approval.")) after();
  };
  const confirmDecision = async () => {
    const typed = prompt(`Type ${t.decision.outcome} to confirm. This moves money: ${words(t.decision.outcome)}${t.decision.refundMinor ? ` (refund ${km(t.decision.refundMinor, t.currency)})` : ""}.`);
    if (typed && await run("admin_re_decideConfirm", { txnId: t.id, confirm: typed }, "Confirmed. Money moved as decided.")) after();
  };
  return <>
    <Msg />
    <Panel title={`Transactions (${d?.txns?.length ?? "…"})`} right={<div className="row"><Cc cc={cc} set={setCc} />
      <select value={st} onChange={(e) => setSt(e.target.value)}>{["AWAITING_APPROVAL", "ALL", "AGREED", "RESERVED", "PART_PAID", "FULLY_PAID", "COMPLETION_PENDING", "BUYER_CONFIRMED", "RELEASE_ELIGIBLE", "DISPUTED", "ACTIVE_TENANCY", "SETTLED", "PARTLY_REFUNDED", "REFUNDED", "CANCELLED", "ENDED"].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select></div>}>
      {!d ? <div className="empty">Loading…</div> : <Table<any> rows={d.txns ?? []} onRow={(r) => view(r.id)} empty="No transactions." cols={[
        { h: "No.", r: (r) => <>{r.number}<div className="mute">{words(r.kind)} · {r.countryCode}</div></> }, { h: "Property", r: (r) => r.title }, { h: "Parties", r: (r) => <>{r.buyerName}<div className="mute">seller {r.sellerName}</div></> },
        { h: "Price / received", r: (r) => <>{r.priceText}<div className="mute">{r.receivedText} ({r.pct}%)</div></> },
        { h: "Decision", r: (r) => r.decision ? <Pill tone={r.decision.confirmedAtMs ? "ok" : "fund"}>{words(r.decision.outcome)}{r.decision.confirmedAtMs ? " ✓" : " · needs 2nd"}</Pill> : "—" },
        { h: "Status", r: (r) => <>{r.hold && <Pill tone="warn">hold</Pill>}<S s={r.status} /></> }]} />}
    </Panel>
    {t && <Panel title={`Transaction ${t.number}: ${t.listingTitle}`} right={<div className="row">
      {finance && !t.decision && ["RELEASE_ELIGIBLE", "BUYER_CONFIRMED"].includes(t.status) && <button className="btn sm" disabled={busy} onClick={() => propose("RELEASE")}>Propose release</button>}
      {finance && !t.decision && ["RELEASE_ELIGIBLE", "BUYER_CONFIRMED", "DISPUTED", "FULLY_PAID", "COMPLETION_PENDING"].includes(t.status) && <button className="btn sm out" disabled={busy} onClick={() => propose("PARTIAL")}>Propose partial</button>}
      {finance && !t.decision && !["SETTLED", "REFUNDED", "CANCELLED", "ENDED", "PARTLY_REFUNDED"].includes(t.status) && <button className="btn sm out danger" disabled={busy} onClick={() => propose("REFUND")}>Propose refund</button>}
      {finance && t.decision && !t.decision.confirmedAtMs && <>
        <button className="btn sm" disabled={busy || t.decision.by === admin?.uid} title={t.decision.by === admin?.uid ? "You proposed this; another finance user must confirm." : ""} onClick={confirmDecision}>Confirm {words(t.decision.outcome)}</button>
        <button className="btn sm out" disabled={busy} onClick={async () => { const n = reasonFor("Withdraw this proposed decision?"); if (n && await run("admin_re_decideCancel", { txnId: t.id, note: n }, "Withdrawn.")) after(); }}>Withdraw</button></>}
      <button className="btn sm out" disabled={busy} onClick={async () => { const h = t.hold ? null : reasonFor("Put this transaction on hold (nothing can be released)?"); if ((t.hold || h) && await run("admin_re_hold", { id: t.id, hold: h }, t.hold ? "Hold lifted." : "On hold.")) after(); }}>{t.hold ? "Lift hold" : "Hold"}</button>
      {finance && <button className="btn sm out" disabled={busy} onClick={async () => {
        const amt = prompt(`Bank transfer received for this transaction: amount (${t.currency})?`); if (!amt) return;
        const ref = prompt("Bank reference (as on the statement):"); if (!ref) return;
        if (await run("admin_re_bankRecord", { txnId: t.id, amountMinor: Math.round(Number(amt) * 100), bankRef: ref, purpose: "PROPERTY" }, "Recorded. A different finance user must confirm it against the statement.")) after(); }}>Record bank payment</button>}
      <button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      <div className="row"><S s={t.status} />{t.hold && <Pill tone="warn">on hold: {t.hold}</Pill>}<Pill tone="grey">{words(t.kind)}</Pill>
        <Pill tone="info">ledger balance {km(open.ledgerTotals.balance, t.currency)}</Pill><Pill tone="grey">held {km(open.ledgerTotals.held, t.currency)} · released {km(open.ledgerTotals.released, t.currency)} · refunded {km(open.ledgerTotals.refunded, t.currency)}</Pill></div>
      {t.decision && <div className={`banner ${t.decision.confirmedAtMs ? "ok" : ""}`}>Decision: <b>{words(t.decision.outcome)}</b>{t.decision.refundMinor ? ` · refund ${km(t.decision.refundMinor, t.currency)}` : ""} — “{t.decision.note}” · proposed {when(t.decision.atMs)}
        {t.decision.confirmedAtMs ? ` · confirmed ${when(t.decision.confirmedAtMs)}` : " · waiting for a second finance approval"}</div>}
      {(t.releaseBlockers ?? []).length > 0 && <div className="banner err">Before release: {(t.releaseBlockers ?? []).map((k: string) => open.releaseHelp?.[k] ?? words(k)).join(" · ")}</div>}
      <div className="grid2">
        {[["Price", km(t.priceMinor, t.currency)], ["Received", km(t.receivedMinor, t.currency)], ["Services received", km(t.servicesReceivedMinor, t.currency)], ["Deposit held", km(t.depositHeldMinor, t.currency)],
          ["Commission", `${t.commission?.pct ?? "—"}%${t.commission?.fixedMinor ? ` + ${km(t.commission.fixedMinor, t.currency)}` : ""}`], ["Partner / referrer share", `${t.commission?.growthPartnerPct ?? 0}% / ${t.commission?.buyerReferrerPct ?? 0}%`],
          ["Escrow", t.escrow?.partnerName ? `${t.escrow.partnerName} (${t.escrow.arrangementRef})` : "—"], ["Buyer agreed", when(t.buyerAgreedAtMs)], ["Buyer confirmed", when(t.buyerConfirmedAtMs)],
          ["Settlement", t.settlement ? `seller ${km(t.settlement.sellerNetTotalMinor ?? t.settlement.sellerNetMinor, t.currency)} · commission ${km(t.settlement.commissionMinor, t.currency)} · refund ${km(t.settlement.refundMinor, t.currency)}` : "—"]]
          .map(([k, v]) => <div key={k}><div className="mute">{k}</div>{v}</div>)}
      </div>
      <h4>Payments</h4>
      <Table<any> rows={(open.payments ?? []).map((p: any) => ({ id: p.ref, ...p }))} empty="No payments." cols={[
        { h: "Reference", r: (r) => <>{r.ref}<div className="mute">{words(r.method ?? "mobile money")} · {r.network ?? ""}</div></> }, { h: "Purpose", r: (r) => words(r.purpose) },
        { h: "Amount", r: (r) => km(r.amountMinor, t.currency) }, { h: "Applied / excess", r: (r) => `${km(r.appliedMinor ?? 0, t.currency)} / ${km(r.excessMinor ?? 0, t.currency)}` },
        { h: "When", r: (r) => when(r.createdAtMs) }, { h: "Status", r: (r) => <S s={r.status} /> },
        { h: "", r: (r) => r.status === "PENDING" ? <button className="btn sm out" disabled={busy} onClick={async () => { if (await run("admin_re_paymentCheck", { txnId: t.id, ref: r.ref }, "Checked with the provider.")) after(); }}>Check status</button>
          : r.status === "AWAITING_CONFIRMATION" && finance ? <button className="btn sm" disabled={busy || r.recordedBy === admin?.uid} onClick={async () => { if (confirm(`Confirm bank payment ${r.ref} for ${km(r.amountMinor, t.currency)} matches the bank statement?`) && await run("admin_re_bankConfirm", { txnId: t.id, ref: r.ref }, "Confirmed and credited.")) after(); }}>Confirm (2nd)</button> : null }]} />
      <h4>Escrow ledger</h4>
      <Table<any> rows={(open.ledger ?? []).map((e: any) => ({ ...e, id: e.id }))} empty="No ledger entries." cols={[
        { h: "Type", r: (r) => <S s={r.type} /> }, { h: "Leg", r: (r) => `${words(r.leg)} · ${words(r.party)}` }, { h: "Amount", r: (r) => km(r.amountNgwee, t.currency) }, { h: "Ref", r: (r) => r.ref ?? "—" }, { h: "When", r: (r) => when(r.at) }]} />
      <h4>Timeline</h4>
      <Table<any> rows={(open.timeline ?? []).map((e: any, i: number) => ({ id: String(i), ...e }))} cols={[{ h: "Event", r: (r) => words(r.event) }, { h: "By", r: (r) => String(r.by ?? "—").slice(0, 14) }, { h: "Note", r: (r) => r.note ?? "—" }, { h: "When", r: (r) => when(r.atMs) }]} />
      {open.agreement && <><h4>Agreement v{open.agreement.version}</h4><ul>{(open.agreement.lines ?? []).map((l: any, i: number) => <li key={i}>{typeof l === "string" ? l : `${l.label ?? l.k ?? ""} ${l.value ?? l.v ?? ""}`}</li>)}</ul></>}
    </Panel>}
  </>;
}

/* ------------------------------------------------------------------ disputes */

function Disputes() {
  const [st, setSt] = useState("OPEN"), [cc, setCc] = useState(""), [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_re_disputes", { status: st, countryCode: cc || undefined }).then(setD).catch(() => setD({ disputes: [] }));
  useEffect(() => { setD(null); load(); }, [st, cc]);
  const act = async (id: string, action: string) => {
    const note = action === "resume" ? reasonFor("Resume the transaction: record what both sides agreed.", 10) : prompt(action === "message" ? "Message to both sides:" : "Investigation note (internal):");
    if (note && await run("admin_re_disputeAction", { disputeId: id, action, note }, "Saved.")) load();
  };
  return <>
    <Msg />
    <div className="banner">Decide the money from Transactions (propose release, partial or refund; a second finance user confirms). Money stays frozen while a case is open.</div>
    <Panel title={`Disputes (${d?.disputes?.length ?? "…"})`} right={<div className="row"><Cc cc={cc} set={setCc} />
      <select value={st} onChange={(e) => setSt(e.target.value)}>{["OPEN", "INVESTIGATING", "DECISION_PENDING", "RESOLVED", "ALL"].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select></div>}>
      {!d ? <div className="empty">Loading…</div> : <Table<any> rows={d.disputes ?? []} empty="No disputes." cols={[
        { h: "Property", r: (r) => <>{r.listingTitle}<div className="mute">{words(r.kind)} · {r.txnId}</div></> }, { h: "Opened by", r: (r) => words(r.openedBy) },
        { h: "Reason", r: (r) => <>{words(r.reason)}<div className="mute" style={{ maxWidth: 360 }}>{r.detail}</div></> }, { h: "Held", r: (r) => km(r.heldMinor, r.currency) },
        { h: "Evidence", r: (r) => (r.evidenceLinks ?? []).map((u: string, i: number) => <a key={i} href={u} target="_blank" rel="noreferrer">#{i + 1} </a>) },
        { h: "Replies", r: (r) => (r.responses ?? r.messages ?? []).length }, { h: "Status", r: (r) => <S s={r.status} /> },
        { h: "", r: (r) => ["OPEN", "INVESTIGATING", "DECISION_PENDING"].includes(r.status) ? <div className="row">
          <button className="btn sm out" disabled={busy} onClick={() => act(r.id, "investigate")}>Note</button><button className="btn sm out" disabled={busy} onClick={() => act(r.id, "message")}>Message</button>
          <button className="btn sm out" disabled={busy} onClick={() => act(r.id, "resume")}>Resume</button></div> : null }]} />}
    </Panel>
  </>;
}

/* ------------------------------------------------------------------ rentals */

function Rentals() {
  const [cc, setCc] = useState(""), [d, setD] = useState<any>(null);
  useEffect(() => { setD(null); callAdmin("admin_re_rentals", { countryCode: cc || undefined }).then(setD).catch(() => setD({ applications: [], tenancies: [] })); }, [cc]);
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <div className="row" style={{ justifyContent: "flex-end" }}>Country <Cc cc={cc} set={setCc} /></div>
    <Panel title={`Tenancies (${d.tenancies?.length ?? 0})`}>
      <Table<any> rows={d.tenancies ?? []} empty="No tenancies." cols={[
        { h: "Property", r: (r) => <>{r.title}<div className="mute">{r.number}</div></> }, { h: "Tenant / landlord", r: (r) => <>{r.buyerName}<div className="mute">{r.sellerName}</div></> },
        { h: "Rent", r: (r) => km(r.rentMinor, r.currency) }, { h: "Deposit held", r: (r) => km(r.depositHeldMinor, r.currency) }, { h: "Months paid", r: (r) => (r.rentPaidMonths ?? []).length },
        { h: "Ends", r: (r) => when(r.tenancyEndsAtMs) }, { h: "Status", r: (r) => <S s={r.status} /> }]} />
    </Panel>
    <Panel title={`Applications (${d.applications?.length ?? 0})`}>
      <Table<any> rows={d.applications ?? []} empty="No applications." cols={[
        { h: "Property", r: (r) => r.listingTitle }, { h: "Applicant", r: (r) => <>{r.name}<div className="mute">{r.employment || "—"}</div></> }, { h: "Months", r: (r) => r.months },
        { h: "Move in", r: (r) => when(r.moveInMs) }, { h: "Documents", r: (r) => r.docPaths }, { h: "Status", r: (r) => <S s={r.status} /> }]} />
      <p className="mute">Applicants consented to the landlord seeing their application. Documents are visible to the landlord's review only, not here.</p>
    </Panel>
  </>;
}

/* ------------------------------------------------------------------ third-party payables */

function Payables() {
  const [st, setSt] = useState("OWED"), [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_re_payables", { status: st }).then(setD).catch(() => setD({ payables: [], error: true }));
  useEffect(() => { setD(null); load(); }, [st]);
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <Msg />
    <Panel title="Third-party service payables" right={<select value={st} onChange={(e) => setSt(e.target.value)}>{["OWED", "PAID"].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select>}>
      {d.error && <div className="banner err">Finance only.</div>}
      <Table<any> rows={d.payables ?? []} empty="Nothing owed." cols={[
        { h: "Provider", r: (r) => r.provider ?? r.name }, { h: "Service", r: (r) => r.label }, { h: "Transaction", r: (r) => r.txnId }, { h: "Amount", r: (r) => km(r.amountMinor, r.currency) },
        { h: "Status", r: (r) => <S s={r.status} /> },
        { h: "", r: (r) => r.status === "OWED" ? <button className="btn sm" disabled={busy} onClick={async () => { const ref = prompt("Payment reference (bank or mobile money):"); if (ref && await run("admin_re_payablePaid", { id: r.id, ref }, "Marked paid.")) load(); }}>Mark paid</button> : r.paidRef ?? null }]} />
    </Panel>
  </>;
}

/* ------------------------------------------------------------------ fees, commission, countries (versioned, maker-checker) */

function Settings() {
  const { admin } = useSession();
  const role = admin?.role ?? "";
  const canDraft = ["super_admin", "finance"].includes(role), sa = role === "super_admin";
  const [d, setD] = useState<any>(null), [c, setC] = useState<any>(null), [cc, setCc] = useState("ZM");
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_re_config", {}).then((r: any) => { setD(r); setC(structuredClone(r.config)); }).catch(() => setD({ error: true }));
  useEffect(() => { load(); }, []);
  if (!d) return <div className="empty">Loading…</div>;
  if (d.error || !c) return <div className="empty">You don't have access to the Real Estate settings.</div>;
  const def = d.defaults?.countries?.ZM ?? {};
  const country = c.countries?.[cc] ?? structuredClone({ ...def, enabled: false, paymentsEnabled: false });
  const was = d.config.countries?.[cc] ?? {};
  const set = (path: string, v: any) => {
    const next = structuredClone(country); const ks = path.split("."); let o = next; ks.slice(0, -1).forEach((k) => { o[k] = o[k] ?? {}; o = o[k]; }); o[ks[ks.length - 1]] = v;
    if (path === "enabled" && !v) next.paymentsEnabled = false;
    setC({ ...c, countries: { ...c.countries, [cc]: next } });
  };
  const get = (path: string) => path.split(".").reduce((o: any, k) => o?.[k], country);
  const N = (label: string, path: string, opts: { money?: boolean; help?: string; step?: number } = {}) => <Field label={label} help={opts.help}>
    <input type="number" step={opts.step ?? (opts.money ? 0.01 : 1)} disabled={!canDraft} value={opts.money ? (Number(get(path) ?? 0) / 100) : Number(get(path) ?? 0)}
      onChange={(e) => set(path, opts.money ? Math.round(Number(e.target.value || 0) * 100) : Number(e.target.value || 0))} /></Field>;
  const draft = async () => { const note = reasonFor("Create a draft? Nothing changes until a Super Admin approves it."); if (note && await run("admin_re_configDraft", { config: c, note }, sa ? "Draft created. Approve it below to make it live." : "Draft created. A Super Admin approves it.")) load(); };
  // Escrow or payment changes stay two-person (a different Super Admin approves); everything else one Super Admin can approve.
  const money = (x: any) => x.changes.some((s: string) => /paymentsEnabled: false → true|\.escrow/.test(s) || (/^countries\.[A-Z]{2}: — →/.test(s) && /"paymentsEnabled":true|"confirmed":true/.test(s)));
  const activate = async (on: boolean) => {
    if (on) { const t = prompt(`Open Real Estate in ${cc}? Listings and property discovery become available in the app there (payments stay as they are).\nType TURN ON to confirm:`); if (!t) return;
      if (await run("admin_re_activate", { countryCode: cc, enabled: true, confirm: t }, `Real Estate is now open in ${cc}.`)) load(); }
    else if (confirm(`Close Real Estate in ${cc}? It disappears from the app there and property payments are switched off.`) && await run("admin_re_activate", { countryCode: cc, enabled: false }, `Real Estate closed in ${cc}.`)) load();
  };
  const approve = async (x: any) => {
    const needs = [x.changes.some((s: string) => /\.enabled: false → true/.test(s)) && "TURN ON", x.changes.some((s: string) => /escrow\.confirmed: false → true/.test(s)) && "ESCROW CONFIRMED",
      x.changes.some((s: string) => /paymentsEnabled: false → true/.test(s)) && "ENABLE PAYMENTS"].filter(Boolean) as string[];
    if (!needs.length && x.changes.some((s: string) => /^countries\.[A-Z]{2}: — →/.test(s) && /"(enabled|paymentsEnabled)":true|"confirmed":true/.test(s))) needs.push("TURN ON");
    let confirmText = "";
    if (needs.length) { const t = prompt(`This draft needs typed confirmation: ${needs.join(", ")}.\n${needs.includes("ESCROW CONFIRMED") ? "Only confirm escrow once the authorised arrangement and legal requirements are confirmed for this market.\n" : ""}Type exactly (comma-separated):`); if (!t) return; confirmText = t; }
    else if (!confirm(`Approve draft with ${x.changes.length} change(s)?`)) return;
    if (await run("admin_re_configApprove", { id: x.id, confirm: confirmText }, "Approved: new version live.")) load();
  };
  const ex = d.examples?.[cc];
  return <>
    <Msg />
    <Panel title={`Real Estate in the app · ${cc}`}>
      <div className="row" style={{ alignItems: "center" }}>
        {was.enabled ? <Pill tone="ok">Open · listings and discovery live in the app</Pill> : <Pill tone="warn">Off · hidden in the app</Pill>}
        {was.paymentsEnabled ? <Pill tone="ok">Payments on</Pill> : <Pill tone="grey">Payments off</Pill>}
        {sa ? (was.enabled ? <button className="btn sm out" disabled={busy} onClick={() => activate(false)}>Close Real Estate in {cc}</button>
          : <button className="btn sm" disabled={busy} onClick={() => activate(true)}>Activate Real Estate in {cc}</button>)
          : <span className="mute">Only a Super Admin can activate Real Estate.</span>}
      </div>
      <p className="mute">One Super Admin can activate Real Estate and approve feature changes on their own. Recording the escrow arrangement and switching on property payments still need a second, different Super Admin.</p>
    </Panel>
    <Panel title="Drafts waiting approval">
      <Table<any> rows={(d.drafts ?? []).filter((x: any) => x.status === "PENDING")} empty="No pending drafts." cols={[
        { h: "Changes", r: (r) => <ul style={{ margin: 0 }}>{r.changes.slice(0, 12).map((s: string, i: number) => <li key={i}><code>{s}</code></li>)}{r.changes.length > 12 && <li>…and {r.changes.length - 12} more</li>}</ul> },
        { h: "Note", r: (r) => r.note || "—" }, { h: "By", r: (r) => String(r.by).slice(0, 12) }, { h: "When", r: (r) => when(r.createdAtMs) },
        { h: "", r: (r) => <div className="row">{sa && <button className="btn sm" disabled={busy || (r.by === admin?.uid && money(r))} title={r.by === admin?.uid && money(r) ? "Escrow and payment changes need a different Super Admin." : ""} onClick={() => approve(r)}>Approve</button>}
          {canDraft && <button className="btn sm out" disabled={busy} onClick={async () => { const n = prompt("Reject reason:"); if (n && await run("admin_re_configReject", { id: r.id, note: n }, "Rejected.")) load(); }}>Reject</button>}</div> }]} />
    </Panel>
    <Panel title={`Country: ${cc} (live version ${d.config.version ?? 0})`} right={<div className="row">
      <select value={cc} onChange={(e) => setCc(e.target.value)}>{[...new Set([...Object.keys(c.countries ?? {}), "ZM"])].map((k) => <option key={k} value={k}>{k}</option>)}</select>
      {canDraft && <button className="btn sm out" onClick={() => { const k = prompt("Country code (2 letters):")?.trim().toUpperCase(); if (k && /^[A-Z]{2}$/.test(k)) { setC({ ...c, countries: { ...c.countries, [k]: structuredClone({ ...def, enabled: false, paymentsEnabled: false, docTypes: [] }) } }); setCc(k); } }}>Add country</button>}
      {canDraft ? <button className="btn sm" disabled={busy} onClick={draft}>Save as draft</button> : <span className="mute">Finance or Super Admin can draft changes.</span>}</div>}>
      <h4>Switches</h4>
      <div className="row">
        <label className="check"><input type="checkbox" checked={!!country.enabled} disabled={!canDraft} onChange={(e) => set("enabled", e.target.checked)} /> Real Estate open (listings and discovery) {was.enabled ? "" : "· currently off"}</label>
        <label className="check"><input type="checkbox" checked={!!country.paymentsEnabled} disabled={!canDraft || !country.enabled || !country.escrow?.confirmed} onChange={(e) => set("paymentsEnabled", e.target.checked)} /> Take property payments into escrow {was.paymentsEnabled ? "" : "· currently off"}</label>
      </div>
      <h4>Escrow arrangement (authorised financial partner)</h4>
      <div className="grid2">
        <Field label="Partner (bank / licensed escrow provider)"><input disabled={!canDraft} value={country.escrow?.partnerName ?? ""} onChange={(e) => set("escrow.partnerName", e.target.value)} /></Field>
        <Field label="Arrangement reference" help="Agreement or licence reference."><input disabled={!canDraft} value={country.escrow?.arrangementRef ?? ""} onChange={(e) => set("escrow.arrangementRef", e.target.value)} /></Field>
      </div>
      <label className="check"><input type="checkbox" checked={!!country.escrow?.confirmed} disabled={!canDraft || !!was.escrow?.confirmed} onChange={(e) => set("escrow.confirmed", e.target.checked)} /> The authorised escrow arrangement and the legal requirements for this market are confirmed
        {was.escrow?.confirmed && <span className="mute"> · confirmed {when(was.escrow.confirmedAtMs)}</span>}</label>
      <p className="mute">Holding money in an ordinary platform wallet is not treated as escrow. Payments can't be switched on until this is confirmed, and the approver must type ESCROW CONFIRMED.</p>
      <h4>Fees</h4>
      <div className="grid2">
        {N("Listing fee · sale", "listingFee.saleMinor", { money: true })}{N("Days live · sale", "listingFee.saleDays")}
        {N("Listing fee · rent", "listingFee.rentMinor", { money: true })}{N("Days live · rent", "listingFee.rentDays")}
        {N("Renewal · sale", "listingFee.renewalSaleMinor", { money: true })}{N("Renewal · rent", "listingFee.renewalRentMinor", { money: true })}
        {N("Featured fee", "featured.feeMinor", { money: true })}{N("Featured days", "featured.days")}
        {N("Verified tick · individual / year", "verified.individualMinor", { money: true })}{N("Verified tick · company / year", "verified.corporateMinor", { money: true })}
        {N("Tick grace days", "verified.graceDays")}{N("Listing fee promotion (%)", "listingFee.promoPct", { help: "Discount on listing fees, e.g. for a launch." })}
      </div>
      <h4>Commission and sharing</h4>
      <div className="grid2">
        {N("Sale commission (%)", "commission.salePct", { step: 0.1 })}{N("Sale fixed amount", "commission.saleFixedMinor", { money: true })}
        {N("Rental commission (%)", "commission.rentalPct", { step: 0.1 })}
        <Field label="Rental commission basis"><select disabled={!canDraft} value={country.commission?.rentalBasis ?? "FIRST_MONTH"} onChange={(e) => set("commission.rentalBasis", e.target.value)}><option value="FIRST_MONTH">first month's rent</option><option value="EACH_PAYMENT">each rent payment</option></select></Field>
        {N("Service commission (%)", "commission.servicePct", { step: 0.1 })}
        {N("Territory Partner share of commission (%)", "share.growthPartnerPct")}{N("Buyer's referrer share (%)", "share.buyerReferrerPct", { help: "Paid as Growth Network credits under its programme rules." })}
      </div>
      {ex && <p className="mute">Live example on a {km(250_000_000, cc === "ZM" ? "ZMW" : undefined)} sale: commission {km(ex.commissionMinor)} → SeloNaChipa {km(ex.platformMinor ?? ex.platformRetainedMinor)}, Territory Partner {km(ex.growthPartnerMinor)}, referrer {km(ex.buyerReferrerMinor)}.</p>}
      <h4>Payments and offers</h4>
      <div className="grid2">
        {N("Max per mobile money payment", "maxTxnMinor", { money: true, help: "Confirm the provider's per-transaction limit." })}{N("Max instalments", "maxInstalments")}
        {N("Grace days for a missed instalment", "graceDays")}{N("Missed instalments before cancellation", "missedToCancel")}{N("Max reservation days", "reservationMaxDays")}
        <Field label="Offer validity choices (hours)"><input disabled={!canDraft} value={(country.offerHours ?? []).join(", ")} onChange={(e) => set("offerHours", e.target.value.split(",").map((s) => Number(s.trim())).filter((n) => n > 0))} /></Field>
        <Field label="Area unit"><select disabled={!canDraft} value={country.areaUnit ?? "m2"} onChange={(e) => set("areaUnit", e.target.value)}><option value="m2">m²</option><option value="ft2">ft²</option></select></Field>
        <Field label="Land unit"><select disabled={!canDraft} value={country.landUnit ?? "acre"} onChange={(e) => set("landUnit", e.target.value)}>{["m2", "ha", "acre", "ft2"].map((u) => <option key={u} value={u}>{u}</option>)}</select></Field>
      </div>
    </Panel>
    <Panel title="Document registry (this country)" right={canDraft ? <button className="btn sm out" onClick={() => { const key = prompt("Key (lowercase, e.g. title_deed):")?.trim(); const name = key && prompt("Name shown to sellers:"); if (key && name && /^[a-z_]{2,40}$/.test(key)) set("docTypes", [...(country.docTypes ?? []), { key, name, scope: "PROPERTY", issuer: "", mandatory: false, appliesTo: "BOTH", entity: "BOTH", professional: false, expiryMonths: null, note: "" }]); }}>Add document type</button> : null}>
      <Table<any> rows={(country.docTypes ?? []).map((x: any, i: number) => ({ id: `${x.key}${i}`, i, ...x }))} empty="No document types — sellers can't be approved until compliance defines them." cols={[
        { h: "Document", r: (r) => <>{r.name}<div className="mute">{r.key}{r.issuer ? ` · ${r.issuer}` : ""}</div></> },
        { h: "For", r: (r) => <select disabled={!canDraft} value={r.scope} onChange={(e) => set("docTypes", country.docTypes.map((x: any, j: number) => j === r.i ? { ...x, scope: e.target.value } : x))}><option value="SELLER">seller verification</option><option value="PROPERTY">property</option></select> },
        { h: "Entity", r: (r) => <select disabled={!canDraft} value={r.entity} onChange={(e) => set("docTypes", country.docTypes.map((x: any, j: number) => j === r.i ? { ...x, entity: e.target.value } : x))}>{["BOTH", "INDIVIDUAL", "COMPANY"].map((v) => <option key={v} value={v}>{words(v)}</option>)}</select> },
        { h: "Required", r: (r) => <input type="checkbox" disabled={!canDraft} checked={!!r.mandatory} onChange={(e) => set("docTypes", country.docTypes.map((x: any, j: number) => j === r.i ? { ...x, mandatory: e.target.checked } : x))} /> },
        { h: "", r: (r) => canDraft ? <button className="btn sm out danger" onClick={() => set("docTypes", country.docTypes.filter((_: any, j: number) => j !== r.i))}>Remove</button> : null }]} />
    </Panel>
    <Panel title="Version history">
      <Table<any> rows={(d.history ?? []).map((v: any) => ({ id: String(v.version), ...v }))} empty="Only the defaults so far (everything off)." cols={[
        { h: "Version", r: (r) => r.version }, { h: "When", r: (r) => when(r.atMs) }, { h: "Drafted / approved", r: (r) => `${String(r.by ?? "—").slice(0, 10)} / ${String(r.approvedBy ?? "—").slice(0, 10)}` },
        { h: "Changes", r: (r) => <details><summary>{r.changes.length} change(s)</summary><ul>{r.changes.map((s: string, i: number) => <li key={i}><code>{s}</code></li>)}</ul></details> }, { h: "Note", r: (r) => r.note ?? "—" }]} />
      <p className="mute">Rollback: draft the previous version's values and approve it. Every version keeps the full before/after configuration.</p>
    </Panel>
  </>;
}

/* ------------------------------------------------------------------ reconciliation and reports */

function Reports() {
  const [cc, setCc] = useState(""), [kind, setKind] = useState("txns"), [days, setDays] = useState(30), [rec, setRec] = useState<any>(null), [rep, setRep] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const report = async () => { const r: any = await run("admin_re_report", { kind, countryCode: cc || undefined, fromMs: Date.now() - days * 86_400_000, toMs: Date.now() }, "Report ready."); if (r) setRep(r); };
  const reconcile = async () => { const r: any = await run("admin_re_reconcile", {}, "Reconciliation finished."); if (r) setRec(r); };
  return <>
    <Msg />
    <Panel title="Reports (CSV)" right={<div className="row"><Cc cc={cc} set={setCc} />
      <select value={kind} onChange={(e) => setKind(e.target.value)}>{[["txns", "Transactions"], ["charges", "Fees paid"], ["listings", "Listings"], ["sellers", "Sellers"]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <select value={days} onChange={(e) => setDays(Number(e.target.value))}>{[7, 30, 90, 365].map((n) => <option key={n} value={n}>last {n} days</option>)}</select>
      <button className="btn sm" disabled={busy} onClick={report}>Run</button></div>}>
      {rep ? <><Pill tone="info">{rep.rows} rows</Pill> <button className="btn sm out" onClick={() => download(`real-estate-${kind}-${cc || "all"}.csv`, rep.csv)}>Download CSV</button></>
        : <span className="mute">Amounts are in minor units of each row's currency; countries are never mixed in one total.</span>}
    </Panel>
    <Panel title="Reconciliation" right={<button className="btn sm" disabled={busy} onClick={reconcile}>Run now</button>}>
      <p className="mute">Checks each transaction's escrow ledger against confirmed receipts, that nothing paid out exceeds what was held, that closed transactions have no balance, and that every paid fee has a revenue record.</p>
      {rec && <>
        <div className="row"><Pill tone="info">{rec.checked} transactions · {rec.charges} fees checked</Pill><Pill tone={rec.ok ? "ok" : "red"}>{rec.issues.length} issues</Pill><span className="mute">{when(rec.atMs)}</span></div>
        <Table<any> rows={rec.issues.map((m: any, i: number) => ({ id: String(i), ...m }))} empty="Everything reconciles." cols={[{ h: "Record", r: (r) => r.id }, { h: "Issue", r: (r) => words(r.issue) }, { h: "Detail", r: (r) => r.detail }]} />
      </>}
    </Panel>
  </>;
}
