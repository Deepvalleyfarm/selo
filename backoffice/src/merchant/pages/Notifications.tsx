import { useEffect, useState } from "react";
import { call } from "../api";
import type { Ctx } from "../main";

const ROLES = ["owner", "corporate_admin", "finance_admin", "operations_admin", "it_admin", "branch_manager", "supervisor", "cashier", "kitchen", "dispatch", "accountant"];

/** Notification centre (§18): everything that happened, unread first; owners choose who is told and by which channel. */
export function Notifications({ orgId, detail, onRead }: Ctx & { onRead?: () => void }) {
  const [list, setList] = useState<any[] | null>(null), [settings, setSettings] = useState<any>(null), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => call<any>("merchant_notifications", { orgId }).then((r) => setList(r.notifications)).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); call("merchant_notificationSettings", { orgId }).then(setSettings).catch(() => undefined); }, [orgId]);
  const canEdit = ["owner", "corporate_admin"].includes(detail.me.role);
  const readAll = async () => { await call("merchant_notificationsRead", { orgId }); load(); onRead?.(); };
  const toggle = (type: string, role: string) => { const r = settings.rules[type]; const roles = r.roles.includes(role) ? r.roles.filter((x: string) => x !== role) : [...r.roles, role];
    setSettings({ ...settings, rules: { ...settings.rules, [type]: { ...r, roles } } }); };
  const save = async () => { try { setSettings(await call("merchant_notificationSettings", { orgId, rules: settings.rules })); setMsg({ ok: true, text: "Saved." }); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } };
  return <>
    <div className="row between"><h2>Notifications</h2><button className="btn out sm" onClick={readAll}>Mark all read</button></div>
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    {!list ? <p className="mute">Loading…</p> : <table className="tbl"><tbody>{list.map((n) =>
      <tr key={n.id} style={{ fontWeight: n.read ? 400 : 700 }}><td>{n.at ? new Date(n.at).toLocaleString("en-GB", { timeZone: "Africa/Lusaka", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}</td>
        <td><span className={`pill ${n.severity === "high" ? "rejected" : n.severity === "warn" ? "unavailable" : ""}`}>{n.severity}</span></td><td><a href={n.link}>{n.title}</a><div className="small mute">{n.body}</div></td></tr>)}</tbody></table>}
    {list && !list.length && <p className="mute">Nothing yet.</p>}
    {settings && <div className="card"><h3>Who is told</h3>
      <p className="small mute">Push notifications go to the staff phones of the ticked roles (branch roles only for their branches). SMS goes to them when ticked. New orders always ring in the headquarters
        and are escalated by SMS if not accepted in time. {settings.emailAvailable ? "Email goes to the ticked roles' saved email addresses and the restaurant's contact email." : "Email isn't switched on for SeloNaChipa yet; ticks are kept and start working once it is."}</p>
      <div className="scroll"><table className="tbl"><thead><tr><th>Event</th>{ROLES.map((r) => <th key={r} className="small">{r.replace(/_/g, " ")}</th>)}<th>SMS</th><th>Email</th></tr></thead>
        <tbody>{Object.entries(settings.types).map(([t, def]: [string, any]) => <tr key={t}><td>{def.label}</td>
          {ROLES.map((r) => <td key={r}><input type="checkbox" disabled={!canEdit} checked={settings.rules[t].roles.includes(r)} onChange={() => toggle(t, r)} /></td>)}
          <td><input type="checkbox" disabled={!canEdit} checked={settings.rules[t].sms} onChange={(e) => setSettings({ ...settings, rules: { ...settings.rules, [t]: { ...settings.rules[t], sms: e.target.checked } } })} /></td>
          <td><input type="checkbox" disabled={!canEdit} checked={!!settings.rules[t].email} onChange={(e) => setSettings({ ...settings, rules: { ...settings.rules, [t]: { ...settings.rules[t], email: e.target.checked } } })} /></td></tr>)}</tbody></table></div>
      {canEdit ? <button className="btn" onClick={save}>Save</button> : <p className="small mute">Only the owner or a corporate administrator can change this.</p>}</div>}
  </>;
}
