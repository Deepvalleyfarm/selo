import { useEffect, useState, type ReactNode } from "react";
import { callAdmin } from "../lib/data";
import { km, when } from "../lib/format";
import { useSession } from "../lib/session";
import { Kpi, Panel, Pill, Table, useAction } from "../lib/ui";

/**
 * Territory Partner Referral Management (Growth Network → Partner referrals).
 * Versioned configuration with sign-offs, referrals, the review queue, payouts, refund recording, reports and reconciliation.
 * Every change goes through a server callable that writes the Growth audit log.
 */
const CATS = ["BUYER", "SELLER", "AGENT", "RIDER"] as const;
const SUB = ["Programme", "Referrals", "Review queue", "Payouts", "Refunds", "Reports"] as const;
type Sub = typeof SUB[number];
const reasonFor = (msg: string, min = 5) => { const r = prompt(`${msg}\n\nReason (kept in the audit log, at least ${min} characters):`); return r && r.trim().length >= min ? r.trim() : null; };
const tone = (s: string) => ["PAID", "PAYABLE", "ACTIVE", "ACTIVATED"].includes(s) ? "ok" : ["REVERSED", "BLOCKED", "NOT_ELIGIBLE", "REJECTED"].includes(s) ? "red" : ["HELD_REVIEW", "WITHHELD", "DISPUTED", "SUSPENDED"].includes(s) ? "warn" : "grey";
const words = (s: unknown) => String(s ?? "—").replace(/_/g, " ").toLowerCase();
const S = ({ s }: { s: string }) => <Pill tone={tone(s) as any}>{words(s)}</Pill>;

export default function GrowthTp() {
  const [sub, setSub] = useState<Sub>("Programme");
  return <>
    <div className="banner">Territory Partner referrals pay members a cash commission on the platform fees new partners pay. The programme stays <b>off</b> until legal, finance and compliance sign-off is recorded.</div>
    <div className="banner" style={{ marginTop: 8 }}>Looking for the partners' own referral codes (customers who join with a partner's code, and partners verifying and managing those customers)?
      That's the <a href="/franchise/partners"><b>Partner referral programme</b></a> under Global Franchise Control Centre → Partners &amp; referral programme.</div>
    <div className="tabs" role="tablist">{SUB.map((t) => <button key={t} role="tab" aria-selected={sub === t} className={sub === t ? "on" : ""} onClick={() => setSub(t)}>{t}</button>)}</div>
    {sub === "Programme" && <Programme />}
    {sub === "Referrals" && <Referrals />}
    {sub === "Review queue" && <ReviewQueue />}
    {sub === "Payouts" && <Payouts />}
    {sub === "Refunds" && <Refunds />}
    {sub === "Reports" && <Reports />}
  </>;
}

function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{help && <small className="mute">{help}</small>}</label>;
}

