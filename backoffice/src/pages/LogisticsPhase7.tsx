import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { Panel, Table, useAction } from "../lib/ui";

/**
 * Logistics Phase 7 in the Control Centre: contract pricing per organisation (finance) and claims
 * (operations or finance review / approve / reject; finance settles). Server: functions/src/logistics/phase7.ts.
 */
const K = (n?: number | null) => `K ${((n ?? 0) / 100).toLocaleString("en-ZM", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (ms?: number | null) => (ms ? new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const toMs = (d: string) => (d ? new Date(`${d}T00:00:00+02:00`).getTime() : null);

export function ContractsPanel({ fin, accounts }: { fin: boolean; accounts: any[] }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [f, setF] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_logisticsContracts", {}).then((r: any) => setRows(r.contracts)).catch(() => setRows([]));
  useEffect(() => { load(); }, []);
  const edit = (c?: any) => setF({ orgId: c?.orgId ?? "", reference: c?.reference ?? "", kind: c?.fixedSendingNgwee != null ? "fixed" : "pct", pct: String(c?.sendingDiscountPct ?? 10),
    fixed: c?.fixedSendingNgwee != null ? (c.fixedSendingNgwee / 100).toFixed(2) : "", from: c ? new Date(c.validFromMs).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
    to: c?.validToMs ? new Date(c.validToMs).toISOString().slice(0, 10) : "", status: c?.status ?? "active", notes: c?.notes ?? "", reason: "" });
  const save = async () => {
    const r = await run("admin_logisticsContract_save", { orgId: f.orgId, reference: f.reference, status: f.status, notes: f.notes, reason: f.reason,
      sendingDiscountPct: f.kind === "pct" ? Number(f.pct) : 0, fixedSendingNgwee: f.kind === "fixed" ? Math.round(Number(f.fixed) * 100) : null,
      validFromMs: toMs(f.from), validToMs: toMs(f.to) }, "Contract saved.");
    if (r) { setF(null); load(); }
  };
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const active = accounts.filter((o) => o.status === "active");
  return <Panel title="Contract pricing" right={fin && !f ? <button className="btn sm" onClick={() => edit()}>New contract</button> : null}>
    <Msg />
    <p className="mute">A contract lowers only SeloNaChipa's service fee for that organisation's shipments. The delivery fee (the rider's pay) and insurance stay standard.</p>
    {f && <div className="form">
      <div className="grid2">
        <label>Organisation<select value={f.orgId} onChange={set("orgId")} disabled={!!rows?.find((c) => c.orgId === f.orgId) && f.orgId !== ""}>
          <option value="">Choose…</option>{active.map((o) => <option key={o.orgId} value={o.orgId}>{o.tradingName ?? o.name}</option>)}</select></label>
        <label>Signed contract reference<input value={f.reference} onChange={set("reference")} /></label>
        <label>Price<select value={f.kind} onChange={set("kind")}><option value="pct">% off the service fee</option><option value="fixed">Fixed service fee</option></select></label>
        {f.kind === "pct" ? <label>Discount %<input inputMode="decimal" value={f.pct} onChange={set("pct")} /></label>
          : <label>Fixed service fee (K, never above standard)<input inputMode="decimal" value={f.fixed} onChange={set("fixed")} /></label>}
        <label>Starts<input type="date" value={f.from} onChange={set("from")} /></label>
        <label>Ends (optional)<input type="date" value={f.to} onChange={set("to")} /></label>
        <label>Status<select value={f.status} onChange={set("status")}><option value="active">active</option><option value="ended">ended</option></select></label>
        <label>Notes<input value={f.notes} onChange={set("notes")} /></label>
      </div>
      <label>Reason (audit log)<input value={f.reason} onChange={set("reason")} /></label>
      <div className="row"><button className="btn" disabled={busy || !f.orgId} onClick={save}>Save</button><button className="btn out" onClick={() => setF(null)}>Cancel</button></div>
    </div>}
    <Table<any> rows={(rows ?? []).map((c) => ({ ...c, id: c.orgId }))} empty={rows ? "No contracts." : "Loading…"} cols={[
      { h: "Organisation", r: (c) => <b>{c.orgName || c.orgId}</b> }, { h: "Reference", r: (c) => c.reference },
      { h: "Price", r: (c) => c.fixedSendingNgwee != null ? `Service fee ${K(c.fixedSendingNgwee)}` : `${c.sendingDiscountPct}% off service fee` },
      { h: "Valid", r: (c) => `${day(c.validFromMs)} – ${c.validToMs ? day(c.validToMs) : "open"}` },
      { h: "Status", r: (c) => <>{c.status}{c.activeNow ? <div className="mute">applying now</div> : null}</> }, { h: "Updated by", r: (c) => <span className="mute">{c.updatedBy}</span> },
      { h: "", r: (c) => fin && <button className="link" onClick={() => edit(c)}>Edit</button> },
    ]} />
  </Panel>;
}

function AdminClaimPhotos({ c }: { c: any }) {
  const [urls, setUrls] = useState<string[] | null>(null);
  const n = (c.photos ?? []).length;
  if (!n) return <span className="mute">—</span>;
  return <>{!urls ? <button className="btn out sm" onClick={() => callAdmin("admin_logisticsClaimPhotos", { claimId: c.id }).then((r: any) => setUrls(r.photos.map((p: any) => p.url))).catch((e: any) => alert(e.message))}>View {n}</button>
    : <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>{urls.map((u) => <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt="Claim photo" style={{ width: 56, height: 56, objectFit: "cover", borderRadius: 4 }} /></a>)}</div>}</>;
}

export function ClaimsPanel({ ops, fin }: { ops: boolean; fin: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null), [status, setStatus] = useState("submitted");
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_logisticsClaims", status === "all" ? {} : { status }).then((r: any) => setRows(r.claims)).catch(() => setRows([]));
  useEffect(() => { load(); }, [status]);
  const act = async (c: any, action: string) => {
    const extra: Record<string, unknown> = {};
    if (action === "approve") { const v = prompt(`Approve how much? (K, at most ${K(c.capNgwee)})`, (c.amountNgwee / 100).toFixed(2)); if (!v) return; extra.approvedNgwee = Math.round(Number(v) * 100); }
    if (action === "settle") { if (!confirm(`Settle ${K(c.approvedNgwee)} for ${c.orgName}? OK = credit their postpaid account. Cancel to choose mobile money.`)) {
      if (!confirm(`Send ${K(c.approvedNgwee)} by mobile money to the organisation's payout number?`)) return; extra.method = "mobile_money"; } else extra.method = "account_credit"; }
    const note = action === "approve" || action === "reject" ? prompt("Note for the customer (they see this)") : action === "review" ? "" : "";
    if (note === null) return;
    await run("admin_logisticsClaimDecide", { id: c.id, action, note, ...extra }, "Saved."); load();
  };
  const can = ops || fin;
  return <Panel title="Claims" right={<select value={status} onChange={(e) => setStatus(e.target.value)}>{["submitted", "under_review", "approved", "rejected", "paid", "all"].map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}</select>}>
    <Msg />
    <Table<any> rows={rows ?? []} empty={rows ? "No claims here." : "Loading…"} cols={[
      { h: "Organisation", r: (c) => <><b>{c.orgName}</b><div className="mute">{c.parcelId}</div></> }, { h: "Type", r: (c) => c.type },
      { h: "Claimed", r: (c) => <>{K(c.amountNgwee)}<div className="mute">cap {K(c.capNgwee)}</div></> }, { h: "Approved", r: (c) => c.approvedNgwee != null ? K(c.approvedNgwee) : "—" },
      { h: "What happened", r: (c) => <span className="mute">{c.description}</span> }, { h: "Photos", r: (c) => <AdminClaimPhotos c={c} /> }, { h: "Status", r: (c) => <>{c.status.replace("_", " ")}{c.settlementMethod ? <div className="mute">{c.settlementMethod.replace("_", " ")}</div> : null}</> },
      { h: "Made", r: (c) => day(c.createdAt) },
      { h: "", r: (c) => can && <div className="row">
        {c.status === "submitted" && <button className="btn out sm" disabled={busy} onClick={() => act(c, "review")}>Review</button>}
        {c.status === "under_review" && <button className="btn sm" disabled={busy} onClick={() => act(c, "approve")}>Approve</button>}
        {["submitted", "under_review"].includes(c.status) && <button className="btn out sm danger" disabled={busy} onClick={() => act(c, "reject")}>Reject</button>}
        {c.status === "approved" && fin && <button className="btn sm" disabled={busy} onClick={() => act(c, "settle")}>Settle</button>}</div> },
    ]} />
    <p className="mute">Lost or damaged: up to the declared value (if insured) plus fees paid. Late: up to the service fee. Settling is finance only, as an account credit or a mobile money payout.</p>
  </Panel>;
}
