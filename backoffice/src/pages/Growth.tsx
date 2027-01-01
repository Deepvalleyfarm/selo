import { useEffect, useState, type ReactNode } from "react";
import { callAdmin } from "../lib/data";
import { k, when } from "../lib/format";
import { useSession } from "../lib/session";
import { Kpi, Page, Panel, Pill, Table, useAction } from "../lib/ui";
import GrowthTp from "./GrowthTp";

/**
 * Growth Network Control Centre: programme configuration and emergency switch, network management, review queue,
 * campaigns, fraud and risk, financial control, exportable reports, reconciliation and the audit trail.
 * Rewards are transaction-funded and closed-loop: nothing here can pay cash.
 */
const TABS = ["Overview", "Configuration", "Network", "Review queue", "Campaigns", "Risk", "Reports", "Reconciliation & audit", "Partner referrals"] as const;
type Tab = typeof TABS[number];
const ROLES = ["BUYER", "SELLER", "RIDER", "RESTAURANT"];
const CATS = ["product", "restaurant", "delivery", "parcel", "promotion", "service", "subscription"];
const CAT_LABEL: Record<string, string> = { product: "Product sales", restaurant: "Restaurant orders", delivery: "Delivery services", parcel: "Parcels", promotion: "Promotions (Boosts, Stories)", service: "Cars: sales, hire and services", subscription: "Registration / subscription fees" };
const ask = (msg: string, min = 10) => { const r = prompt(`${msg}\n\nReason (kept in the audit log, at least ${min} characters):`); return r && r.trim().length >= min ? r.trim() : null; };
const pct = (v: unknown) => `${Number(v ?? 0)}%`;

export default function Growth() {
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem("growthTab") as Tab) || "Overview");
  useEffect(() => { try { localStorage.setItem("growthTab", tab); } catch { /* private mode */ } }, [tab]);
  return <Page title="Growth Network Control Centre" sub="Transaction-funded referral rewards · closed-loop credits · reward real business, not recruitment">
    <div className="tabs" role="tablist">{TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{t}</button>)}</div>
    {tab === "Overview" && <Overview />}
    {tab === "Configuration" && <Config />}
    {tab === "Network" && <Network />}
    {tab === "Review queue" && <Queue />}
    {tab === "Campaigns" && <Campaigns />}
    {tab === "Risk" && <Risk />}
    {tab === "Reports" && <Reports />}
    {tab === "Reconciliation & audit" && <Recon />}
    {tab === "Partner referrals" && <GrowthTp />}
  </Page>;
}

/* ------------------------------------------------------------ overview */

