/**
 * selonachipa.com/?pay=SNP-…&t=… — the personal payment link in an approved partner's email: what is due (application fee
 * and territory subscription, from the fee rule) and a mobile money payment. The page polls until the payment is confirmed.
 */
import { Wordmark } from "../lib/Wordmark";
import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { autoFns, isDemo } from "../lib/firebase";

const DEMO = { ref: "SNP-DEMO-000000", name: "Mutale", status: "AWAITING", pending: false, totalNgwee: 1_250_000, currency: "ZMW", territories: ["Lusaka"], modules: ["Logistics"], phone: "+260977000000",
  lines: [["Application fee (one-time)", "ZMW 500.00"], ["Territory subscription · 12 months (incl. VAT)", "ZMW 12,000.00"], ["Total to pay", "ZMW 12,500.00"]], contact: { email: "admin@selonachipa.com", phone: "+260 978 070 734" } };
const api = async (fn: string, data: Record<string, unknown>) => {
  if (isDemo || !autoFns) { await new Promise((r) => setTimeout(r, 400)); return fn === "site_pay_info" ? DEMO : { ok: true, reference: "SELO-WAP-DEMO-1" }; }
  return (await httpsCallable(autoFns, "site_api", { timeout: 60_000 })({ fn, data })).data as any;
};

export default function Pay({ code, token }: { code: string; token: string }) {
  const [d, setD] = useState<any>(null), [err, setErr] = useState<string | null>(null), [wallet, setWallet] = useState(""), [busy, setBusy] = useState(false), [sent, setSent] = useState(false);
  const load = () => api("site_pay_info", { ref: code, t: token }).then((r) => { setD(r); if (!wallet && r.phone) setWallet(r.phone); }).catch((e) => setErr(e?.message?.replace(/^[A-Z_-]+: /, "") ?? "This link isn't valid."));
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!sent || d?.status !== "AWAITING") return; const t = setInterval(load, 5000); return () => clearInterval(t); }, [sent, d?.status]);
  const done = d && (d.status === "PAID");
  return <>
    <header className="top"><a className="brand" href="/"><Wordmark height={24} /></a></header>
    <section className="sec"><div className="wrap narrow">
      <span className="eyebrow">Territory Partner payment</span>
      {err && <><h2>Payment link</h2><div className="err">{err}</div><p className="mute">Contact the Partnership Team at <a href="mailto:admin@selonachipa.com">admin@selonachipa.com</a> or +260 978 070 734.</p></>}
      {!d && !err && <p className="mute">Loading…</p>}
      {d && <>
        <h2>{done ? "Payment received. Thank you!" : `Hello ${d.name}, complete your payment`}</h2>
        <p className="mute">Application {d.ref} · {d.modules.join(", ")} in {d.territories.join(", ")}</p>
        <div className="form" style={{ gap: 0 }}>
          {d.lines.map(([k, v]: [string, string], i: number) => <div key={k} style={{ display: "flex", justifyContent: "space-between", padding: "10px 0", borderTop: i ? "1px solid #ECECF0" : 0, fontWeight: i === d.lines.length - 1 ? 700 : 400 }}>
            <span>{k}</span><span>{v}</span></div>)}
        </div>
        {done && <p>We've received your payment. Your partner dashboard is being set up and we'll email your login details to you shortly.</p>}
        {d.status === "EXPIRED" && <div className="err" style={{ marginTop: 16 }}>This payment link has expired. Contact {d.contact.email} or {d.contact.phone} for a new one.</div>}
        {d.status === "CANCELLED" && <div className="err" style={{ marginTop: 16 }}>This application is no longer waiting for payment. Contact {d.contact.email}.</div>}
        {d.status === "AWAITING" && <form className="form" style={{ marginTop: 18 }} onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(null);
          try { await api("site_pay_start", { ref: code, t: token, wallet }); setSent(true); } catch (x: any) { setErr(x?.message?.replace(/^[A-Z_-]+: /, "") ?? "The payment couldn't start."); } finally { setBusy(false); } }}>
          <label><span className="lab">Mobile money number to pay from</span><input inputMode="tel" value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder="+260 97 1234567" required /></label>
          <button className="btn big" disabled={busy || sent}>{busy ? "Sending…" : sent ? "Check your phone" : `Pay ${d.lines[d.lines.length - 1][1]}`}</button>
          {sent && <div className="note">A payment request has been sent to {wallet}. Approve it on your phone with your mobile money PIN. This page updates when the payment is confirmed.</div>}
          {d.pending && !sent && <div className="note">A payment request was sent a few minutes ago. Approve it on your phone, or wait a few minutes and try again.</div>}
          <p className="mute small">Prefer to pay by bank transfer or another way? Email {d.contact.email} or call {d.contact.phone}, and we'll record your payment for you.</p>
        </form>}
      </>}
    </div></section>
  </>;
}
