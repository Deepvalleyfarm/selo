import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { when } from "../lib/format";
import { useSession } from "../lib/session";
import { Kpi, Panel, Pill, Table, useAction } from "../lib/ui";

/**
 * Blue tick (paid Verified Seller badge). Sellers pay a non-refundable annual fee and submit enhanced KYC; compliance
 * vets within 1–7 days. The tick switches on only when an application here is approved. Every action calls an
 * admin_badge_* callable that checks the role and writes the audit log; document links expire after 10 minutes.
 */
const STATUSES = ["IN_REVIEW", "INFO_REQUIRED", "APPROVED", "REJECTED", "REVOKED", "PAYMENT_PENDING", "PAYMENT_FAILED", "DRAFT"];
const words = (s: unknown) => String(s ?? "—").replace(/_/g, " ").toLowerCase();
const tone = (s: string) => (s === "APPROVED" ? "ok" : s === "IN_REVIEW" ? "info" : ["INFO_REQUIRED", "PAYMENT_FAILED", "PAYMENT_PENDING"].includes(s) ? "warn" : ["REJECTED", "REVOKED"].includes(s) ? "red" : "grey") as "ok" | "info" | "warn" | "red" | "grey";
const DOCS: Record<string, string> = { idFront: "ID · front", idBack: "ID · back", selfie: "Selfie with ID", proofOfAddress: "Proof of address", registration: "Certificate of registration", businessLicence: "Licence / certificate", certificate: "Certificate" };
const day = (ms?: number | null) => (ms ? new Date(ms).toISOString().slice(0, 10) : "—");

