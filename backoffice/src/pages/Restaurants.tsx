import { useState } from "react";
import { limit, orderBy, where } from "firebase/firestore";
import { useCollection } from "../lib/data";
import { when } from "../lib/format";
import { useSession } from "../lib/session";
import { Page, Panel, StatePill, Table, useAction } from "../lib/ui";

/**
 * Restaurant enterprise (Phase 2): applications from existing sellers, per-restaurant contract rates, approval with
 * the headquarters subdomain, rejection with a reason, rename (old name redirects 90 days), suspend and resume.
 * Every action is a server call that checks the admin role and writes the organisation's audit log.
 */
const BASE = "selonachipa.com";
const STATUSES = ["pending_review", "active", "suspended", "rejected", "ALL"] as const;

export default function Restaurants() {
  const { admin } = useSession();
  const role = admin?.role ?? "";
  const reviewer = ["super_admin", "operations", "compliance"].includes(role), finance = ["super_admin", "finance"].includes(role), ops = ["super_admin", "operations"].includes(role);
  const [filter, setFilter] = useState<typeof STATUSES[number]>("pending_review");
  const [sel, setSel] = useState<string | null>(null);
  const orgs = useCollection("orgs", [orderBy("submittedAt", "desc"), limit(500)], "orgs").rows;
  const shown = orgs.filter((o) => filter === "ALL" || o.status === filter);
  const org = orgs.find((o) => o.id === sel);
  const count = (s: string) => orgs.filter((o) => o.status === s).length;
  if (!reviewer && !finance) return <Page title="Restaurants"><Panel><p>Only operations, compliance, finance and super admins can see this page.</p></Panel></Page>;
  return <Page title="Restaurants" sub="Restaurant applications, contract rates and headquarters subdomains">
    <div className="kpis">
      {[["Awaiting review", count("pending_review")], ["Active", count("active")], ["Suspended", count("suspended")], ["Rejected", count("rejected")]].map(([l, v]) =>
        <div className="kpi" key={l as string}><span>{l}</span><b>{v}</b></div>)}
    </div>
    <Panel title="Restaurants" right={<select value={filter} onChange={(e) => setFilter(e.target.value as any)}>
      {STATUSES.map((s) => <option key={s} value={s}>{s === "ALL" ? "All" : s.replace("_", " ")}</option>)}</select>}>
      <Table rows={shown} empty="Nothing here." cols={[
        { h: "Brand", r: (o) => <button className="link" onClick={() => setSel(o.id)}>{o.name}</button> },
        { h: "Registered name", r: (o) => o.registeredName }, { h: "Type", r: (o) => o.ownership }, { h: "Category", r: (o) => o.category },
        { h: "Town", r: (o) => o.city }, { h: "Subdomain", r: (o) => o.slug ? <code>{o.slug}.{BASE}</code> : <span className="mute">{o.proposedSlug} (proposed)</span> },
        { h: "Submitted", r: (o) => when(o.submittedAt) }, { h: "Status", r: (o) => <StatePill s={String(o.status).toUpperCase()} /> },
      ]} />
    </Panel>
    {finance && <ReconExceptions names={Object.fromEntries(orgs.map((o) => [o.id, o.name]))} />}
    {org && <OrgDetail key={org.id} org={org} reviewer={reviewer} finance={finance} ops={ops} />}
  </Page>;
}

