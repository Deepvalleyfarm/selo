/**
 * selonachipa.com — the public landing page for Territory Partners (content from the Territory Partner one-pager),
 * a map of the African countries SeloNaChipa operates in and the partner application form. The login addresses (/admin for
 * the back office, /business or https://<name>.selonachipa.com for partners) are shared privately, not linked from here.
 * Data and submissions go through site_api (europe-west1). Demo builds (no Firebase config) use sample data.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { httpsCallable } from "firebase/functions";
import { autoFns, isDemo } from "../lib/firebase";
import africa from "./africa.json";

type City = { name: string; territoryId: string | null };
type Country = { code: string; name: string; operating: boolean; status: string; cities: City[] };
type Module = { id: string; label: string; summary: string };
type Landing = { countries: Country[]; modules: Module[]; contact: { email: string; phone: string; web: string } };

const DEMO: Landing = {
  countries: [
    { code: "ZM", name: "Zambia", operating: true, status: "active", cities: ["Lusaka", "Ndola", "Kitwe", "Livingstone", "Kabwe", "Chipata", "Solwezi"].map((name) => ({ name, territoryId: null })) },
    { code: "MW", name: "Malawi", operating: false, status: "configured", cities: [{ name: "Lilongwe", territoryId: null }, { name: "Blantyre", territoryId: null }] },
  ],
  modules: [
    { id: "restaurants", label: "Restaurants", summary: "" }, { id: "restaurant_ops", label: "Restaurant Operations", summary: "" }, { id: "logistics", label: "Logistics", summary: "" },
    { id: "automotive", label: "Automotive", summary: "" }, { id: "real_estate", label: "Real Estate", summary: "" },
  ],
  contact: { email: "admin@selonachipa.com", phone: "+260 978 070 734", web: "www.selonachipa.com" },
};

const api = async (fn: string, data: Record<string, unknown> = {}) => {
  if (isDemo || !autoFns) {
    if (fn === "site_landing") return DEMO;
    await new Promise((r) => setTimeout(r, 600));
    return { ok: true, ref: "SNP-DEMO-000000", emailed: false };
  }
  return (await httpsCallable(autoFns, "site_api", { timeout: 60_000 })({ fn, data })).data as any;
};

/* ------------------------------------------------------------------ icons (simple line icons, brand red) */