function Programme() {
  const { admin } = useSession();
  const sa = admin?.role === "super_admin";
  const [d, setD] = useState<any>(null), [c, setC] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_tpReferral_config", {}).then((r: any) => { setD(r); setC(structuredClone(r.config)); }).catch(() => setD({ error: true }));
  useEffect(() => { load(); }, []);
  if (!d) return <div className="empty">Loading…</div>;
  if (d.error || !c) return <div className="empty">You don't have access to the partner referral settings.</div>;
  const set = (patch: any) => setC({ ...c, ...patch });
  const num = (v: string) => Number(v || 0);
  const cp = c.compliance ?? {};
  const save = async () => {
    const turningOn = c.enabled && !d.config.enabled;
    if (turningOn && prompt("Type ENABLE to switch partner referral commissions on. Members will start earning cash commissions.") !== "ENABLE") return;
    const r = reasonFor(turningOn ? "Switch the programme on?" : "Save a new configuration version?");
    if (r && await run("admin_tpReferral_configSave", { config: c, reason: r, confirm: turningOn ? "ENABLE" : undefined }, "Saved as a new version.")) load();
  };
  return <>
    <Msg />
    <Panel title="Status">
      <div className="row">
        <Pill tone={d.config.enabled ? "ok" : "grey"}>Programme {d.config.enabled ? "on" : "off"}</Pill>
        <Pill tone="info">Version {d.config.version}</Pill>
        <Pill tone={cp.legalApproved ? "ok" : "warn"}>Legal {cp.legalApproved ? "signed off" : "pending"}</Pill>
        <Pill tone={cp.financeApproved ? "ok" : "warn"}>Finance {cp.financeApproved ? "signed off" : "pending"}</Pill>
        <Pill tone={cp.complianceApproved ? "ok" : "warn"}>Compliance {cp.complianceApproved ? "signed off" : "pending"}</Pill>
      </div>
      {d.problems?.length > 0 && <div className="banner err">{d.problems.join(" ")}</div>}
    </Panel>
    <Panel title="Commission rules" right={sa ? <button className="btn sm" disabled={busy} onClick={save}>Save new version</button> : <span className="mute">Only a Super Admin can change these.</span>}>
      <div className="grid2">
        <Field label="Programme on"><input type="checkbox" checked={!!c.enabled} disabled={!sa} onChange={(e) => set({ enabled: e.target.checked })} /></Field>
        <Field label="Commission rate (%)" help="Of the net eligible fee: excludes VAT, deposits, float, refunds and waived fees."><input type="number" min={0} max={20} step={0.5} value={c.ratePct} disabled={!sa} onChange={(e) => set({ ratePct: num(e.target.value) })} /></Field>
        <Field label="Earning window (months)" help="Starts at the partner's first eligible payment after activation."><input type="number" min={1} max={36} value={c.windowMonths} disabled={!sa} onChange={(e) => set({ windowMonths: num(e.target.value) })} /></Field>
        <Field label="Cap per partner (K)" help="Lifetime, ZMW. Other currencies need their own cap or earn nothing."><input type="number" min={0} value={(c.capByCurrency?.ZMW ?? 0) / 100} disabled={!sa} onChange={(e) => set({ capByCurrency: { ...c.capByCurrency, ZMW: Math.round(num(e.target.value) * 100) } })} /></Field>
        <Field label="Holding period (days)"><input type="number" min={0} max={180} value={c.holdDays} disabled={!sa} onChange={(e) => set({ holdDays: num(e.target.value) })} /></Field>
        <Field label="Platform keeps at least (%)" help="Commission plus any other incentive on the same fee can't go above the rest."><input type="number" min={50} max={100} value={c.minRetentionPct} disabled={!sa} onChange={(e) => set({ minRetentionPct: num(e.target.value) })} /></Field>
        <Field label="Review commissions above (K)"><input type="number" min={0} value={c.manualReviewAboveMinor / 100} disabled={!sa} onChange={(e) => set({ manualReviewAboveMinor: Math.round(num(e.target.value) * 100) })} /></Field>
        <Field label="Minimum payout (K)"><input type="number" min={0} value={(c.minPayoutMinor?.ZMW ?? 0) / 100} disabled={!sa} onChange={(e) => set({ minPayoutMinor: { ...c.minPayoutMinor, ZMW: Math.round(num(e.target.value) * 100) } })} /></Field>
        <Field label="Withholding tax at payout (%)" help="Keep at 0 until finance confirms the rule."><input type="number" min={0} max={40} value={c.withholdingTaxPct} disabled={!sa} onChange={(e) => set({ withholdingTaxPct: num(e.target.value) })} /></Field>
        <Field label="Terms version" help="Changing it asks every referrer to accept the terms again."><input value={c.termsVersion} disabled={!sa} onChange={(e) => set({ termsVersion: e.target.value })} /></Field>
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        {CATS.map((k) => <label key={k} className="check"><input type="checkbox" checked={c.categories?.[k] !== false} disabled={!sa} onChange={(e) => set({ categories: { ...c.categories, [k]: e.target.checked } })} /> {words(k)}s can earn</label>)}
        <label className="check"><input type="checkbox" checked={!!c.requireKyc} disabled={!sa} onChange={(e) => set({ requireKyc: e.target.checked })} /> Referrer must be ID-verified</label>
        <label className="check"><input type="checkbox" checked={!!c.allowExtraAcquisition} disabled={!sa} onChange={(e) => set({ allowExtraAcquisition: e.target.checked })} /> Allow approved extra-territory acquisitions</label>
      </div>
    </Panel>
    <Panel title="Sign-off">
      <p className="mute">Record each approval before switching on. The note should point to the approval record (memo, minutes).</p>
      <div className="row">
        {(["legalApproved", "financeApproved", "complianceApproved"] as const).map((k) => <label key={k} className="check"><input type="checkbox" checked={!!cp[k]} disabled={!sa} onChange={(e) => set({ compliance: { ...cp, [k]: e.target.checked } })} /> {k.replace("Approved", "")} approved</label>)}
      </div>
      <Field label="Approval note"><input value={cp.note ?? ""} disabled={!sa} onChange={(e) => set({ compliance: { ...cp, note: e.target.value } })} /></Field>
      {cp.approvedAtMs && <div className="mute">Last recorded {when(cp.approvedAtMs)}</div>}
    </Panel>
    <Panel title="Version history">
      <Table<any> rows={(d.versions ?? []).map((v: any) => ({ id: String(v.version), ...v }))} empty="Only the defaults so far." cols={[
        { h: "Version", r: (r) => r.version }, { h: "When", r: (r) => when(r.savedAtMs ?? r.atMs) }, { h: "By", r: (r) => r.byEmail ?? r.by ?? "—" },
        { h: "On", r: (r) => (r.config?.enabled ? "yes" : "no") }, { h: "Rate", r: (r) => `${r.config?.ratePct ?? "—"}%` }, { h: "Reason", r: (r) => r.reason }]} />
    </Panel>
  </>;
}

