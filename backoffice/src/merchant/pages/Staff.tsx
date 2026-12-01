import { useEffect, useState } from "react";
import { call } from "../api";
import type { Ctx } from "../main";

const ORG_ROLES = ["owner", "corporate_admin", "finance_admin", "operations_admin", "it_admin"];
const BRANCH_ROLES = ["branch_manager", "supervisor", "cashier", "kitchen", "dispatch", "accountant"];
const label = (r: string) => r.replace(/_/g, " ");

/** Staff: invite by phone number, change role or branches, suspend, reactivate or remove (server enforces who may). */
export function Staff({ orgId, detail, headOffice }: Ctx) {
  const [rows, setRows] = useState<any[] | null>(null), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => call<{ staff: any[] }>("staff_list", { orgId }).then((r) => setRows(r.staff)).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); }, [orgId]);
  const run = async (name: string, data: Record<string, unknown>, ok: string) => {
    setMsg(null);
    try { await call(name, { orgId, ...data }); setMsg({ ok: true, text: ok }); load(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const roles = headOffice ? [...ORG_ROLES.filter((r) => r !== "owner" || detail.me.role === "owner"), ...BRANCH_ROLES] : BRANCH_ROLES.filter((r) => r !== "branch_manager");
  const branches = headOffice ? detail.branches : detail.branches.filter((b) => detail.me.branchIds.includes(b.branchId));
  const name = (id: string) => detail.branches.find((b) => b.branchId === id)?.name ?? id;
  const [inv, setInv] = useState({ msisdn: "", role: roles.includes("cashier") ? "cashier" : roles[0], branchIds: branches[0] ? [branches[0].branchId] : [] as string[] });
  return <>
    <h2>Staff</h2>
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    <div className="card"><h3>Invite a staff member</h3>
      <p className="small mute">They accept in the SeloNaChipa app (Settings → Restaurant headquarters) with the account for this number, then sign in here.</p>
      <div className="grid3">
        <label>Mobile number<input inputMode="tel" value={inv.msisdn} onChange={(e) => setInv({ ...inv, msisdn: e.target.value })} placeholder="096 123 4567" /></label>
        <label>Role<select value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })}>{roles.map((r) => <option key={r} value={r}>{label(r)}</option>)}</select></label>
        {BRANCH_ROLES.includes(inv.role) && <label>Branches<select multiple value={inv.branchIds} onChange={(e) => setInv({ ...inv, branchIds: [...e.target.selectedOptions].map((o) => o.value) })}>
          {branches.map((b) => <option key={b.branchId} value={b.branchId}>{b.name}</option>)}</select></label>}
      </div>
      <button className="btn" onClick={() => run("staff_invite", inv, "Invitation sent. It lasts 7 days.")}>Send invitation</button>
    </div>
    <table className="tbl"><thead><tr><th>Name</th><th>Number</th><th>Role</th><th>Branches</th><th>Status</th><th></th></tr></thead>
      <tbody>{(rows ?? []).map((s) => <tr key={s.uid}><td>{s.name || "—"}</td><td>{s.msisdn ?? "—"}</td>
        <td>{s.role === "owner" ? "owner" : <select value={s.role} onChange={(e) => run("staff_update", { uid: s.uid, role: e.target.value, branchIds: s.branchIds.length ? s.branchIds : branches.slice(0, 1).map((b) => b.branchId) }, "Role changed.")}>
          {[...new Set([s.role, ...roles])].map((r) => <option key={r} value={r}>{label(r)}</option>)}</select>}</td>
        <td>{s.branchIds.length ? s.branchIds.map(name).join(", ") : "All"}</td><td>{s.status}</td>
        <td>{s.role !== "owner" && <>{s.status === "active"
          ? <button className="link" onClick={() => run("staff_update", { uid: s.uid, status: "suspended" }, "Access suspended.")}>Suspend</button>
          : <button className="link" onClick={() => run("staff_update", { uid: s.uid, status: "active" }, "Access restored.")}>Reactivate</button>}
          {" · "}<button className="link danger" onClick={() => confirm(`Remove ${s.name || s.msisdn} from this restaurant?`) && run("staff_update", { uid: s.uid, status: "removed" }, "Removed.")}>Remove</button></>}</td></tr>)}</tbody></table>
  </>;
}
