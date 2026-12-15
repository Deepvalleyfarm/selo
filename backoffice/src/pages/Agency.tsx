import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { download, km, toCsv } from "../lib/format";
import { useSession } from "../lib/session";
import { Kpi, Page, Panel, Pill, Table, useAction } from "../lib/ui";

/**
 * Agency Commission & Platform Fee Configuration + Agency Financial Reconciliation (agency/engine.ts).
 * Buyer → seller ledger · successful sale → agent commission · commission → SeloNaChipa fee · net → agent ledger.
 * Only Super Administrators change the fee; every change needs a reason and is kept in the history. Earned commissions
 * keep the fee they were earned under.
 */
const CATEGORIES = ["", "Fresh produce", "Groceries", "Fast food", "Electronics", "Phones & accessories", "Fashion", "Beauty", "Home", "Furniture", "Hardware",
  "Building materials", "Agriculture", "Baby", "Vehicles & parts", "Services", "Other"];
const SELLER_CATEGORIES = ["", "RETAIL", "RESTAURANT", "CAR_DEALER", "REAL_ESTATE"];
const GROUPS = ["status", "country", "territory", "seller", "agent", "category", "agreement", "feeConfig", "day"];
const day = (ms?: number | null) => (ms ? new Date(ms).toISOString().slice(0, 10) : "—");
const scope = (c: any) => [c.countryCode ?? "All countries", c.category ?? "all categories", c.sellerCategory ? `${c.sellerCategory} sellers` : "all sellers"].join(" · ");
const fee = (c: any) => (c.type === "FIXED" ? `${km(c.fixedMinor, null)} fixed` : `${c.pct}% of commission`) + (c.minMinor != null ? ` · min ${km(c.minMinor, null)}` : "") + (c.maxMinor != null ? ` · max ${km(c.maxMinor, null)}` : "");
const tone = (s: string) => (["CREDITED", "PAID"].includes(s) ? "ok" : ["PENDING", "ELIGIBLE", "APPROVED", "PAYABLE", "WITHDRAWAL_REQUESTED", "PROCESSING"].includes(s) ? "info"
  : ["DISPUTED", "FAILED"].includes(s) ? "warn" : s === "REVERSED" ? "red" : "grey") as "ok" | "info" | "warn" | "red" | "grey";
const blank = { id: "", type: "PERCENT", pct: "10", fixedMinor: "", countryCode: "", category: "", sellerCategory: "", minMinor: "", maxMinor: "", from: new Date().toISOString().slice(0, 10), to: "", enabled: true, reason: "" };

export default function Agency() {
  const { admin } = useSession();
  const superAdmin = admin?.role === "super_admin";
  const [tab, setTab] = useState<"fees" | "recon">("fees");
  return <Page title="Agency commissions" sub="Seller-direct payments · agent commission ledger · SeloNaChipa platform fee on commissions"
    right={<div className="tabs">{(["fees", "recon"] as const).map((t) => <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{t === "fees" ? "Fee configuration" : "Financial reconciliation"}</button>)}</div>}>
    {tab === "fees" ? <Fees superAdmin={superAdmin} /> : <Recon />}
  </Page>;
}

