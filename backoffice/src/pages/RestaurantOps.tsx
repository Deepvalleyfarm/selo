import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { useSession } from "../lib/session";
import { Page, Panel, Table, useAction } from "../lib/ui";

const K = (n?: number) => `K ${((n ?? 0) / 100).toFixed(2)}`;
const when = (ms?: number | null) => (ms ? new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

/**
 * Restaurant operations (Super Admin, §20): health of every restaurant, integrations (with the per-restaurant
 * switch), settlement requests, and an audited read-only look at one restaurant's figures. Nothing here edits
 * historical financial records.
 */
export default function RestaurantOps() {
  const { admin } = useSession();
  const role = admin?.role ?? "";
  const ops = ["super_admin", "operations", "compliance"].includes(role), fin = ["super_admin", "finance"].includes(role);
  const [ov, setOv] = useState<any[] | null>(null), [ints, setInts] = useState<any[] | null>(null), [reqs, setReqs] = useState<any[] | null>(null), [view, setView] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => {
    callAdmin("admin_restaurantOverview", {}).then((r: any) => setOv(r.restaurants)).catch(() => setOv([]));
    if (ops) callAdmin("admin_restaurantIntegrations", {}).then((r: any) => setInts(r.integrations)).catch(() => setInts([]));
    if (fin) callAdmin("admin_settlementRequests", {}).then((r: any) => setReqs(r.requests)).catch(() => setReqs([]));
  };
  useEffect(load, []);
  if (!ops && !fin && role !== "analyst") return <Page title="Restaurant operations"><Panel><p>Operations, finance, compliance and analysts only.</p></Panel></Page>;
  const names = Object.fromEntries((ov ?? []).map((o) => [o.orgId, o.name]));
  return <Page title="Restaurant operations" sub="Order processing, payment and settlement health, integrations and exceptions across all restaurants">
    <Msg />
    <Panel title="Restaurants (last 24 hours)">
      <Table rows={ov ?? []} empty={ov ? "No active restaurants." : "Loading…"} cols={[
        { h: "Restaurant", r: (o) => <b>{o.name}</b> }, { h: "Status", r: (o) => o.status }, { h: "Branches", r: (o) => o.branches },
        { h: "Orders", r: (o) => o.orders24h }, { h: "Completed", r: (o) => o.completed24h }, { h: "Cancelled", r: (o) => <span className={o.cancellationRatePct > 10 ? "bad" : ""}>{o.cancelled24h} ({o.cancellationRatePct}%)</span> },
        { h: "Waiting too long", r: (o) => <span className={o.overdueAcceptance ? "bad" : ""}>{o.overdueAcceptance}</span> },
        { h: "Failed payouts", r: (o) => <span className={o.failedPayouts24h ? "bad" : ""}>{o.failedPayouts24h}</span> },
        { h: "Open exceptions", r: (o) => o.openExceptions }, { h: "Integrations", r: (o) => `${o.activeIntegrations}${o.failingIntegrations ? ` (${o.failingIntegrations} failing)` : ""}` },
        { h: "Settlement requests", r: (o) => o.openSettlementRequests },
        { h: "", r: (o) => <div className="row">
          {(ops || fin) && <button className="btn out sm" onClick={async () => { const reason = prompt(`Why do you need ${o.name}'s figures? This is recorded in the audit log.`);
            if (reason) { const r = await run("admin_restaurantView", { orgId: o.orgId, reason }, "Opened (audited)."); if (r) setView({ name: o.name, ...r }); } }}>View figures</button>}
          {role === "super_admin" && <button className="btn out sm" disabled={busy} onClick={async () => {
            const dry: any = await run("admin_restaurantBackfill", { orgId: o.orgId }, "Checked (dry run, nothing changed).");
            if (!dry) return;
            if (!dry.toLink) { alert(`All ${dry.orders} of ${o.name}'s orders are already linked.`); return; }
            if (!dry.branch) { alert(`${dry.toLink} older orders found, but ${o.name} has several branches. Choose the branch with an engineer first.`); return; }
            const dup = dry.duplicates.length ? `\n\nWarning: ${dry.duplicates.length} payment reference(s) appear on more than one order.` : "";
            if (confirm(`${dry.toLink} older orders of ${o.name} (out of ${dry.orders}) will be linked to ${dry.branch.name} so they appear in its reconciliation and reports. Existing links are never overwritten and the run can be rolled back.${dup}\n\nApply?`)) {
              const r: any = await run("admin_restaurantBackfill", { orgId: o.orgId, apply: true, acceptDuplicates: dry.duplicates.length > 0 }, "Linked.");
              if (r) alert(`Linked ${r.linked}. Still unlinked: ${r.remainingUnlinked}. Run id (for rollback): ${r.run}`);
            } }}>Link older orders</button>}
          {ops && <button className="btn out sm" disabled={busy} onClick={() => confirm(`${o.integrationsAllowed ? "Block" : "Allow"} integrations for ${o.name}?${o.integrationsAllowed ? " Active ones are paused." : ""}`) &&
            run("admin_restaurantIntegrations", { orgId: o.orgId, allowed: !o.integrationsAllowed }, "Updated.").then(load)}>{o.integrationsAllowed ? "Block integrations" : "Allow integrations"}</button>}
        </div> },
      ]} />
    </Panel>
    {view && <Panel title={`${view.name}: last 7 days (read-only)`} right={<button className="btn out" onClick={() => setView(null)}>Close</button>}>
      <Table rows={[view.summary, ...view.byBranch.map((b: any) => ({ ...b, label: b.branch }))]} cols={[
        { h: "", r: (s: any) => s.label ?? "All branches" }, { h: "Orders", r: (s: any) => s.ordersReceived }, { h: "Completed", r: (s: any) => s.ordersCompleted },
        { h: "Food sales", r: (s: any) => K(s.foodCompletedNgwee) }, { h: "Commission", r: (s: any) => K(s.commissionNgwee) }, { h: "Payable", r: (s: any) => K(s.payableNgwee) },
        { h: "Paid out", r: (s: any) => K(s.settledNgwee) }, { h: "Outstanding", r: (s: any) => K(s.outstandingNgwee) }, { h: "Refunds", r: (s: any) => K(s.refundsNgwee) },
      ]} />
    </Panel>}
    {ops && <Panel title="Integrations">
      <Table rows={ints ?? []} empty={ints ? "No restaurant integrations yet." : "Loading…"} cols={[
        { h: "Restaurant", r: (i) => names[i.orgId] ?? i.orgId }, { h: "Name", r: (i) => i.name }, { h: "Connector", r: (i) => i.connector }, { h: "Env", r: (i) => i.env },
        { h: "Status", r: (i) => i.status }, { h: "Health", r: (i) => <span className={i.health.level === "down" ? "bad" : ""}>{i.health.level}</span> },
        { h: "Last success", r: (i) => when(i.lastSuccessAt) }, { h: "Failed 24 h", r: (i) => i.failed24h }, { h: "Waiting", r: (i) => i.pending }, { h: "Last error", r: (i) => <span className="small">{i.lastError ?? ""}</span> },
      ]} />
      <p className="mute">Restaurants manage their own integrations; you can block integrations per restaurant above. Credentials are encrypted and not visible here.</p>
    </Panel>}
    {fin && <Panel title="Settlement requests from restaurants">
      <Table rows={reqs ?? []} empty={reqs ? "No requests." : "Loading…"} cols={[
        { h: "Requested", r: (q) => when(q.requestedAt) }, { h: "Restaurant", r: (q) => names[q.orgId] ?? q.orgId }, { h: "Order", r: (q) => <code>{q.orderId}</code> },
        { h: "Payouts", r: (q) => q.payouts.map((p: any) => `${p.ref} ${K(p.amountNgwee)} ${String(p.status).toLowerCase()}`).join("; ") }, { h: "Note", r: (q) => q.note || "—" },
        { h: "Status", r: (q) => q.status === "open" ? <button className="btn out sm" onClick={async () => { const resolution = prompt("What was done? (the restaurant sees this)");
          if (resolution) { await run("admin_settlementRequests", { id: q.id, resolution }, "Answered."); load(); } }}>Answer</button> : `${q.resolution} (${when(q.resolvedAt)})` },
      ]} />
      <p className="mute">Retry or re-route the payout itself from Payouts; a settlement only counts as paid once the provider confirms it.</p>
    </Panel>}
  </Page>;
}