export default function BlueTick() {
  const { admin } = useSession();
  const [st, setSt] = useState("IN_REVIEW"), [d, setD] = useState<any>(null), [open, setOpen] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_badge_queue", { status: st }).then(setD).catch((e) => setD({ rows: [], error: (e as Error).message }));
  useEffect(() => { setD(null); load(); }, [st]);
  const view = (uid: string) => callAdmin("admin_badge_get", { uid }).then(setOpen).catch((e) => alert((e as Error).message));
  const decide = async (decision: "APPROVE" | "REQUEST_INFO" | "REJECT") => {
    let reason = "";
    if (decision !== "APPROVE") {
      const r = prompt(decision === "REJECT" ? "Reject: the seller sees this reason. The fee is non-refundable.\n\nReason (at least 5 characters):" : "Ask for more information: the seller sees this and resubmits free.\n\nWhat's needed (at least 5 characters):");
      if (!r || r.trim().length < 5) return;
      reason = r.trim();
    } else if (!confirm("Approve and switch the blue tick on for this seller?")) return;
    if (await run("admin_badge_decide", { uid: open.application.uid, decision, reason }, decision === "APPROVE" ? "Approved. The blue tick is on." : "Saved and the seller was notified.")) { setOpen(null); load(); }
  };
  const revoke = async () => {
    const r = prompt("Remove this seller's blue tick (fraud, forged documents). The fee is not refunded.\n\nReason (at least 5 characters):");
    if (!r || r.trim().length < 5) return;
    if (await run("admin_badge_revoke", { uid: open.application.uid, reason: r.trim() }, "Blue tick removed.")) { setOpen(null); load(); }
  };
  const rows = (d?.rows ?? []).map((r: any) => ({ id: r.uid, ...r }));
  const a = open?.application;
  return <>
    <div className="banner">Sellers pay a <b>non-refundable</b> annual fee, then upload enhanced KYC. Vet within <b>7 days</b>. The blue tick switches on only when you approve here.
      Until a Super Admin opens the paid tick in a country (below), sellers there keep the old NRC/TPIN tick.</div>
    <Msg />
    <div className="kpis">
      <Kpi label="Showing" value={rows.length} note={words(st)} />
      <Kpi label="Overdue (past 7 days)" value={rows.filter((r: any) => r.overdue).length} tone="wn" />
      <Kpi label="Duplicate-ID flags" value={rows.filter((r: any) => r.checks?.length).length} />
    </div>
    <Panel title="Applications" right={<select value={st} onChange={(e) => setSt(e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{words(s)}</option>)}</select>}>
      {d?.error ? <div className="empty">{d.error}</div> : !d ? <div className="empty">Loading…</div> :
        <Table<any> rows={rows} onRow={(r) => view(r.uid)} empty="No applications in this state." cols={[
          { h: "Seller", r: (r) => <>{r.legalName || r.storeName || r.uid.slice(0, 10)}<div className="mute">{r.tradingName || r.storeName} · {words(r.entity)} · {r.countryCode}</div></> },
          { h: "Submitted", r: (r) => when(r.submittedAtMs) },
          { h: "Vet by", r: (r) => r.reviewDueByMs ? <span className={r.overdue ? "red" : ""}>{day(r.reviewDueByMs)}{r.overdue ? " · overdue" : ""}</span> : "—" },
          { h: "Flags", r: (r) => r.checks?.length ? <Pill tone="warn">{r.checks.length}</Pill> : "—" },
          { h: "Tick until", r: (r) => day(r.tickUntilMs) },
          { h: "Status", r: (r) => <Pill tone={tone(r.status)}>{words(r.status)}</Pill> }]} />}
    </Panel>
    {a && <Panel title={`Application: ${a.legalName || a.uid}`} right={<div className="row">
      {a.status === "IN_REVIEW" && <>
        <button className="btn sm" disabled={busy} onClick={() => decide("APPROVE")}>Approve · tick on</button>
        <button className="btn sm out" disabled={busy} onClick={() => decide("REQUEST_INFO")}>Request info</button>
        <button className="btn sm out danger" disabled={busy} onClick={() => decide("REJECT")}>Reject</button></>}
      {open.seller?.blueTick?.untilMs > Date.now() && <button className="btn sm out danger" disabled={busy} onClick={revoke}>Remove tick</button>}
      <button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      <div className="grid2">
        <div>
          <h4>Identity</h4>
          <table className="kv"><tbody>
            <tr><td>Entity</td><td>{words(a.entity)}</td></tr>
            <tr><td>{a.entity === "BUSINESS" ? "Registered name" : "Legal name"}</td><td>{a.legalName}</td></tr>
            <tr><td>Trading name</td><td>{a.tradingName || "—"}</td></tr>
            <tr><td>ID</td><td>{words(a.idType)} · {open.idNumber ?? "—"}</td></tr>
            <tr><td>TPIN</td><td>{a.tpin || "—"}</td></tr>
            {a.entity === "BUSINESS" && <tr><td>Registration no.</td><td>{a.registrationNumber || "—"}</td></tr>}
            <tr><td>Address</td><td>{a.physicalAddress}, {a.town}</td></tr>
            <tr><td>Email</td><td>{a.email || "—"}</td></tr>
            <tr><td>Account</td><td>{open.seller?.storeName || open.seller?.name} · {open.seller?.msisdn} · KYC {words(open.seller?.kycStatus)}</td></tr>
            <tr><td>Licence</td><td>{a.licenceNotApplicable ? "Not applicable (seller's statement)" : a.licenceType || "—"}</td></tr>
            <tr><td>Fee</td><td>{a.paidCycle === a.cycle ? `Paid ${when(a.paidAtMs)} (cycle ${a.cycle}, non-refundable)` : "Not paid for this cycle"}</td></tr>
          </tbody></table>
          {(a.checks ?? []).map((c: string) => <div key={c} className="banner warn">{c}</div>)}
          {a.entity === "BUSINESS" && <><h4>Directors</h4>
            <Table<any> rows={(open.directors ?? []).map((x: any, i: number) => ({ id: String(i), ...x }))} empty="No directors listed." cols={[
              { h: "Name", r: (r) => r.name }, { h: "ID number", r: (r) => r.idNumber ?? "—" },
              { h: "ID copy", r: (r) => r.idDocUrl ? <a href={r.idDocUrl} target="_blank" rel="noreferrer">Open</a> : <span className="red">missing</span> }]} /></>}
        </div>
        <div>
          <h4>Documents (links expire in 10 minutes)</h4>
          <ul>{Object.entries(DOCS).map(([k, l]) => <li key={k}>{l}: {open.documentLinks?.[k] ? <a href={open.documentLinks[k]} target="_blank" rel="noreferrer">Open</a> : <span className="mute">not provided</span>}</li>)}</ul>
          <h4>History</h4>
          <ul>{(a.history ?? []).slice().reverse().map((h: any, i: number) => <li key={i}>{when(h.atMs)} · {words(h.status)} · {h.by}{h.note ? ` · ${h.note}` : ""}</li>)}</ul>
        </div>
      </div>
    </Panel>}
    <Conversion canStamp={admin?.role === "super_admin" || admin?.role === "compliance"} />
    {admin?.role === "super_admin" && <Settings />}
  </>;
}

function Settings() {
  const [cc, setCc] = useState("ZM"), [cur, setCur] = useState<any>(null);
  const [fee, setFee] = useState(""), [days, setDays] = useState("365"), [maxDays, setMaxDays] = useState("7"), [openIt, setOpenIt] = useState(false);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_badge_config", { countryCode: cc, read: true }).then((r: any) => {
    setCur(r.current); setFee(r.current.feeMinor ? String(r.current.feeMinor / 100) : ""); setDays(String(r.current.validityDays)); setMaxDays(String(r.current.reviewDaysMax)); setOpenIt(r.current.open);
  }).catch(() => setCur(null));
  useEffect(() => { if (/^[A-Z]{2}$/.test(cc)) load(); }, [cc]);
  const save = async () => {
    const feeMinor = Math.round(Number(fee) * 100);
    let confirmText: string | undefined;
    if (openIt && !cur?.open) {
      const t = prompt(`Open the paid blue tick in ${cc} at ${fee} a year?\n\nEvery seller in ${cc} then needs the paid tick; the old NRC/TPIN tick stops showing on their listings.\n\nType OPEN to confirm:`);
      if (t !== "OPEN") return;
      confirmText = "OPEN";
    }
    const r: any = await run("admin_badge_config", { countryCode: cc, open: openIt, feeMinor, validityDays: Number(days), reviewDaysMin: 1, reviewDaysMax: Number(maxDays), confirm: confirmText }, "Saved.");
    if (r) { if (r.legacyTicksCleared) alert(`${r.legacyTicksCleared} listings lost the old tick.`); load(); }
  };
  return <Panel title="Fee and switch per country (Super Admin)">
    <Msg />
    <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
      <label className="field"><span>Country</span><input style={{ width: 60 }} value={cc} onChange={(e) => setCc(e.target.value.toUpperCase().slice(0, 2))} /></label>
      <label className="field"><span>Annual fee (major units, e.g. kwacha)</span><input type="number" min="0" step="0.01" value={fee} onChange={(e) => setFee(e.target.value)} /></label>
      <label className="field"><span>Valid for (days)</span><input type="number" min="30" max="730" value={days} onChange={(e) => setDays(e.target.value)} /></label>
      <label className="field"><span>Vetting up to (days)</span><input type="number" min="1" max="30" value={maxDays} onChange={(e) => setMaxDays(e.target.value)} /></label>
      <label className="field"><span>Open for applications</span><input type="checkbox" checked={openIt} onChange={(e) => setOpenIt(e.target.checked)} /></label>
      <button className="btn" disabled={busy || (openIt && !(Number(fee) > 0))} onClick={save}>Save</button>
    </div>
    <p className="mute">Currently: {cur ? (cur.open ? `open · fee ${cur.feeMinor / 100} · ${cur.validityDays} days` : "closed (sellers keep the old NRC/TPIN tick)") : "—"}. The fee is non-refundable and shown to sellers before they pay.</p>
  </Panel>;
}

