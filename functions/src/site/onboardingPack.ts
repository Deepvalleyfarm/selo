/**
 * The Territory Partner onboarding pack: a branded A4 PDF (SeloNaChipa ink and red, Partnership Team contact details on
 * every page) attached to the welcome email and downloadable from the partner dashboard. Personalised with the
 * partner's name, territories, business modules, dashboard address and referral code. Written directly as PDF (no
 * dependencies): Helvetica, filled shapes for the brand header, bars, numbered steps and tables.
 */
import { PARTNERSHIP } from "./partnerSite";

export interface PackInput {
  partnerName: string; contactName: string; territories: string[]; modules: string[]; dashboard: string; address: string | null; referralCode: string | null;
  referralLink: string | null; msisdn: string; issuedOn: string; agreementWaiting: boolean;
}

const W = 595, H = 842, M = 48;
const INK = [0.102, 0.102, 0.18], RED = [0.8, 0, 0.137], DEEP = [0.62, 0, 0.106], MUTE = [0.42, 0.42, 0.47], TINT = [1, 0.94, 0.95], LINE = [0.925, 0.925, 0.94], WHITE = [1, 1, 1];
type RGB = number[];
const latin = (s: string) => s.replace(/[^\x20-\x7e\xa0-\xff]/g, (c) => ({ "—": "-", "–": "-", "’": "'", "‘": "'", "“": '"', "”": '"', "×": "x", "·": "\xb7", "…": "...", "→": "->", "•": "\x95" } as Record<string, string>)[c] ?? "?");
const esc = (s: string) => latin(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
/** Approximate Helvetica width (good enough for wrapping). */
const widthOf = (s: string, size: number, bold = false) => [...latin(s)].reduce((a, c) => a + (/[il.,:;'!|]/.test(c) ? 0.28 : /[mwMW]/.test(c) ? 0.83 : /[A-Z]/.test(c) ? 0.67 : c === " " ? 0.28 : 0.53), 0) * size * (bold ? 1.0 : 0.94);
function wrap(text: string, size: number, width: number, bold = false): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const t = line ? `${line} ${w}` : w;
      if (widthOf(t, size, bold) > width && line) { out.push(line); line = w; } else line = t;
    }
    out.push(line);
  }
  return out;
}

class Doc {
  pages: string[][] = [];
  y = 0;
  constructor(private footer: string) { this.page(); }
  get ops() { return this.pages[this.pages.length - 1]; }
  page() { this.pages.push([]); this.y = H - M; }
  rect(x: number, y: number, w: number, h: number, c: RGB) { this.ops.push(`${c.join(" ")} rg ${x} ${y} ${w} ${h} re f`); }
  text(x: number, y: number, s: string, size: number, c: RGB = INK, bold = false) { this.ops.push(`BT ${c.join(" ")} rg /${bold ? "F2" : "F1"} ${size} Tf ${x} ${y} Td (${esc(s)}) Tj ET`); }
  need(h: number) { if (this.y - h < M + 40) { this.page(); this.y = H - M - 10; } }
  gap(h: number) { this.y -= h; }
  para(s: string, o: { size?: number; color?: RGB; bold?: boolean; indent?: number; lead?: number } = {}) {
    const size = o.size ?? 10.5, lead = o.lead ?? size * 1.45, x = M + (o.indent ?? 0);
    for (const l of wrap(s, size, W - M - x, o.bold)) { this.need(lead); this.text(x, this.y - size, l, size, o.color ?? INK, o.bold); this.y -= lead; }
  }
  heading(n: string, s: string) {
    this.need(60); this.gap(14);
    this.rect(M, this.y - 24, 26, 24, RED); this.text(M + (n.length > 1 ? 5 : 9), this.y - 17, n, 13, WHITE, true);
    this.text(M + 36, this.y - 18, s, 15, INK, true); this.gap(36);
  }
  bullets(items: string[], indent = 12) {
    for (const it of items) {
      const lines = wrap(it, 10.5, W - M - (M + indent + 12));
      this.need(lines.length * 15 + 2);
      this.rect(M + indent, this.y - 9, 4, 4, RED);
      for (const [i, l] of lines.entries()) { this.text(M + indent + 12, this.y - 11, l, 10.5, INK); this.y -= 15; if (i === lines.length - 1) this.y -= 2; }
    }
  }
  steps(items: [string, string][]) {
    items.forEach(([t, d], i) => {
      const lines = wrap(d, 10, W - 2 * M - 40);
      this.need(22 + lines.length * 14);
      this.rect(M, this.y - 20, 20, 20, INK); this.text(M + (i + 1 > 9 ? 3 : 7), this.y - 14, String(i + 1), 10, WHITE, true);
      this.text(M + 30, this.y - 13, t, 11, INK, true); this.y -= 20;
      for (const l of lines) { this.text(M + 30, this.y - 10, l, 10, MUTE); this.y -= 14; }
      this.y -= 6;
    });
  }
  table(rows: [string, string][], widths = [150, W - 2 * M - 150]) {
    for (const [k, v] of rows) {
      const lines = wrap(v, 10, widths[1] - 16);
      const h = Math.max(1, lines.length) * 14 + 10;
      this.need(h);
      this.rect(M, this.y - h, W - 2 * M, h, TINT); this.rect(M, this.y - h, W - 2 * M, 0.8, LINE);
      this.text(M + 8, this.y - 16, k, 10, DEEP, true);
      lines.forEach((l, i) => this.text(M + widths[0] + 8, this.y - 16 - i * 14, l, 10, INK));
      this.y -= h;
    }
    this.y -= 6;
  }
  callout(title: string, body: string) {
    const lines = wrap(body, 10, W - 2 * M - 24);
    const h = 30 + lines.length * 14;
    this.need(h + 6);
    this.rect(M, this.y - h, W - 2 * M, h, TINT); this.rect(M, this.y - h, 4, h, RED);
    this.text(M + 14, this.y - 18, title, 11, DEEP, true);
    lines.forEach((l, i) => this.text(M + 14, this.y - 34 - i * 14, l, 10, INK));
    this.y -= h + 8;
  }
  render(): Buffer {
    const n = this.pages.length;
    const objs: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${this.pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ")}] /Count ${n} >>`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"];
    this.pages.forEach((ops, i) => {
      const chrome = i === 0 ? [] : [`${INK.join(" ")} rg 0 ${H - 34} ${W} 34 re f`, `${RED.join(" ")} rg 0 ${H - 37} ${W} 3 re f`,
        `BT 1 1 1 rg /F2 12 Tf ${M} ${H - 23} Td (Selo) Tj ET`, `BT 1 0.3 0.4 rg /F2 12 Tf ${M + 27} ${H - 23} Td (NaChipa) Tj ET`,
        `BT 1 0.54 0.61 rg /F1 8 Tf ${W - M - 150} ${H - 22} Td (TERRITORY PARTNER ONBOARDING PACK) Tj ET`];
      const foot = [`${LINE.join(" ")} rg ${M} 44 ${W - 2 * M} 0.8 re f`, `BT ${MUTE.join(" ")} rg /F1 8 Tf ${M} 32 Td (${esc(this.footer)}) Tj ET`,
        `BT ${MUTE.join(" ")} rg /F1 8 Tf ${W - M - 50} 32 Td (Page ${i + 1} of ${n}) Tj ET`];
      const stream = [...chrome, ...ops, ...foot].join("\n");
      objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
      objs.push(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
    });
    let out = "%PDF-1.4\n";
    const offsets: number[] = [];
    objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, "latin1")); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = Buffer.byteLength(out, "latin1");
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info << /Title (SeloNaChipa Territory Partner Onboarding Pack) /Author (SeloNaChipa Partnership Team) >> >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, "latin1");
  }
}

