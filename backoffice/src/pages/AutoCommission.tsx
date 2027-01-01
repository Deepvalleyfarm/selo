import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { km, when } from "../lib/format";
import { useGeo } from "../lib/geo";
import { Panel, Pill, Table, useAction } from "../lib/ui";

/**
 * Automotive commission: SeloNaChipa's rate on car sales, car hire and car services, per country. The only screen that
 * changes them (functions/src/auto/commission.ts checks the role, the range and the confirmation, and keeps the history).
 */
const TITLE: Record<string, string> = { sales: "Car sales", hire: "Car hire", services: "Car services" };
const PAYEE: Record<string, string> = { sales: "Seller", hire: "Hire operator", services: "Provider" };
const words = (s: unknown) => String(s ?? "").replace(/_/g, " ").toLowerCase();

export default function AutoCommission() {
  const geo = useGeo();
  const [cc, setCc] = useState("ZM"), [d, setD] = useState<any>(null), [err, setErr] = useState("");
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_auto_commission", { countryCode: cc }).then((r: any) => { setD(r); setErr(""); }).catch((e) => setErr((e as Error).message));
  useEffect(() => { setD(null); load(); }, [cc]);
  if (err) return <div className="empty">{err}</div>;
  if (!d?.rates) return <div className="empty">Loading…</div>;
  const decide = async (id: string, decision: "approve" | "reject") => {
    const note = decision === "reject" ? prompt("Why is this rejected?") : null;
    if (decision === "reject" ? note === null : !confirm("Approve this rate? It applies to new quotations and bookings straight away.")) return;
    if (await run("admin_hire_policyDecide", { id, decision, note }, decision === "approve" ? "Approved. The new rate is in use." : "Rejected. The rate stays as it was.")) load();
  };
  return <>
    <Msg />
    <div className="banner"><div>SeloNaChipa's share comes out of what the seller, operator or provider receives. Customers never pay it on top. Partner and referrer shares come out of SeloNaChipa's share.
      A new rate applies to new offers, quotations and bookings only. <b>Tell sellers and operators before you raise a rate:</b> the Seller Terms promise at least 14 days' notice.</div></div>
    <div className="row" style={{ marginBottom: 10 }}>
      <label>Country <select value={cc} onChange={(e) => setCc(e.target.value)}>{d.countries.map((k: string) => <option key={k} value={k}>{geo.country(k)?.name ?? k}</option>)}</select></label>
      {!d.canEdit && <span className="mute">Only a Super Admin can change these rates.</span>}
      {d.canEdit && !d.countryReady && <span className="mute">Open this country's commerce settings before setting rates.</span>}
    </div>
    <div className="grid3">{d.rates.map((r: any) => <Rate key={`${cc}_${r.kind}_${r.text}`} r={r} d={d} cc={cc} busy={busy} run={run} load={load} decide={decide} />)}</div>
    <Panel title="Changes">
      <Table<any> rows={d.history.map((h: any, i: number) => ({ id: String(i), ...h }))} empty="No changes yet: the defaults are in use." cols={[
        { h: "When", r: (h) => when(h.atMs) }, { h: "For", r: (h) => TITLE[h.kind] }, { h: "From", r: (h) => h.before }, { h: "To", r: (h) => <b>{h.after}</b> },
        { h: "By", r: (h) => <>{h.by}{h.approvedBy && <div className="mute">approved by {h.approvedBy}</div>}</> }, { h: "Reason", r: (h) => h.reason ?? "—" },
        { h: "Status", r: (h) => <Pill tone={h.status === "ACTIVE" ? "ok" : h.status === "PENDING_APPROVAL" ? "info" : h.status === "REJECTED" ? "red" : "grey"}>{h.kind === "sales" ? "applied" : words(h.status)}</Pill> }]} />
    </Panel>
    <Panel title="Other car hire and provider charges">
      <Table<any> rows={d.otherFees} empty="None set in this country, so none are charged." cols={[
        { h: "Charge", r: (f) => f.label }, { h: "Applies to", r: (f) => [f.categoryId ? words(f.categoryId) : "all categories", f.period && words(f.period)].filter(Boolean).join(" · ") }, { h: "Amount", r: (f) => f.pct ? `${f.pct}%` : f.text.replace(/^0% \+ /, "") }]} />
      <p className="mute">These are separate from the commission. Change them in Car Hire &amp; Fleet → Pricing.</p>
    </Panel>
  </>;
}

function Rate({ r, d, cc, busy, run, load, decide }: any) {
  const [pct, setPct] = useState(String(r.pct)), [fee, setFee] = useState(String((r.feeMinor ?? 0) / 100)), [reason, setReason] = useState("");
  const p = pct.trim() === "" ? NaN : Number(pct), feeMinor = r.kind === "sales" ? Math.round(Number(fee || 0) * 100) : 0;
  const valid = Number.isFinite(p) && p >= 0 && p <= r.maxPct && Number.isFinite(feeMinor) && feeMinor >= 0;
  const commission = valid ? Math.round((r.exampleMinor * p) / 100) : 0, take = Math.min(r.exampleMinor, commission + feeMinor);
  const changed = p !== r.pct || (r.kind === "sales" && feeMinor !== r.feeMinor) || (r.kind !== "sales" && r.extras);
  const edit = d.canEdit && d.countryReady && !r.pending;
  const save = async () => {
    const word = `SET ${p}%`;
    const typed = prompt(`${TITLE[r.kind]} in ${cc}: ${r.text} → ${p}%${feeMinor ? ` + ${km(feeMinor, d.currency)}` : ""}.\nOn ${km(r.exampleMinor, d.currency)}: SeloNaChipa ${km(take, d.currency)}, ${PAYEE[r.kind].toLowerCase()} ${km(r.exampleMinor - take, d.currency)}.\n\nType ${word} to confirm.`);
    if (typed === null) return;
    if (await run("admin_auto_commissionSave", { countryCode: cc, kind: r.kind, pct: p, platformFeeMinor: feeMinor, reason: reason.trim(), confirm: typed, expected: r.text },
      r.needsApproval ? "Sent for approval. A second admin must approve it before it applies." : "Saved. It applies to new sales.")) load();
  };
  return <Panel title={TITLE[r.kind]} right={<Pill tone={r.source === "saved" ? "info" : "grey"}>{r.source === "saved" ? "saved" : "default"}</Pill>}>
    <div style={{ fontSize: 26, fontWeight: 800 }}>{r.text.replace(" (default)", "")}</div>
    <p className="mute">of {r.base}</p>
    {r.kind === "services" && <p className="mute">A rate saved here also covers services a car dealer provides with a sale. Now on those: {r.dealerText ?? "none"}.</p>}
    {r.exceptions.length > 0 && <div className="banner"><div>Different rates still apply to: {r.exceptions.map((e: any) => `${[e.categoryId, e.period].filter(Boolean).map(words).join(", ")}: ${e.text}`).join("; ")}. Retire them in Car Hire &amp; Fleet → Pricing to use one rate.</div></div>}
    {r.pending ? <div className="banner"><div><b>{r.pending.text}</b> is waiting for approval. Sent by {r.pending.by}, {when(r.pending.atMs)}.{r.pending.note && ` Reason: ${r.pending.note}`}
      <div className="row" style={{ marginTop: 6 }}><button className="btn sm" disabled={busy || r.pending.mine} title={r.pending.mine ? "A second admin must approve this" : ""} onClick={() => decide(r.pending.id, "approve")}>Approve</button>
        <button className="btn sm out" disabled={busy || r.pending.mine} onClick={() => decide(r.pending.id, "reject")}>Reject</button>{r.pending.mine && <span className="mute">A second admin decides.</span>}</div></div></div>
      : <>
        <label className="field"><span>New rate (%)</span><input type="number" min={0} max={r.maxPct} step="0.01" value={pct} disabled={!edit} onChange={(e) => setPct(e.target.value)} /><small className="mute">0 to {r.maxPct}</small></label>
        {r.kind === "sales" && <label className="field"><span>Extra fee per sale</span><input type="number" min={0} value={fee} disabled={!edit} onChange={(e) => setFee(e.target.value)} /><small className="mute">On top of the percentage. 0 = the percentage is the whole charge.</small></label>}
        {valid ? <table className="tbl"><tbody>
          <tr><td>Example</td><td>{km(r.exampleMinor, d.currency)}</td></tr>
          <tr><td>SeloNaChipa</td><td>{km(take, d.currency)}</td></tr>
          <tr><td>{PAYEE[r.kind]}</td><td><b>{km(r.exampleMinor - take, d.currency)}</b></td></tr></tbody></table> : <p className="mute">Enter a rate from 0 to {r.maxPct}.</p>}
        {edit && <><label className="field"><span>Reason</span><input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} /></label>
          <button className="btn sm" disabled={busy || !valid || !changed || reason.trim().length < 5} onClick={save}>{r.needsApproval ? "Send for approval" : "Save rate"}</button></>}
      </>}
  </Panel>;
}