function Referrals() {
  const [d, setD] = useState<any>(null), [st, setSt] = useState(""), [open, setOpen] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const { admin } = useSession();
  const load = () => callAdmin("admin_tpReferrals", st ? { status: st } : {}).then(setD).catch(() => setD({ referrals: [] }));
  useEffect(() => { load(); }, [st]);
  const view = (id: string) => callAdmin("admin_tpReferral", { partnerUid: id }).then(setOpen);
  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    const r = reasonFor(`${words(action)} this referral?`);
    if (r && await run("admin_tpReferral_setStatus", { partnerUid: open.referral.id, action, reason: r, ...extra }, "Updated.")) { view(open.referral.id); load(); }
  };
  const attribute = async () => {
    const partnerUid = prompt("Partner's user ID (the applicant who registered without a code):")?.trim();
    const code = partnerUid && prompt("Referrer's Growth code:")?.trim();
    const r = code && reasonFor("Record this referral? Changing an existing one needs a Super Admin.", 10);
    if (r && await run("admin_tpReferral_attribute", { partnerUid, code, reason: r }, "Referral recorded.")) load();
  };
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <Msg />
    <Panel title={`Referred partners (${d.referrals?.length ?? 0})`} right={<div className="row">
      <select value={st} onChange={(e) => setSt(e.target.value)}><option value="">All</option>{["ACTIVE", "NOT_NEW", "BLOCKED", "SUSPENDED"].map((s) => <option key={s} value={s}>{words(s)}</option>)}</select>
      <button className="btn sm out" onClick={attribute}>Record a referral</button></div>}>
      <Table<any> rows={d.referrals ?? []} onRow={(r) => view(r.id)} empty="No partner referrals yet." cols={[
        { h: "Registered", r: (r) => when(r.registeredAtMs) }, { h: "Partner", r: (r) => <>{r.partnerDisplay}<div className="mute">{(r.territoryNames ?? []).join(", ")}</div></> },
        { h: "Referrer", r: (r) => <>{String(r.referrerUid).slice(0, 12)}<div className="mute">{words(r.referrerCategory)}</div></> },
        { h: "Stage", r: (r) => words(r.stage) }, { h: "Status", r: (r) => <S s={r.status} /> },
        { h: "Earned", r: (r) => Object.entries(r.earned ?? {}).map(([cur, v]) => km(v as number, cur)).join(" · ") || "—" },
        { h: "Window ends", r: (r) => when(r.windowEndMs) }]} />
    </Panel>
    {open && <Panel title={`Referral: ${open.referral.partnerDisplay}`} right={<div className="row">
      {open.referral.status === "ACTIVE" && <button className="btn sm out danger" disabled={busy} onClick={() => act("suspend")}>Suspend</button>}
      {open.referral.status === "SUSPENDED" && <button className="btn sm" disabled={busy} onClick={() => act("reinstate")}>Reinstate</button>}
      {admin?.role === "super_admin" && <button className="btn sm out" disabled={busy} onClick={() => { const s = prompt("Subscription ID of the extra territory to treat as a separate acquisition:")?.trim(); if (s) act("approve_extra_acquisition", { subscriptionId: s }); }}>Approve extra acquisition</button>}
      <button className="btn sm out" onClick={() => setOpen(null)}>Close</button></div>}>
      <div className="row">
        <Pill tone="info">Source: {words(open.referral.source)}</Pill>
        {open.referral.blockReason && <Pill tone="red">{words(open.referral.blockReason)}</Pill>}
        {(open.referral.signals ?? []).map((s: any, i: number) => <Pill key={i} tone={s.level === "block" ? "red" : s.level === "review" ? "warn" : "grey"}>{words(s.type)}</Pill>)}
        {open.referrerRisk?.level && <Pill tone="warn">Referrer risk: {open.referrerRisk.level}</Pill>}
      </div>
      <h3>Commissions</h3>
      <Table<any> rows={open.commissions} empty="No partner payments yet." cols={[
        { h: "Payment", r: (r) => <>{when(r.payment?.paidAtMs)}<div className="mute">{r.id}</div></> }, { h: "Eligible fee", r: (r) => km(r.calc?.eligibleNetMinor, r.currency) },
        { h: "Commission", r: (r) => km(r.amountMinor, r.currency) }, { h: "Reversed", r: (r) => r.reversedMinor ? km(r.reversedMinor, r.currency) : "—" },
        { h: "Status", r: (r) => <><S s={r.status} />{r.reason && <div className="mute">{words(r.reason)}</div>}</> }, { h: "Config", r: (r) => `v${r.configVersion}` }]} />
      <h3>History</h3>
      <Table<any> rows={(open.referral.history ?? []).map((h: any, i: number) => ({ id: String(i), ...h }))} empty="—" cols={[
        { h: "When", r: (r) => when(r.atMs) }, { h: "Event", r: (r) => words(r.stage ?? r.status ?? r.action) }, { h: "By", r: (r) => r.byEmail ?? r.by ?? "system" }, { h: "Reason", r: (r) => r.reason ?? "" }]} />
    </Panel>}
  </>;
}