function OrgDetail({ org, reviewer, finance, ops }: { org: any; reviewer: boolean; finance: boolean; ops: boolean }) {
  const { busy, run, Msg } = useAction();
  const branches = useCollection(`orgs/${org.id}/branches`, [], org.id).rows;
  const contracts = useCollection(`orgs/${org.id}/contracts`, [orderBy("effectiveFrom", "desc")], org.id).rows;
  const auditRows = useCollection("orgAudit", [where("orgId", "==", org.id), orderBy("at", "desc"), limit(100)], org.id).rows;
  const [slug, setSlug] = useState<string>(org.slug ?? org.proposedSlug ?? "");
  const [note, setNote] = useState("");
  const today = new Date().toISOString().slice(0, 10);
  const [c, setC] = useState({ commissionPct: "", processingFeePct: "", processingFeeParty: "restaurant", deliveryFeeParty: "customer",
    defaultDiscountFunding: "restaurant", settlementSchedule: "weekly", effectiveFrom: today, note: "" });
  const set = (k: string) => (e: any) => setC({ ...c, [k]: e.target.value });
  const check = async () => { const r = await run("domain_check", { slug }, "Checked."); if (r && !(r as any).available) alert(`${(r as any).problem} Try: ${(r as any).suggestions.join(", ") || "another name"}`); };
  return <>
    <Msg />
    <Panel title={`${org.name} · ${org.registeredName}`} right={<StatePill s={String(org.status).toUpperCase()} />}>
      <div className="grid2">
        <div><b>Ownership</b> {org.ownership} · <b>Category</b> {org.category}</div>
        <div><b>PACRA</b> {org.pacraNumber ?? "—"} · <b>TPIN</b> {org.tpin ?? "—"}</div>
        <div><b>Contact</b> {org.contact?.phone} · {org.contact?.email ?? "no email"}</div>
        <div><b>Address</b> {org.address}, {org.city}</div>
        <div><b>Service</b> {(org.serviceModes ?? []).join(" and ")}</div>
        <div><b>Headquarters</b> {org.slug ? <code>https://{org.slug}.{BASE}</code> : "not yet provisioned"}</div>
        {org.reviewNote && <div><b>Review note</b> {org.reviewNote}</div>}
        {org.suspendedReason && <div><b>Suspended because</b> {org.suspendedReason}</div>}
      </div>
    </Panel>
    <Panel title="Contract rates (per restaurant)">
      <Table rows={contracts} empty="No contract yet — set one before approving." cols={[
        { h: "From", r: (x) => x.effectiveFrom }, { h: "Commission", r: (x) => `${x.commissionPct}%` },
        { h: "Processing fee", r: (x) => `${x.processingFeePct}% · ${x.processingFeeParty}` }, { h: "Delivery fee paid by", r: (x) => x.deliveryFeeParty },
        { h: "Discounts funded by", r: (x) => x.defaultDiscountFunding }, { h: "Settlement", r: (x) => x.settlementSchedule }, { h: "Note", r: (x) => x.note ?? "" },
      ]} />
      {finance && <div className="form-row">
        <label>Commission %<input value={c.commissionPct} onChange={set("commissionPct")} inputMode="decimal" /></label>
        <label>Processing fee %<input value={c.processingFeePct} onChange={set("processingFeePct")} inputMode="decimal" /></label>
        <label>Processing fee paid by<select value={c.processingFeeParty} onChange={set("processingFeeParty")}>{["restaurant", "customer", "platform"].map((v) => <option key={v}>{v}</option>)}</select></label>
        <label>Delivery fee paid by<select value={c.deliveryFeeParty} onChange={set("deliveryFeeParty")} title="Restaurant- or platform-paid delivery isn't supported yet: riders are paid from the customer's delivery charge."><option>customer</option></select></label>
        <label>Discounts funded by<select value={c.defaultDiscountFunding} onChange={set("defaultDiscountFunding")}>{["restaurant", "platform"].map((v) => <option key={v}>{v}</option>)}</select></label>
        <label>Settlement<select value={c.settlementSchedule} onChange={set("settlementSchedule")}>{["daily", "weekly", "monthly"].map((v) => <option key={v}>{v}</option>)}</select></label>
        <label>Effective from<input type="date" value={c.effectiveFrom} onChange={set("effectiveFrom")} /></label>
        <label>Note<input value={c.note} onChange={set("note")} /></label>
        <button className="btn" disabled={busy || !c.commissionPct || !c.processingFeePct} onClick={() =>
          confirm(`Add a contract for ${org.name}: ${c.commissionPct}% commission from ${c.effectiveFrom}? Earlier versions stay in the history.`) &&
          run("admin_setRestaurantContract", { orgId: org.id, contract: { ...c, commissionPct: Number(c.commissionPct), processingFeePct: Number(c.processingFeePct) } }, "Contract added.")}>Add contract version</button>
      </div>}
    </Panel>
    {reviewer && org.status === "pending_review" && <Panel title="Review">
      <div className="form-row">
        <label>Headquarters name<input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase().trim())} /><span className="mute">{slug}.{BASE}</span></label>
        <button className="btn out" disabled={busy || !slug} onClick={check}>Check availability</button>
        <button className="btn" disabled={busy || !contracts.length} title={contracts.length ? "" : "Set contract rates first"} onClick={() =>
          confirm(`Approve ${org.name} and give it ${slug}.${BASE}?`) && run("admin_reviewRestaurant", { orgId: org.id, decision: "approve", slug }, "Approved; subdomain claimed.")}>Approve</button>
      </div>
      <div className="form-row">
        <label>Reason for rejection (the applicant sees this)<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <button className="btn danger" disabled={busy || note.trim().length < 5} onClick={() => run("admin_reviewRestaurant", { orgId: org.id, decision: "reject", note }, "Rejected; the applicant was told why.")}>Reject</button>
      </div>
    </Panel>}
    {ops && (org.status === "active" || org.status === "suspended") && <Panel title="Headquarters subdomain">
      <div className="form-row">
        <label>Rename to<input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase().trim())} /><span className="mute">old name redirects for 90 days</span></label>
        <button className="btn out" disabled={busy || !slug || slug === org.slug} onClick={() => confirm(`Rename ${org.slug}.${BASE} to ${slug}.${BASE}?`) &&
          run("admin_restaurantDomain", { orgId: org.id, action: "rename", slug }, "Renamed.")}>Rename</button>
        {org.status === "active"
          ? <button className="btn danger" disabled={busy} onClick={() => { const reason = prompt(`Why suspend ${org.name}? Their headquarters goes offline.`); if (reason) run("admin_restaurantDomain", { orgId: org.id, action: "suspend", reason }, "Suspended."); }}>Suspend</button>
          : <button className="btn" disabled={busy} onClick={() => run("admin_restaurantDomain", { orgId: org.id, action: "resume" }, "Resumed.")}>Resume</button>}
      </div>
    </Panel>}
    <Panel title="Branches">
      <Table rows={branches} empty="No branches." cols={[
        { h: "Branch", r: (b) => b.name }, { h: "Address", r: (b) => `${b.address}, ${b.city}` }, { h: "Service", r: (b) => (b.serviceModes ?? []).join(", ") },
        { h: "Status", r: (b) => <StatePill s={String(b.status).toUpperCase()} /> },
      ]} />
    </Panel>
    <Panel title="Audit trail">
      <Table rows={auditRows} empty="No entries." cols={[
        { h: "When", r: (a) => when(a.at) }, { h: "Action", r: (a) => a.action }, { h: "By", r: (a) => <code>{String(a.actorUid).slice(0, 10)}</code> },
        { h: "Change", r: (a) => <code className="small">{JSON.stringify(a.after ?? a.before ?? {}).slice(0, 140)}</code> },
      ]} />
    </Panel>
  </>;
}

/** Phase 5: open reconciliation exceptions across all restaurants (found nightly by comparing orders, ledger and payouts). */
function ReconExceptions({ names }: { names: Record<string, string> }) {
  const rows = useCollection("reconExceptions", [where("status", "==", "open"), limit(300)], "recon").rows;
  const K = (n: number) => `K ${(Math.abs(n ?? 0) / 100).toFixed(2)}`;
  return <Panel title={`Reconciliation exceptions (${rows.length} open)`}>
    <Table rows={rows} empty="No open exceptions — orders, payments, refunds and payouts agree." cols={[
      { h: "Restaurant", r: (e) => names[e.orgId] ?? e.orgId }, { h: "Order", r: (e) => <code>{e.orderId}</code> }, { h: "Problem", r: (e) => <b>{e.label}</b> },
      { h: "Detail", r: (e) => e.detail }, { h: "Amount", r: (e) => K(e.amountNgwee) }, { h: "Since", r: (e) => when(e.firstSeenAt) },
    ]} />
    <p className="mute">The restaurant's finance staff resolve these with a note in their headquarters (Sales &amp; reconciliation).</p>
  </Panel>;
}
