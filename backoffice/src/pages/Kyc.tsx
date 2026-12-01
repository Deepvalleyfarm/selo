import { useEffect, useMemo, useState } from "react";
import { where } from "firebase/firestore";
import { getDownloadURL, listAll, ref } from "firebase/storage";
import { callAdmin, useCollection } from "../lib/data";
import { storage } from "../lib/firebase";
import { when } from "../lib/format";
import { can, useSession } from "../lib/session";
import { Drawer, Page, Panel, StatePill, Table, useAction } from "../lib/ui";

const NEEDS_KYC = new Set(["SELLER", "AGENT", "RIDER"]);
const OPEN_USER = new Set(["SUBMITTED", "PENDING", "DOCUMENTS_REQUESTED", "REVERIFY"]);
const DOC_LABEL: Record<string, string> = { idFront: "ID front", idBack: "ID back", nrcFront: "NRC front", nrcBack: "NRC back", portrait: "Portrait selfie",
  licenceFront: "Licence front", licenceBack: "Licence back", businessReg: "Certificate of incorporation", logo: "Logo", shopBanner: "Shop banner" };

/**
 * KYC queue: everyone waiting for verification — with documents, still waiting for documents, or (older accounts)
 * missing from the queue entirely. Compliance (and super admins) open an applicant to see the ID details and the
 * uploaded images, then approve (with a verification note), reject with a reason, or ask for documents.
 */
export default function Kyc() {
  const queueRows = useCollection("kycQueue", [where("status", "in", ["PENDING", "AWAITING_DOCUMENTS"])], "open").rows;
  const users = useCollection("users").rows;
  const [open, setOpen] = useState<string | null>(null);
  const u = (id: string) => users.find((x) => x.id === id);
  const rows = useMemo(() => {
    const inQueue = new Set(queueRows.map((r) => r.uid ?? r.id));
    // Accounts that need verification but never reached the queue (e.g. their document upload failed at sign-up).
    const missing = users.filter((x) => NEEDS_KYC.has(x.role) && !inQueue.has(x.id) && (OPEN_USER.has(x.kycStatus) || String(x.accountStatus ?? "").startsWith("PENDING")))
      .map((x) => ({ id: x.id, uid: x.id, role: x.role, status: "AWAITING_DOCUMENTS", documents: [], submittedAt: x.createdAt, synthetic: true }));
    return [...queueRows.map((r) => ({ ...r, uid: r.uid ?? r.id }) as any), ...missing as any[]]
      .sort((a, b) => (a.status === b.status ? 0 : a.status === "PENDING" ? -1 : 1));
  }, [queueRows, users]);
  const withDocs = rows.filter((r) => r.status === "PENDING").length;
  return <Page title="KYC queue" sub="Sellers, agents and riders waiting for verification · target 24–48 h">
    <div className="kpis">
      {[["Documents received", withDocs], ["Waiting for documents", rows.length - withDocs]].map(([l, v]) => <div className="kpi" key={l as string}><span>{l}</span><b>{v}</b></div>)}
    </div>
    <Panel title={`Pending (${rows.length})`}>
      <Table rows={rows} onRow={(r) => setOpen(r.uid)} empty="Queue is clear." cols={[
        { h: "Applicant", r: (r) => <b>{u(r.uid)?.fullName ?? r.uid}</b> }, { h: "Role", r: (r) => (r.role ?? u(r.uid)?.role) + (u(r.uid)?.accountType === "CORPORATE" ? " · corporate" : "") },
        { h: "Store / vehicle", r: (r) => u(r.uid)?.storeName ?? u(r.uid)?.vehicle ?? "—" }, { h: "Area", r: (r) => [u(r.uid)?.area, u(r.uid)?.district].filter(Boolean).join(", ") || "—" },
        { h: "Documents", r: (r) => (r.documents ?? []).length ? `${r.documents.length} files` : <span className="err">none yet</span> },
        { h: "Status", r: (r) => <StatePill s={r.status === "PENDING" ? "READY TO REVIEW" : "AWAITING DOCUMENTS"} /> },
        { h: "Waiting", r: (r) => when(r.submittedAt ?? r.createdAt) }]} />
    </Panel>
    {open && <Review uid={open} user={u(open)} onClose={() => setOpen(null)} />}
  </Page>;
}

type Detail = { idType: string | null; idNumber: string | null; tpin: string | null; corporate: { regNumber?: string; regAddress?: string } | null;
  documents: Record<string, string>; submittedAt: number | null; queue: { status: string; reason: string | null } | null };

