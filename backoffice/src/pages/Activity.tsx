import { useEffect, useState } from "react";
import { limit, orderBy, where, type QueryConstraint } from "firebase/firestore";
import { useCollection } from "../lib/data";
import { when } from "../lib/format";
import { Page, Panel, Table } from "../lib/ui";

/** Same key the server stores: sha256("selo-msisdn:+260…"), first 24 hex characters. */
async function msisdnKey(input: string): Promise<string | null> {
  const d = input.replace(/\D/g, ""), n = d.startsWith("260") ? d.slice(3) : d.startsWith("0") ? d.slice(1) : d;
  if (!/^[79]\d{8}$/.test(n)) return null;
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`selo-msisdn:+260${n}`));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

const OUTCOMES = ["all", "error", "refused", "ok"] as const;

/**
 * Activity log: every call made from the app and the back office (who, what, outcome, how long), the app's own
 * events (screens, errors shown to the user), and the archive of older entries. Users who hit a problem see a
 * reference like "ref 1A2B3C4D" — search it here to see the exact error.
 */
export default function Activity() {
  const [q, setQ] = useState(""), [outcome, setOutcome] = useState<typeof OUTCOMES[number]>("all");
  const [filter, setFilter] = useState<{ field: string; value: string } | null>(null);
  const [open, setOpen] = useState<any>(null);
  useEffect(() => {
    const t = setTimeout(async () => {
      const s = q.trim();
      if (!s) return setFilter(null);
      if (/^[0-9A-Fa-f]{8}$/.test(s)) return setFilter({ field: "ref", value: s.toUpperCase() });
      const k = await msisdnKey(s);
      if (k) return setFilter({ field: "msisdnKey", value: k });
      setFilter(/^[a-z]+_[A-Za-z]+$/.test(s) ? { field: "fn", value: s } : { field: "uid", value: s });
    }, 350);
    return () => clearTimeout(t);
  }, [q]);
  const c: QueryConstraint[] = [...(filter ? [where(filter.field, "==", filter.value)] : []), ...(outcome !== "all" && !filter ? [where("outcome", "==", outcome)] : []), orderBy("at", "desc"), limit(300)];
  const logs = useCollection("activityLogs", c, `${filter?.field}:${filter?.value}:${outcome}`);
  const rows = filter && outcome !== "all" ? logs.rows.filter((r) => r.outcome === outcome) : logs.rows;
  const evC: QueryConstraint[] = [...(filter && ["msisdnKey", "uid"].includes(filter.field) ? [where(filter.field, "==", filter.value)] : []), orderBy("at", "desc"), limit(200)];
  const events = useCollection("appEvents", evC, `${filter?.field}:${filter?.value}`);
  const archives = useCollection("logArchives", [orderBy("at", "desc"), limit(30)], "arch").rows;
  const errors24 = logs.rows.filter((r) => r.outcome === "error").length;
  return <Page title="Activity log" sub="Every action from the app and back office, app-side events, and archived history">
    <div className="toolbar">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Mobile number, error reference, user ID or function (auth_loginWithPin)" aria-label="Search" style={{ minWidth: 380 }} />
      <select value={outcome} onChange={(e) => setOutcome(e.target.value as any)}>{OUTCOMES.map((o) => <option key={o} value={o}>{o === "all" ? "All outcomes" : o}</option>)}</select>
      {filter && <span className="mute">Searching {filter.field === "msisdnKey" ? "mobile number" : filter.field}</span>}
    </div>
    {logs.error && <div className="banner err">{logs.error}</div>}
    <Panel title={`Calls${errors24 ? ` · ${errors24} errors shown` : ""}`}>
      <Table rows={rows} empty={logs.loading ? "Loading…" : "Nothing found."} cols={[
        { h: "When", r: (l) => when(l.at) }, { h: "Function", r: (l) => <span className="mono">{l.fn}</span> },
        { h: "Outcome", r: (l) => <span className={`pill ${l.outcome === "error" ? "bad" : l.outcome === "refused" ? "warn" : "ok"}`}>{l.outcome}</span> },
        { h: "Message", r: (l) => l.message ? <span title={l.message}>{String(l.message).slice(0, 90)}</span> : "—" },
        { h: "Ref", r: (l) => l.ref ? <button className="link mono" onClick={() => setOpen(l)}>{l.ref}</button> : "—" },
        { h: "User", r: (l) => <span className="mono">{l.msisdn ?? ""} {l.uid ? String(l.uid).slice(0, 8) : ""}{l.role ? ` · ${l.role}` : ""}{l.admin ? ` · admin ${l.admin}` : ""}</span> },
        { h: "From", r: (l) => l.source }, { h: "ms", r: (l) => l.ms ?? "—" },
      ]} />
    </Panel>
    {open && <Panel title={`Error ${open.ref}`} right={<button className="btn out" onClick={() => setOpen(null)}>Close</button>}>
      <p><b>{open.fn}</b> · {when(open.at)} · {open.code}</p><p>{open.message}</p>
      <pre className="mono small" style={{ whiteSpace: "pre-wrap" }}>{open.stack ?? "No stack trace."}</pre>
    </Panel>}
    <Panel title="App events (screens, errors shown in the app)">
      <Table rows={events.rows} empty="No events." cols={[
        { h: "When", r: (e) => when(e.at) }, { h: "Type", r: (e) => e.type }, { h: "Event", r: (e) => <span className="mono">{e.name}</span> },
        { h: "Detail", r: (e) => e.detail ?? "—" }, { h: "Screen", r: (e) => e.screen ?? "—" },
        { h: "User", r: (e) => <span className="mono">{e.msisdn ?? ""} {e.uid ? String(e.uid).slice(0, 8) : ""}</span> },
        { h: "Device", r: (e) => [e.app && `v${e.app}`, e.os, e.model].filter(Boolean).join(" · ") },
      ]} />
    </Panel>
    <Panel title="Archive (older entries moved to storage every night)">
      <Table rows={archives} empty="Nothing archived yet." cols={[
        { h: "When", r: (a) => when(a.at) }, { h: "Collection", r: (a) => a.collection }, { h: "Entries", r: (a) => a.entries },
        { h: "Period", r: (a) => `${String(a.from).slice(0, 10)} → ${String(a.to).slice(0, 10)}` }, { h: "Size", r: (a) => `${(a.bytes / 1024).toFixed(0)} KB` },
        { h: "File", r: (a) => <span className="mono small">{a.path}</span> },
      ]} />
      <p className="mute small">Kept in the live log: app calls and events 30 days · security, SMS and partner API logs 90 days · behaviour data 120 days · admin view log 180 days · audit trails 365 days. Older entries stay available in these archive files (gzipped JSON lines in Cloud Storage).</p>
    </Panel>
  </Page>;
}