/** Verified vs unverified conversion, measured from listing counters. Observed, never promised. */
function Conversion({ canStamp }: { canStamp: boolean }) {
  const [cc, setCc] = useState("ZM"), [r, setR] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_badge_conversion", { countryCode: cc }).then(setR).catch((e) => setR({ error: (e as Error).message }));
  useEffect(() => { setR(null); load(); }, [cc]);
  const pct = (v?: number) => (v == null ? "—" : `${(v * 100).toFixed(2)}%`);
  const x = (v?: number | null) => (v == null ? "not enough data" : `${v}×`);
  const groups: [string, any][] = r && !r.error ? [["Verified (seller or agent)", r.verified], ["Not verified", r.unverified], ["Posted by verified agents", r.agentVerified], ["Posted by unverified agents", r.agentUnverified]] : [];
  return <Panel title="Conversion: verified vs not verified" right={<div className="row">
    <select value={cc} onChange={(e) => setCc(e.target.value)}>{["ZM", "MW", "TZ", "ZW", "BW", "MZ"].map((c) => <option key={c}>{c}</option>)}</select>
    {canStamp && <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_badge_stamp_agents", {}, "Older agent listings now show who posted them.")) load(); }}>Label older agent listings</button>}
  </div>}>
    <Msg />
    {r?.error ? <div className="empty">{r.error}</div> : !r ? <div className="empty">Loading…</div> : <>
      <div className="kpis">
        <Kpi label="Order rate lift" value={x(r.lift?.order)} note="verified ÷ not verified, per view" />
        <Kpi label="Add-to-cart lift" value={x(r.lift?.cart)} />
        <Kpi label="Enquiry lift" value={x(r.lift?.enquiry)} />
        <Kpi label="Ranking lift" value={r.verifiedRankBoost == null ? "—" : `+${Math.round(r.verifiedRankBoost * 100)}%`} note="platformConfig verifiedRankBoost" />
      </div>
      <Table<any> rows={groups.map(([name, g]) => ({ id: name, name, ...g }))} empty="No live listings." cols={[
        { h: "Listings", r: (g) => <>{g.name}<div className="mute">{g.listings} listings</div></> },
        { h: "Views", r: (g) => g.views.toLocaleString() },
        { h: "Detail taps", r: (g) => pct(g.tapRate) },
        { h: "Add to cart", r: (g) => pct(g.cartRate) },
        { h: "Enquiries", r: (g) => pct(g.enquiryRate) },
        { h: "Paid orders", r: (g) => pct(g.orderRate) }]} />
      <div className="mute">{r.note} Sample: {r.sample} live listings. Verified listings get a ranking lift in the feed and search; this table measures whether buyers convert better, it doesn't promise it.</div>
    </>}
  </Panel>;
}