/** Build the pack. Only the customer types the partner's modules cover are described. Pure (returns PDF bytes). */
export function onboardingPack(p: PackInput): Buffer {
  const d = new Doc(`SeloNaChipa Partnership Team  |  ${PARTNERSHIP.email}  |  ${PARTNERSHIP.phone}  |  ${PARTNERSHIP.web}`);
  const has = (m: string) => p.modules.some((x) => x.toLowerCase() === m.toLowerCase());
  // Cover
  d.rect(0, H - 300, W, 300, INK); d.rect(0, H - 306, W, 6, RED);
  d.text(M, H - 80, "Selo", 34, WHITE, true); d.text(M + 73, H - 80, "NaChipa", 34, [1, 0.3, 0.4], true);
  d.text(M, H - 104, "TERRITORY PARTNERSHIPS", 10, [1, 0.54, 0.61]);
  d.text(M, H - 170, "Welcome, Territory Partner", 28, WHITE, true);
  d.text(M, H - 200, "Your onboarding pack", 16, [1, 0.54, 0.61], true);
  d.text(M, H - 250, `Prepared for ${p.partnerName}`, 12, WHITE);
  d.text(M, H - 268, `Issued ${p.issuedOn}`, 10, [0.8, 0.8, 0.86]);
  d.y = H - 340;
  d.para(`Dear ${p.contactName},`, { size: 12 });
  d.gap(4);
  d.para("Congratulations on becoming a SeloNaChipa Territory Partner. This pack walks you through your first days: signing in, accepting your agreement, setting up your support contacts and your team, and bringing your first buyers, sellers, agents and drivers onto SeloNaChipa with your own referral code.", { size: 11 });
  d.gap(10);
  d.table([["Partner", p.partnerName], ["Territories", p.territories.join(", ")], ["Business modules", p.modules.join(", ")], ["Partner dashboard", p.dashboard],
    ...(p.address ? [["Your own address", p.address] as [string, string]] : []), ["Login", `${p.msisdn} and your PIN`], ...(p.referralCode ? [["Referral code", p.referralCode] as [string, string]] : [])]);
  d.callout("Need help at any time?", `The SeloNaChipa Partnership Team: ${PARTNERSHIP.email}, ${PARTNERSHIP.phone}, ${PARTNERSHIP.web}.`);

  // 1 First days
  d.page(); d.y = H - 60;
  d.heading("1", "Your first days: checklist");
  d.steps([
    ["Sign in and choose your PIN", `Open ${p.dashboard} and sign in with ${p.msisdn} and the temporary PIN from your welcome email. You'll choose your own 5-digit PIN straight away.`],
    ...(p.agreementWaiting ? [["Accept your partner agreement", "Open the Agreement page, read the agreement, type your full name and confirm. Your territory goes live as soon as it is accepted."] as [string, string]] : []),
    ["Set your support contacts", "Support contacts page: the phone number and email your customers will see. SeloNaChipa approves changes before they show."],
    ["Add your team", "Team page: add managers, finance, support staff and field agents with their own SeloNaChipa numbers, and give each the territories they cover."],
    ["Share your referral code", "Referral code & QR page: download your QR code and share your link. Everyone who signs up with it is linked to you for good."],
    ["Watch your customers and earnings", "My customers shows everyone who joined with your code; Earnings & payouts shows your commission, statements and payouts."],
  ]);

  // 2 Signing in
  d.heading("2", "Signing in to your partner dashboard");
  d.bullets([
    `Dashboard: ${p.dashboard}${p.address ? ` (or your own address, ${p.address}, which opens your workspace directly)` : ""}.`,
    "Sign in with your SeloNaChipa phone number and PIN. The same account works in the SeloNaChipa app.",
    "Your staff sign in at the same address with their own numbers and PINs; they only see what their role allows.",
    "Never share your PIN, including with SeloNaChipa staff. If you forget it, use \"Forgot PIN\" in the SeloNaChipa app.",
  ]);

  // 3 Support
  d.heading("3", "Configure your support");
  d.para("Your customers contact you first for help in your territory, so set this up on day one.");
  d.bullets([
    "Support contacts page: enter the support phone number and email address for your territory and save. The change shows once SeloNaChipa approves it.",
    "Give your support staff the Support role (Team page). They can look up a customer by name or the last 3 digits of their number and help with their account.",
    "Agree simple service hours with your team and include them in your messages to customers.",
    "Anything you can't resolve (payments, disputes, safety incidents) goes to SeloNaChipa: " + PARTNERSHIP.email + ".",
  ]);

  // 4 Staff
  d.heading("4", "Configure your staff");
  d.para("Team page: add each person with their SeloNaChipa number (they need a SeloNaChipa account first), choose their role and tick the territories they work in. You can only give roles below your own.");
  d.table([
    ["Owner", "Everything: team, subscription and payments, earnings and payouts, agreement, support contacts, customers."],
    ["Manager", "Runs the territory day to day: team, customers, performance, earnings (no payouts or agreement)."],
    ["Finance", "Subscription invoices and payments, earnings, statements and payout requests; customer totals only."],
    ["Support", "Finds one customer at a time to help them; can ask customers for verification documents where customer management is switched on."],
    ["Field agent", "Signs up customers in the field with their own referral sub-code and sees the customers they signed up."],
  ], [110, W - 2 * M - 110]);
  d.bullets(["Remove a person from the Team page when they leave: their access ends immediately.", "Field agents get their own code (your code plus two characters), so you can see who each agent brought in."]);

  // 5 Onboarding customers
  d.heading("5", "Onboard your customers with your referral code");
  d.para("Everyone who signs up to SeloNaChipa with your code, link or QR code is linked to you permanently, and you earn on their transactions in your business modules.");
  d.table([["Your code", p.referralCode ?? "Shown on your Referral code & QR page"], ["Your link", p.referralLink ?? "Shown on your Referral code & QR page"],
    ["QR code", "Download it from the Referral code & QR page and print it on flyers, posters and shop counters."]]);
  d.steps([
    ["Download the app", "The customer installs SeloNaChipa from the Google Play Store (or opens your link, which takes them there)."],
    ["Sign up", "They tap Sign up, choose what they are (buyer, seller, agent, rider or driver) and verify their phone number with the SMS code."],
    ["Enter your code", "They enter your referral code (or it is filled in from your link or QR code). It must be entered when the account is created."],
    ["They appear in My customers", "You see them straight away in My customers, filed by type, with their verification status."],
  ]);
  d.para("By customer type:", { bold: true });
  d.bullets([
    "Buyers: sign up as Buyer. No verification needed; they can shop, send parcels and book rides right away.",
    "Sellers: sign up as Seller and pay the one-time registration fee in the app; they submit their verification documents and start listing products once verified.",
    "Agents: sign up as Agent and pay the registration fee; agents post listings for sellers and earn agency commission.",
    ...(has("Logistics") ? ["Riders and drivers (Logistics): sign up as rider or driver, choose the vehicle (bicycle, motorbike, car, van or truck) and upload the required documents; they take jobs once verified."] : []),
    ...(has("Restaurants") ? ["Restaurants (Restaurants module): restaurant owners sign up and set up their menu and staff; diners order in the app."] : []),
    ...(has("Automotive") ? ["Car dealers (Automotive): sellers add a car profile (private seller or dealership) and list vehicles once verified."] : []),
    ...(has("Real Estate") ? ["Property sellers and agents (Real Estate): sellers add a property profile and list properties once verified."] : []),
  ]);
  d.callout("Tips that work", "Run sign-up days at markets, bus stations and shopping centres with your field agents. Help people install the app and enter your code on the spot: a code entered later doesn't count. Start with riders and sellers: they bring buyers with them.");

  // 6 Managing customers
  d.heading("6", "Manage your customers");
  d.bullets([
    "My customers: everyone linked to you, with tabs for buyers, sellers, riders and drivers, restaurants and agents, and their verification and account status.",
    "Open a customer to see their details and the commission you earned from them. Names and the last digits of numbers only; customer data can't be exported.",
    "Where SeloNaChipa has switched it on for your country, owners and managers can approve or reject verification, ask for documents, and suspend or reactivate accounts, within your business modules. Every action is recorded and SeloNaChipa can review it.",
  ]);

  // 7 Earnings
  d.heading("7", "Earnings, payouts and your subscription");
  d.bullets([
    "Earnings & payouts: your share of platform revenue from your territories and customers, at the rates in your commission schedule, next to SeloNaChipa's share.",
    "New commission is held for a short period (refunds and disputes), then becomes withdrawable. Request a payout to your registered mobile money number.",
    "Monthly statements show every commission line, reversal and payout.",
    "Subscription page: your territory subscription, renewal date and invoices. Renew on time to keep operating your territory.",
  ]);

  // 8 Contacts
  d.heading("8", "Contacts");
  d.table([["Partnership Team", "SeloNaChipa Partnership Team"], ["Email", PARTNERSHIP.email], ["Phone", PARTNERSHIP.phone], ["Website", PARTNERSHIP.web], ["Partner dashboard", p.dashboard]]);
  d.para("SeloNaChipa is a service of Deep Valley Farms Limited, Lusaka, Zambia. Partnership is subject to the terms of your partner agreement.", { size: 9, color: MUTE });
  return d.render();
}
