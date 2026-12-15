import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { download, km, toCsv } from "../lib/format";
import { useSession } from "../lib/session";
import { Kpi, Page, Panel, Pill, Table, useAction } from "../lib/ui";

/**
 * Seller withdrawal fees (functions/src/payouts/withdrawalFees.ts, docs/WITHDRAWAL_FEES.md).
 * Sellers are credited 100% of eligible proceeds; platform commission, the platform withdrawal fee and the payment
 * gateway's transfer fee are deducted only when a seller withdraws. One rule per component applies (seller › seller
 * category › territory › global). Only Super Administrators change rules or the switch; every change needs a reason and is
 * kept in the history. A withdrawal keeps the rules it was priced with.
 */
const COMPONENTS: [string, string][] = [["COMMISSION", "Platform commission"], ["WITHDRAWAL_FEE", "Platform withdrawal fee"], ["GATEWAY_FEE", "Payment gateway transfer fee"]];
const LABEL = Object.fromEntries(COMPONENTS);
const SELLER_CATEGORIES = ["", "RETAIL", "RESTAURANT", "CAR_DEALER", "REAL_ESTATE"];
const GROUPS = ["status", "seller", "category", "territory", "country", "gateway", "day"];
const day = (ms?: number | null) => (ms ? new Date(ms).toISOString().slice(0, 10) : "—");
const scope = (r: any) => [r.sellerUid ? `Seller ${r.sellerUid}` : null, r.sellerCategory ? `${r.sellerCategory} sellers` : null, r.territoryId ? `Territory ${r.territoryId}` : null,
  r.countryCode ?? null, r.gateway ? `via ${r.gateway}` : null].filter(Boolean).join(" · ") || "Global";
const amount = (r: any) => {
  if (!r) return "—";
  const kind = r.component === "COMMISSION" ? (r.basis ?? "ACCRUED") : (r.type ?? "PERCENT");
  const base = kind === "ACCRUED" ? "Accrued at each sale's agreed rate" : kind === "FIXED" ? `${km(r.fixedMinor, null)} fixed` : `${r.pct}%`;
  return base + (r.minMinor != null ? ` · min ${km(r.minMinor, null)}` : "") + (r.maxMinor != null ? ` · max ${km(r.maxMinor, null)}` : "") + (r.deductedByGateway ? " · gateway deducts it" : "");
};
const blank = { id: "", component: "WITHDRAWAL_FEE", basis: "ACCRUED", type: "PERCENT", pct: "1", fixedMinor: "", minMinor: "", maxMinor: "", sellerUid: "", sellerCategory: "", territoryId: "",
  countryCode: "", gateway: "", deductedByGateway: false, from: new Date().toISOString().slice(0, 10), to: "", enabled: true, reason: "" };

export default function WithdrawalFees() {
  const { admin } = useSession();
  const superAdmin = admin?.role === "super_admin";
  const [tab, setTab] = useState<"rules" | "dry" | "report">("rules");
  return <Page title="Seller withdrawal fees" sub="100% of proceeds to the Selo Ledger · commission and charges deducted only on withdrawal"
    right={<div className="tabs">{(["rules", "dry", "report"] as const).map((t) => <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
      {t === "rules" ? "Switch & rules" : t === "dry" ? "Dry run" : "Reports"}</button>)}</div>}>
    {tab === "rules" ? <Rules superAdmin={superAdmin} /> : tab === "dry" ? <DryRun /> : <Report />}
  </Page>;
}

