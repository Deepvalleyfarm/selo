/** What each AI writer may say, and the plain factual text used when the AI can't be trusted or reached. Pure; unit-tested. */
import { CAR_FEATURES, Facts, PROPERTY_FEATURES, factsIn, fit, keepTrue, untrue } from "./truth";

/* ------------------------------------------------------------------ Shop products (auto-fill) */

/** What buyers of each kind of product need to know, and what a photo can't show. */
const GUIDE: Record<string, string> = {
  "Fashion": "type, visible colour, pattern, cut and details. Never the size, fabric or brand unless a label shows it",
  "Fresh produce": "what it is, colour and look, how it's packed. Never the weight, farm, freshness date or 'organic'",
  "Groceries": "product and brand printed on the pack, the pack size printed on it, what it's used for. Never an expiry date you can't read",
  "Fast food": "what's on the plate or in the pack and how it's served. Never allergens, halal status or portion weights",
  "Electronics": "type, brand and model only if printed on it, ports and accessories you can see. Never battery life, storage, speed or 'working'/'tested'",
  "Phones & accessories": "type, brand and model only if printed on it, colour, accessories you can see. Never storage, battery health, network lock or 'working'/'tested'",
  "Beauty": "product and brand printed on it, the size printed on it, how it's normally used. Never results, medical effects or ingredients you can't read",
  "Home": "what it is, colour, visible material look, what's included. Never measurements you can't read",
  "Furniture": "type, number of pieces you can see, colour, shape. Never measurements, wood type or 'leather' as a fact",
  "Hardware": "type and any size or rating printed on it, what it's used for. Never strength or load claims",
  "Building materials": "type and any size or grade printed on it, what it's used for. Never strength, coverage or quantity you can't count",
  "Agriculture": "type, brand and size printed on it, what it's used for. Never yields, germination rates or animal health claims",
  "Baby": "type, colour, what's included. Never age suitability or safety approval unless printed on it",
  "Vehicles & parts": "part type, brand and part number printed on it. Never which cars it fits unless the seller says so",
  "Services": "what the seller says they do. Never experience, qualifications, prices or areas they didn't give",
};
export function autofillPrompt(o: { images: number; mediaType: "video" | "photo"; place: string; labels: string; notes: string; categories: string[]; conditions: string[] }) {
  return `You write accurate product listings for SeloNaChipa, a Zambian marketplace. ${o.images ? `The ${o.images} image${o.images === 1 ? " is" : "s are"} ${o.mediaType === "video" ? "frames from the seller's product video, in order" : "the seller's product photos"}.` : "There are no images: use only the seller's notes."}
Seller location: ${o.place}. Labels guessed by the phone (may be wrong): ${o.labels || "none"}.
Seller's notes (facts from the seller; they win over your guess): ${JSON.stringify(o.notes)}.
First decide what the main product is. If the images show several things, describe the one that is clearly for sale. Then write only what you can plainly see, what is printed on it, or what the notes say.
Rules:
- Never invent a brand, model, size, weight, quantity, material, age, origin, warranty, discount, delivery offer or stock level. If you aren't sure, leave it out.
- Never say genuine, original, authentic, guaranteed, best, cheapest, tested or brand new unless the notes say so. No health claims.
- No prices in the title or description.
- What to describe for each category: ${Object.entries(GUIDE).map(([c, g]) => `${c}: ${g}`).join("; ")}.
- "condition": judge only from visible wear. Say "New" only if it's visibly unused or packaged, or the notes say so.
- Price: a realistic Zambian selling price for exactly this item in this condition, in kwacha. Use 0 if you can't tell.
Return JSON only: {"title": "max 60 characters: what it is first, then one or two visible details", "description": "3 to 5 short sentences in plain English", "category": one of ${JSON.stringify(o.categories)},
"condition": one of ${JSON.stringify(o.conditions)}, "tags": ["3-6 lowercase words"], "printedOnIt": ["words and sizes you can read on the product or pack, exactly"], "priceLowKwacha": number, "priceHighKwacha": number, "priceKwacha": number,
"safe": boolean (false only for illegal, dangerous, clearly counterfeit or adult goods)}.`;
}
/** Text printed on the product counts as shown; the seller's notes count as said. */
export function autofillFacts(notes: string, answer: any): Facts {
  const printed = Array.isArray(answer?.printedOnIt) ? answer.printedOnIt.filter((x: unknown) => typeof x === "string").slice(0, 20).join(" . ") : "";
  return { said: `${notes} . ${printed}` };
}
/**
 * The suggested price. The market figure is the middle price of a whole category (a charger and a laptop are both
 * "Electronics"), so it only fine-tunes the AI's price for this item when the two are close; it never replaces it.
 */