const P: Record<string, string> = {
  food: "M7 3v8a2 2 0 0 0 2 2v8M11 3v8M15 3c-1.5 2-1.5 6 0 8v10",
  ops: "M4 5h16v12H4zM8 21h8M9 9h6M9 13h4",
  box: "M3 7l9-4 9 4-9 4-9-4zm0 0v10l9 4 9-4V7M12 11v10",
  ride: "M5 16l1.5-5A2 2 0 0 1 8.4 9.5h7.2a2 2 0 0 1 1.9 1.5L19 16M4 16h16v3H4zM7 19v2M17 19v2",
  truck: "M2 6h11v10H2zM13 10h5l3 3v3h-8M6 19a2 2 0 1 0 0-.01M17 19a2 2 0 1 0 0-.01",
  key: "M15 7a4 4 0 1 1-3.5 6L5 19.5 3.5 18l2-2-1.5-1.5L11 7.5A4 4 0 0 1 15 7z",
  car: "M3 13l2-5h14l2 5v5H3zM7 18v2M17 18v2M6 13h12",
  home: "M3 11l9-7 9 7v10H3zM9 21v-6h6v6",
  shirt: "M8 3l4 2 4-2 5 4-3 3-2-1v12H8V9L6 10 3 7z",
  cart: "M3 4h2l2.5 11h11L21 8H6M9 20a1 1 0 1 0 0-.01M18 20a1 1 0 1 0 0-.01",
  pin: "M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  users: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 11a3 3 0 1 0 0-6M22 21a6 6 0 0 0-5-6",
  coins: "M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6",
  team: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  phone: "M7 2h10v20H7zM11 18h2",
};
const Icon = ({ n, size = 26 }: { n: string; size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[n]} /></svg>;

const MODULE_CARDS: [string, string, string][] = [
  ["food", "Restaurants", "Food ordering, pick-up and home delivery."], ["ops", "Restaurant operations", "Menus, orders, staff and daily sales."],
  ["box", "Delivery & logistics", "Parcels, documents and shop orders."], ["ride", "Ride hailing", "Passenger trips with your own drivers."],
  ["truck", "Heavy truck cargo", "Fleet haulage for bulky and business loads."], ["key", "Vehicle rental", "Self-drive or with a driver."],
  ["car", "Automotive", "Vehicles for sale from dealers and owners."], ["home", "Real estate", "Property listings for sale and for rent."],
  ["shirt", "Fashion", "Clothing, shoes and accessories."], ["cart", "E-commerce", "Online shops for local sellers, with delivery."],
];
const STEPS: [string, string, string][] = [
  ["pin", "Choose your territory", "Pick the town, district or province you want to run, and the modules that suit it."],
  ["users", "Onboard your own customers", "Sign up shoppers, sellers, restaurants and businesses in your area."],
  ["coins", "Set your own fees", "You decide what to charge in your territory."],
  ["team", "Build your own team", "Add your own staff, riders and drivers, and give each person the right access."],
  ["chart", "Manage it all from one dashboard", "Orders, trips, fleet, people and earnings across every module you run."],
  ["phone", "Mobile money and SMS built in", "Collect by Airtel, MTN and Zamtel mobile money and keep customers updated by SMS."],
];
const GIVES: [string, string[]][] = [
  ["Sell and book", ["Shopping marketplace", "Food ordering", "Rides and deliveries", "Vehicle bookings", "Walk-in customers", "Company accounts"]],
  ["Get paid", ["Mobile money collections", "Payment requests", "Quotations and invoices", "Digital receipts", "Deposits held and settled", "Earnings reports"]],
  ["Run and protect", ["Live tracking and alerts", "SMS notifications", "Staff roles and access", "Digital agreements", "Photo inspections", "SOS and dispute review"]],
];

/* ------------------------------------------------------------------ page */

export default function Site() {
  const [d, setD] = useState<Landing | null>(null), [err, setErr] = useState<string | null>(null);
  useEffect(() => { api("site_landing").then(setD).catch((e) => { setErr(String(e?.message ?? e)); setD(DEMO); }); }, []);
  return <div className="site">
    <Header />
    <Hero />
    <Section id="modules" kicker="Pick your business modules" title="Run one, or run them all">
      <div className="grid5">{MODULE_CARDS.map(([i, t, s]) => <div className="mod" key={t}><span className="ic"><Icon n={i} /></span><b>{t}</b><p>{s}</p></div>)}</div>
    </Section>
    <Section id="how" kicker="You are in control" title="One app. One dashboard." dark>
      <div className="grid3">{STEPS.map(([i, t, s], k) => <div className="step" key={t}><span className="num">{k + 1}</span><span className="ic light"><Icon n={i} /></span><b>{t}</b><p>{s}</p></div>)}</div>
    </Section>
    <Section kicker="Built in" title="What the SeloNaChipa app gives you">
      <div className="grid3">{GIVES.map(([h, xs]) => <div className="give" key={h}><h3>{h}</h3><ul>{xs.map((x) => <li key={x}>{x}</li>)}</ul></div>)}</div>
    </Section>
    <Coverage countries={d?.countries ?? []} />
    <Section kicker="Getting started" title="Claim your territory. Launch your business.">
      <ol className="start">
        <li><b>Talk to us and see the platform.</b><span>Apply below and our Partnership Team will get in touch.</span></li>
        <li><b>Choose your territory and modules.</b><span>Cities and towns in every country we operate in.</span></li>
        <li><b>Agree terms, then set up your fees, staff, riders and drivers.</b><span>Pay your application and territory fees by mobile money and sign your agreement online.</span></li>
        <li><b>Go live and start onboarding customers.</b><span>Your partner dashboard and your own web address for you and your staff.</span></li>
      </ol>
    </Section>
    <Apply d={d} loadErr={err} />
    <Footer contact={d?.contact ?? DEMO.contact} />
  </div>;
}

function Header() {
  const [open, setOpen] = useState(false);
  return <header className="top">
    <a className="brand" href="/"><span className="logo" aria-hidden="true"><svg viewBox="0 0 24 24" width="30" height="30"><rect width="24" height="24" rx="6" fill="#fff" /><path d="M5 7h14l-1.4 11.2a2 2 0 0 1-2 1.8H8.4a2 2 0 0 1-2-1.8z" fill="#CC0023" /><path d="M9 7V5.5a3 3 0 0 1 6 0V7" stroke="#CC0023" strokeWidth="2" fill="none" /><path d="M8.5 12.5l2.4 2.4 4.6-4.6" stroke="#fff" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg></span><span>Selo<b>NaChipa</b></span></a>
    <nav className={open ? "open" : ""}>
      <a href="#modules" onClick={() => setOpen(false)}>Modules</a><a href="#how" onClick={() => setOpen(false)}>How it works</a><a href="#coverage" onClick={() => setOpen(false)}>Countries</a>
      <a href="#apply" onClick={() => setOpen(false)}>Apply</a>
    </nav>
    <button className="burger" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(!open)}><span /><span /><span /></button>
  </header>;
}

