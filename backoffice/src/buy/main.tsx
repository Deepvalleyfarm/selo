/**
 * Buy with Selo Escrow — the web checkout behind a seller's shared link (/buy/{listingId}?s={shareId}).
 *
 * Shows the product as posted (photos or video, description, price, sizes and colours in stock, location), then:
 * phone number → SMS code (or PIN for an existing account) → delivery address → mobile money number → the same
 * order_quote / order_create the app uses. The money is held in escrow and released to the seller only after delivery,
 * when the buyer gives the rider the delivery code sent by SMS. Order progress updates live on this page.
 *
 * Above the mobile money limit the order is paid in several payments (the server decides each amount). Cars and property
 * are handed over in person: no delivery address or fee, and the buyer's release code pays the seller.
 */
import { Wordmark } from "../lib/Wordmark";
import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { httpsCallable } from "firebase/functions";
import { signInWithCustomToken } from "firebase/auth";
import { doc, onSnapshot } from "firebase/firestore";
import { auth, autoFns, db, fns, isDemo } from "../lib/firebase";
import "./buy.css";

const demoBig = isDemo && new URLSearchParams(location.search).get("demo"); // ?demo=car or ?demo=parts
const listingId = decodeURIComponent(location.pathname.split("/").filter(Boolean)[1] ?? "");
const shareId = new URLSearchParams(location.search).get("s") ?? undefined;

/* Demo mode (no Firebase keys): stand-ins so the page can be tried and screenshotted. */
const DEMO: Record<string, (d: any) => any> = {
  escrow_listing: () => ({ id: "demo", title: "Ankara flare dress", description: "Bold wax-print flare dress with frilled straps and a fitted bodice. Fully lined.",
    priceNgwee: 45_000, offerNgwee: 40_500, currency: "ZMW", sellerName: "Chanda Styles", sellerVerified: true, location: "Kabulonga, Lusaka", inStock: true,
    mediaType: "photo", photoUrls: [], videoUrl: null, sizes: ["S", "M", "L", "XL"], colours: ["Blue/Orange"],
    variants: ["S", "M", "L", "XL"].map((s, i) => ({ id: `bo_alpha_${s}`, colour: "Blue/Orange", size: s, sizeSystem: "alpha", priceNgwee: null, inStock: i !== 3, few: i === 2 })) }),
  auth_sendOtp: () => ({ success: true, pinId: "demo" }), auth_verifyOtp: () => ({ success: true, otpToken: "demo" }),
  escrow_guestSession: () => ({ token: "demo" }),
  order_quote: (d) => ({ goodsNgwee: 40_500 * (d.items?.[0]?.qty ?? 1), deliveryNgwee: 4_500, totalNgwee: 40_500 * (d.items?.[0]?.qty ?? 1) + 4_500 }),
  order_create: () => ({ orderId: "SNC-DEMO-1" }),
  order_api: () => ({ ok: true, code: "482915" }),
};
if (demoBig) {
  const car = demoBig === "car", goods = 2_400_000, delivery = car ? 0 : 9_500, total = goods + delivery;
  Object.assign(DEMO, {
    escrow_listing: () => ({ id: "demo", title: car ? "2012 Toyota Vitz" : "50 kVA diesel generator", description: car ? "Clean, low mileage. View in Lusaka." : "Three-phase, serviced, with a canopy.", priceNgwee: goods, offerNgwee: goods, currency: "ZMW",
      sellerName: "Chanda Traders", sellerVerified: true, location: "Kabulonga, Lusaka", inStock: true, handover: car ? "car" : null, mediaType: "photo", photoUrls: [], videoUrl: null, sizes: [], colours: [], variants: [] }),
    order_quote: () => ({ goodsNgwee: goods, deliveryNgwee: delivery, totalNgwee: total, handover: car ? "car" : null, payment: { multiple: true, payments: 3, limitMinor: 1_000_000, firstMinor: 1_000_000, hours: 72 } }),
  });
}
const demoOrder = () => !demoBig ? null : { state: "INITIATED", paymentStatus: "PART_PAID", currency: "ZMW", ...(demoBig === "car" ? { fulfilment: "handover", handover: { kind: "car" } } : { releaseRule: "BUYER_CODE" }),
  payPlan: { totalMinor: demoBig === "car" ? 2_400_000 : 2_409_500, receivedMinor: 1_000_000, remainingMinor: demoBig === "car" ? 1_400_000 : 1_409_500, nextMinor: 1_000_000, limitMinor: 1_000_000, minMinor: 10_000, status: "OPEN", pending: null, deadlineMs: Date.now() + 70 * 3_600_000 } };