function Overview() {
  const [d, setD] = useState<any>(null);
  const { admin } = useSession();
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_growthOverview", {}).then(setD).catch(() => setD({}));
  useEffect(() => { load(); }, []);
  if (!d) return <div className="empty">Loading…</div>;
  const c = d.config ?? {}, l = d.liabilities ?? {}, f = d.lifetime ?? {}, n = d.counts ?? {}, b = d.budget ?? {};
  const canResume = admin?.role === "super_admin";
  return <>
    <Msg />
    <Panel title="Programme status" right={<div className="row">
      {c.accrualEnabled
        ? <button className="btn sm out danger" disabled={busy} onClick={async () => { const r = ask("EMERGENCY STOP: stop all new commissions and campaign rewards? The marketplace keeps working and existing balances stay usable."); if (r && await run("admin_growthEmergency", { accrualEnabled: false, reason: r }, "New rewards stopped.")) load(); }}>Emergency stop</button>
        : canResume && <button className="btn sm" disabled={busy} onClick={async () => { const r = ask("Resume new commissions and campaign rewards?"); if (r && await run("admin_growthEmergency", { accrualEnabled: true, reason: r }, "Rewards resumed.")) load(); }}>Resume rewards</button>}
    </div>}>
      <div className="row">
        <Pill tone={c.enabled ? "ok" : "grey"}>Programme {c.enabled ? "on" : "off"}</Pill>
        <Pill tone={c.accrualEnabled ? "ok" : "red"}>New rewards {c.accrualEnabled ? "accruing" : "stopped"}</Pill>
        <Pill tone={c.campaignsEnabled ? "ok" : "grey"}>Campaigns {c.campaignsEnabled ? "on" : "off"}</Pill>
        <Pill tone={c.level2Enabled ? "info" : "grey"}>Level 2 {c.level2Enabled ? "on" : "off (needs legal review)"}</Pill>
        {d.reconciliation && <Pill tone={d.reconciliation.ok ? "ok" : "red"}>Reconciliation {d.reconciliation.day}: {d.reconciliation.ok ? "balanced" : `${d.reconciliation.exceptionCount} exceptions`}</Pill>}
      </div>
    </Panel>
    <div className="kpis">
      <Kpi label="Outstanding rewards liability" value={k(l.outstandingNgwee)} note={`${k(l.availableNgwee)} available · ${k(l.pendingNgwee)} pending · ${k(l.reservedNgwee)} reserved`} />
      <Kpi label="Eligible contribution (lifetime)" value={k(f.contributionNgwee)} note={`${(f.transactions ?? 0).toLocaleString()} settled transactions`} />
      <Kpi label="Contribution after rewards" value={k(f.contributionAfterRewardsNgwee)} tone={(f.contributionAfterRewardsNgwee ?? 0) >= 0 ? "up" : "dn"} note="platform keeps this" />
      <Kpi label="Budget used" value={`${k(b.usedNgwee)} of ${k(b.totalNgwee)}`} note={`Monthly limit ${k(b.monthlyNgwee)}`} tone={(b.usedNgwee ?? 0) > 0.8 * (b.totalNgwee ?? 1) ? "wn" : undefined} />
    </div>
    <div className="kpis">
      <Kpi label="Accrued (lifetime)" value={k(f.accruedNgwee)} />
      <Kpi label="Approved" value={k(f.approvedNgwee)} />
      <Kpi label="Redeemed at checkout" value={k(f.redeemedNgwee)} />
      <Kpi label="Reversed" value={k(f.reversedNgwee)} note={`Debt offsets ${k(l.debtNgwee)}`} />
      <Kpi label="Expired" value={k(f.expiredNgwee)} />
      <Kpi label="Campaign rewards" value={k(f.campaignNgwee)} note={`Adjustments ${k(f.adjustmentsNgwee)}`} />
    </div>
    <div className="kpis">
      <Kpi label="Members with a referral identity" value={(n.members ?? 0).toLocaleString()} note={`${(n.enrolled ?? 0).toLocaleString()} enrolled`} />
      <Kpi label="Attributed sign-ups" value={(n.attributions ?? 0).toLocaleString()} />
      <Kpi label="Held for review" value={n.heldForReview ?? 0} tone={n.heldForReview ? "wn" : undefined} />
      <Kpi label="Open appeals" value={n.openAppeals ?? 0} />
      <Kpi label="High-risk accounts" value={n.highRisk ?? 0} tone={n.highRisk ? "dn" : undefined} />
    </div>
    <div className="grid3">
      <Panel title="Reward cost by transaction category (90 days)">
        <Table<any> rows={Object.entries(d.byCategory ?? {}).map(([id, v]: any) => ({ id, ...v }))} empty="No settled transactions yet." cols={[
          { h: "Category", r: (r) => CAT_LABEL[r.id] ?? r.id }, { h: "Contribution", r: (r) => k(r.contributionNgwee) }, { h: "Rewards", r: (r) => k(r.paidNgwee) },
          { h: "Share", r: (r) => r.contributionNgwee ? `${((100 * r.paidNgwee) / r.contributionNgwee).toFixed(1)}%` : "—" }]} />
      </Panel>
      <Panel title="Reward cost by participant (90 days)">
        <Table<any> rows={Object.entries(d.byActor ?? {}).map(([id, v]) => ({ id, v }))} empty="No rewards yet." cols={[
          { h: "Earned through", r: (r) => ({ customer: "Buyers / senders", merchant: "Sellers / restaurants", rider: "Riders" } as any)[r.id] ?? r.id }, { h: "Rewards", r: (r) => k(r.v) }]} />
      </Panel>
      <Panel title="Reward cost by campaign">
        <Table<any> rows={d.campaigns ?? []} empty="No campaigns." cols={[{ h: "Campaign", r: (r) => <>{r.name}<div className="mute">{r.status}</div></> },
          { h: "Spent / budget", r: (r) => `${k(r.spentNgwee)} / ${k(r.budgetNgwee)}` }, { h: "Grants", r: (r) => r.grants }]} />
      </Panel>
    </div>
    <Panel title="Monthly financials">
      <Table<any> rows={(d.months ?? []).map((m: any) => ({ id: m.month, ...m }))} empty="No activity yet." cols={[
        { h: "Month", r: (r) => r.month }, { h: "Transactions", r: (r) => r.transactions }, { h: "Contribution", r: (r) => k(r.contributionNgwee) }, { h: "Accrued", r: (r) => k(r.accruedNgwee) },
        { h: "Reversed", r: (r) => k(r.reversedNgwee) }, { h: "Approved", r: (r) => k(r.approvedNgwee) }, { h: "Redeemed", r: (r) => k(r.redeemedNgwee) }, { h: "Expired", r: (r) => k(r.expiredNgwee) },
        { h: "Campaigns", r: (r) => k(r.campaignNgwee) }, { h: "Kept by platform", r: (r) => k(r.contributionNgwee - r.accruedNgwee + r.reversedNgwee - r.campaignNgwee) }]} />
    </Panel>
  </>;
}

/* ------------------------------------------------------------ configuration */

function Num({ label, value, onChange, suffix, step = 1, help }: { label: string; value: number; onChange: (v: number) => void; suffix?: string; step?: number; help?: string }) {
  return <label>{label}{suffix ? ` (${suffix})` : ""}<input type="number" step={step} value={Number.isFinite(value) ? value : 0} onChange={(e) => onChange(Number(e.target.value))} />{help && <span className="mute">{help}</span>}</label>;
}
function Kw({ label, ngwee, onChange, help }: { label: string; ngwee: number; onChange: (n: number) => void; help?: string }) {
  return <Num label={label} suffix="K" step={0.01} value={Math.round(ngwee) / 100} onChange={(v) => onChange(Math.round(v * 100))} help={help} />;
}
function Check({ label, on, set, disabled }: { label: ReactNode; on: boolean; set: (v: boolean) => void; disabled?: boolean }) {
  return <label className="row"><input type="checkbox" checked={!!on} disabled={disabled} onChange={(e) => set(e.target.checked)} /> {label}</label>;
}