function Fees({ superAdmin }: { superAdmin: boolean }) {
  const [d, setD] = useState<any>(null), [f, setF] = useState<any>(null), [del, setDel] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("agency_feeConfigs", {}).then(setD).catch((e) => setD({ configs: [], history: [], delegations: [], error: (e as Error).message }));
  useEffect(() => { load(); }, []);
  const edit = (c?: any) => setF(c ? { ...blank, ...c, pct: String(c.pct ?? ""), fixedMinor: c.fixedMinor ? String(c.fixedMinor / 100) : "", countryCode: c.countryCode ?? "", category: c.category ?? "",
    sellerCategory: c.sellerCategory ?? "", minMinor: c.minMinor != null ? String(c.minMinor / 100) : "", maxMinor: c.maxMinor != null ? String(c.maxMinor / 100) : "",
    from: day(c.effectiveFromMs), to: c.expiresAtMs ? day(c.expiresAtMs) : "", reason: "" } : { ...blank });
  const money = (v: string) => (v === "" ? null : Math.round(Number(v) * 100));
  const save = async () => {
    const body = { id: f.id || undefined, type: f.type, pct: Number(f.pct), fixedMinor: money(f.fixedMinor) ?? 0, countryCode: f.countryCode || null, category: f.category || null,
      sellerCategory: f.sellerCategory || null, minMinor: money(f.minMinor), maxMinor: money(f.maxMinor), effectiveFromMs: Date.parse(f.from),
      expiresAtMs: f.to ? Date.parse(f.to) : null, enabled: f.enabled, reason: f.reason };
    if (await run("agency_feeConfigSave", body, "Saved. Commissions already earned keep their fee.")) { setF(null); load(); }
  };
  const saveDel = async () => {
    if (await run("agency_feeDelegationSave", { orgId: del.orgId, countryCode: del.countryCode, maxPct: del.maxPct === "" ? null : Number(del.maxPct), enabled: del.enabled, reason: del.reason }, "Delegation saved.")) { setDel(null); load(); }
  };
  if (!d) return <div className="empty">Loading…</div>;
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  return <>
    <Msg />
    {d.error && <div className="banner err">{d.error}</div>}
    <div className="kpis">
      <Kpi label="Configurations" value={d.configs.length} note={`${d.configs.filter((c: any) => c.enabled).length} enabled`} />
      <Kpi label="Fallback fee" value={`${d.platformDefaultPct}%`} note="platform config, used when no configuration matches" />
      <Kpi label="Territory Partner delegations" value={d.delegations.filter((x: any) => x.enabled).length} />
    </div>
    <Panel title="Platform fee on agent commissions" right={superAdmin ? <button className="btn" onClick={() => edit()}>New configuration</button> : <small>Only Super Administrators can change these.</small>}>
      <p className="mute">The fee is charged on the agent's gross commission, never on the purchase, and only when the commission is earned. Precedence: country › product category › seller category › global; a configuration that combines them is more specific still.</p>
      <Table rows={d.configs.map((c: any) => ({ ...c, id: c.id }))} empty="No configurations: the fallback fee applies." onRow={superAdmin ? edit : undefined} cols={[
        { h: "Applies to", r: (c: any) => scope(c) }, { h: "Fee", r: (c: any) => fee(c) },
        { h: "Effective", r: (c: any) => `${day(c.effectiveFromMs)} → ${c.expiresAtMs ? day(c.expiresAtMs) : "open"}` },
        { h: "Set by", r: (c: any) => (c.partnerOrgId ? <Pill tone="fund">Territory Partner</Pill> : "Super Admin") },
        { h: "", r: (c: any) => <Pill tone={c.enabled ? "ok" : "grey"}>{c.enabled ? "Enabled" : "Disabled"}</Pill> }]} />
    </Panel>
    {f && <Panel title={f.id ? "Change configuration" : "New configuration"}>
      <div className="grid2">
        <div className="field"><label>Fee type</label><select value={f.type} onChange={set("type")}><option value="PERCENT">Percentage of the gross commission</option><option value="FIXED">Fixed fee per commission</option></select></div>
        {f.type === "PERCENT" ? <div className="field"><label>Fee (% of commission)</label><input type="number" min="0" max="100" step="0.1" value={f.pct} onChange={set("pct")} /></div>
          : <div className="field"><label>Fixed fee (in the country's currency)</label><input type="number" min="0" step="0.01" value={f.fixedMinor} onChange={set("fixedMinor")} /></div>}
        <div className="field"><label>Country (ISO code, blank = all)</label><input value={f.countryCode} maxLength={2} onChange={set("countryCode")} placeholder="ZM" /></div>
        <div className="field"><label>Product category</label><select value={f.category} onChange={set("category")}>{CATEGORIES.map((c) => <option key={c} value={c}>{c || "All categories"}</option>)}</select></div>
        <div className="field"><label>Seller category</label><select value={f.sellerCategory} onChange={set("sellerCategory")}>{SELLER_CATEGORIES.map((c) => <option key={c} value={c}>{c || "All sellers"}</option>)}</select></div>
        <div className="field"><label>Minimum fee (optional, needs a country)</label><input type="number" min="0" step="0.01" value={f.minMinor} onChange={set("minMinor")} /></div>
        <div className="field"><label>Maximum fee (optional, needs a country)</label><input type="number" min="0" step="0.01" value={f.maxMinor} onChange={set("maxMinor")} /></div>
        <div className="field"><label>Effective from</label><input type="date" value={f.from} onChange={set("from")} /></div>
        <div className="field"><label>Expires (optional)</label><input type="date" value={f.to} onChange={set("to")} /></div>
        <label className="check"><input type="checkbox" checked={f.enabled} onChange={set("enabled")} /> Enabled</label>
      </div>
      <div className="field"><label>Reason for the change (kept in the history)</label><input value={f.reason} onChange={set("reason")} /></div>
      <button className="btn" disabled={busy || f.reason.trim().length < 3} onClick={save}>Save</button> <button className="btn ghost" onClick={() => setF(null)}>Cancel</button>
    </Panel>}
    <Panel title="Territory Partner fee delegation" right={superAdmin ? <button className="btn ghost" onClick={() => setDel({ orgId: "", countryCode: "", maxPct: "", enabled: true, reason: "" })}>Delegate</button> : null}>
      <p className="mute">A Territory Partner can set a percentage fee for its own country only when delegated here, within the cap. Territory Partner revenue shares of SeloNaChipa's fee are accounted for separately and never deducted from the agent's commission.</p>
      <Table rows={d.delegations.map((x: any) => ({ ...x, id: x.orgId }))} empty="No delegations: only Super Administrators set fees." cols={[
        { h: "Partner organisation", r: (x: any) => x.orgId }, { h: "Country", r: (x: any) => x.countryCode }, { h: "Cap", r: (x: any) => (x.maxPct != null ? `${x.maxPct}%` : "—") },
        { h: "Reason", r: (x: any) => x.reason }, { h: "", r: (x: any) => <Pill tone={x.enabled ? "ok" : "grey"}>{x.enabled ? "Allowed" : "Withdrawn"}</Pill> }]} />
      {del && <div className="grid2" style={{ marginTop: 10 }}>
        <div className="field"><label>Partner organisation ID</label><input value={del.orgId} onChange={(e) => setDel({ ...del, orgId: e.target.value })} /></div>
        <div className="field"><label>Country</label><input value={del.countryCode} maxLength={2} onChange={(e) => setDel({ ...del, countryCode: e.target.value })} /></div>
        <div className="field"><label>Highest fee allowed (%)</label><input type="number" value={del.maxPct} onChange={(e) => setDel({ ...del, maxPct: e.target.value })} /></div>
        <label className="check"><input type="checkbox" checked={del.enabled} onChange={(e) => setDel({ ...del, enabled: e.target.checked })} /> Allowed</label>
        <div className="field"><label>Reason</label><input value={del.reason} onChange={(e) => setDel({ ...del, reason: e.target.value })} /></div>
        <div><button className="btn" disabled={busy || !del.orgId || !del.countryCode || del.reason.length < 3} onClick={saveDel}>Save delegation</button></div>
      </div>}
    </Panel>
    <Panel title="Change history">
      <Table rows={d.history.map((h: any) => ({ ...h, id: h.id }))} cols={[
        { h: "When", r: (h: any) => new Date(h.atMs).toLocaleString() }, { h: "By", r: (h: any) => h.adminEmail ?? (h.partnerOrgId ? `Partner ${h.partnerOrgId}` : h.adminId) },
        { h: "Applies to", r: (h: any) => scope(h) }, { h: "Before", r: (h: any) => (h.previous ? fee(h.previous) : "new") }, { h: "After", r: (h: any) => fee(h.next) },
        { h: "Effective", r: (h: any) => day(h.effectiveFromMs) }, { h: "Reason", r: (h: any) => h.reason }]} />
    </Panel>
  </>;
}

function Recon() {
  const [q, setQ] = useState<any>({ groupBy: "status", from: day(Date.now() - 30 * 86_400_000), to: day(Date.now() + 86_400_000), countryCode: "", sellerUid: "", agentUid: "", category: "", status: "", agreementId: "", feeConfigId: "", territoryId: "", transactionId: "" });
  const [d, setD] = useState<any>(null), [err, setErr] = useState("");
  const load = () => { setErr(""); setD(null);
    const { from, to, ...rest } = q; const body: Record<string, unknown> = { fromMs: Date.parse(from), toMs: Date.parse(to) };
    for (const [k, v] of Object.entries(rest)) if (v) body[k] = v;
    callAdmin("agency_reconciliation", body).then(setD).catch((e) => setErr((e as Error).message)); };
  useEffect(() => { load(); }, []);
  const set = (k: string) => (e: any) => setQ({ ...q, [k]: e.target.value });
  const t = (d?.groups ?? []).reduce((a: any, g: any) => { for (const k of ["count", "purchaseMinor", "sellerProceedsMinor", "grossCommissionMinor", "platformFeeMinor", "netCommissionMinor", "paidOutMinor"]) a[k] = (a[k] ?? 0) + g[k]; return a; }, {});
  return <>
    <Panel title="Filters">
      <div className="kpis">
        <div className="field"><label>From</label><input type="date" value={q.from} onChange={set("from")} /></div>
        <div className="field"><label>To</label><input type="date" value={q.to} onChange={set("to")} /></div>
        <div className="field"><label>Group by</label><select value={q.groupBy} onChange={set("groupBy")}>{GROUPS.map((g) => <option key={g}>{g}</option>)}</select></div>
        <div className="field"><label>Country</label><input value={q.countryCode} onChange={set("countryCode")} placeholder="ZM" /></div>
        {[["sellerUid", "Seller ID"], ["agentUid", "Agent ID"], ["category", "Product category"], ["status", "Commission status"], ["agreementId", "Agreement"], ["feeConfigId", "Fee configuration"],
          ["territoryId", "Territory"], ["transactionId", "Transaction"]].map(([k, l]) => <div className="field" key={k}><label>{l}</label><input value={q[k]} onChange={set(k)} /></div>)}
      </div>
      <button className="btn" onClick={load}>Run reconciliation</button>
    </Panel>
    {err && <div className="banner err">{err}</div>}
    {!d && !err && <div className="empty">Reconciling…</div>}
    {d && <>
      <div className="kpis">
        <Kpi label="Buyer purchases → seller ledger" value={km(t.sellerProceedsMinor ?? 0, null)} note={`${t.count ?? 0} agent-attributed sales`} />
        <Kpi label="Gross agent commission" value={km(t.grossCommissionMinor ?? 0, null)} />
        <Kpi label="SeloNaChipa platform fee" value={km(t.platformFeeMinor ?? 0, null)} />
        <Kpi label="Net to agent ledgers" value={km(t.netCommissionMinor ?? 0, null)} note={`${km(t.paidOutMinor ?? 0, null)} paid out`} />
        <Kpi label="Issues" value={d.totals.issues} tone={d.totals.issues ? "dn" : "up"} />
      </div>
      <Panel title={d.totals.issues ? "Issues to resolve" : "No missing postings, duplicates or wrong beneficiaries"}>
        <Table rows={d.issues.map((i: any, n: number) => ({ ...i, id: `${n}` }))} empty="Every purchase, commission, fee, net credit and payout reconciles." cols={[
          { h: "Transaction", r: (i: any) => i.orderId }, { h: "Issue", r: (i: any) => <Pill tone="red">{i.issue.replace(/_/g, " ")}</Pill> }, { h: "Detail", r: (i: any) => i.detail }]} />
      </Panel>
      <Panel title={`By ${d.groupBy}`} right={<button className="btn ghost" onClick={() => download(`agency-reconciliation-${q.from}-${q.to}.csv`, toCsv(d.rows.map((r: any) => ({ ...r, issues: r.issues.map((i: any) => i.issue).join(" ") }))))}>Export CSV</button>}>
        <Table rows={d.groups.map((g: any) => ({ ...g, id: g.key }))} cols={[
          { h: d.groupBy, r: (g: any) => g.key }, { h: "Sales", r: (g: any) => g.count }, { h: "Purchases", r: (g: any) => km(g.purchaseMinor, null) },
          { h: "Seller proceeds", r: (g: any) => km(g.sellerProceedsMinor, null) }, { h: "Gross commission", r: (g: any) => km(g.grossCommissionMinor, null) },
          { h: "Platform fee", r: (g: any) => km(g.platformFeeMinor, null) }, { h: "Net to agents", r: (g: any) => km(g.netCommissionMinor, null) },
          { h: "Paid out", r: (g: any) => km(g.paidOutMinor, null) }, { h: "Issues", r: (g: any) => (g.issues ? <Pill tone="red">{g.issues}</Pill> : "—") }]} />
      </Panel>
      <Panel title="Transactions">
        <Table rows={d.rows.map((r: any) => ({ ...r, id: r.transactionRef }))} cols={[
          { h: "Transaction", r: (r: any) => r.transactionRef }, { h: "Seller", r: (r: any) => r.sellerName }, { h: "Agent", r: (r: any) => r.agentUid },
          { h: "Purchase", r: (r: any) => km(r.purchaseMinor, r.currency) }, { h: "Seller proceeds", r: (r: any) => km(r.sellerProceedsMinor, r.currency) },
          { h: "Rate", r: (r: any) => r.rate }, { h: "Gross", r: (r: any) => km(r.grossCommissionMinor, r.currency) }, { h: "Fee", r: (r: any) => km(r.platformFeeMinor, r.currency) },
          { h: "Net", r: (r: any) => km(r.netCommissionMinor, r.currency) }, { h: "Status", r: (r: any) => <Pill tone={tone(r.status)}>{r.statusLabel}</Pill> },
          { h: "", r: (r: any) => (r.issues.length ? <Pill tone="red">{r.issues.length} issue(s)</Pill> : <Pill tone="ok">OK</Pill>) }]} />
      </Panel>
    </>}
  </>;
}
