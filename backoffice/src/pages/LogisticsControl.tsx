import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { useSession } from "../lib/session";
import { Page, Panel, Table, useAction } from "../lib/ui";
import { IntertownPanel } from "./Intertown";
import { ClaimsPanel, ContractsPanel } from "./LogisticsPhase7";

const K = (n?: number) => `K ${((n ?? 0) / 100).toLocaleString("en-ZM", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (ms?: number | null) => (ms ? new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—");

/**
 * Logistics Control Centre (Super Admin, Logistics Phases 3–4): corporate and courier accounts (review, documents,
 * approve / reject / suspend), postpaid credit (approve, limits, adjustments — all audited with a reason), open
 * invoices and bank payments, and postpaid exposure.
 */
export default function LogisticsControl() {
  const { admin } = useSession();
  const role = admin?.role ?? "";
  const ops = ["super_admin", "operations", "compliance"].includes(role), fin = ["super_admin", "finance"].includes(role);
  const [acc, setAcc] = useState<any[] | null>(null), [pp, setPp] = useState<any>(null), [filter, setFilter] = useState("pending_review");
  const { busy, run, Msg } = useAction();
  const load = () => { callAdmin("admin_logisticsAccounts", {}).then((r: any) => setAcc(r.accounts)).catch(() => setAcc([]));
    if (fin || role === "analyst") callAdmin("admin_postpaidAccounts", {}).then(setPp).catch(() => setPp(null)); };
  useEffect(load, []);
  const review = async (o: any, decision: string) => {
    const note = decision === "approve" ? (prompt("Note for the account (optional)") ?? "") : prompt(decision === "reject" ? "Why is it not approved? (they see this)" : "Why suspend? (they see this)");
    if (note === null) return;
    const classification = decision === "approve" ? prompt("Classification (e.g. enterprise, SME, courier-A)", o.classification ?? "") ?? undefined : undefined;
    await run("admin_reviewLogistics", { orgId: o.orgId, decision, note, classification }, "Saved."); load();
  };
  const postpaid = async (a: any, action: string) => {
    const reason = prompt("Reason (kept in the audit log)"); if (!reason) return;
    let extra: Record<string, unknown> = {};
    if (action === "approve" || action === "set_limit") { const l = prompt("Credit limit (K)", ((a.requestedLimitNgwee ?? a.creditLimitNgwee ?? 0) / 100).toFixed(2)); if (!l) return; extra.creditLimitNgwee = Math.round(Number(l) * 100); }
    if (action === "approve") { extra.termsDays = Number(prompt("Days to pay after the period ends", "14") ?? 14); extra.cycle = a.cycle ?? "monthly"; }
    if (action === "adjust") { const v = prompt("Adjustment in K (positive = they owe more, negative = credit)"); if (!v) return; extra.amountNgwee = Math.round(Number(v) * 100); }
    await run("admin_postpaidAction", { accountId: a.id, action, reason, ...extra }, "Saved."); load();
  };
  const bank = async (i: any) => { const amt = prompt(`Bank transfer received for ${i.number} (K)`, ((i.totalNgwee - i.paidNgwee) / 100).toFixed(2)); if (!amt) return;
    const ref = prompt("Bank reference"); if (!ref) return;
    await run("admin_recordInvoicePayment", { invoiceId: i.id, amountNgwee: Math.round(Number(amt) * 100), bankReference: ref }, "Payment recorded."); load(); };
  const doc = async (o: any, name: string) => { const r: any = await run("admin_logisticsDocument", { orgId: o.orgId, name }, "Opened (audited)."); if (r?.url) window.open(r.url, "_blank"); };
  const shown = (acc ?? []).filter((o) => filter === "all" || o.status === filter).map((o) => ({ ...o, id: o.orgId }));
  return <Page title="Logistics Control Centre" sub="Corporate and courier accounts, postpaid credit and invoices">
    <Msg />
    <div className="kpis">{[["Awaiting review", (acc ?? []).filter((o) => o.status === "pending_review").length], ["Corporate", (acc ?? []).filter((o) => o.kind === "corporate" && o.status === "active").length],
      ["Courier", (acc ?? []).filter((o) => o.kind === "courier" && o.status === "active").length], ["Postpaid exposure", pp ? K(pp.exposureNgwee) : "—"],
      ["Open invoices", pp ? pp.openInvoices.length : "—"]].map(([l, v]) => <div className="kpi" key={l as string}><span>{l}</span><b>{v}</b></div>)}</div>
    <Panel title="Accounts" right={<select value={filter} onChange={(e) => setFilter(e.target.value)}>{["pending_review", "active", "suspended", "rejected", "all"].map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}</select>}>
      <Table<any> rows={shown} empty={acc ? "Nothing here." : "Loading…"} cols={[
        { h: "Account", r: (o) => <><b>{o.tradingName ?? o.name}</b><div className="mute">{o.name}{o.registrationNumber ? ` · ${o.registrationNumber}` : ""}{o.tpin ? ` · TPIN ${o.tpin}` : ""}</div></> },
        { h: "Type", r: (o) => o.kind === "courier" ? <>Courier{o.courier?.fleet ? ` · ${o.courier.fleet.riders} riders, ${o.courier.fleet.vehicles} vehicles` : ""}
          {o.courier?.services?.length ? <div className="mute">{o.courier.services.map((x: string) => x.replace(/_/g, " ")).join(", ")}</div> : null}
          {o.courier?.localCoverage?.length ? <div className="mute">Local: {o.courier.localCoverage.join(", ")}</div> : null}
          {o.courier?.interTownCoverage?.length ? <div className="mute">Routes: {o.courier.interTownCoverage.join(" · ")}</div> : null}</> : `Corporate · ${o.orgType}` },
        { h: "Contact", r: (o) => <>{o.contact?.name}<div className="mute">{o.contact?.phone} {o.contact?.email ?? ""}</div></> },
        { h: "Towns", r: (o) => (o.towns ?? []).join(", ") }, { h: "Payment", r: (o) => o.preferredPayment },
        { h: "Documents", r: (o) => o.documents.length ? o.documents.map((d: any) => <button key={d.name} className="link" onClick={() => doc(o, d.name)}>{d.name.replace(/_/g, " ")}</button>) : <span className="mute">none</span> },
        { h: "Submitted", r: (o) => when(o.submittedAt) }, { h: "Status", r: (o) => <>{o.status.replace("_", " ")}{o.classification ? <div className="mute">{o.classification}</div> : null}</> },
        { h: "", r: (o) => ops && <div className="row">
          {(o.status === "pending_review" || o.status === "rejected") && <button className="btn sm" disabled={busy} onClick={() => review(o, "approve")}>Approve</button>}
          {o.status === "pending_review" && <button className="btn out sm danger" disabled={busy} onClick={() => review(o, "reject")}>Reject</button>}
          {o.status === "active" && <button className="btn out sm danger" disabled={busy} onClick={() => review(o, "suspend")}>Suspend</button>}
          {o.status === "suspended" && <button className="btn out sm" disabled={busy} onClick={() => review(o, "reactivate")}>Reactivate</button>}</div> },
      ]} />
    </Panel>
    {pp && <Panel title="Postpaid accounts">
      <Table<any> rows={pp.accounts} empty="No postpaid accounts." cols={[
        { h: "Owner", r: (a) => <>{a.owner?.name}<div className="mute">{a.owner?.type === "org" ? "organisation" : "individual"}</div></> }, { h: "Status", r: (a) => <>{a.status}{a.overdue ? <div className="bad">overdue</div> : null}</> },
        { h: "Requested", r: (a) => K(a.requestedLimitNgwee) }, { h: "Limit", r: (a) => K(a.creditLimitNgwee) }, { h: "Owed", r: (a) => K(a.outstandingNgwee) }, { h: "Available", r: (a) => K(a.availableNgwee) },
        { h: "Terms", r: (a) => `${a.cycle ?? "monthly"} · ${a.termsDays ?? 14} days` }, { h: "Note", r: (a) => <span className="mute">{a.reason ?? ""}</span> },
        { h: "", r: (a) => fin && <div className="row">
          {a.status === "applied" && <><button className="btn sm" onClick={() => postpaid(a, "approve")}>Approve</button><button className="btn out sm danger" onClick={() => postpaid(a, "reject")}>Reject</button></>}
          {a.status === "active" && <><button className="link" onClick={() => postpaid(a, "set_limit")}>Limit</button><button className="link" onClick={() => postpaid(a, "adjust")}>Adjust</button><button className="link" onClick={() => postpaid(a, "suspend")}>Suspend</button></>}
          {a.status === "suspended" && <button className="link" onClick={() => postpaid(a, "reactivate")}>Reactivate</button>}</div> },
      ]} />
    </Panel>}
    {pp && <Panel title="Open invoices">
      <Table<any> rows={pp.openInvoices} empty="No open invoices." cols={[
        { h: "Invoice", r: (i) => i.number }, { h: "Account", r: (i) => i.owner?.name }, { h: "Period", r: (i) => `${i.period.from} – ${i.period.to}` }, { h: "Total", r: (i) => K(i.totalNgwee) },
        { h: "Paid", r: (i) => K(i.paidNgwee) }, { h: "Due", r: (i) => when(i.dueAt) }, { h: "Status", r: (i) => <span className={/overdue/.test(i.status) ? "bad" : ""}>{i.status.replace("_", " ")}</span> },
        { h: "", r: (i) => fin && <button className="btn out sm" onClick={() => bank(i)}>Record bank payment</button> },
      ]} />
      <p className="mute">Charges are recognised when shipments are booked on account; cash only counts when mobile money is confirmed or a bank transfer is recorded here.</p>
    </Panel>}
    {["super_admin", "operations", "finance", "analyst"].includes(role) && <ContractsPanel fin={fin} accounts={acc ?? []} />}
    {["super_admin", "operations", "finance", "compliance", "analyst"].includes(role) && <ClaimsPanel ops={["super_admin", "operations"].includes(role)} fin={fin} />}
    {role === "super_admin" && <SubdomainsPanel />}
    {["super_admin", "operations", "finance", "analyst"].includes(role) && <IntertownPanel ops={["super_admin", "operations"].includes(role)} fin={fin} />}
  </Page>;
}

/** Business portal addresses (<name>.selonachipa.com) for corporate and courier organisations: off until the domain is live. */
function SubdomainsPanel() {
  const [d, setD] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  useEffect(() => { callAdmin("admin_logisticsSubdomains", {}).then(setD).catch(() => setD(null)); }, []);
  if (!d) return null;
  const flip = async () => {
    const reason = prompt(`${d.enabled ? "Switch off" : "Switch on"} business portal addresses? Reason (audit log):`); if (!reason) return;
    if (!d.enabled && !confirm(`Only continue if ${d.base} is registered, its wildcard DNS record (*) is on Cloudflare and the merchant Worker is deployed with MERCHANT_EDGE_SECRET. Continue?`)) return;
    const r: any = await run("admin_logisticsSubdomains", { enabled: !d.enabled, reason, confirmDomainLive: true }, "Saved."); if (r) setD(r);
  };
  return <Panel title="Business portal addresses" right={<button className="btn sm out" disabled={busy} onClick={flip}>{d.enabled ? "Switch off" : "Switch on"}</button>}>
    <Msg />
    <p>{d.enabled ? <>On: active organisations can claim <b>name.{d.base}</b> under Settings in the business portal.</> : <>Off. Turn on once <b>{d.base}</b>, its wildcard DNS and the Cloudflare Worker are live (cloudflare/merchant-worker/README.md).</>}</p>
  </Panel>;
}