function Config() {
  const { admin } = useSession();
  const sup = admin?.role === "super_admin";
  const [c, setC] = useState<any>(null), [meta, setMeta] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_growthConfig", {}).then((r) => { setC(r.config); setMeta(r); }).catch(() => setC(null));
  useEffect(() => { load(); }, []);
  if (!c?.categories) return <div className="empty">Loading…</div>;
  const set = (path: string, v: unknown) => setC((o: any) => { const n = structuredClone(o); const ks = path.split("."); let x = n; for (const key of ks.slice(0, -1)) x = x[key] ??= {}; x[ks.at(-1)!] = v; return n; });
  const sum = (cat: string) => (c.categories[cat]?.l1Pct ?? 0) + (c.level2Enabled ? c.categories[cat]?.l2Pct ?? 0 : 0);
  return <>
    <Msg />
    {!sup && <div className="banner">Only a Super Admin can change the programme configuration. You can view it.</div>}
    <Panel title="Programme" right={<span className="mute">{meta?.updatedAt ? `Last changed ${when(meta.updatedAt)} by ${meta.updatedBy ?? "—"}` : "Defaults (never changed)"}</span>}>
      <div className="row">
        <Check label="Growth Network on (links, attribution, dashboards)" on={c.enabled} set={(v) => set("enabled", v)} />
        <Check label="New rewards accruing (emergency switch)" on={c.accrualEnabled} set={(v) => set("accrualEnabled", v)} />
        <Check label="Campaigns on" on={c.campaignsEnabled} set={(v) => set("campaignsEnabled", v)} />
      </div>
      <h4>Account categories in the programme</h4>
      <div className="row">{ROLES.map((r) => <Check key={r} label={r[0] + r.slice(1).toLowerCase()} on={c.roles[r]} set={(v) => set(`roles.${r}`, v)} />)}</div>
    </Panel>
    <Panel title="Network depth and legal review">
      <div className="row">
        <label>Maximum depth<select value={c.maxDepth} onChange={(e) => set("maxDepth", Number(e.target.value))}><option value={1}>1 — direct only</option><option value={2}>2 — direct + second level</option><option value={3} disabled={!c.legalReview?.level3Approved}>3 (needs separate approval)</option></select></label>
        <Check label="Second-level commissions on" on={c.level2Enabled} set={(v) => set("level2Enabled", v)} disabled={!c.legalReview?.level2Approved} />
        <Check label="Zambian legal & regulatory review approved for level 2" on={c.legalReview?.level2Approved} set={(v) => set("legalReview.level2Approved", v)} />
        <Check label="Level 3 approved (legal + financial)" on={c.legalReview?.level3Approved} set={(v) => set("legalReview.level3Approved", v)} />
      </div>
      <label>Legal review reference / note<input value={c.legalReview?.note ?? ""} onChange={(e) => set("legalReview.note", e.target.value)} placeholder="e.g. Opinion from counsel, ref, date" /></label>
    </Panel>
    <Panel title="Commission rates (share of eligible platform contribution)">
      <div className="row"><Num label="Reward allocation — the most that can be shared from any transaction" suffix="%" value={c.allocationCapPct} onChange={(v) => set("allocationCapPct", v)} help="Max 50%. Direct + second level per category must fit inside it." /></div>
      <div className="tablewrap"><table className="tbl">
        <thead><tr><th>Category</th><th>On</th><th>Direct %</th><th>Second level %</th><th>Earned through</th><th>Total</th></tr></thead>
        <tbody>{CATS.map((cat) => <tr key={cat}>
          <td>{CAT_LABEL[cat]}</td>
          <td><input type="checkbox" aria-label={`${cat} on`} checked={!!c.categories[cat]?.enabled} disabled={cat === "subscription"} onChange={(e) => set(`categories.${cat}.enabled`, e.target.checked)} /></td>
          <td><input type="number" step={0.5} aria-label={`${cat} direct`} value={c.categories[cat]?.l1Pct ?? 0} onChange={(e) => set(`categories.${cat}.l1Pct`, Number(e.target.value))} style={{ width: 80 }} /></td>
          <td><input type="number" step={0.5} aria-label={`${cat} second level`} value={c.categories[cat]?.l2Pct ?? 0} onChange={(e) => set(`categories.${cat}.l2Pct`, Number(e.target.value))} style={{ width: 80 }} /></td>
          <td>{["customer", "merchant", "rider"].map((a) => <label key={a} className="row" style={{ display: "inline-flex", marginRight: 8 }}><input type="checkbox" checked={(c.categories[cat]?.actors ?? []).includes(a)}
            onChange={(e) => set(`categories.${cat}.actors`, e.target.checked ? [...(c.categories[cat]?.actors ?? []), a] : (c.categories[cat]?.actors ?? []).filter((x: string) => x !== a))} />{({ customer: "buyer's sponsors", merchant: "seller's sponsors", rider: "rider's sponsors" } as any)[a]}</label>)}</td>
          <td className={sum(cat) > c.allocationCapPct ? "bad" : ""}>{pct(sum(cat))}</td></tr>)}</tbody>
      </table></div>
      <p className="mute">Registration and subscription fees never earn commission (that would reward joining, not business). Example: K100 eligible contribution × 20% allocation = K20 pool; direct 5% = K5, second level 2% = K2, platform keeps K93.</p>
    </Panel>
    <Panel title="Eligible contribution — costs taken off revenue">
      <div className="row">
        <Num label="VAT" suffix="%" step={0.1} value={c.costs.vatPct} onChange={(v) => set("costs.vatPct", v)} />
        <Check label="Fees include VAT" on={c.costs.vatInclusive} set={(v) => set("costs.vatInclusive", v)} />
        <Num label="Payment processing cost" suffix="% of money collected" step={0.1} value={c.costs.collectionCostPct} onChange={(v) => set("costs.collectionCostPct", v)} />
        <Kw label="Variable cost per transaction (SMS, maps…)" ngwee={c.costs.variableCostNgwee} onChange={(v) => set("costs.variableCostNgwee", v)} />
      </div>
    </Panel>
    <Panel title="Limits, budgets and approval">
      <div className="row">
        <Kw label="Total programme budget" ngwee={c.totalBudgetNgwee} onChange={(v) => set("totalBudgetNgwee", v)} />
        <Kw label="Monthly budget" ngwee={c.monthlyBudgetNgwee} onChange={(v) => set("monthlyBudgetNgwee", v)} />
        <Kw label="Maximum reward per transaction" ngwee={c.maxRewardPerTxNgwee} onChange={(v) => set("maxRewardPerTxNgwee", v)} />
        <Kw label="Maximum reward per member per month" ngwee={c.maxRewardPerUserMonthNgwee} onChange={(v) => set("maxRewardPerUserMonthNgwee", v)} />
        <Kw label="Minimum reward" ngwee={c.minRewardNgwee} onChange={(v) => set("minRewardNgwee", v)} />
      </div>
      <div className="row">
        <Num label="Settlement delay" suffix="hours" value={c.settlementDelayHours} onChange={(v) => set("settlementDelayHours", v)} />
        <Num label="Rewards expire after" suffix="days" value={c.rewardExpiryDays} onChange={(v) => set("rewardExpiryDays", v)} />
        <Check label="Approve automatically after the settlement delay" on={c.autoApprove} set={(v) => set("autoApprove", v)} />
        <Kw label="Manual review above" ngwee={c.manualReviewAboveNgwee} onChange={(v) => set("manualReviewAboveNgwee", v)} help="High-value (10× this) needs finance" />
      </div>
    </Panel>
    <Panel title="Qualification (settled transactions before a member counts as revenue-generating)">
      <div className="row">{ROLES.map((r) => <Num key={r} label={r[0] + r.slice(1).toLowerCase()} value={c.qualification[r]} onChange={(v) => set(`qualification.${r}`, v)} />)}
        <Num label="Inactive after" suffix="days without a transaction" value={c.qualification.inactiveDays} onChange={(v) => set("qualification.inactiveDays", v)} /></div>
    </Panel>
    <Panel title="Redemption at checkout">
      <div className="row"><Check label="Members can pay with reward credits" on={c.redemption.enabled} set={(v) => set("redemption.enabled", v)} />
        <Num label="Most of an order that credits can pay" suffix="%" value={c.redemption.maxPctOfOrder} onChange={(v) => set("redemption.maxPctOfOrder", v)} /></div>
      <div className="row">{CATS.map((cat) => <Check key={cat} label={CAT_LABEL[cat]} on={c.redemption.categories[cat]} set={(v) => set(`redemption.categories.${cat}`, v)} />)}</div>
      <p className="mute">Credits are never withdrawable, transferable or convertible to mobile money. Refunds of credit-paid orders return credits, not cash.</p>
    </Panel>
    <Panel title="Fraud thresholds">
      <div className="row">
        <Num label="Sign-ups per sponsor per day before review" value={c.risk.maxSignupsPerSponsorPerDay} onChange={(v) => set("risk.maxSignupsPerSponsorPerDay", v)} />
        <Num label="Transactions per connected pair per week before hold" value={c.risk.pairTxPerWeek} onChange={(v) => set("risk.pairTxPerWeek", v)} />
      </div>
      <div className="row">{["medium", "high", "suspicious", "under_investigation"].map((lv) => <Check key={lv} label={`Hold rewards at "${lv.replace("_", " ")}"`} on={(c.risk.holdLevels ?? []).includes(lv)}
        set={(v) => set("risk.holdLevels", v ? [...(c.risk.holdLevels ?? []), lv] : (c.risk.holdLevels ?? []).filter((x: string) => x !== lv))} />)}</div>
    </Panel>
    <Panel title="Achievement levels (need revenue-generating referrals AND network contribution)">
      <Table<any> rows={(c.tiers ?? []).map((t: any, i: number) => ({ id: String(i), ...t, i }))} cols={[
        { h: "Level", r: (t) => <input value={t.name} onChange={(e) => set(`tiers.${t.i}.name`, e.target.value)} /> },
        { h: "Revenue-generating referrals", r: (t) => <input type="number" value={t.minRevenueClients} onChange={(e) => set(`tiers.${t.i}.minRevenueClients`, Number(e.target.value))} style={{ width: 90 }} /> },
        { h: "Network contribution (K)", r: (t) => <input type="number" value={t.minContributionNgwee / 100} onChange={(e) => set(`tiers.${t.i}.minContributionNgwee`, Math.round(Number(e.target.value) * 100))} style={{ width: 120 }} /> }]} />
      <div className="row"><label>Terms version<input value={c.termsVersion} onChange={(e) => set("termsVersion", e.target.value)} /></label><span className="mute">Changing it asks every member to accept the rules again before earning.</span>
        <Check label="Also send SMS for approved rewards" on={c.notifySms} set={(v) => set("notifySms", v)} /></div>
    </Panel>
    {sup && <div className="row"><button className="btn" disabled={busy} onClick={async () => { const r = ask("Save the Growth Network configuration?"); if (r && await run("admin_growthConfigSave", { config: c, reason: r }, "Configuration saved and in effect.")) load(); }}>Save configuration</button>
      <button className="btn out" onClick={load}>Discard changes</button></div>}
  </>;
}

