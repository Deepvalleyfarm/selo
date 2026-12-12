import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { can, useSession } from "../lib/session";
import { Page, Panel, useAction } from "../lib/ui";
import { CitySelect } from "../lib/geo";

type Broadcast = { id: string; title: string; body: string; audienceLabel: string; status: string; users: number | null; usersWithDevice: number | null;
  devices: number | null; delivered: number | null; failed: number | null; by: string | null; createdAt: number | null; finishedAt: number | null; error: string | null };

const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : "—");
const n = (v: number | null) => (v == null ? "…" : v.toLocaleString());

export default function Notify() {
  const { admin } = useSession();
  const [f, setF] = useState({ title: "", body: "", role: "", city: "", uid: "" });
  const [list, setList] = useState<Broadcast[]>([]);
  const { busy, run, Msg } = useAction();
  const audience = f.uid ? { uid: f.uid } : { role: f.role || undefined, city: f.city || undefined };
  const allowed = can(admin, "operations", "moderator");
  const load = () => { if (allowed) callAdmin<{ broadcasts: Broadcast[] }>("admin_broadcasts", {}).then((r) => setList(r.broadcasts ?? [])).catch(() => undefined); };
  useEffect(load, [allowed]);
  // While a broadcast is still going out, refresh its counts every 3 s.
  const pending = list.some((b) => b.status === "QUEUED" || b.status === "SENDING");
  useEffect(() => { if (!pending) return; const t = setInterval(load, 3000); return () => clearInterval(t); }, [pending]);

  return <Page title="Notifications" sub="Push (with sound) + in-app inbox message to everyone, a role, a city, or one user">
    <Panel>
      <div style={{ display: "grid", gap: 10, maxWidth: 560 }}>
        <div className="field"><label htmlFor="t">Title</label><input id="t" maxLength={80} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Heavy rain in Lusaka today" /></div>
        <div className="field"><label htmlFor="b">Message</label><textarea id="b" rows={3} maxLength={300} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} placeholder="Riders: take care on Great East Road. Deliveries may take longer." /></div>
        <div className="toolbar">
          <div className="field"><label htmlFor="r">Role</label><select id="r" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="">Everyone</option>{["BUYER", "SELLER", "AGENT", "RIDER"].map((r) => <option key={r}>{r}</option>)}</select></div>
          <div className="field"><label htmlFor="c">City</label><CitySelect id="c" byName includeInactive all="All cities" value={f.city} onChange={(v) => setF({ ...f, city: v })} /></div>
          <div className="field"><label htmlFor="u">Or one user ID</label><input id="u" value={f.uid} onChange={(e) => setF({ ...f, uid: e.target.value })} /></div>
        </div>
        <Msg />
        <button className="btn" disabled={busy || !f.title || !f.body || !allowed}
          onClick={async () => { const r = await run("admin_sendNotification", { title: f.title, body: f.body, audience }, "Queued. It's going out now; delivery counts appear below.");
            if (r) { setF({ ...f, title: "", body: "" }); load(); } }}>Send notification</button>
      </div>
    </Panel>
    <Panel title="Sent notifications">
      {list.length === 0 ? <p className="muted">Nothing sent yet.</p> :
        <div className="tablewrap"><table className="tbl">
          <thead><tr><th>Sent</th><th>Title</th><th>To</th><th>Status</th><th>Users (inbox)</th><th>Users with the app</th><th>Phones reached</th><th>Failed</th></tr></thead>
          <tbody>{list.map((b) => <tr key={b.id}>
            <td>{when(b.createdAt)}</td>
            <td><b>{b.title}</b><div className="muted" style={{ maxWidth: 320, whiteSpace: "normal" }}>{b.body}</div></td>
            <td>{b.audienceLabel}</td>
            <td><span className={`pill ${b.status === "SENT" ? "p-ok" : b.status === "FAILED" ? "p-red" : "p-warn"}`}>{b.status}</span>{b.error && <div className="muted">{b.error}</div>}</td>
            <td>{n(b.users)}</td><td>{n(b.usersWithDevice)}</td><td>{n(b.delivered)}{b.devices != null ? ` of ${b.devices.toLocaleString()}` : ""}</td><td>{n(b.failed)}</td>
          </tr>)}</tbody>
        </table></div>}
      <p className="muted" style={{ marginTop: 8 }}>Every user gets the message in their in-app Notifications inbox. Phones with the app installed and signed in also get a push with sound.
        Users without a phone count only see it in the inbox the next time they open the app.</p>
    </Panel>
  </Page>;
}