export function suggestedPrice(ai: { low: number; price: number; high: number }, market: { medianNgwee?: number; samples?: number }) {
  const n = (x: number) => (Number.isFinite(x) && x > 0 ? Math.round(x) : 0);
  const a = [n(ai.low), n(ai.price), n(ai.high)];
  const price = a[1] || (a[0] && a[2] ? Math.round((a[0] + a[2]) / 2) : a[0] || a[2]);
  if (!price) return { priceNgwee: 0, lowNgwee: 0, highNgwee: 0, usedMarket: false };
  const low = Math.min(a[0] || price, price), high = Math.max(a[2] || price, price);
  const m = n(market.medianNgwee ?? 0);
  const close = m > 0 && m >= low * 0.7 && m <= high * 1.4;
  const blended = close ? Math.round(price * 0.6 + m * 0.4) : price;
  return { priceNgwee: blended, lowNgwee: Math.min(low, blended), highNgwee: Math.max(high, blended), usedMarket: close };
}

/* ------------------------------------------------------------------ Ad generator */

export function adFallback(o: { name: string; price: string | null; offer: string | null; cta: string }) {
  const line = [o.name, o.price, o.offer].filter(Boolean).join(" · ");
  return { productName: o.name, headline: o.name, description: `${o.name}${o.price ? ` for ${o.price}` : ""}.${o.offer ? ` ${o.offer.replace(/[.!]*$/, "")}.` : ""} See the photo for how it looks, and message the shop with any questions. ${o.cta}.`,
    whatsapp: `${line}. ${o.cta}.`, facebook: `${line}.\n\nMessage us with any questions. ${o.cta}.`, tiktok: `${line}. ${o.cta}.` };
}

/* ------------------------------------------------------------------ Property */

export function propertyFacts(l: any): Facts {
  const s = l.specs ?? {};
  const d = factsIn(s, l.facilities ?? [], l.purpose, l.category, l.town, l.suburb, l.province, l.title, l.rent?.period, l.rent?.furnishing);
  const n = (v: unknown) => (typeof v === "number" ? v : null);
  const on = Object.entries(s).filter(([, v]) => v === true).map(([k]) => k.replace(/([A-Z])/g, " $1").toLowerCase());
  return { said: [d.said, ...on, l.rent?.furnishing, s.parking ? "parking" : "", /title/i.test(String(s.tenure ?? "")) ? "title deed" : ""].filter(Boolean).join(" . "),
    numbers: [...d.numbers, l.priceMinor / 100, l.rent?.depositMinor ? l.rent.depositMinor / 100 : null, l.rent?.minMonths ?? null], prices: [l.priceMinor / 100, l.rent?.depositMinor ? l.rent.depositMinor / 100 : null],
    counts: { "bed(?:room)?s?\\b": n(s.bedrooms), "(?:bath(?:room)?s?|toilets?)\\b": n(s.bathrooms), "(?:storeys?|floors)\\b": n(s.floors) }, features: PROPERTY_FEATURES };
}

/* ------------------------------------------------------------------ Cars for sale */

export function carFacts(specs: any, o: { place: string; priceMinor?: number | null; originalMinor?: number | null; doors?: number | null }): Facts {
  const d = factsIn(specs, o.place);
  const cc = Number(specs?.engineCc) || 0, km = Number(specs?.mileageKm) || 0;
  return { said: `${d.said} ${/4wd|awd|4x4/i.test(String(specs?.drivetrain ?? "")) ? "4x4 4wd awd four-wheel drive" : ""} ${o.originalMinor ? "discount offer" : ""}`, numbers: [...d.numbers, cc ? (cc / 1000).toFixed(1) : null, km ? Math.round(km / 1000) : null, (o.priceMinor ?? 0) / 100, o.originalMinor ? o.originalMinor / 100 : null, o.originalMinor && o.priceMinor ? Math.round((1 - o.priceMinor / o.originalMinor) * 100) : null],
    prices: [(o.priceMinor ?? 0) / 100, o.originalMinor ? o.originalMinor / 100 : null], counts: { "(?:doors?|seats?|seaters?)\\b": null }, features: { ...CAR_FEATURES, "four-wheel drive": /\b(4 ?[x×] ?4|4wd|awd|(four|all)[- ]wheel[- ]drive)\b/i } };
}

/* ------------------------------------------------------------------ Car hire */

export interface HireCar { make: string; model: string; year?: number | null; colour?: string; category?: string; seats?: number | null; fuel?: string; transmission?: string; town?: string;
  selfDrive?: boolean; chauffeur?: boolean; delivery?: boolean; mileageKmPerDay?: number | null; minDriverAge?: number | null; rangeKm?: number | null; connector?: string; notes?: string }
