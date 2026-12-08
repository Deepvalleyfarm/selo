import { useEffect, useState } from "react";
import { callAdmin } from "../../lib/data";
import { Drawer, Kpi, Panel, StatePill, Table, useAction } from "../../lib/ui";

/**
 * Franchise Phase 7 — Controlled Succession and Platform Takeover in the Global Franchise Control Centre.
 * Server: functions/src/franchise/succession.ts (every rule, gate and permission is enforced there; this page only asks).
 */
const K = (n?: number | null) => n == null ? "—" : `K${(n / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (ms?: number | null) => ms ? new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
const mute = { color: "var(--mute)" };
const STAGES = ["Trigger", "Risk & continuity", "Successor assessment", "Central decision", "Handover approval", "Effective succession"];
const OPEN = ["OPEN", "ASSESSED", "DECIDED", "SCHEDULED"];

export function Succession({ sa, role, territories }: { sa: boolean; role: string; territories: any[] }) {
  const [rows, setRows] = useState<any[] | null>(null), [cat, setCat] = useState<any>(null), [open, setOpen] = useState<string | null>(null), [form, setForm] = useState<any>(null);
  const [filter, setFilter] = useState("open");
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_successionCases", {}).then((r: any) => { setRows(r.cases); setCat(r.catalog); });
  useEffect(() => { load(); }, []);
  const shown = (rows ?? []).filter((c) => filter === "all" || (filter === "open" ? OPEN.includes(c.status) : c.status === filter));
  const n = (s: string[]) => (rows ?? []).filter((c) => s.includes(c.status)).length;
  return <>
    <div className="kpis">
      <Kpi label="Open cases" value={n(["OPEN", "ASSESSED", "DECIDED"])} />
      <Kpi label="Handovers scheduled" value={n(["SCHEDULED"])} />
      <Kpi label="Completed" value={n(["COMPLETED"])} />
      <Kpi label="Under central supervision" value={territories.filter((t) => t.centralSupervision?.seekingSuccessor).length} />
    </div>
    <Panel title="Controlled Succession and Platform Takeover" right={<>
      <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="open">In progress</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option><option value="all">All</option></select>
      {sa && <button className="btn" style={{ marginLeft: 8 }} onClick={() => setForm({ territoryIds: [], trigger: "", reason: "", evidence: "" })}>Open succession case</button>}</>}>
      <p style={mute}>A territory run by a partner changes hands only through a case: trigger → risk and continuity → successor assessment → Super Admin decision → handover approval with an effective date and time → the handover runs at that time.
        Customers, merchants, riders, orders, escrow and past commission stay exactly as they are. An expired subscription opens a case automatically.</p>
      <Table<any> rows={shown} onRow={(c) => setOpen(c.id)} empty={rows ? "No succession cases." : "Loading…"} cols={[
        { h: "Territories", r: (c) => <b>{c.territoryNames.join(", ")}</b> },
        { h: "Outgoing operator", r: (c) => c.outgoing?.name ?? "—" },
        { h: "Trigger", r: (c) => <>{c.trigger.label}<div style={mute}>{c.trigger.voluntary ? "voluntary" : "involuntary"}</div></> },
        { h: "Risk", r: (c) => c.risk ? <StatePill s={c.risk.level} /> : "—" },
        { h: "Decision", r: (c) => c.decision ? `${cat?.outcomes?.[c.decision.outcome]?.label ?? c.decision.outcome}${c.decision.successorName ? ` — ${c.decision.successorName}` : ""}` : "—" },
        { h: "Effective", r: (c) => when(c.effectiveAtMs) },
        { h: "Stage", r: (c) => <><StatePill s={c.status} /><div style={mute}>{c.stage}. {STAGES[(c.stage ?? 1) - 1]}</div></> }]} />
    </Panel>
    {form && <Drawer title="Open a succession case" onClose={() => setForm(null)}><div className="form">
      <div className="field"><label>Territories (same current operator)</label>
        <div style={{ maxHeight: 180, overflow: "auto" }}>{territories.filter((t) => t.status === "active" && !t.openSuccessionCaseId).map((t) => <label key={t.id} className="check">
          <input type="checkbox" checked={form.territoryIds.includes(t.id)} onChange={(e) => setForm({ ...form, territoryIds: e.target.checked ? [...form.territoryIds, t.id] : form.territoryIds.filter((x: string) => x !== t.id) })} />
          {t.name} <span style={mute}>· {t.operator?.name ?? "platform-managed"}</span></label>)}</div></div>
      <div className="field"><label htmlFor="st">Trigger</label><select id="st" value={form.trigger} onChange={(e) => setForm({ ...form, trigger: e.target.value })}>
        <option value="">Choose…</option>{Object.entries(cat?.triggers ?? {}).map(([k, v]: any) => <option key={k} value={k}>{v.label}{v.voluntary ? " (voluntary)" : ""}</option>)}</select></div>
      <div className="field"><label htmlFor="sr">Reason and facts</label><textarea id="sr" rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></div>
      <div className="field"><label htmlFor="se">Supporting documents (one reference per line)</label><textarea id="se" rows={2} value={form.evidence} onChange={(e) => setForm({ ...form, evidence: e.target.value })} /></div>
      <p style={mute}>Subscription status, performance, open orders and deliveries, disputes and money owed are captured automatically when the case opens.</p>
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_succession_open", { ...form, evidence: form.evidence.split("\n").filter(Boolean) }, "Case opened.")) { setForm(null); load(); } }}>Open case</button><Msg />
    </div></Drawer>}
    {open && <CaseDrawer id={open} sa={sa} role={role} onClose={() => setOpen(null)} reload={load} />}
  </>;
}

function Continuity({ c }: { c: any }) {
  if (!c) return null;
  return <Table<any> rows={[
    { id: "o", k: "Active orders", v: c.activeOrders }, { id: "p", k: "Active deliveries (parcels)", v: c.activeParcels }, { id: "s", k: "Delivered, settlement still due", v: c.awaitingSettlement },
    { id: "d", k: "Open disputes", v: c.openDisputes }, ...(c.outgoingEarnings ? [
      { id: "e", k: "Outgoing partner: pending / held / withdrawable commission", v: `${K(c.outgoingEarnings.pendingNgwee)} / ${K(c.outgoingEarnings.heldNgwee)} / ${K(c.outgoingEarnings.withdrawableNgwee)}` },
      { id: "y", k: "Outgoing partner: open payout requests", v: c.openPayouts }, { id: "z", k: "Outgoing partner: subscription", v: `${c.subscriptionStatus ?? "—"} · owes ${K(c.subscriptionOutstandingNgwee)}` },
      { id: "x", k: "Approved local support contact", v: c.supportContact ? "Yes" : "No" }] : [])]}
    cols={[{ h: "", r: (r) => r.k }, { h: "", r: (r) => <b>{String(r.v)}</b> }]} />;
}

const CRIT_DEFAULT = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, { result: "pending", note: "" }]));

function CaseDrawer({ id, sa, role, onClose, reload }: { id: string; sa: boolean; role: string; onClose: () => void; reload: () => void }) {
  const [d, setD] = useState<any>(null), [orgs, setOrgs] = useState<any[]>([]);
  const [assess, setAssess] = useState<any>({}), [cand, setCand] = useState<any>(null), [dec, setDec] = useState<any>({ outcome: "", successorOrgId: "", reason: "" });
  const [ho, setHo] = useState<any>({ effective: "", plan: "", obligationsConfirmed: false, obligationsNote: "", paymentArrangement: "", commissionAllocationNote: "", handoverNotes: "", evidence: "" });
  const [cancel, setCancel] = useState("");
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_successionCase", { caseId: id }).then(setD);
  useEffect(() => { load(); callAdmin("admin_partnerOrgs", {}).then((r: any) => setOrgs(r.orgs)).catch(() => undefined); }, [id]);
  const act = async (name: string, data: Record<string, unknown>, ok: string) => { if (await run(name, { caseId: id, ...data }, ok)) { load(); reload(); return true; } return false; };
  if (!d) return <Drawer title="Succession case" onClose={onClose}><p>Loading…</p></Drawer>;
  const c = d.case, cat = d.catalog, crit = Object.keys(cat.criteria);
  const canAssess = sa || role === "operations" || role === "compliance";
  const outcome = cat.outcomes[dec.outcome];
  const cands = Object.values(c.candidates ?? {}) as any[];
  return <Drawer title={`Succession — ${c.territoryNames.join(", ")}`} onClose={onClose}>
    <p><StatePill s={c.status} /> · {c.trigger.label} ({c.trigger.voluntary ? "voluntary" : "involuntary"}) · opened {when(c.createdAtMs)} by {c.initiatedBy}</p>
    <ol className="steps">{STAGES.map((s, i) => <li key={s} style={{ fontWeight: i + 1 === c.stage ? 700 : 400, opacity: i + 1 > c.stage ? 0.5 : 1 }}>{s}</li>)}</ol>

    <h4>1. Trigger</h4>
    <p>Outgoing: <b>{c.outgoing?.name}</b> ({c.outgoing?.operatorType}) · {c.trigger.reason}</p>
    {c.evidence?.length > 0 && <p style={mute}>Documents: {c.evidence.join(", ")}</p>}
    <p style={mute}>At opening: subscription {c.snapshot.subscriptionStatus ?? "—"}{c.snapshot.performance ? ` · last 90 days ${c.snapshot.performance.transactions} transactions, ${K(c.snapshot.performance.qualifyingRevenueNgwee)} qualifying revenue` : ""}</p>

    <h4>2. Risk and continuity {c.assessment && <StatePill s={c.assessment.risk.level} />}</h4>
    <Continuity c={c.assessment?.continuity ?? c.snapshot.continuity} />
    {(c.assessment?.risk ?? c.snapshot.risk)?.reasons?.length > 0 && <ul>{(c.assessment?.risk ?? c.snapshot.risk).reasons.map((r: string) => <li key={r}>{r}</li>)}</ul>}
    {c.assessment && <p style={mute}>{Object.entries(c.assessment.notes).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(" · ")} — {c.assessment.by}</p>}
    {canAssess && ["OPEN", "ASSESSED", "DECIDED"].includes(c.status) && <div className="form">
      {["capacity", "serviceContinuity", "compliance", "supportCoverage", "disruption"].map((k) => <div className="field" key={k}><label htmlFor={`a-${k}`}>{k.replace(/([A-Z])/g, " $1").replace(/^./, (x) => x.toUpperCase())}</label>
        <input id={`a-${k}`} value={assess[k] ?? ""} onChange={(e) => setAssess({ ...assess, [k]: e.target.value })} /></div>)}
      <button className="btn" disabled={busy} onClick={() => act("admin_succession_assess", { notes: assess }, "Assessment saved. Counts refreshed from live records.")}>{c.assessment ? "Re-assess" : "Save assessment"}</button>
    </div>}

    <h4>3. Successor assessment</h4>
    <Table<any> rows={cands.map((x) => ({ id: x.orgId, ...x }))} empty="No candidates assessed yet." cols={[
      { h: "Candidate", r: (x) => <><b>{x.name}</b><div style={mute}>{x.kind.replace(/_/g, " ")} · {x.orgStatus}</div></> },
      { h: "Criteria", r: (x) => crit.map((k) => `${cat.criteria[k]}: ${x.checks?.[k]?.result ?? "—"}`).join(" · ") },
      { h: "Suitable", r: (x) => x.suitablePermanent ? "As partner" : x.suitableTemporary ? "Temporary only" : "Not yet" },
      { h: "", r: (x) => canAssess && ["ASSESSED", "DECIDED"].includes(c.status) && <button className="link" onClick={() => setCand({ orgId: x.orgId, kind: x.kind, checks: { ...CRIT_DEFAULT(crit), ...x.checks }, notes: x.notes ?? "" })}>Update</button> }]} />
    {canAssess && ["ASSESSED", "DECIDED"].includes(c.status) && !cand && <button className="btn ghost" onClick={() => setCand({ orgId: "", kind: "existing_partner", checks: CRIT_DEFAULT(crit), notes: "" })}>Assess a candidate</button>}
    {cand && <div className="form">
      <div className="field"><label htmlFor="co">Organisation</label><select id="co" value={cand.orgId} onChange={(e) => setCand({ ...cand, orgId: e.target.value })}>
        <option value="">Choose…</option>{orgs.filter((o) => o.id !== c.outgoing?.orgId).map((o) => <option key={o.id} value={o.id}>{o.name} ({o.status})</option>)}</select></div>
      <div className="field"><label htmlFor="ck">Type</label><select id="ck" value={cand.kind} onChange={(e) => setCand({ ...cand, kind: e.target.value })}>
        <option value="new_applicant">New applicant</option><option value="existing_partner">Existing partner</option><option value="temporary">Temporary operator</option></select></div>
      {crit.map((k) => <div className="field" key={k}><label>{cat.criteria[k]}</label><div style={{ display: "flex", gap: 6 }}>
        <select aria-label={cat.criteria[k]} value={cand.checks[k].result} onChange={(e) => setCand({ ...cand, checks: { ...cand.checks, [k]: { ...cand.checks[k], result: e.target.value } } })}>
          <option value="pending">Pending</option><option value="pass">Pass</option><option value="fail">Fail</option></select>
        <input aria-label={`${cat.criteria[k]} note`} placeholder="Evidence / note" value={cand.checks[k].note ?? ""} onChange={(e) => setCand({ ...cand, checks: { ...cand.checks, [k]: { ...cand.checks[k], note: e.target.value } } })} /></div></div>)}
      <div className="field"><label htmlFor="cn">Notes</label><textarea id="cn" rows={2} value={cand.notes} onChange={(e) => setCand({ ...cand, notes: e.target.value })} /></div>
      <button className="btn" disabled={busy} onClick={async () => { if (await act("admin_succession_candidate", cand, "Candidate assessment saved.")) setCand(null); }}>Save candidate</button>
      <button className="btn ghost" onClick={() => setCand(null)}>Close</button>
    </div>}

    <h4>4. Central decision</h4>
    {c.decision ? <p><b>{c.decision.label}</b>{c.decision.successorName ? ` — ${c.decision.successorName}` : ""} · {c.decision.reason} <span style={mute}>({c.decision.decidedBy}, {when(c.decision.decidedAtMs)})</span></p> : <p style={mute}>Not decided.</p>}
    {sa && ["ASSESSED", "DECIDED"].includes(c.status) && <div className="form">
      <div className="field"><label htmlFor="do">Outcome</label><select id="do" value={dec.outcome} onChange={(e) => setDec({ ...dec, outcome: e.target.value })}>
        <option value="">Choose…</option>{Object.entries(cat.outcomes).map(([k, v]: any) => <option key={k} value={k}>{v.label}</option>)}</select></div>
      {outcome?.needsSuccessor && <div className="field"><label htmlFor="ds">Successor (assessed candidates)</label><select id="ds" value={dec.successorOrgId} onChange={(e) => setDec({ ...dec, successorOrgId: e.target.value })}>
        <option value="">Choose…</option>{cands.map((x) => <option key={x.orgId} value={x.orgId}>{x.name}</option>)}</select></div>}
      <div className="field"><label htmlFor="dr">Reason</label><textarea id="dr" rows={2} value={dec.reason} onChange={(e) => setDec({ ...dec, reason: e.target.value })} /></div>
      <button className="btn" disabled={busy} onClick={() => act("admin_succession_decide", dec, "Decision recorded.")}>Record decision</button>
    </div>}

    <h4>5. Handover approval</h4>
    {c.handover ? <>
      <p>Effective <b>{when(c.handover.effectiveAtMs)}</b> · commission cut-off at the same moment · approved by {c.handover.approvedBy}</p>
      <p style={{ whiteSpace: "pre-wrap" }}>{c.handover.plan}</p>
      <p style={mute}>Obligations: {c.handover.obligationsNote}{c.handover.paymentArrangement ? ` · Payment arrangement: ${c.handover.paymentArrangement}` : ""} · {c.handover.commissionAllocationNote}</p>
    </> : <p style={mute}>Not approved.</p>}
    {sa && c.status === "DECIDED" && <div className="form">
      <p style={mute}>Checked by the server: successor approved and active, agreement accepted for every territory, subscription paid or an arrangement recorded, a plan, and confirmed obligations.</p>
      <div className="field"><label htmlFor="he">Effective date and time (your local time)</label><input id="he" type="datetime-local" value={ho.effective} onChange={(e) => setHo({ ...ho, effective: e.target.value })} /></div>
      <div className="field"><label htmlFor="hp">Handover plan</label><textarea id="hp" rows={3} value={ho.plan} onChange={(e) => setHo({ ...ho, plan: e.target.value })} /></div>
      <label className="check"><input type="checkbox" checked={ho.obligationsConfirmed} onChange={(e) => setHo({ ...ho, obligationsConfirmed: e.target.checked })} />Outstanding subscriptions, commissions, refunds, settlements and other liabilities reviewed</label>
      <div className="field"><label htmlFor="hn">Obligations (what is owed, by whom)</label><textarea id="hn" rows={2} value={ho.obligationsNote} onChange={(e) => setHo({ ...ho, obligationsNote: e.target.value })} /></div>
      {outcome?.needsSuccessor !== false && c.decision?.successorOrgId && <div className="field"><label htmlFor="ha">Payment arrangement (only if the successor hasn't paid)</label><input id="ha" value={ho.paymentArrangement} onChange={(e) => setHo({ ...ho, paymentArrangement: e.target.value })} /></div>}
      <div className="field"><label htmlFor="hc">Commission allocation note</label><input id="hc" placeholder="Default: before the cut-off → outgoing; from it → new operator" value={ho.commissionAllocationNote} onChange={(e) => setHo({ ...ho, commissionAllocationNote: e.target.value })} /></div>
      <div className="field"><label htmlFor="hh">Handover notes</label><textarea id="hh" rows={2} value={ho.handoverNotes} onChange={(e) => setHo({ ...ho, handoverNotes: e.target.value })} /></div>
      <div className="field"><label htmlFor="hv">Supporting evidence (one per line)</label><textarea id="hv" rows={2} value={ho.evidence} onChange={(e) => setHo({ ...ho, evidence: e.target.value })} /></div>
      <button className="btn" disabled={busy || !ho.effective} onClick={() => act("admin_succession_approveHandover", { ...ho, effectiveAtMs: new Date(ho.effective).getTime(), evidence: ho.evidence.split("\n").filter(Boolean) },
        "Handover approved. It runs at the effective time (immediately if that time has passed).")}>Approve handover</button>
    </div>}

    <h4>6. Effective succession</h4>
    {c.execution ? <>
      <p>Took effect {when(c.execution.cutoffMs)} (run {when(c.execution.executedAtMs)}).</p>
      {c.execution.financial?.outgoing && <p>Outgoing partner up to the cut-off: earned {K(c.execution.financial.outgoing.earnedBeforeCutoffNgwee)}, reversed {K(c.execution.financial.outgoing.reversedNgwee)},
        still pending {K(c.execution.financial.outgoing.pendingNgwee)}, held {K(c.execution.financial.outgoing.heldNgwee)}. Lines after the cut-off: {c.execution.financial.outgoing.linesAfterCutoff}.
        <span style={mute}> Earned commission is kept and paid as usual. Subscription fees are not refunded or forfeited automatically — apply the signed agreement.</span></p>}
    </> : <p style={mute}>{c.status === "SCHEDULED" ? `Scheduled for ${when(c.handover?.effectiveAtMs)}.` : "Not yet."}</p>}

    {sa && OPEN.includes(c.status) && <div className="form" style={{ marginTop: 16 }}>
      <div className="field"><label htmlFor="cx">Cancel this case — reason</label><input id="cx" value={cancel} onChange={(e) => setCancel(e.target.value)} /></div>
      <button className="btn ghost" disabled={busy} onClick={() => act("admin_succession_cancel", { reason: cancel }, "Case cancelled. The current operator continues.")}>Cancel case</button>
    </div>}
    <Msg />

    <h4>Assignment history</h4>
    <Table<any> rows={d.assignments} empty="—" cols={[{ h: "Operator", r: (a) => <>{a.operatorName}<div style={mute}>{a.operatorType}{a.status ? ` · ${a.status}` : ""}</div></> },
      { h: "From", r: (a) => when(a.fromMs) }, { h: "To", r: (a) => a.toMs ? when(a.toMs) : "—" }, { h: "Case", r: (a) => a.successionCaseId ?? "—" }, { h: "Reason", r: (a) => a.reason }]} />
    <h4>Audit trail</h4>
    <Table<any> rows={(c.history ?? []).map((h: any, i: number) => ({ id: String(i), ...h }))} empty="—" cols={[{ h: "When", r: (h) => when(h.atMs) }, { h: "Stage", r: (h) => STAGES[h.stage - 1] },
      { h: "Action", r: (h) => h.action.replace(/_/g, " ") }, { h: "By", r: (h) => h.by }, { h: "Note", r: (h) => h.note }]} />
  </Drawer>;
}