function Hero() {
  return <section className="hero">
    <div className="hero-in">
      <div>
        <div className="kicker">INVITATION FOR TERRITORY PARTNERS</div>
        <h1>Your territory.<br />Your platform.<br /><span>Your business.</span></h1>
        <p className="lead">Run your own SeloNaChipa in the territory you choose. Launch your delivery, car rental, ride hailing, heavy truck cargo or e-commerce business in minutes. It is plug and play: the app, dashboard, mobile money and SMS are already built in.</p>
        <div className="cta"><a className="btn" href="#apply">Become a partner</a><a className="btn ghost-light" href="#coverage">See where we operate</a></div>
      </div>
      <div className="dash" aria-label="Illustrative partner dashboard with sample data">
        <div className="dash-top"><b>Partner dashboard</b><span>Your territory · today</span></div>
        <div className="kpis"><div><b>K18,450</b><span>Sales</span></div><div><b>64</b><span>Orders</span></div><div><b>12</b><span>Riders live</span></div><div><b>5</b><span>Trucks out</span></div></div>
        <div className="rows">{[["Food delivery", "K7,200"], ["Ride hailing", "K4,150"], ["Truck cargo", "K7,100"]].map(([a, b]) => <div key={a}><span>{a}</span><b>{b}</b></div>)}</div>
        <div className="chips">{["Set fees", "Add rider", "Pay by mobile money"].map((x) => <span key={x}>{x}</span>)}</div>
        <small>Illustrative screens with sample data</small>
      </div>
    </div>
  </section>;
}

function Section({ id, kicker, title, children, dark }: { id?: string; kicker: string; title: string; children: ReactNode; dark?: boolean }) {
  return <section id={id} className={`sec ${dark ? "dark" : ""}`}><div className="wrap"><div className="kicker">{kicker}</div><h2>{title}</h2>{children}</div></section>;
}

/** Africa with the countries SeloNaChipa operates in coloured in SeloNaChipa red; configured countries coming soon in pink. */
function Coverage({ countries }: { countries: Country[] }) {
  const by = useMemo(() => Object.fromEntries(countries.map((c) => [c.code, c])), [countries]);
  const [hover, setHover] = useState<string | null>(null);
  const live = countries.filter((c) => c.operating), soon = countries.filter((c) => !c.operating);
  const h = hover ? (africa.countries as any[]).find((c) => c.code === hover) : null;
  return <section id="coverage" className="sec"><div className="wrap cov">
    <div>
      <div className="kicker">Where we operate</div><h2>SeloNaChipa across Africa</h2>
      <p className="mute">Countries in <b style={{ color: "#CC0023" }}>red</b> are live on SeloNaChipa and open for Territory Partners. More countries are being set up.</p>
      <div className="legend"><span><i style={{ background: "#CC0023" }} />Live</span><span><i style={{ background: "#F7B6C2" }} />Being set up</span><span><i style={{ background: "#E4E4EA" }} />Not yet</span></div>
      <h3>Live</h3><div className="pills">{live.length ? live.map((c) => <span key={c.code} className="pill red">{c.name}</span>) : <span className="mute">Loading…</span>}</div>
      {soon.length > 0 && <><h3>Being set up</h3><div className="pills">{soon.map((c) => <span key={c.code} className="pill">{c.name}</span>)}</div></>}
    </div>
    <div className="map">
      <svg viewBox={`0 0 ${africa.width} ${africa.height}`} role="img" aria-label={`Map of Africa. Live on SeloNaChipa: ${live.map((c) => c.name).join(", ") || "loading"}.`}>
        {(africa.countries as any[]).map((c) => {
          const x = by[c.code];
          return <path key={c.code + c.cx} d={c.d} className={x?.operating ? "live" : x ? "soon" : "off"} onMouseEnter={() => setHover(c.code)} onMouseLeave={() => setHover(null)}>
            <title>{c.name}{x?.operating ? " · live on SeloNaChipa" : x ? " · being set up" : ""}</title></path>;
        })}
        {h && <g pointerEvents="none"><rect x={h.cx - 60} y={h.cy - 34} width="120" height="24" rx="12" fill="#1A1A2E" opacity="0.9" /><text x={h.cx} y={h.cy - 18} textAnchor="middle" fontSize="12" fill="#fff">{h.name}</text></g>}
      </svg>
    </div>
  </div></section>;
}