function ReviewQueue() {
  const [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_tpReferrals", { status: "__none__" }).then(setD).catch(() => setD({ reviewQueue: [] }));
  useEffect(() => { load(); }, []);
  const decide = async (id: string, action: string) => { const r = reasonFor(`${words(action)} this commission?`); if (r && await run("admin_tpCommission_decide", { id, action, reason: r }, "Done.")) load(); };
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <Msg />
    <Panel title={`Waiting for a decision (${d.reviewQueue?.length ?? 0})`}>
      <p className="mute">You can't decide on a commission you would receive, or for a partner you referred.</p>
      <Table<any> rows={d.reviewQueue ?? []} empty="Nothing waiting." cols={[
        { h: "Payment", r: (r) => <>{when(r.payment?.paidAtMs)}<div className="mute">{r.id}</div></> }, { h: "Referrer", r: (r) => <>{String(r.referrerUid).slice(0, 12)}<div className="mute">{words(r.referrerCategory)}</div></> },
        { h: "Partner", r: (r) => String(r.partnerUid).slice(0, 12) }, { h: "Commission", r: (r) => km(r.amountMinor - (r.reversedMinor ?? 0), r.currency) },
        { h: "Status", r: (r) => <><S s={r.status} />{r.reason && <div className="mute">{words(r.reason)}</div>}</> },
        { h: "", r: (r) => <div className="row">
          {["HELD_REVIEW", "WITHHELD", "DISPUTED"].includes(r.status) && <button className="btn sm" disabled={busy} onClick={() => decide(r.id, "approve")}>Approve</button>}
          {r.status !== "WITHHELD" && <button className="btn sm out" disabled={busy} onClick={() => decide(r.id, "withhold")}>Withhold</button>}
          {r.status !== "DISPUTED" && <button className="btn sm out" disabled={busy} onClick={() => decide(r.id, "dispute")}>Dispute</button>}
          <button className="btn sm out danger" disabled={busy} onClick={() => decide(r.id, "reverse")}>Reverse</button></div> }]} />
    </Panel>
  </>;
}

function Payouts() {
  const [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_tpReferrals", { status: "__none__" }).then(setD).catch(() => setD({ payouts: [] }));
  useEffect(() => { load(); }, []);
  const decide = async (id: string, approve: boolean) => {
    const r = approve ? (confirm("Send this payout to the member's mobile money wallet?") ? "approved" : null) : reasonFor("Reject this payout? The money goes back to the member's payable balance.");
    if (r && await run("admin_tpPayout_decide", { id, approve, reason: approve ? undefined : r }, approve ? "Payout sent to Lipila." : "Payout rejected.")) load();
  };
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <Msg />
    <Panel title={`Payouts in progress (${d.payouts?.length ?? 0})`}>
      <p className="mute">Finance approves payouts. Payouts above K50,000 need a Super Admin.</p>
      <Table<any> rows={d.payouts ?? []} empty="No payout requests." cols={[
        { h: "Requested", r: (r) => when(r.requestedAtMs) }, { h: "Member", r: (r) => String(r.uid).slice(0, 12) }, { h: "Wallet", r: (r) => r.wallet ?? "—" },
        { h: "Amount", r: (r) => km(r.amountMinor, r.currency) }, { h: "Withholding", r: (r) => r.withholdingMinor ? km(r.withholdingMinor, r.currency) : "—" },
        { h: "Status", r: (r) => <><S s={r.status} />{r.lastError && <div className="mute">{r.lastError}</div>}</> },
        { h: "", r: (r) => ["REQUESTED", "APPROVED"].includes(r.status) && <div className="row">
          <button className="btn sm" disabled={busy} onClick={() => decide(r.id, true)}>{r.status === "APPROVED" ? "Retry" : "Approve & send"}</button>
          <button className="btn sm out danger" disabled={busy} onClick={() => decide(r.id, false)}>Reject</button></div> }]} />
    </Panel>
  </>;
}

function Refunds() {
  const [ref, setRef] = useState(""), [amt, setAmt] = useState(""), [kind, setKind] = useState("refund");
  const { busy, run, Msg } = useAction();
  const go = async () => {
    const r = reasonFor(`Record a ${kind} of K${amt} against ${ref}? Any partner referral commission on it is reversed in proportion.`, 5);
    if (r) await run("admin_franchisePayment_refund", { reference: ref.trim(), amountMinor: Math.round(Number(amt) * 100), kind, reason: r }, "Recorded. Commission reversed in proportion.");
  };
  return <>
    <Msg />
    <Panel title="Record a partner fee refund or chargeback">
      <p className="mute">Finance only. Enter the gross amount returned (including VAT). The franchise ledger gets a negative entry and the commission is reversed; if it was already paid, the referrer's next commissions are reduced.</p>
      <div className="grid2">
        <Field label="Payment reference" help="SELO-FRS-…"><input value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
        <Field label="Amount returned (K, incl. VAT)"><input type="number" min={0} step={0.01} value={amt} onChange={(e) => setAmt(e.target.value)} /></Field>
        <Field label="Kind"><select value={kind} onChange={(e) => setKind(e.target.value)}><option value="refund">Refund</option><option value="chargeback">Chargeback</option></select></Field>
      </div>
      <button className="btn" disabled={busy || !ref.startsWith("SELO-FRS-") || !(Number(amt) > 0)} onClick={go}>Record</button>
    </Panel>
  </>;
}

function Reports() {
  const [d, setD] = useState<any>(null), [cat, setCat] = useState(""), [rec, setRec] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_tpReferral_report", cat ? { category: cat } : {}).then(setD).catch(() => setD({}));
  useEffect(() => { load(); }, [cat]);
  const csv = async () => {
    const r: any = await run("admin_tpReferral_report", { format: "csv", category: cat || undefined }, "Export ready.");
    if (!r?.csv) return;
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([r.csv], { type: "text/csv" })); a.download = `partner-referrals-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  };
  const recon = async () => setRec(await run("admin_tpReferral_reconcile", {}, "Reconciliation finished."));
  if (!d) return <div className="empty">Loading…</div>;
  const f = d.funnel ?? {}, m = d.financial ?? {}, b = d.business ?? {}, cv = d.conversion ?? {}, cur = d.currency ?? "ZMW";
  const pc = (v: unknown) => v == null ? "—" : `${v}%`;
  const grp = (rows: any[]) => <Table<any> rows={(rows ?? []).map((x) => ({ id: x.key, ...x }))} empty="—" cols={[
    { h: "", r: (r) => words(r.key) }, { h: "Referrals", r: (r) => r.referrals }, { h: "Approved", r: (r) => r.approved }, { h: "Paying", r: (r) => r.paying },
    { h: "Conversion", r: (r) => pc(r.conversionPct) }, { h: "Fees", r: (r) => km(r.feesMinor, cur) }, { h: "Commission", r: (r) => km(r.commissionsMinor, cur) }, { h: "Reversed", r: (r) => km(r.reversedMinor, cur) }]} />;
  return <>
    <Msg />
    <Panel title="Funnel" right={<div className="row">
      <select value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All referrers</option>{CATS.map((c) => <option key={c} value={c}>{words(c)}s</option>)}</select>
      <button className="btn sm out" disabled={busy} onClick={csv}>Export CSV</button>
      <button className="btn sm out" disabled={busy} onClick={recon}>Reconcile</button></div>}>
      <div className="kpis">
        <Kpi label="Link visits" value={f.visits ?? 0} /><Kpi label="Referrers with links" value={f.referrersWithLinks ?? 0} />
        <Kpi label="Registered" value={f.registered ?? 0} /><Kpi label="Verified" value={f.verified ?? 0} /><Kpi label="Approved" value={f.approved ?? 0} />
        <Kpi label="Activated" value={f.activated ?? 0} /><Kpi label="Paying" value={f.paying ?? 0} /><Kpi label="Not eligible" value={f.notEligible ?? 0} />
      </div>
      <div className="mute">Registration per visit {pc(cv.registrationPerVisitPct)} · approval {pc(cv.approvalPct)} · activation {pc(cv.activationPct)} · first payment {pc(cv.firstPaymentPct)}</div>
    </Panel>
    {rec && <Panel title="Reconciliation">
      {rec.differences?.length ? <Table<any> rows={rec.differences.map((x: any, i: number) => ({ id: String(i), ...x }))} cols={[{ h: "Wallet", r: (r) => r.key }, { h: "Bucket", r: (r) => r.field }, { h: "Expected", r: (r) => r.expected }, { h: "Wallet", r: (r) => r.wallet }]} />
        : <div className="banner ok">Balanced: {rec.checked} referrer wallets match their commissions and payouts.</div>}
    </Panel>}
    <Panel title={`Money (${cur})`}>
      <div className="kpis">
        <Kpi label="Eligible fee revenue" value={km(m.eligibleFeeRevenueMinor, cur)} /><Kpi label="Commission accrued" value={km(m.commissionsAccruedMinor, cur)} />
        <Kpi label="Paid" value={km(m.commissionsPaidMinor, cur)} /><Kpi label="Outstanding" value={km(m.outstandingMinor, cur)} />
        <Kpi label="Withheld / in review" value={km(m.withheldMinor, cur)} /><Kpi label="Reversed" value={km(m.reversedMinor, cur)} />
        <Kpi label="Net after commission" value={km(m.netAfterCommissionsMinor, cur)} />
        <Kpi label="Revenue multiple" value={b.referralRevenueMultiple != null ? `${b.referralRevenueMultiple}×` : "—"} />
        <Kpi label="Acquisition cost per partner" value={b.referralAcquisitionCostMinor != null ? km(b.referralAcquisitionCostMinor, cur) : "—"} />
      </div>
    </Panel>
    <Panel title="By referrer category">{grp(d.byCategory)}</Panel>
    <Panel title="By country">{grp(d.byCountry)}</Panel>
    <Panel title="By territory">{grp(d.byTerritory)}</Panel>
  </>;
}