export function cleanHireCar(d: any): HireCar {
  const t = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
  const i = (v: unknown, lo: number, hi: number) => { const x = Math.round(Number(v)); return v != null && v !== "" && Number.isFinite(x) && x >= lo && x <= hi ? x : null; };
  return { make: t(d?.make, 30), model: t(d?.model, 40), year: i(d?.year, 1980, new Date().getUTCFullYear() + 1), colour: t(d?.colour, 20), category: t(d?.category, 40), seats: i(d?.seats, 1, 80), fuel: t(d?.fuel, 20),
    transmission: t(d?.transmission, 20), town: t(d?.town, 60), selfDrive: d?.selfDrive !== false, chauffeur: d?.chauffeur === true, delivery: d?.delivery === true, mileageKmPerDay: i(d?.mileageKmPerDay, 1, 10_000),
    minDriverAge: i(d?.minDriverAge, 18, 80), rangeKm: i(d?.rangeKm, 1, 2000), connector: t(d?.connector, 30), notes: t(d?.notes, 600) };
}
export function hireFacts(c: HireCar): Facts {
  const d = factsIn(c);
  return { said: `${d.said} ${c.delivery ? "delivery" : ""}`, numbers: d.numbers, counts: { "(?:seats?|seaters?|passengers?|people)\\b": c.seats ?? null, "doors?\\b": null }, features: CAR_FEATURES };
}
export function hireTemplate(c: HireCar): string {
  const how = c.selfDrive && c.chauffeur ? "Hire it to drive yourself or with a driver" : c.chauffeur ? "Hired with a driver" : "Self-drive hire";
  return [`${[c.colour, c.year, c.make, c.model].filter(Boolean).join(" ")} for hire${c.town ? ` in ${c.town}` : ""}.`,
    [c.seats ? `${c.seats} seats` : "", c.transmission?.toLowerCase(), c.fuel?.toLowerCase()].filter(Boolean).join(", ").replace(/^./, (x) => x.toUpperCase()) + ".",
    `${how}.`, c.delivery ? "We can deliver and collect the car." : "", c.mileageKmPerDay ? `${c.mileageKmPerDay} km a day included.` : "", c.minDriverAge ? `Drivers must be at least ${c.minDriverAge}.` : "",
    c.rangeKm ? `Up to ${c.rangeKm} km on a full charge${c.connector ? ` (${c.connector})` : ""}.` : ""].filter((x) => x && x !== ".").join(" ");
}
export function hirePrompt(c: HireCar) {
  return `You write honest car hire descriptions for SeloNaChipa, a Zambian marketplace. Use ONLY these facts from the operator (JSON): ${JSON.stringify(c)}.
Say what the car is, who and what trips it suits given its seats and type, how it can be hired (self-drive, with a driver), and any mileage or driver-age rule given.
Never invent equipment (air conditioning, Bluetooth, camera, leather…), insurance cover, roadside help, fuel economy, condition, service history, prices, discounts or free delivery. Don't mention registration numbers, phone numbers or prices.
Plain English, no emojis, no ALL CAPS. Return JSON only: {"description": "45-90 words"}`;
}

/* ------------------------------------------------------------------ Car services (workshops, mobile mechanics) */

export interface ServiceShop { businessName: string; town: string; hours: string; services: string[]; mobile: boolean; roadside: boolean; notes: string }
export function shopTemplate(s: ServiceShop): string {
  const list = s.services.length > 1 ? `${s.services.slice(0, -1).join(", ")} and ${s.services.at(-1)}` : s.services[0] ?? "";
  return [`${s.businessName || "We"} ${s.businessName ? "offers" : "offer"} ${list.toLowerCase()}${s.town ? ` in ${s.town}` : ""}.`, s.mobile ? "We come to you." : "", s.roadside ? "Roadside help available." : "", s.hours ? `Open: ${s.hours}.` : "",
    "Send a request with your car's details for a quotation."].filter(Boolean).join(" ").replace(/\bev\b/g, "EV");
}
export const shopFacts = (s: ServiceShop): Facts => { const d = factsIn(s);
  return { said: `${d.said} ${s.roadside ? "roadside assistance" : ""} ${s.mobile ? "mobile service, we come to you" : ""}`, numbers: [], features: { "24-hour service": /\b(24\/7|24[- ]?h(ou)?rs?|round the clock|any time)\b/i, "experience or qualifications": /\b(\w+ years|years of|experienced|qualified|expert|specialists?|trained|professional(ly)?|skilled)\b/i,
    "genuine parts": /\b(genuine|original|oem) (spare )?parts\b/i, "roadside help": /\broadside\b/i, "mobile service": /\b(mobile (service|mechanic)|come to you|at your (home|office))\b/i, "prices": /\b(affordable|competitive|fair|low) (prices?|rates?)\b/i } }; };
export function shopPrompt(s: ServiceShop) {
  return `You write honest business profiles for car workshops and mechanics on SeloNaChipa, a Zambian marketplace. Use ONLY these facts (JSON): ${JSON.stringify(s)}.
Say what they do, where, and how customers can book. Never invent experience, qualifications, warranties, genuine parts, opening hours, prices, speed or services that aren't listed.
Plain English, no emojis, no ALL CAPS. Return JSON only: {"description": "40-80 words"}`;
}

/** AI text if it survives the checks with enough left to be useful; otherwise the factual text. */
export function trustedText(text: unknown, f: Facts, template: string, max: number, minLength = 80): { text: string; source: "AI" | "TEMPLATE"; removed: string[] } {
  const removed: string[] = [];
  const kept = fit(keepTrue(typeof text === "string" ? text.trim() : "", f, removed), max, true);
  return kept.length >= minLength && !untrue(kept, f).length ? { text: kept, source: "AI", removed: [...new Set(removed)] } : { text: template, source: "TEMPLATE", removed: [...new Set(removed)] };
}