/* ------------------------------------------------------------ network */

function Network() {
  const [q, setQ] = useState(""), [res, setRes] = useState<any[] | null>(null), [m, setM] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const open = (uid: string) => callAdmin("admin_growthMember", { uid }).then(setM);
  return <>
    <Msg />
    <Panel title="Find a member">
      <form className="row" onSubmit={async (e) => { e.preventDefault(); setM(null); setRes((await callAdmin("admin_growthSearch", { q }).catch(() => ({ results: [] }))).results ?? []); }}>
        <label>Phone, referral code, name or user id<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="0977 123 456 · SNABC234 · Mwila" /></label><button className="btn sm">Search</button>
      </form>
      {res && <Table<any> rows={res.map((r) => ({ id: r.uid, ...r }))} onRow={(r) => open(r.uid)} empty="No members found." cols={[
        { h: "Member", r: (r) => <><b>{r.name}</b><div className="mute">{r.role} · {r.msisdn ?? ""}</div></> }, { h: "Code", r: (r) => r.code }, { h: "Direct", r: (r) => r.direct },
        { h: "Revenue-generating", r: (r) => r.revenueClients }, { h: "Available", r: (r) => k(r.availableNgwee) }, { h: "Risk", r: (r) => <RiskPill l={r.risk} /> }]} />}
    </Panel>
    {m && <Member m={m} busy={busy} run={run} reload={() => open(m.user.uid)} onOpen={open} />}
  </>;
}

function RiskPill({ l }: { l?: string }) {
  const tone = ({ low: "ok", medium: "warn", high: "red", suspicious: "red", under_investigation: "fund" } as any)[l ?? "low"] ?? "grey";
  return <Pill tone={tone}>{(l ?? "low").replace("_", " ")}</Pill>;
}