async function call<T = any>(name: string, data: any): Promise<T> {
  if (isDemo || !fns) { await new Promise((r) => setTimeout(r, 300)); const f = DEMO[name]; if (!f) throw new Error("Not available in demo."); return f(data); }
  return (await httpsCallable(name === "order_api" ? autoFns! : fns, name)(data)).data as T; // order_api runs in europe-west1
}
const money = (minor: number, cur = "ZMW") => `${cur === "ZMW" ? "K" : `${cur} `}${(minor / 100).toLocaleString("en-ZM", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const errText = (e: any) => String(e?.message ?? e ?? "Something went wrong.").replace(/^FirebaseError:\s*/, "");

const STATES: [string, string][] = [["INITIATED", "Approve the payment on your phone"], ["ESCROW_LOCKED", "Paid — your money is held safely in Selo Escrow"],
  ["RIDER_ASSIGNED", "A rider is collecting your order"], ["PICKED_UP", "Collected from the seller (the seller is paid now) — on the way to you"], ["AWAITING_DELIVERY_CODE", "Rider has arrived — give them the code we sent you by SMS"],
  ["DELIVERED", "Delivered — thank you!"]];
/** Large orders: the seller is paid with the buyer's code, not when the rider collects. */
const LARGE = STATES.map(([s, l]): [string, string] => [s, s === "PICKED_UP" ? "Collected from the seller — on the way to you" : s === "INITIATED" ? "Pay the full amount" : l]);
const HANDOVER: [string, string][] = [["INITIATED", "Pay the full amount"], ["ESCROW_LOCKED", "Fully paid — meet the seller and check everything"], ["DELIVERED", "Release code given — the seller is paid"]];
const when = (ms: number) => new Date(ms).toLocaleString("en-ZM", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const ORDER = ["INITIATED", "ESCROW_LOCKED", "BROADCASTING", "RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE", "DELIVERED", "COMPLETED"];

/** Paid, remaining and the next payment. The server decides the amount; the buyer may pay less, never more. */
function PayParts({ id, o, wallet }: { id: string; o: any; wallet: string }) {
  const x = o.payPlan, cur = o.currency ?? "ZMW";
  const [from, setFrom] = useState(wallet), [less, setLess] = useState(""), [busy, setBusy] = useState(false), [msg, setMsg] = useState<string | null>(null), [err, setErr] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  const waiting = x.pending && Date.now() - x.pending.atMs < 10 * 60_000;
  const act = async (f: () => Promise<any>, done: string) => { setBusy(true); setErr(null); setMsg(null); try { const r = await f(); setMsg(r?.message ?? done); setLess(""); } catch (e) { setErr(errText(e)); } setBusy(false); };
  return <div className="parts">
    <div className="row"><span>Paid</span><b>{money(x.receivedMinor, cur)} of {money(x.totalMinor, cur)}</b></div>
    <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor((x.receivedMinor / x.totalMinor) * 100)}><i style={{ width: `${(x.receivedMinor / x.totalMinor) * 100}%` }} /></div>
    <div className="row"><span>Left to pay</span><b>{money(x.remainingMinor, cur)}</b></div>
    <p className="mute">{x.status === "OVERDUE" ? "The payment time has passed. Pay now or ask the seller for more time, or the order closes and you're refunded." : `Pay the rest by ${when(x.deadlineMs)}. Your money is held in Selo Escrow; nothing is sent out before you've paid in full.`}</p>
    {o.paymentFailure && !waiting && <p className="err">{o.paymentFailure}</p>}
    {waiting ? <p><b>Approve {money(x.pending.amountMinor, cur)} on your phone.</b> This page updates when it arrives.</p> : <>
      <label htmlFor="pf">Pay from</label><input id="pf" inputMode="tel" value={from} onChange={(e) => setFrom(e.target.value)} />
      <label htmlFor="pa">Pay a smaller amount (optional)</label><input id="pa" inputMode="decimal" placeholder={(x.nextMinor / 100).toFixed(2)} value={less} onChange={(e) => setLess(e.target.value.replace(/[^\d.]/g, ""))} />
      <button className="btn" disabled={busy} onClick={() => act(() => call("order_api", { action: "pay", orderId: id, walletMsisdn: from, ...(Number(less) > 0 ? { amountNgwee: Math.round(Number(less) * 100) } : {}) }), "Approve the payment on your phone.")}>
        Pay {money(Number(less) > 0 ? Math.min(Math.round(Number(less) * 100), x.nextMinor) : x.nextMinor, cur)}</button>
      <button className="btn ghost" disabled={busy} onClick={() => { if (confirm(x.receivedMinor > 0 ? `Cancel this order? ${money(x.receivedMinor, cur)} goes back to your mobile money.` : "Cancel this order?")) act(() => call("order_api", { action: "cancel", orderId: id }), "Order cancelled."); }}>Cancel{x.receivedMinor > 0 ? " and get a refund" : ""}</button></>}
    {msg && <p>{msg}</p>}{err && <p className="err" role="alert">{err}</p>}
  </div>;
}