/* ------------------------------------------------------------------ application form */

const toB64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(f); });
const OK_TYPES = ["image/jpeg", "image/png", "application/pdf"];

function Apply({ d, loadErr }: { d: Landing | null; loadErr: string | null }) {
  const [f, setF] = useState({ fullName: "", businessName: "", email: "", phone: "", countryCode: "ZM", message: "", website: "" });
  const [mods, setMods] = useState<string[]>([]), [cities, setCities] = useState<string[]>([]);
  const [idFile, setIdFile] = useState<File | null>(null), [regFile, setRegFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [done, setDone] = useState<{ ref: string; emailed: boolean } | null>(null);
  const [consent, setConsent] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const country = d?.countries.find((c) => c.code === f.countryCode);
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });
  const toggle = (xs: string[], x: string, put: (v: string[]) => void) => put(xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);
  const fileProblem = (file: File | null, label: string, required: boolean) => !file ? (required ? `Attach ${label}.` : null) : !OK_TYPES.includes(file.type) ? `${label} must be a JPG, PNG or PDF.` : file.size > 5 * 1024 * 1024 ? `${label} is larger than 5 MB.` : null;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    const problems = [f.fullName.trim().split(/\s+/).length < 2 && "Enter your full names.", !/^\S+@\S+\.\S+$/.test(f.email) && "Enter a valid email address.", f.phone.replace(/\D/g, "").length < 9 && "Enter your contact number.",
      !mods.length && "Choose at least one business module.", !cities.length && "Choose at least one city.", fileProblem(idFile, "Your ID", true),
      fileProblem(regFile, "Company registration", !!f.businessName.trim()), !consent && "Please confirm the declaration."].filter(Boolean) as string[];
    if (problems.length) { setErr(problems.join(" ")); top.current?.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    setBusy(true);
    try {
      const r = await api("site_apply", { ...f, modules: mods, cities, idFile: await toB64(idFile!), registrationFile: regFile ? await toB64(regFile) : null });
      setDone({ ref: r.ref, emailed: !!r.emailed });
      top.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e: any) { setErr(String(e?.message ?? e)); top.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    setBusy(false);
  };
  return <section id="apply" className="sec apply"><div className="wrap narrow" ref={top}>
    <div className="kicker">Become a Territory Partner</div><h2>Apply to run SeloNaChipa in your territory</h2>
    <p className="mute">Tell us about you and where you want to launch. Our Partnership Team reviews every application and replies by email.</p>
    {done ? <div className="done" role="status">
      <h3>Thank you, we've received your application</h3>
      <p>Your reference is <b>{done.ref}</b>.{done.emailed ? " We've emailed you a confirmation." : ""} Our Partnership Team will review it and get back to you by email, usually within five working days.</p>
      <p className="mute">Questions? Email <a href="mailto:admin@selonachipa.com">admin@selonachipa.com</a> or call +260 978 070 734.</p>
    </div> : <form className="form" onSubmit={submit} noValidate>
      {err && <div className="err" role="alert">{err}</div>}
      {loadErr && <div className="note">Live country data couldn't load; showing the list we know. You can still apply.</div>}
      <div className="row2">
        <label><span className="lab">Full names *</span><input value={f.fullName} onChange={set("fullName")} autoComplete="name" placeholder="First and last name" required /></label>
        <label><span className="lab">Business name <small>(if any)</small></span><input value={f.businessName} onChange={set("businessName")} autoComplete="organization" /></label>
      </div>
      <div className="row2">
        <label><span className="lab">Email address *</span><input type="email" value={f.email} onChange={set("email")} autoComplete="email" required /></label>
        <label><span className="lab">Contact number *</span><input type="tel" value={f.phone} onChange={set("phone")} autoComplete="tel" placeholder="+260 97 1234567" required /></label>
      </div>
      <fieldset><legend>Business modules you're interested in *</legend>
        <div className="checks">{(d?.modules ?? []).map((m) => <label key={m.id} className={`chk ${mods.includes(m.id) ? "on" : ""}`}>
          <input type="checkbox" checked={mods.includes(m.id)} onChange={() => toggle(mods, m.id, setMods)} />{m.label}</label>)}</div>
      </fieldset>
      <fieldset><legend>Where do you want to launch? *</legend>
        <label><span className="lab">Country</span><select value={f.countryCode} onChange={(e) => { setF({ ...f, countryCode: e.target.value }); setCities([]); }}>
          {(d?.countries ?? []).map((c) => <option key={c.code} value={c.code}>{c.name}{c.operating ? "" : " (being set up)"}</option>)}</select></label>
        <div className="sub">Cities in {country?.name ?? "this country"} (choose one or more)</div>
        <div className="checks">{(country?.cities ?? []).length ? country!.cities.map((c) => <label key={c.name} className={`chk ${cities.includes(c.name) ? "on" : ""}`}>
          <input type="checkbox" checked={cities.includes(c.name)} onChange={() => toggle(cities, c.name, setCities)} />{c.name}</label>)
          : <span className="mute">No cities are set up in this country yet. Choose another country, or email us.</span>}</div>
      </fieldset>
      <div className="row2">
        <label><span className="lab">Your ID (NRC or passport) *</span><input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setIdFile(e.target.files?.[0] ?? null)} /><small>JPG, PNG or PDF, up to 5 MB</small></label>
        <label><span className="lab">Company registration {f.businessName.trim() ? "*" : <small>(if you have a business)</small>}</span><input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setRegFile(e.target.files?.[0] ?? null)} /><small>Certificate of incorporation or business registration</small></label>
      </div>
      <label><span className="lab">Anything else we should know? <small>(optional)</small></span><textarea rows={3} value={f.message} onChange={set("message")} placeholder="Your experience, team, vehicles or plans for the territory" /></label>
      <input className="hp" tabIndex={-1} autoComplete="off" value={f.website} onChange={set("website")} aria-hidden="true" placeholder="Leave empty" />
      <label className="consent"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />I confirm these details are correct and agree that SeloNaChipa may use them and my documents to review my application.</label>
      <button className="btn big" disabled={busy}>{busy ? "Sending…" : "Submit my application"}</button>
      <p className="mute small">Partnership is subject to applicable terms and conditions. Your documents are stored securely and only seen by our review team.</p>
    </form>}
  </div></section>;
}

function Footer({ contact }: { contact: Landing["contact"] }) {
  return <footer className="foot"><div className="wrap">
    <div className="foot-cta"><h2>Claim your territory. Launch your business.</h2><a className="btn light" href="#apply">Apply now</a></div>
    <div className="foot-grid">
      <div><b>Inonge Imasiku</b>, CEO<br /><a href={`mailto:${contact.email}`}>{contact.email}</a><br />{contact.phone}<br /><a href={`https://${contact.web}`}>{contact.web}</a></div>
      <div><b>Partners</b><br /><a href="#apply">Apply to become a partner</a><br /><a href="#coverage">Where we operate</a><br /><a href="/developers">Developers</a><br /><a href="/delete-account">Delete your account</a></div>
      <div className="mute">Partnership is subject to applicable terms and conditions. SeloNaChipa is a service of Deep Valley Farms Limited, Lusaka, Zambia. Map data: Natural Earth.</div>
    </div>
  </div></footer>;
}