function Member({ m, busy, run, reload, onOpen }: any) {
  const w = m.wallet ?? {};
  const act = async (fn: string, data: any, ok: string, q: string, min = 10) => { const reason = ask(q, min); if (reason && await run(fn, { ...data, reason }, ok)) reload(); };
  return <>
    <Panel title={`${m.user.name} · ${m.user.role}`} right={<RiskPill l={m.risk.level} />}>
      <p className="mute">Code <b>{m.profile.code}</b> · joined {when(m.user.createdAt)} · {m.user.accountStatus} · {m.profile.enrolled ? "enrolled" : "not enrolled"} · {m.profile.revenueGenerating ? "revenue-generating" : "not yet revenue-generating"}
        {m.profile.linkDisabled ? " · LINK DISABLED" : ""}{m.profile.disqualified ? " · DISQUALIFIED" : ""} · devices seen {m.signals.devices}</p>
      <p>Sponsor chain: {m.chain.length ? m.chain.map((c: any) => <button key={c.uid} className="link" onClick={() => onOpen(c.uid)}>L{c.level}: {c.name}</button>) : <span className="mute">no sponsor</span>}
        {m.attribution && <span className="mute"> · via {m.attribution.source}{m.attribution.corrected ? " (corrected)" : ""} on {when(m.attribution.at)}</span>}</p>
      <div className="kpis">
        <Kpi label="Pending" value={k(w.pendingNgwee)} /><Kpi label="Available" value={k(w.availableNgwee)} /><Kpi label="Reserved" value={k(w.reservedNgwee)} />
        <Kpi label="Redeemed" value={k(w.redeemedNgwee)} /><Kpi label="Reversed" value={k(w.reversedNgwee)} /><Kpi label="Debt offset" value={k(w.debtNgwee)} />
      </div>
      <div className="row">
        <button className="btn sm out" disabled={busy} onClick={() => act("admin_growthLink", { uid: m.user.uid, disabled: !m.profile.linkDisabled }, "Saved.", `${m.profile.linkDisabled ? "Enable" : "Disable"} this member's invitation link?`, 5)}>{m.profile.linkDisabled ? "Enable link" : "Disable link"}</button>
        <button className="btn sm out" disabled={busy} onClick={() => { const level = prompt("Risk level: low, medium, high, suspicious or under_investigation", m.risk.level); if (level) act("admin_growthRisk", { uid: m.user.uid, level }, "Risk updated.", `Set risk to ${level}?`); }}>Set risk level</button>
        <button className="btn sm out" disabled={busy} onClick={() => act("admin_growthRisk", { uid: m.user.uid, disqualified: !m.profile.disqualified }, "Saved.", m.profile.disqualified ? "Reinstate this member?" : "Disqualify this member from earning (documented investigation required)?")}>{m.profile.disqualified ? "Reinstate" : "Disqualify"}</button>
        <button className="btn sm out" disabled={busy} onClick={() => { const v = prompt("Adjust reward credits by (K, negative to deduct):"); const n = Math.round(Number(v) * 100); if (v && n) act("admin_growthAdjust", { uid: m.user.uid, amountNgwee: n, idempotencyKey: `${m.user.uid}-${Date.now()}` }, "Adjusted.", `Adjust by K${(n / 100).toFixed(2)}?`); }}>Adjust credits</button>
        <button className="btn sm out" disabled={busy} onClick={() => { const s = prompt("New sponsor user id (blank = no sponsor):"); if (s !== null) act("admin_growthCorrectSponsor", { uid: m.user.uid, sponsorUid: s.trim() || null }, "Attribution corrected.", "Correct this member's sponsor (dispute outcome)?", 15); }}>Correct sponsor</button>
      </div>
    </Panel>
    <Panel title={`Network (${m.network.length})`}>
      <Table<any> rows={m.network.map((x: any) => ({ id: x.uid, ...x }))} onRow={(r) => onOpen(r.uid)} empty="No referrals." cols={[
        { h: "Level", r: (r) => `L${r.level}` }, { h: "Member", r: (r) => r.name }, { h: "Type", r: (r) => r.role }, { h: "Source", r: (r) => r.source }, { h: "Joined", r: (r) => when(r.at) }]} />
    </Panel>
    <Panel title="Commissions">
      <Table<any> rows={m.commissions} empty="None." cols={[
        { h: "When", r: (r) => when(r.createdAt) }, { h: "Source", r: (r) => `${r.sourceKind} ${String(r.sourceId).slice(-8)}` }, { h: "Level", r: (r) => r.level || "benefit" },
        { h: "Category", r: (r) => r.category }, { h: "Amount", r: (r) => k(r.amountNgwee) }, { h: "Status", r: (r) => <>{r.status}<div className="mute">{r.holdReason ?? r.reversalReason ?? ""}</div></> },
        { h: "", r: (r) => ["PENDING", "HELD_REVIEW", "APPROVED"].includes(r.status) && <button className="link" onClick={() => act("admin_growthReverse", { calcId: r.calcId }, "Reversed.", "Reverse ALL rewards from this transaction (fraud)?")}>Reverse source</button> }]} />
    </Panel>
    <Panel title="Wallet ledger (immutable)">
      <Table<any> rows={m.ledger} empty="No entries." cols={[{ h: "When", r: (r) => when(r.at) }, { h: "Type", r: (r) => r.type },
        { h: "Change", r: (r) => Object.entries(r.delta ?? {}).map(([kk, v]) => `${kk} ${Number(v) > 0 ? "+" : ""}${k(Number(v))}`).join(" · ") }, { h: "Reference", r: (r) => r.commissionId ?? r.redemptionId ?? r.campaignId ?? r.reason ?? "" }]} />
    </Panel>
    <div className="grid3">
      <Panel title="Risk events"><Table<any> rows={m.riskEvents} empty="None." cols={[{ h: "When", r: (r) => when(r.at) }, { h: "Event", r: (r) => r.type }, { h: "Level", r: (r) => r.level }]} /></Panel>
      <Panel title="Benefits"><Table<any> rows={m.grants} empty="None." cols={[{ h: "Campaign", r: (r) => r.campaignName }, { h: "Type", r: (r) => r.type }, { h: "Status", r: (r) => r.status }]} /></Panel>
      <Panel title="Attribution corrections"><Table<any> rows={m.corrections} empty="None." cols={[{ h: "When", r: (r) => when(r.at) }, { h: "By", r: (r) => r.byEmail }, { h: "Reason", r: (r) => r.reason }]} /></Panel>
    </div>
  </>;
}