/** Cars and property: the buyer's code. It is fetched only when asked for, and only the buyer can read it. */
function ReleaseCode({ id, started }: { id: string; started: boolean }) {
  const [code, setCode] = useState<string | null>(null), [note, setNote] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<void>) => { setBusy(true); setNote(null); try { await f(); } catch (e) { setNote(errText(e)); } setBusy(false); };
  if (!started) return <p>Your order is fully paid. Meet the seller and check everything. When the seller starts the handover, your release code is sent to you by SMS.</p>;
  return <div className="parts"><b>Your release code</b>
    <p className="mute">Give it to the seller only after you have checked and received it. It releases all your money.</p>
    {code && <p className="code">{code}</p>}
    <button className="btn" disabled={busy} onClick={() => run(async () => { const r = await call("order_api", { action: "code", orderId: id }); setCode(r.code); if (!r.code) setNote("This code has expired or is locked. Get a new one."); })}>Show my code</button>
    <button className="btn ghost" disabled={busy} onClick={() => run(async () => { await call("order_api", { action: "newCode", orderId: id }); setCode(null); setNote("A new code was sent by SMS."); })}>Send a new code</button>
    {note && <p>{note}</p>}</div>;
}

function App() {
  const [p, setP] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [colour, setColour] = useState<string | null>(null), [size, setSize] = useState<string | null>(null), [qty, setQty] = useState(1);
  const [step, setStep] = useState<"product" | "phone" | "code" | "pin" | "address" | "review" | "order">("product");
  const [phone, setPhone] = useState(""), [name, setName] = useState(""), [code, setCode] = useState(""), [pin, setPin] = useState(""), [pinId, setPinId] = useState("");
  const [address, setAddress] = useState(""), [geo, setGeo] = useState<{ lat: number; lng: number } | null>(null), [wallet, setWallet] = useState("");
  const [quote, setQuote] = useState<any>(null), [orderId, setOrderId] = useState<string | null>(null), [order, setOrder] = useState<any>(null), [busy, setBusy] = useState(false);

  useEffect(() => { call("escrow_listing", { listingId, shareId, view: true }).then((x) => { setP(x); if (x.colours?.length === 1) setColour(x.colours[0]); }).catch((e) => setErr(errText(e))); }, []);
  useEffect(() => { if (!orderId || isDemo || !db) return; return onSnapshot(doc(db, "orders", orderId), (s) => setOrder(s.data() ?? null)); }, [orderId]);
  useEffect(() => { if (orderId && demoBig) setOrder(demoOrder()); }, [orderId]);

  const variants: any[] = p?.variants ?? [];
  const hasVariants = variants.length > 0;
  const variant = useMemo(() => variants.find((v) => v.size === size && (v.colour || null) === (colour || variants.find((x) => x.size === size)?.colour || null)), [variants, size, colour]);
  const sizeOk = (s: string) => variants.some((v) => v.size === s && v.inStock && (!colour || v.colour === colour));
  const unit = variant?.priceNgwee ?? p?.offerNgwee ?? 0;
  const items = [{ listingId, qty, ...(variant ? { variantId: variant.id } : {}) }];
  const run = async (f: () => Promise<void>) => { setBusy(true); setErr(null); try { await f(); } catch (e) { setErr(errText(e)); } setBusy(false); };
  const signIn = async (token: string) => { if (!isDemo && auth) await signInWithCustomToken(auth, token); setStep("address"); };

  const inPerson = !!p?.handover;
  if (err && !p) return <main><div className="card"><h1>This product isn't available</h1><p className="mute">{err}</p></div></main>;
  if (!p) return <main><p className="mute">Loading…</p></main>;
  const media = [...(p.videoUrl ? [{ v: p.videoUrl }] : []), ...p.photoUrls.map((u: string) => ({ u }))];
  return <main>
    {step === "product" && <>
      <div className="gallery">{media.map((m: any, i: number) => m.v ? <video key={i} src={m.v} controls playsInline poster={p.thumbUrl ?? undefined} /> : <img key={i} src={m.u} alt={`${p.title} photo ${i + 1}`} />)}</div>
      <h1>{p.title}</h1>
      <div><span className="price">{money(unit, p.currency)}</span>{p.offerNgwee < p.priceNgwee && !variant?.priceNgwee && <span className="was">{money(p.priceNgwee, p.currency)}</span>}</div>
      <p className="mute">{p.sellerName}{p.sellerVerified ? " ✓ Verified seller" : ""}{p.location ? ` · ${p.location}` : ""}</p>
      {hasVariants && <div className="card">
        {p.colours?.length > 0 && <><label>Colour</label><div className="chips">{p.colours.map((c: string) => <button key={c} className={`chip ${colour === c ? "on" : ""}`} onClick={() => { setColour(c); setSize(null); }}>{c}</button>)}</div></>}
        <label>Size</label><div className="chips">{p.sizes.length ? [...new Set(variants.map((v) => v.size))].map((s: string) =>
          <button key={s} className={`chip ${size === s ? "on" : ""}`} disabled={!sizeOk(s)} onClick={() => setSize(s)}>{s}</button>) : <span className="mute">Sold out</span>}</div>
        {variant?.few && <p className="mute">Only a few left in this size.</p>}
      </div>}
      <div className="card"><p style={{ margin: 0, whiteSpace: "pre-line" }}>{p.description}</p></div>
      {!inPerson && <><label>Quantity</label><input type="number" min={1} max={20} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} /></>}
      <div className="escrow card"><span aria-hidden>🛡️</span><span><b>Pay safely with Selo Escrow.</b> {inPerson
        ? "You pay by mobile money, in several payments if needed, and we hold all of it. Meet the seller and check everything. The seller is paid only when you give them your release code. No delivery fee."
        : "You pay by mobile money and we hold it. The seller is paid when our rider collects your order from them; the rider is paid when you give them your delivery code. For orders above the mobile money limit, you pay in parts and nobody is paid until you give your code."}</span></div>
      <button className="btn" disabled={!p.inStock || (hasVariants && !variant)} onClick={() => setStep("phone")}>{!p.inStock ? "Sold out" : hasVariants && !variant ? "Choose a size" : "Buy securely"}</button>
    </>}

    {step === "phone" && <div className="card">
      <h1>Your number</h1><p className="mute">We'll send an SMS code. No app needed.</p>
      <label htmlFor="nm">Your name</label><input id="nm" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
      <label htmlFor="ph">Mobile number</label><input id="ph" inputMode="tel" placeholder="097 123 4567" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
      <button className="btn" disabled={busy || phone.replace(/\D/g, "").length < 9 || name.trim().length < 2} onClick={() => run(async () => {
        try { const r = await call("auth_sendOtp", { msisdn: phone, appContext: "checkout" }); setPinId(r.pinId); setStep("code"); }
        catch (e: any) { if (e?.details?.reason === "has_account") { setStep("pin"); return; } throw e; } })}>Send code</button>
    </div>}

    {step === "code" && <div className="card">
      <h1>Enter the code</h1><p className="mute">We sent it to {phone}.</p>
      <input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
      <button className="btn" disabled={busy || code.length < 4} onClick={() => run(async () => {
        const v = await call("auth_verifyOtp", { msisdn: phone, pinId, pin: code });
        const s = await call("escrow_guestSession", { msisdn: phone, otpToken: v.otpToken, name });
        if (s.needsPin) { setStep("pin"); return; }
        await signIn(s.token); })}>Continue</button>
    </div>}

    {step === "pin" && <div className="card">
      <h1>Welcome back</h1><p className="mute">This number has a SeloNaChipa account. Enter your PIN.</p>
      <input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} />
      <button className="btn" disabled={busy || pin.length < 4} onClick={() => run(async () => { const r = await call("auth_loginWithPin", { msisdn: phone, pin }); await signIn(r.token); })}>Continue</button>
    </div>}

    {step === "address" && <div className="card">
      <h1>{inPerson ? "Payment" : "Delivery"}</h1>
      {inPerson ? <p className="mute">You meet the seller to collect it, so there is no delivery fee and no address is needed.</p> : <>
      <label htmlFor="ad">Delivery address</label><textarea id="ad" rows={2} placeholder="House number, street, area, landmark" value={address} onChange={(e) => setAddress(e.target.value)} />
      <button className="btn ghost" onClick={() => navigator.geolocation?.getCurrentPosition((g) => setGeo({ lat: g.coords.latitude, lng: g.coords.longitude }), () => setErr("Couldn't get your location. Type the address instead."))}>
        {geo ? "✓ Location added" : "Use my location (for an exact delivery fee)"}</button></>}
      <label htmlFor="wl">Mobile money number to pay from</label><input id="wl" inputMode="tel" value={wallet || phone} onChange={(e) => setWallet(e.target.value)} />
      <button className="btn" disabled={busy || (!inPerson && address.trim().length < 5)} onClick={() => run(async () => {
        const q = await call("order_quote", { items, walletMsisdn: wallet || phone, ...(inPerson ? {} : { dropoff: address }), ...(geo && !inPerson ? { dropoffGeo: geo } : {}) });
        if (q.handoverProblem) throw new Error(q.handoverProblem);
        setQuote(q); setStep("review"); })}>See total</button>
    </div>}

    {step === "review" && quote && <div className="card">
      <h1>Confirm and pay</h1>
      <div className="row"><span>{p.title}{variant ? ` · ${[variant.colour, variant.size].filter(Boolean).join(" / ")}` : ""} × {qty}</span><span>{money(quote.goodsNgwee, p.currency)}</span></div>
      {quote.handover ? <div className="row"><span>Handover in person</span><span>No delivery fee</span></div> : <div className="row"><span>Delivery</span><span>{money(quote.deliveryNgwee, p.currency)}</span></div>}
      <div className="row total"><span>Total</span><span>{money(quote.totalNgwee ?? quote.goodsNgwee + quote.deliveryNgwee, p.currency)}</span></div>
      {quote.payment?.multiple && <p><b>Paid in {quote.payment.payments} payments.</b> Mobile money allows up to {money(quote.payment.limitMinor, p.currency)} at a time. First payment: {money(quote.payment.firstMinor, p.currency)}. You have {quote.payment.hours} hours to finish.</p>}
      <div className="escrow" style={{ marginTop: 10 }}><span aria-hidden>🛡️</span><span>{quote.handover || quote.payment?.multiple
        ? `Every payment is held in Selo Escrow. The seller is paid only after you've paid in full and given your ${quote.handover ? "release code at the handover" : "delivery code to the rider"}. If you stop before paying in full, everything you paid is refunded.`
        : "Held in Selo Escrow until our rider collects your order from the seller. If the seller cancels or the order isn't collected, you're refunded."}</span></div>
      <button className="btn" disabled={busy} onClick={() => run(async () => {
        const r = await call("order_create", { items, walletMsisdn: wallet || phone, partPay: true, ...(quote.handover ? {} : { dropoff: address, ...(geo ? { dropoffGeo: geo } : {}), expectedDeliveryNgwee: quote.deliveryNgwee }), shareId });
        setOrderId(r.orderId); setStep("order"); })}>Pay {money(quote.payment?.multiple ? quote.payment.firstMinor : quote.totalNgwee ?? quote.goodsNgwee + quote.deliveryNgwee, p.currency)} {quote.payment?.multiple ? "now " : ""}with mobile money</button>
      <p className="mute">By paying you agree to the <a href="/legal/terms.html">Terms of Use</a> and <a href="/legal/refunds.html">payments and refunds</a> terms. <a href="/legal/privacy.html">Privacy</a>.</p>
    </div>}

    {step === "order" && <div className="card">
      <h1>Order {orderId}</h1>
      {order?.payPlan && order.state === "INITIATED" && <PayParts id={orderId!} o={order} wallet={wallet || phone} />}
      {order?.fulfilment === "handover" && order.state === "ESCROW_LOCKED" && <ReleaseCode id={orderId!} started={!!order.handover?.startedAtMs} />}
      <div className="steps">{(order?.fulfilment === "handover" ? HANDOVER : order?.releaseRule === "BUYER_CODE" ? LARGE : STATES).map(([s, label]) => { const cur = ORDER.indexOf(order?.state ?? "INITIATED"); const on = ORDER.indexOf(s) <= cur;
        return <div key={s} className="step"><span className={`dot ${on ? "on" : ""}`} />{label}</div>; })}</div>
      {["REFUNDED", "CANCELLED"].includes(order?.state) && <p className="err">{order.payPlan && !(order.payPlan.receivedMinor > 0) ? "This order was closed. Nothing was charged." : "This order was cancelled and refunded to your mobile money."}</p>}
      <p className="mute">Keep this page open, or get the SeloNaChipa app and sign up with {phone} to track it there: your order moves with you.</p>
    </div>}
    {err && <p className="err" role="alert">{err}</p>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><header><Wordmark tone="white" height={20} /><span>· Selo Escrow</span></header><App /></StrictMode>);
