import { useState } from "react";
import { useCollection } from "../lib/data";
import { useSession } from "../lib/session";
import { Page, Panel, Table, useAction } from "../lib/ui";
import { AreaPicker, areaLabel, useHierarchy } from "./franchise/AreaPicker";

const ROLES = ["super_admin", "operations", "finance", "compliance", "support", "moderator", "analyst", "dispatcher", "country_director"];
const WHAT: Record<string, string> = {
  super_admin: "Everything, including admin users and IP allow-list", operations: "Zones, riders, dispatch, incidents, notifications",
  finance: "Escrow, payout retries, refunds, Social Fund claims, config", compliance: "KYC approvals, suspensions, documents",
  support: "User lookup, manual PIN recovery, disputes", moderator: "Listings, adverts, categories, SeloWizard prompts", analyst: "Read-only dashboards and exports",
  dispatcher: "Riders & live map only: rider positions, trails and (audited) phone numbers",
  country_director: "Partner onboarding for their countries: register partners and approve them in principle (always limited to whole countries)",
};

export default function Admins() {
  const { admin } = useSession();
  const admins = useCollection("admins").rows;
  const [f, setF] = useState({ email: "", role: "support" });
  const [limited, setLimited] = useState(false);
  const [scope, setScope] = useState<string[]>([]);
  const h = useHierarchy();
  // Roles whose area-limited pages exist (live map, demand, franchise). Other roles stay global.
  const scopable = ["operations", "finance", "analyst", "compliance", "dispatcher", "country_director"].includes(f.role);
  const { busy, run, Msg } = useAction();
  const sa = admin?.role === "super_admin";
  return <Page title="Admin users" sub="Roles are Firebase custom claims · enforce MFA and the IP allow-list in Firebase Authentication settings">
    <Panel><Table rows={admins} cols={[{ h: "Email", r: (a) => a.email }, { h: "Role", r: (a) => a.role ?? "removed" }, { h: "Area", r: (a) => a.scope?.length ? a.scope.map((k: string) => areaLabel(h, k)).join(", ") : "All areas" }, { h: "Can", r: (a) => WHAT[a.role] ?? "—" },
      { h: "", r: (a) => sa && a.role && <button className="link" disabled={busy} onClick={() => run("admin_setRole", { email: a.email, role: null }, `Removed ${a.email}.`)}>Remove</button> }]} /></Panel>
    {sa && <Panel title="Invite or change an admin">
      <div className="toolbar">
        <div className="field"><label htmlFor="e">Email</label><input id="e" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} size={28} /></div>
        <div className="field"><label htmlFor="r">Role</label><select id="r" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select></div>
        <button className="btn" style={{ alignSelf: "end" }} disabled={busy || !f.email.includes("@") || (limited && scopable && !scope.length)} onClick={() => run("admin_setRole", { ...f, ...(limited && scopable ? { scope } : {}) }, `${f.email} is now ${f.role}${limited && scopable ? " (area-limited)" : ""}. They must sign in again.`)}
          title={limited && !scope.length ? "Choose at least one area" : undefined}>Save role</button>
      </div>
      <p style={{ color: "var(--mute)" }}>{WHAT[f.role]}</p>
      {scopable && <>
        <label className="check"><input type="checkbox" checked={limited} onChange={(e) => setLimited(e.target.checked)} />Limit to an area (country, province, city or zone)</label>
        {limited && <>
          <AreaPicker value={scope} onChange={setScope} />
          <p style={{ color: "var(--mute)" }}>An area-limited admin only sees the live map, demand and franchise territories inside this area. Every other page and API refuses them, and they can't read the database directly.</p>
        </>}
      </>}
      <Msg />
    </Panel>}
  </Page>;
}