/* ------------------------------------------------------------ queue */

function Queue() {
  const [d, setD] = useState<any>(null), [sel, setSel] = useState<string[]>([]);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_growthQueue", {}).then((r) => { setD(r); setSel([]); }).catch(() => setD({ held: [], appeals: [] }));
  useEffect(() => { load(); }, []);
  if (!d) return <div className="empty">Loading…</div>;
  const decide = async (decision: string, ids: string[]) => { const r = ask(`${decision === "approve" ? "Approve" : "Reject"} ${ids.length} reward(s)?`, 5); if (r && await run("admin_growthDecide", { ids, decision, reason: r }, "Done.")) load(); };
  return <>
    <Msg />
    <Panel title={`Rewards held for review (${d.held?.length ?? 0})`} right={sel.length > 0 && <div className="row"><button className="btn sm" disabled={busy} onClick={() => decide("approve", sel)}>Approve {sel.length}</button><button className="btn sm out danger" disabled={busy} onClick={() => decide("reject", sel)}>Reject {sel.length}</button></div>}>
      <Table<any> rows={d.held ?? []} empty="Nothing waiting." cols={[
        { h: "", r: (r) => <input type="checkbox" aria-label="select" checked={sel.includes(r.id)} onChange={(e) => setSel(e.target.checked ? [...sel, r.id] : sel.filter((x) => x !== r.id))} /> },
        { h: "Created", r: (r) => when(r.createdAt) }, { h: "Beneficiary", r: (r) => String(r.beneficiaryUid).slice(0, 10) }, { h: "Source", r: (r) => `${r.sourceKind} ${String(r.sourceId).slice(-8)}` },
        { h: "Level", r: (r) => r.level }, { h: "Amount", r: (r) => k(r.amountNgwee) }, { h: "Why held", r: (r) => (r.holdReason ?? "").replace(/_/g, " ") },
        { h: "", r: (r) => <div className="row"><button className="link" onClick={() => decide("approve", [r.id])}>Approve</button><button className="link bad" onClick={() => decide("reject", [r.id])}>Reject</button></div> }]} />
    </Panel>
    <Panel title={`Appeals (${d.appeals?.length ?? 0})`}>
      <Table<any> rows={d.appeals ?? []} empty="No open appeals." cols={[{ h: "When", r: (r) => when(r.createdAt) }, { h: "Member", r: (r) => String(r.uid).slice(0, 10) }, { h: "Message", r: (r) => r.message },
        { h: "", r: (r) => <div className="row">{["upheld", "dismissed"].map((o) => <button key={o} className="link" onClick={async () => { const reply = prompt(`Reply to the member (${o}):`); if (reply && reply.trim().length >= 5 && await run("admin_growthAppeal", { id: r.id, outcome: o, reply }, "Replied.")) load(); }}>{o === "upheld" ? "Uphold" : "Dismiss"}</button>)}</div> }]} />
    </Panel>
  </>;
}

/* ------------------------------------------------------------ campaigns */