function Review({ uid, user, onClose }: { uid: string; user: any; onClose: () => void }) {
  const { admin } = useSession();
  const { busy, run, Msg } = useAction();
  const [reason, setReason] = useState(""), [note, setNote] = useState(""), [ask, setAsk] = useState("Please upload clear photos of the front and back of your NRC and take a selfie in the app.");
  const [detail, setDetail] = useState<Detail | null>(null), [err, setErr] = useState<string | null>(null);
  const [docs, setDocs] = useState<{ key: string; name: string; url: string }[] | null>(null);
  const allowed = can(admin, "compliance");
  useEffect(() => {
    if (!allowed) return;
    callAdmin<Detail>("admin_kycDetail", { uid }).then(setDetail).catch((e) => setErr(e.message));
  }, [uid, allowed]);
  useEffect(() => {
    if (!storage || !allowed) { setDocs([]); return; }
    // Everything under kyc/{uid}/, plus any path recorded on the KYC record (older uploads).
    (async () => {
      const found = new Map<string, { key: string; name: string; url: string }>();
      const l = await listAll(ref(storage!, `kyc/${uid}`)).catch(() => ({ items: [] as any[] }));
      for (const i of l.items) { const key = i.name.split("-")[0]; found.set(i.fullPath, { key, name: DOC_LABEL[key] ?? key, url: await getDownloadURL(i).catch(() => "") }); }
      for (const [key, p] of Object.entries(detail?.documents ?? {})) {
        const path = String(p).replace(/^\//, "");
        if (!found.has(path)) found.set(path, { key, name: DOC_LABEL[key] ?? key, url: await getDownloadURL(ref(storage!, path)).catch(() => "") });
      }
      setDocs([...found.values()]);
    })();
  }, [uid, allowed, detail]);
  if (!allowed) return <Drawer title={`Review · ${user?.fullName ?? uid}`} onClose={onClose}><p className="err">Only Compliance or a super admin can review identity documents.</p></Drawer>;
  const corporate = user?.accountType === "CORPORATE";
  const noDocs = docs !== null && docs.filter((d) => d.url).length === 0;
  return <Drawer title={`Review · ${user?.fullName ?? uid}`} onClose={onClose}>
    <dl className="kv">
      <dt>Role</dt><dd>{user?.role}</dd><dt>Mobile</dt><dd>{user?.msisdn}</dd><dt>Store / hub</dt><dd>{user?.storeName ?? user?.hub ?? "—"}</dd>
      <dt>Area</dt><dd>{[user?.area, user?.district].filter(Boolean).join(", ") || "—"}</dd>
      <dt>Account type</dt><dd>{corporate ? "Corporate" : "Individual"}</dd>
      {err && <><dt>ID details</dt><dd className="err">{err}</dd></>}
      {detail && (corporate
        ? <><dt>Registration no.</dt><dd><b>{detail.corporate?.regNumber ?? detail.idNumber ?? "—"}</b></dd><dt>Registered address</dt><dd>{detail.corporate?.regAddress ?? "—"}</dd><dt>TPIN</dt><dd>{detail.tpin ?? "—"}</dd></>
        : <><dt>ID type</dt><dd>{detail.idType ?? "—"}</dd><dt>ID number</dt><dd><b>{detail.idNumber ?? "—"}</b></dd>{detail.tpin && <><dt>TPIN</dt><dd>{detail.tpin}</dd></>}</>)}
      <dt>Vehicle</dt><dd>{user?.vehicleDetails ? `${user.vehicle} · ${user.vehicleDetails.make} ${user.vehicleDetails.model} · ${user.vehicleDetails.plate}` : user?.vehicle ?? "—"}</dd>
      <dt>Payout wallet</dt><dd>{user?.payoutWallet ?? "—"}</dd>
      <dt>KYC status</dt><dd>{user?.kycStatus ?? "—"}{detail?.queue?.reason ? ` · ${detail.queue.reason}` : ""}</dd>
    </dl>
    <h4>Documents</h4>
    {docs === null ? <p className="mute">Loading documents…</p> : noDocs
      ? <div className="banner err">No documents have been uploaded for this account. Ask the applicant to upload them in the app, or verify the ID in person or on a video call and record that in the approval note.</div>
      : <div className="docs">{docs.filter((d) => d.url).map((d) =>
          <a key={d.url} className="doc" href={d.url} target="_blank" rel="noreferrer" title={`Open ${d.name} full size`}
            style={{ backgroundImage: `url(${d.url})`, backgroundSize: "cover", backgroundPosition: "center", color: "#fff", textShadow: "0 1px 3px #000", height: 150 }}>{d.name}</a>)}</div>}
    <p style={{ color: "var(--mute)", margin: "8px 0" }}>{corporate ? "Check the organisation name, registration number and TPIN match the certificate of incorporation (and PACRA / ZRA records)."
      : "Check the selfie matches the ID photo, the name matches the account, the ID number matches the one typed, and the document is genuine and current."}</p>
    <Msg />
    <div className="field"><label htmlFor="note">Verification note {noDocs ? "(required without documents)" : "(optional)"}</label>
      <input id="note" value={note} onChange={(e) => setNote(e.target.value)} placeholder={noDocs ? "NRC checked in person at Soweto office" : "Selfie and NRC match"} /></div>
    <button className="btn ok" disabled={busy || (noDocs && note.trim().length < 6)} onClick={async () => {
      if (await run("admin_setKyc", { uid, approve: true, note }, "Approved. The user's account is active and their app unlocks within seconds.")) setTimeout(onClose, 900); }}>Approve and activate</button>
    <div className="field"><label htmlFor="ask">Ask for documents (sent to the user)</label>
      <textarea id="ask" rows={2} value={ask} onChange={(e) => setAsk(e.target.value)} /></div>
    <button className="btn out" disabled={busy || ask.trim().length < 6} onClick={() => run("admin_requestKycDocuments", { uid, message: ask }, "Request sent. The user can upload from the app.")}>Request documents</button>
    <div className="field"><label htmlFor="reason">Reason for rejection (sent to the user)</label>
      <textarea id="reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="The ID photo is blurred. Please retake it in daylight." /></div>
    <button className="btn out" disabled={busy || reason.length < 6} onClick={async () => { if (await run("admin_setKyc", { uid, approve: false, reason }, "Rejected with reason.")) setTimeout(onClose, 900); }}>Reject with reason</button>
  </Drawer>;
}