function Rules({ superAdmin }: { superAdmin: boolean }) {
  const [d, setD] = useState<any>(null), [f, setF] = useState<any>(null), [sw, setSw] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("wfees_config", {}).then(setD).catch((e) => setD({ settings: { enabled: false }, rules: [], history: [], error: (e as Error).message }));
  useEffect(() => { load(); }, []);
  const money = (v: string) => (v === "" ? null : Math.round(Number(v) * 100));
  const edit = (r?: any) => setF(r ? { ...blank, ...r, pct: String(r.pct ?? ""), fixedMinor: r.fixedMinor ? String(r.fixedMinor / 100) : "", minMinor: r.minMinor != null ? String(r.minMinor / 100) : "",
    maxMinor: r.maxMinor != null ? String(r.maxMinor / 100) : "", sellerUid: r.sellerUid ?? "", sellerCategory: r.sellerCategory ?? "", territoryId: r.territoryId ?? "", countryCode: r.countryCode ?? "",
    gateway: r.gateway ?? "", from: day(r.effectiveFromMs), to: r.expiresAtMs ? day(r.expiresAtMs) : "", reason: "" } : { ...blank });
  const save = async () => {
    const body = { id: f.id || undefined, component: f.component, basis: f.basis, type: f.type, pct: Number(f.pct || 0), fixedMinor: money(f.fixedMinor) ?? 0, minMinor: money(f.minMinor),
      maxMinor: money(f.maxMinor), sellerUid: f.sellerUid || null, sellerCategory: f.sellerCategory || null, territoryId: f.territoryId || null, countryCode: f.countryCode || null,
      gateway: f.component === "GATEWAY_FEE" ? f.gateway || null : null, deductedByGateway: f.component === "GATEWAY_FEE" && f.deductedByGateway, effectiveFromMs: Date.parse(f.from),
      expiresAtMs: f.to ? Date.parse(f.to) : null, enabled: f.enabled, reason: f.reason };
    if (await run("wfees_ruleSave", body, "Saved. Withdrawals already priced keep their rules.")) { setF(null); load(); }
  };
  const saveSwitch = async () => { if (await run("wfees_settingsSave", { enabled: sw.enabled, reason: sw.reason }, sw.enabled ? "Withdrawal fees are on." : "Withdrawal fees are off.")) { setSw(null); load(); } };
  if (!d) return <div className="empty">Loading…</div>;
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const kind = f ? (f.component === "COMMISSION" ? f.basis : f.type) : "";
  const on = d.settings?.enabled === true;
  return <>
    <Msg />
    {d.error && <div className="banner err">{d.error}</div>}
    <div className="kpis">
      <Kpi label="Mode" value={on ? "On withdrawal" : "At sale (unchanged)"} tone={on ? "up" : undefined} note={on ? `since ${day(d.settings.enabledAtMs)}` : "commission is taken when each sale is credited"} />
      <Kpi label="Rules" value={d.rules.length} note={`${d.rules.filter((r: any) => r.enabled).length} enabled`} />
      <Kpi label="Gateway fee rules" value={d.rules.filter((r: any) => r.component === "GATEWAY_FEE" && r.enabled).length} note="none configured = no gateway fee is deducted" />
    </div>
    <Panel title="Switch" right={superAdmin ? <button className="btn" onClick={() => setSw({ enabled: !on, reason: "" })}>{on ? "Turn off" : "Turn on"}</button> : <small>Only Super Administrators can change this.</small>}>
      <p className="mute">On: every seller category (marketplace, restaurants, car dealers, real estate, services) is credited the full eligible amount; the commission each sale would have paid is recorded and collected when the seller withdraws, with the withdrawal fee and any gateway fee configured below. Existing balances are never charged commission and are not changed. Off: commission is taken at sale time exactly as before; commission recorded while it was on is still collected once on the next withdrawal.</p>
      {sw && <div className="grid2">
        <div className="field"><label>Reason (kept in the history)</label><input value={sw.reason} onChange={(e) => setSw({ ...sw, reason: e.target.value })} /></div>
        <div><button className="btn" disabled={busy || sw.reason.trim().length < 3} onClick={saveSwitch}>{sw.enabled ? "Turn on withdrawal fees" : "Turn off withdrawal fees"}</button> <button className="btn ghost" onClick={() => setSw(null)}>Cancel</button></div>
      </div>}
    </Panel>
    <Panel title="Rules" right={superAdmin ? <button className="btn" onClick={() => edit()}>New rule</button> : null}>
      <p className="mute">One rule per component applies to a withdrawal: seller-specific › seller category › territory › global (a country narrows any of them). Rules never stack. With no commission rule, the commission accrued at each sale's agreed rate is collected. Gateway fees are only what you configure from the gateway's published tariff; they are recorded as gateway charges, never as SeloNaChipa revenue. If the gateway deducts its charge from the transfer itself, tick "gateway deducts it" so it is not deducted twice.</p>
      <Table rows={d.rules.map((r: any) => ({ ...r, id: r.id }))} empty="No rules: only commission accrued at the agreed sale rates is collected." onRow={superAdmin ? edit : undefined} cols={[
        { h: "Component", r: (r: any) => LABEL[r.component] ?? r.component }, { h: "Applies to", r: (r: any) => scope(r) }, { h: "Amount", r: (r: any) => amount(r) },
        { h: "Effective", r: (r: any) => `${day(r.effectiveFromMs)} → ${r.expiresAtMs ? day(r.expiresAtMs) : "open"}` },
        { h: "", r: (r: any) => <Pill tone={r.enabled ? "ok" : "grey"}>{r.enabled ? "Enabled" : "Disabled"}</Pill> }]} />
    </Panel>
    {f && <Panel title={f.id ? "Change rule" : "New rule"}>
      <div className="grid2">
        <div className="field"><label>Component</label><select value={f.component} onChange={set("component")}>{COMPONENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        {f.component === "COMMISSION"
          ? <div className="field"><label>Calculation basis</label><select value={f.basis} onChange={set("basis")}><option value="ACCRUED">Accrued at each sale's agreed rate</option><option value="PERCENT">Percentage of commissionable proceeds</option><option value="FIXED">Fixed per withdrawal</option></select></div>
          : <div className="field"><label>Type</label><select value={f.type} onChange={set("type")}><option value="PERCENT">Percentage</option><option value="FIXED">Fixed</option></select></div>}
        {kind === "PERCENT" && <div className="field"><label>Percentage (max 50)</label><input type="number" min="0" max="50" step="0.01" value={f.pct} onChange={set("pct")} /></div>}
        {kind === "FIXED" && <div className="field"><label>Fixed amount (country's currency)</label><input type="number" min="0" step="0.01" value={f.fixedMinor} onChange={set("fixedMinor")} /></div>}
        <div className="field"><label>Minimum (optional, needs a country)</label><input type="number" min="0" step="0.01" value={f.minMinor} onChange={set("minMinor")} /></div>
        <div className="field"><label>Maximum (optional, needs a country)</label><input type="number" min="0" step="0.01" value={f.maxMinor} onChange={set("maxMinor")} /></div>
        <div className="field"><label>Seller ID (seller-specific)</label><input value={f.sellerUid} onChange={set("sellerUid")} /></div>
        <div className="field"><label>Seller category</label><select value={f.sellerCategory} onChange={set("sellerCategory")}>{SELLER_CATEGORIES.map((c) => <option key={c} value={c}>{c || "All sellers"}</option>)}</select></div>
        <div className="field"><label>Territory ID</label><input value={f.territoryId} onChange={set("territoryId")} /></div>
        <div className="field"><label>Country (ISO code)</label><input value={f.countryCode} maxLength={2} onChange={set("countryCode")} placeholder="ZM" /></div>
        {f.component === "GATEWAY_FEE" && <>
          <div className="field"><label>Gateway</label><input value={f.gateway} onChange={set("gateway")} placeholder="lipila" /></div>
          <label className="check"><input type="checkbox" checked={f.deductedByGateway} onChange={set("deductedByGateway")} /> The gateway deducts this from the transfer itself</label>
        </>}
        <div className="field"><label>Effective from</label><input type="date" value={f.from} onChange={set("from")} /></div>
        <div className="field"><label>Expires (optional)</label><input type="date" value={f.to} onChange={set("to")} /></div>
        <label className="check"><input type="checkbox" checked={f.enabled} onChange={set("enabled")} /> Enabled</label>
      </div>
      <div className="field"><label>Reason for the change (kept in the history)</label><input value={f.reason} onChange={set("reason")} /></div>
      <button className="btn" disabled={busy || f.reason.trim().length < 3} onClick={save}>Save</button> <button className="btn ghost" onClick={() => setF(null)}>Cancel</button>
    </Panel>}
    <Panel title="Change history">
      <Table rows={d.history.map((h: any) => ({ ...h, id: h.id }))} cols={[
        { h: "When", r: (h: any) => new Date(h.atMs).toLocaleString() }, { h: "By", r: (h: any) => h.adminEmail ?? h.adminId },
        { h: "What", r: (h: any) => (h.ruleId === "settings" ? "Switch" : `${LABEL[h.next?.component] ?? "Rule"} · ${scope(h.next ?? {})}`) },
        { h: "Before", r: (h: any) => (h.ruleId === "settings" ? (h.previous?.enabled ? "On" : "Off") : h.previous ? amount(h.previous) : "new") },
        { h: "After", r: (h: any) => (h.ruleId === "settings" ? (h.next?.enabled ? "On" : "Off") : amount(h.next)) }, { h: "Reason", r: (h: any) => h.reason }]} />
    </Panel>
  </>;
}

function DryRun() {
  const [d, setD] = useState<any>(null), [err, setErr] = useState(""), [seller, setSeller] = useState("");
  const load = () => { setErr(""); setD(null); callAdmin("wfees_dryRun", seller ? { sellerUid: seller } : { limit: 200 }).then(setD).catch((e) => setErr((e as Error).message)); };
  useEffect(() => { load(); }, []);
  const t = (k: string) => (d?.rows ?? []).reduce((a: number, r: any) => a + (r[k] ?? 0), 0);
  return <>
    <Panel title="Dry run" right={<span><input value={seller} onChange={(e) => setSeller(e.target.value)} placeholder="Seller ID (optional)" /> <button className="btn" onClick={load}>Run</button></span>}>
      <p className="mute">Nothing is written. Shows each seller's balance today, how much of it is commissionable (proceeds credited since the switch) and what a withdrawal now would deduct and pay under the current rules, as if the switch were on. Balances are never changed by switching.</p>
    </Panel>
    {err && <div className="banner err">{err}</div>}
    {!d && !err && <div className="empty">Calculating…</div>}
    {d && <>
      <div className="kpis">
        <Kpi label="Seller balances" value={km(t("balanceMinor"), null)} note={`${d.rows.length} sellers`} />
        <Kpi label="Of which before the switch" value={km(t("legacyMinor"), null)} note="never charged commission" />
        <Kpi label="Deductions if all withdrew now" value={km(t("commissionMinor") + t("withdrawalFeeMinor") + t("gatewayFeeMinor"), null)} />
        <Kpi label="Net payable" value={km(t("netMinor"), null)} />
      </div>
      <Panel title="Before / after by seller" right={<button className="btn ghost" onClick={() => download("withdrawal-fees-dry-run.csv", toCsv(d.rows))}>Export CSV</button>}>
        <Table rows={d.rows.map((r: any) => ({ ...r, id: r.sellerUid }))} empty="No seller balances." cols={[
          { h: "Seller", r: (r: any) => r.name || r.sellerUid }, { h: "Category", r: (r: any) => r.sellerCategory ?? "—" }, { h: "Territory", r: (r: any) => r.territoryId ?? "—" },
          { h: "Balance", r: (r: any) => km(r.balanceMinor, null) }, { h: "Before switch", r: (r: any) => km(r.legacyMinor, null) }, { h: "Commissionable", r: (r: any) => km(r.commissionableMinor, null) },
          { h: "Commission", r: (r: any) => km(r.commissionMinor, null) }, { h: "Withdrawal fee", r: (r: any) => km(r.withdrawalFeeMinor, null) },
          { h: "Gateway fee", r: (r: any) => km(r.gatewayFeeMinor, null) }, { h: "Net", r: (r: any) => km(r.netMinor, null) }]} />
      </Panel>
    </>}
  </>;
}

function Report() {
  const [q, setQ] = useState<any>({ groupBy: "status", from: day(Date.now() - 30 * 86_400_000), to: day(Date.now() + 86_400_000), countryCode: "", territoryId: "", sellerCategory: "", sellerUid: "", gateway: "", role: "SELLER" });
  const [d, setD] = useState<any>(null), [err, setErr] = useState("");
  const load = () => { setErr(""); setD(null);
    const { from, to, ...rest } = q; const body: Record<string, unknown> = { fromMs: Date.parse(from), toMs: Date.parse(to) };
    for (const [k, v] of Object.entries(rest)) if (v) body[k] = v;
    callAdmin("wfees_report", body).then(setD).catch((e) => setErr((e as Error).message)); };
  useEffect(() => { load(); }, []);
  const set = (k: string) => (e: any) => setQ({ ...q, [k]: e.target.value });
  return <>
    <Panel title="Filters">
      <div className="kpis">
        <div className="field"><label>From</label><input type="date" value={q.from} onChange={set("from")} /></div>
        <div className="field"><label>To</label><input type="date" value={q.to} onChange={set("to")} /></div>
        <div className="field"><label>Group by</label><select value={q.groupBy} onChange={set("groupBy")}>{GROUPS.map((g) => <option key={g}>{g}</option>)}</select></div>
        <div className="field"><label>Ledger</label><select value={q.role} onChange={set("role")}><option value="SELLER">Sellers</option><option value="AGENT">Agents</option><option value="RIDER">Riders</option></select></div>
        <div className="field"><label>Seller category</label><select value={q.sellerCategory} onChange={set("sellerCategory")}>{SELLER_CATEGORIES.map((c) => <option key={c} value={c}>{c || "All"}</option>)}</select></div>
        {[["countryCode", "Country"], ["territoryId", "Territory"], ["sellerUid", "Seller ID"], ["gateway", "Gateway"]].map(([k, l]) => <div className="field" key={k}><label>{l}</label><input value={q[k]} onChange={set(k)} /></div>)}
      </div>
      <button className="btn" onClick={load}>Run report</button>
    </Panel>
    {err && <div className="banner err">{err}</div>}
    {!d && !err && <div className="empty">Loading…</div>}
    {d && <>
      <div className="kpis">
        <Kpi label="Proceeds credited (full)" value={km(d.totals.proceedsCreditedMinor, null)} note="since the switch, in this period" />
        <Kpi label="Gross withdrawn" value={km(d.totals.grossMinor, null)} note={`${d.totals.requests} requests · ${d.totals.pending} in progress · ${d.totals.failed} failed`} />
        <Kpi label="Commission collected" value={km(d.totals.commissionMinor, null)} />
        <Kpi label="Withdrawal fees collected" value={km(d.totals.withdrawalFeeMinor, null)} />
        <Kpi label="Gateway charges (not revenue)" value={km(d.totals.gatewayFeeMinor, null)} />
        <Kpi label="Net paid" value={km(d.totals.netMinor, null)} />
        <Kpi label="Reconciliation issues" value={d.issues.length} tone={d.issues.length ? "dn" : "up"} note="gross ≠ deductions + net" />
      </div>
      <Panel title={`By ${d.groupBy}`} right={<button className="btn ghost" onClick={() => download(`withdrawal-fees-${q.from}-${q.to}.csv`, toCsv(d.rows))}>Export CSV</button>}>
        <Table rows={d.groups.map((g: any) => ({ ...g, id: g.key }))} cols={[
          { h: d.groupBy, r: (g: any) => g.key }, { h: "Requests", r: (g: any) => g.count }, { h: "Gross (completed)", r: (g: any) => km(g.grossMinor, null) },
          { h: "Commission", r: (g: any) => km(g.commissionMinor, null) }, { h: "Withdrawal fee", r: (g: any) => km(g.withdrawalFeeMinor, null) },
          { h: "Gateway fee", r: (g: any) => km(g.gatewayFeeMinor, null) }, { h: "Net", r: (g: any) => km(g.netMinor, null) }, { h: "In progress", r: (g: any) => g.pending }, { h: "Failed", r: (g: any) => g.failed }]} />
      </Panel>
      <Panel title="Withdrawals">
        <Table rows={d.rows.map((r: any) => ({ ...r, id: r.id }))} cols={[
          { h: "Date", r: (r: any) => new Date(r.atMs).toLocaleString() }, { h: "Seller", r: (r: any) => r.sellerUid }, { h: "Reference", r: (r: any) => r.reference },
          { h: "Gross", r: (r: any) => km(r.grossMinor, null) }, { h: "Commission", r: (r: any) => km(r.commissionMinor, null) }, { h: "Wd fee", r: (r: any) => km(r.withdrawalFeeMinor, null) },
          { h: "Gateway", r: (r: any) => km(r.gatewayFeeMinor, null) }, { h: "Net", r: (r: any) => km(r.netMinor, null) },
          { h: "Status", r: (r: any) => <Pill tone={r.status === "COMPLETED" ? "ok" : r.status === "FAILED" ? "red" : "info"}>{r.status}</Pill> }]} />
      </Panel>
    </>}
  </>;
}