const BLANK = { name: "", description: "", roles: ["SELLER"], metric: "revenue_clients", targetRole: "SELLER", target: 5, reward: { type: "credit", amountNgwee: 5000, pct: 50, days: 30, capNgwee: 20000 }, budgetNgwee: 100000, startAt: Date.now(), endAt: Date.now() + 30 * 86_400_000 };
function Campaigns() {
  const [list, setList] = useState<any[] | null>(null), [e, setE] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_growthCampaigns", {}).then((r) => setList(r.campaigns ?? [])).catch(() => setList([]));
  useEffect(() => { load(); }, []);
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const status = async (id: string, s: string) => { const r = ask(`${s === "active" ? "Start" : s === "paused" ? "Pause" : "End"} this campaign?`, 5); if (r && await run("admin_growthCampaignStatus", { id, status: s, reason: r, announce: s === "active" && confirm("Announce it to enrolled members (in-app + push)?") }, "Saved.")) load(); };
  return <>
    <Msg />
    <Panel title="Campaigns" right={<button className="btn sm" onClick={() => setE({ ...structuredClone(BLANK) })}>+ New campaign</button>}>
      <Table<any> rows={list ?? []} empty="No campaigns yet." cols={[
        { h: "Campaign", r: (c) => <><b>{c.name}</b><div className="mute">{c.description}</div></> }, { h: "Who", r: (c) => (c.roles ?? []).join(", ") },
        { h: "Target", r: (c) => `${c.metric === "network_contribution" ? k(c.target) : c.target} ${({ revenue_clients: `revenue-generating ${c.targetRole ? c.targetRole.toLowerCase() + "s" : "referrals"}`, network_contribution: "network contribution", network_transactions: "network transactions" } as any)[c.metric]}` },
        { h: "Reward", r: (c) => c.reward?.type === "fee_discount" ? `${c.reward.pct}% fee discount · ${c.reward.days} days (max ${k(c.reward.capNgwee)})` : `${k(c.reward?.amountNgwee)} ${c.reward?.type.replace("_", " ")}` },
        { h: "Budget", r: (c) => `${k(c.spentNgwee)} / ${k(c.budgetNgwee)}` }, { h: "Dates", r: (c) => `${day(c.startAt)} → ${day(c.endAt)}` }, { h: "Status", r: (c) => c.status },
        { h: "", r: (c) => <div className="row"><button className="link" onClick={() => setE({ ...c })}>Edit</button>
          {c.status !== "active" && c.status !== "ended" && <button className="link" onClick={() => status(c.id, "active")}>Start</button>}
          {c.status === "active" && <button className="link" onClick={() => status(c.id, "paused")}>Pause</button>}
          {c.status !== "ended" && <button className="link bad" onClick={() => status(c.id, "ended")}>End</button>}</div> }]} />
      <p className="mute">Targets count only commercial results: referrals who completed settled transactions, network contribution or completed transactions — never sign-ups. Each member can win a campaign once; rewards stop when the budget is used.</p>
    </Panel>
    {e && <Panel title={e.id ? `Edit ${e.name}` : "New campaign"} right={<button className="link" onClick={() => setE(null)}>Cancel</button>}>
      <div className="row"><label>Name<input value={e.name} onChange={(x) => setE({ ...e, name: x.target.value })} placeholder="Bring 3 approved sellers" /></label>
        <label>Description<input value={e.description} onChange={(x) => setE({ ...e, description: x.target.value })} /></label></div>
      <div className="row">{ROLES.map((r) => <Check key={r} label={`${r[0] + r.slice(1).toLowerCase()}s can take part`} on={(e.roles ?? []).includes(r)} set={(v) => setE({ ...e, roles: v ? [...e.roles, r] : e.roles.filter((x: string) => x !== r) })} />)}</div>
      <div className="row">
        <label>Measure<select value={e.metric} onChange={(x) => setE({ ...e, metric: x.target.value })}><option value="revenue_clients">Revenue-generating referrals</option><option value="network_contribution">Eligible network contribution</option><option value="network_transactions">Completed network transactions</option></select></label>
        {e.metric === "revenue_clients" && <label>Of type<select value={e.targetRole ?? ""} onChange={(x) => setE({ ...e, targetRole: x.target.value || null })}><option value="">Any</option>{ROLES.map((r) => <option key={r} value={r}>{r.toLowerCase()}s</option>)}</select></label>}
        {e.metric === "network_contribution" ? <Kw label="Target" ngwee={e.target} onChange={(v) => setE({ ...e, target: v })} /> : <Num label="Target" value={e.target} onChange={(v) => setE({ ...e, target: v })} />}
      </div>
      <div className="row">
        <label>Reward<select value={e.reward.type} onChange={(x) => setE({ ...e, reward: { ...e.reward, type: x.target.value } })}><option value="credit">Reward credits</option><option value="free_delivery">Delivery credits (free delivery)</option><option value="promotion_credit">Promotion credits (visibility)</option><option value="fee_discount">Fee / subscription discount for a period</option></select></label>
        {e.reward.type === "fee_discount" ? <>
          <Num label="Discount" suffix="% of own platform fees" value={e.reward.pct} onChange={(v) => setE({ ...e, reward: { ...e.reward, pct: v } })} />
          <label>Period<select value={e.reward.days} onChange={(x) => setE({ ...e, reward: { ...e.reward, days: Number(x.target.value) } })}>{[[7, "7 days"], [14, "14 days"], [30, "30 days"], [60, "60 days"], [90, "90 days / 3 months"], [180, "6 months"], [365, "12 months"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <Kw label="Maximum discount per member" ngwee={e.reward.capNgwee} onChange={(v) => setE({ ...e, reward: { ...e.reward, capNgwee: v } })} />
        </> : <Kw label="Amount" ngwee={e.reward.amountNgwee} onChange={(v) => setE({ ...e, reward: { ...e.reward, amountNgwee: v } })} />}
      </div>
      <div className="row"><Kw label="Campaign budget" ngwee={e.budgetNgwee} onChange={(v) => setE({ ...e, budgetNgwee: v })} />
        <label>Starts<input type="date" value={day(e.startAt)} onChange={(x) => setE({ ...e, startAt: new Date(x.target.value).getTime() })} /></label>
        <label>Ends<input type="date" value={day(e.endAt)} onChange={(x) => setE({ ...e, endAt: new Date(x.target.value).getTime() + 86_399_000 })} /></label></div>
      <button className="btn" disabled={busy} onClick={async () => { const r = ask("Save this campaign? New campaigns start paused.", 5); if (r && await run("admin_growthCampaignSave", { id: e.id, campaign: e, reason: r }, "Campaign saved.")) { setE(null); load(); } }}>Save campaign</button>
    </Panel>}
  </>;
}

/* ------------------------------------------------------------ risk */

function Risk() {
  const [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_growthRiskEvents", {}).then(setD).catch(() => setD({ events: [], accounts: [] }));
  useEffect(() => { load(); }, []);
  if (!d) return <div className="empty">Loading…</div>;
  return <>
    <Msg />
    <Panel title="Accounts at medium risk or above">
      <Table<any> rows={(d.accounts ?? []).map((a: any) => ({ id: a.uid, ...a }))} empty="No flagged accounts." cols={[{ h: "Member", r: (r) => r.uid }, { h: "Level", r: (r) => <RiskPill l={r.level} /> },
        { h: "Signals", r: (r) => (r.reasons ?? []).join(", ").replace(/_/g, " ") }, { h: "Note", r: (r) => r.note ?? "" },
        { h: "", r: (r) => <div className="row">{["low", "under_investigation"].map((lv) => <button key={lv} className="link" disabled={busy} onClick={async () => { const reason = ask(`Set ${r.uid} to ${lv.replace("_", " ")}?`); if (reason && await run("admin_growthRisk", { uid: r.uid, level: lv, reason, closeEvents: lv === "low" }, "Saved.")) load(); }}>{lv === "low" ? "Clear" : "Investigate"}</button>)}</div> }]} />
    </Panel>
    <Panel title="Open fraud signals">
      <Table<any> rows={d.events ?? []} empty="No open signals." cols={[{ h: "When", r: (r) => when(r.at) }, { h: "Member", r: (r) => String(r.uid).slice(0, 12) }, { h: "Signal", r: (r) => String(r.type).replace(/_/g, " ") },
        { h: "Level", r: (r) => <RiskPill l={r.level} /> }, { h: "Detail", r: (r) => <span className="mute">{JSON.stringify(r.detail ?? {})}</span> }]} />
      <p className="mute">Shared phones and networks are signals for review, not proof. Rewards are held — never removed — until a documented investigation decides; members can appeal.</p>
    </Panel>
  </>;
}

/* ------------------------------------------------------------ reports */

const REPORTS: [string, string][] = [["commissions", "Commission report"], ["acquisition", "User acquisition (referral performance)"], ["revenue_referrals", "Revenue-generating referrals"], ["wallets", "Wallet liability"],
  ["fraud", "Fraud investigation"], ["campaigns", "Campaign profitability"], ["roles", "Role-specific performance"], ["profitability", "Transaction profitability (contribution after rewards)"]];
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
function exportAs(kind: "csv" | "xls" | "pdf", title: string, d: { columns: string[]; rows: unknown[][] }) {
  const name = `selonachipa-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${new Date().toISOString().slice(0, 10)}`;
  const save = (text: string, type: string, ext: string) => { const url = URL.createObjectURL(new Blob([text], { type })); const a = Object.assign(document.createElement("a"), { href: url, download: `${name}.${ext}` }); a.click(); URL.revokeObjectURL(url); };
  if (kind === "csv") { const c = (v: unknown) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }; save("﻿" + [d.columns, ...d.rows].map((r) => r.map(c).join(",")).join("\r\n"), "text/csv", "csv"); return; }
  if (kind === "xls") {
    const cell = (v: unknown) => `<Cell><Data ss:Type="${typeof v === "number" || /^-?\d+(\.\d+)?$/.test(String(v)) ? "Number" : "String"}">${esc(v)}</Data></Cell>`;
    save(`<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="${esc(title.slice(0, 30))}"><Table>${[d.columns, ...d.rows].map((r) => `<Row>${r.map(cell).join("")}</Row>`).join("")}</Table></Worksheet></Workbook>`, "application/vnd.ms-excel", "xls");
    return;
  }
  const w = window.open("", "_blank"); if (!w) return;
  w.document.write(`<!doctype html><title>${esc(title)}</title><style>body{font:12px system-ui;margin:24px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:4px 6px;text-align:left}th{background:#eee}</style><h2>SeloNaChipa · ${esc(title)}</h2><p>Generated ${new Date().toLocaleString("en-GB")}</p><table><thead><tr>${d.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${d.rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table><script>print()</script>`);
  w.document.close();
}
function Reports() {
  const [type, setType] = useState("commissions"), [from, setFrom] = useState(new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)), [to, setTo] = useState(new Date().toISOString().slice(0, 10));
  const [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const title = REPORTS.find(([t]) => t === type)?.[1] ?? type;
  return <>
    <Msg />
    <Panel title="Reports">
      <div className="row">
        <label>Report<select value={type} onChange={(e) => { setType(e.target.value); setD(null); }}>{REPORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label><label>To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button className="btn sm" disabled={busy} onClick={async () => setD(await run("admin_growthReport", { type, from: new Date(from).getTime(), to: new Date(to).getTime() + 86_399_000 }, "Report ready."))}>Run</button>
      </div>
      {d?.columns && <>
        <div className="row"><b>{d.rows.length.toLocaleString()} rows</b>
          <button className="btn sm out" onClick={() => exportAs("csv", title, d)}>CSV</button><button className="btn sm out" onClick={() => exportAs("xls", title, d)}>Excel</button><button className="btn sm out" onClick={() => exportAs("pdf", title, d)}>PDF</button></div>
        <div className="tablewrap"><table><thead><tr>{d.columns.map((c: string) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{d.rows.slice(0, 200).map((r: unknown[], i: number) => <tr key={i}>{r.map((v, j) => <td key={j}>{String(v ?? "")}</td>)}</tr>)}</tbody></table></div>
        {d.rows.length > 200 && <p className="mute">Showing the first 200 rows — exports include all.</p>}
      </>}
    </Panel>
  </>;
}

/* ------------------------------------------------------------ reconciliation and audit */

function Recon() {
  const [r, setR] = useState<any>(null), [audit, setAudit] = useState<any[]>([]);
  const { busy, run, Msg } = useAction();
  useEffect(() => { callAdmin("admin_growthAudit", {}).then((x) => setAudit(x.entries ?? [])).catch(() => setAudit([])); }, []);
  return <>
    <Msg />
    <Panel title="Reconciliation" right={<button className="btn sm" disabled={busy} onClick={async () => setR(await run("admin_growthReconcile", { runApprovals: false }, "Reconciliation finished."))}>Run now</button>}>
      <p className="mute">Checks every rewards wallet against its immutable ledger and its credit lots, and the totals against the commission engine. Runs automatically every night at 03:15.</p>
      {r && <>
        <p>{r.ok ? <Pill tone="ok">Balanced</Pill> : <Pill tone="red">{r.exceptionCount} exceptions</Pill>} · {r.wallets} wallets checked</p>
        <div className="kpis">{Object.entries(r.sums ?? {}).map(([kk, v]) => <Kpi key={kk} label={`Sum of ${kk}`} value={k(v as number)} />)}</div>
        {!r.ok && <pre className="code">{JSON.stringify(r.exceptions, null, 2)}</pre>}
      </>}
    </Panel>
    <Panel title="Growth Network audit trail">
      <Table<any> rows={audit} empty="No admin actions yet." cols={[{ h: "When", r: (a) => when(a.at) }, { h: "Who", r: (a) => a.actorEmail ?? a.actorUid }, { h: "Action", r: (a) => a.action },
        { h: "Target", r: (a) => a.target }, { h: "Reason", r: (a) => a.reason }]} />
    </Panel>
  </>;
}
