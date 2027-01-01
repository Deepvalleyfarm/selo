/**
 * Public account deletion request (/delete-account) — the web address given to Google Play.
 *
 * Phone number → SMS code → PIN deletes the account. Without the PIN it is deleted after a waiting period, so someone
 * who only holds the number can't delete another person's account. Server: functions/src/accountDeletion.ts.
 */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { httpsCallable } from "firebase/functions";
import { autoFns, isDemo } from "../lib/firebase";
import "./delete-account.css";

/* Demo mode (no Firebase keys): PIN 00000 shows an open order, 11111 a small balance. */
const DEMO: Record<string, (d: any) => any> = {
  web_start: () => ({ pinId: "demo", message: "If this number has a SeloNaChipa account, we've sent it a code by SMS." }),
  web_verify: () => ({ token: "demo", hasPin: true, lite: false, coolingDays: 14 }),
  web_confirm: (d) => d.forgotPin ? { status: "SCHEDULED", scheduledForMs: Date.now() + 14 * 86_400_000 }
    : d.pin === "00000" ? { status: "BLOCKED", blockers: [{ title: "Orders in progress", detail: "Wait until they are delivered and completed, or cancel them.", count: 2 }] }
    : d.pin === "11111" && !d.acceptSmallBalance ? { status: "SMALL_BALANCE", balanceNgwee: 850 } : { status: "DELETED" },
};
async function call(action: string, data: Record<string, unknown>): Promise<any> {
  if (isDemo || !autoFns) { await new Promise((r) => setTimeout(r, 300)); return DEMO[action](data); }
  return (await httpsCallable(autoFns, "account_deletion", { timeout: 300_000 })({ action, ...data })).data;
}
const errText = (e: any) => e?.code === "functions/internal" || e?.code === "functions/unavailable" ? "We couldn't reach SeloNaChipa. Check your connection and try again."
  : String(e?.message ?? "Something went wrong. Try again.").replace(/^FirebaseError:\s*/, "");

type Step = "phone" | "code" | "confirm" | "done" | "scheduled";

function Form() {
  const [step, setStep] = useState<Step>("phone"), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const [phone, setPhone] = useState(""), [pinId, setPinId] = useState(""), [note, setNote] = useState(""), [code, setCode] = useState("");
  const [s, setS] = useState<{ token: string; hasPin: boolean; lite: boolean; coolingDays: number } | null>(null);
  const [pin, setPin] = useState(""), [forgot, setForgot] = useState(false), [sure, setSure] = useState(false), [small, setSmall] = useState<number | null>(null);
  const [blockers, setBlockers] = useState<{ title: string; detail: string; count: number }[]>([]), [due, setDue] = useState(0);

  const run = async (f: () => Promise<void>) => { setBusy(true); setErr(null); try { await f(); } catch (e) { setErr(errText(e)); } setBusy(false); };
  const send = () => run(async () => { const r = await call("web_start", { msisdn: phone }); setPinId(r.pinId); setNote(r.message); setCode(""); setStep("code"); });
  const verify = () => run(async () => { setS(await call("web_verify", { msisdn: phone, pinId, code })); setStep("confirm"); });
  const waits = !!s && !s.lite && (forgot || !s.hasPin);
  const confirm = () => run(async () => {
    setBlockers([]);
    const r = await call("web_confirm", { token: s!.token, ...(waits ? { forgotPin: true } : s!.hasPin ? { pin } : {}), acceptSmallBalance: small != null || waits });
    if (r.status === "DELETED") setStep("done");
    else if (r.status === "SCHEDULED") { setDue(r.scheduledForMs); setStep("scheduled"); }
    else if (r.status === "SMALL_BALANCE") { setSmall(r.balanceNgwee); setSure(false); }
    else setBlockers(r.blockers ?? []);
  });
  const submit = (f: () => void) => (e: React.FormEvent) => { e.preventDefault(); if (!busy) f(); };
  const error = err && <p className="err" role="alert">{err}</p>;

  if (step === "done") return <div role="status"><p><b>Your account is deleted.</b></p><p>You can remove the app from your phone.</p></div>;
  if (step === "scheduled") return <div role="status"><p><b>Your account will be deleted on {new Date(due).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}.</b></p>
    <p>If you change your mind, log in to the app with your PIN before then. If an order is still open that day, we delete the account once it is finished.</p></div>;

  if (step === "phone") return <form onSubmit={submit(send)}>
    <label htmlFor="phone">Phone number of your account</label>
    <input id="phone" type="tel" autoComplete="tel" inputMode="tel" placeholder="0971 234 567" value={phone} onChange={(e) => setPhone(e.target.value)} />
    {error}<button className="btn" disabled={busy || phone.replace(/\D/g, "").length < 9}>{busy ? "Sending…" : "Send code"}</button>
  </form>;

  if (step === "code") return <form onSubmit={submit(verify)}>
    <p role="status">{note}</p>
    <label htmlFor="code">Code from the SMS</label>
    <input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
    {error}<button className="btn" disabled={busy || code.length < 4}>{busy ? "Checking…" : "Continue"}</button>
    <button type="button" className="link" disabled={busy} onClick={() => { setErr(null); setStep("phone"); }}>Change number or send a new code</button>
  </form>;

  return <form onSubmit={submit(confirm)}>
    {s!.hasPin && !forgot && <><label htmlFor="pin">Your SeloNaChipa PIN</label>
      <input id="pin" type="password" inputMode="numeric" autoComplete="current-password" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} /></>}
    {waits && <p>Without your PIN we wait {s!.coolingDays} days before deleting, in case someone else is using your number. Logging in to the app before then cancels the request.</p>}
    {blockers.length > 0 && <div role="alert"><p className="err">Your account can't be deleted yet:</p><ul>{blockers.map((b) => <li key={b.title}><b>{b.title}{b.count > 1 ? ` (${b.count})` : ""}.</b> {b.detail}</li>)}</ul></div>}
    {small != null && <p role="alert"><b>K {(small / 100).toFixed(2)} is left in your wallet.</b> It is too little to withdraw. Contact support if you want it paid out before you delete.</p>}
    <label className="check"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
      <span>{small != null ? "Delete my account without paying out this balance." : waits ? "Delete my account, even if a balance too small to withdraw is left." : "I understand that this can't be undone."}</span></label>
    {error}<button className="btn" disabled={busy || !sure || (s!.hasPin && !forgot && pin.length < 4)}>{busy ? "Please wait…" : waits ? "Request deletion" : "Delete my account"}</button>
    {s!.hasPin && <button type="button" className="link" disabled={busy} onClick={() => { setForgot(!forgot); setSure(false); setErr(null); }}>{forgot ? "Use my PIN" : "I forgot my PIN"}</button>}
  </form>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><Form /></StrictMode>);
