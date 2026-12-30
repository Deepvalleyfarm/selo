/**
 * Accuracy rules shared by every AI writer (products, ad images, fashion, property, cars, car hire, car services, videos).
 * Pure functions, unit-tested. The AI may only repeat what the seller entered or what a photo plainly shows:
 *  - a claim a photo can't prove (warranty, genuine, free delivery, a discount, health effects…) needs the seller's own words;
 *  - for cars, property, hire and services, every number, count and piece of equipment must be in the seller's details.
 */

/** Words → JSON, also when the answer is wrapped in a code fence or has text around it. Throws if there's no object. */
export function parseModelJson(text: string | undefined): any {
  const t = String(text ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = t.indexOf("{"), end = t.lastIndexOf("}");
  const j = JSON.parse(start >= 0 && end > start ? t.slice(start, end + 1) : t);
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("The AI's answer isn't an object.");
  return j;
}

/** Tidies spaces (paragraph breaks kept when [keepLines]) and shortens at the end of a sentence or word, never inside an emoji. */
export function fit(v: unknown, max: number, keepLines = false): string {
  const raw = typeof v === "string" || typeof v === "number" ? String(v) : "";
  const t = (keepLines ? raw.replace(/\r/g, "").replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n") : raw.replace(/\s+/g, " ")).trim();
  if (t.length <= max) return t;
  let cut = "";
  for (const c of t) { if (cut.length + c.length > max) break; cut += c; }
  const sentence = Math.max(...[...cut.matchAll(/[.!?](?=\s|$)/g)].map((m) => m.index! + 1), 0);
  if (sentence >= max * 0.6) return cut.slice(0, sentence).trim();
  if (/\s/.test(t[cut.length] ?? "")) return cut.trim();
  const word = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("\n"));
  return (word > max * 0.4 ? cut.slice(0, word) : cut).replace(/[\s,;:–-]+$/, "").trim();
}

/** Image type from the file's first bytes (sellers' photos aren't always JPEG). */
export function imageMime(b: Buffer): string {
  if (b.length > 3 && b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b.length > 11 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (b.length > 11 && /^ftyp(heic|heix|mif1|msf1)/.test(b.toString("latin1", 4, 12))) return "image/heic";
  return "image/jpeg";
}
export const imagePart = (b: Buffer) => ({ inlineData: { mimeType: imageMime(b), data: b.toString("base64") } });

/** Claims that need the seller's own words. [backed]: what in the seller's words supports it (default: the same claim). */
const CLAIMS: { what: string; rx: RegExp; backed?: RegExp }[] = [
  { what: "a warranty or guarantee", rx: /\b(warrant(y|ies)|guarantee[ds]?|money[- ]back|risk[- ]free)\b/i },
  { what: "that it's genuine", rx: /\b(authentic|genuine|100\s?% (real|original)|original (product|brand|quality|item)|officially licensed)\b/i, backed: /\b(authentic|genuine|original|licensed)\b/i },
  { what: "a certificate or approval", rx: /\b(certified|zabs|iso[- ]?\d{4,}|(government|council|zamra|zema)[- ]approved|(doctor|dermatologist|dentist)s?[- ](approved|recommended|tested)|clinically (proven|tested))\b/i },
  { what: "a health effect", rx: /\b(cures?|heals?|treats? (acne|pain|disease|illness|infections?|diabetes|cancer|hypertension|ulcers?)|prevents? (disease|illness|infections?|cancer|malaria)|weight[- ]loss|lose weight|boosts? (your )?(immunity|immune system|fertility|libido))\b/i },
  { what: "free delivery or a free gift", rx: /\b(free (delivery|shipping|installation|gift|drinks?|samples?|fitting|accessor(y|ies))|deliver(y|ed)( is| for)? free|same[- ]day delivery|next[- ]day delivery)\b/i },
  { what: "a discount or deal", rx: /\b(\d{1,2}\s?% (off|discount)|half[- ]price|discount(ed)?|on sale|clearance|buy (one|1)[ ,]+get (one|1)|bogo|2 for 1|limited[- ](time|offer)|today only|special offer|black friday)\b|\bsave k ?\d/i,
    backed: /%|\b(off|half[- ]price|discount(ed)?|sale|clearance|buy (one|1)|bogo|2 for 1|limited|today only|offer|special|promo\w*|black friday|save)\b/i },
  { what: "scarcity", rx: /\b(while stocks? lasts?|last (few|ones?|units?|pieces?)|selling (out )?fast|almost (gone|sold out)|only \d+ left)\b/i, backed: /\b(stocks? lasts?|last|left|few|limited)\b/i },
  { what: "that it's the best or cheapest", rx: /(\b(best|lowest|cheapest|unbeatable) (price|deal|quality|value|in (town|zambia|lusaka))|\bnumber one\b|\bno\. ?1\b|#1\b|\bcheapest\b|\bunbeatable\b)/i },
  { what: "a protection it may not have", rx: /\b(water ?proof|water[- ]resistant|shock ?proof|fire ?proof|bullet ?proof|hypoallergenic|anti[- ]?bacterial|non[- ]toxic|bpa[- ]free|organic|gluten[- ]free|sugar[- ]free|halal|eco[- ]friendly)\b/i },
  { what: "what it's made of", rx: /\b(100\s?%|pure|real|solid) (cotton|leather|silk|wool|linen|suede|gold|silver|wood|oak|mahogany|honey)\b/i, backed: /\b(cotton|leather|silk|wool|linen|suede|gold|silver|wood|oak|mahogany|honey)\b/i },
  { what: "that it's new", rx: /\b(brand[- ]new|never (used|worn|opened)|factory sealed)\b/i, backed: /\b(new|sealed|unused|never)\b/i },
  { what: "sizes or stock the seller didn't give", rx: /\b((all|every|different|various) (sizes?|colou?rs?) (available|in stock)|(available|comes) in (all|every|various|different) (sizes?|colou?rs?)|true to size|one size fits all|fits (all|everyone))\b/i, backed: /\b(sizes?|colou?rs?|small|medium|large)\b/i },
];

export interface Facts {
  /** Everything the seller wrote or chose, in any order. */
  said: string;
  /** Every number the copy may use. Given: any other number is a problem. Not given: only prices and percentages are checked. */
  numbers?: (number | string | null | undefined)[];
  /** Things the copy may count, e.g. { bedroom: 3 }. null: the seller didn't say, so any count is a problem. */
  counts?: Record<string, number | null | undefined>;
  /** Equipment or features, each with the words that mean it. Only those the seller mentioned may appear. */
  features?: Record<string, RegExp>;
  /** Prices in main units (kwacha) the copy may mention. */
  prices?: (number | null | undefined)[];
}

const NUM = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
const norm = (n: string) => { const x = Number(n.replace(/,/g, "")); return Number.isFinite(x) ? String(x) : n; };
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const PRICE = /(?:\b(?:zmw|zk|kwacha|k)\s?(\d[\d,]*(?:\.\d+)?)(\s?(?:k|million|m)\b)?|(\d[\d,]*(?:\.\d+)?)\s?(?:kwacha|zmw)\b)/gi;
/** "not guaranteed", "no warranty": saying a thing isn't there is honest, not a claim. */
const DENIED = /\b(no|not|without|isn['’]t|doesn['’]t|don['’]t|never)\b[^.!?]{0,18}$/i;

/** What in [text] the seller's facts don't support, in plain words. Empty: everything checks out. */
export function untrue(text: string, f: Facts): string[] {
  const p: string[] = [];
  for (const c of CLAIMS) {
    const m = c.rx.exec(text);
    if (m && !(c.backed ?? c.rx).test(f.said) && !(DENIED.test(text.slice(0, m.index)) && /warrant|guarantee/i.test(m[0]))) p.push(`It claims ${c.what} ("${m[0].trim()}").`);
  }
  const allowed = new Set<string>();
  const allow = (n: number | string | null | undefined) => { if (n == null || n === "") return; for (const m of String(n).match(NUM) ?? []) { allowed.add(norm(m)); } if (typeof n === "number") allowed.add(String(Math.round(n))); };
  f.numbers?.forEach(allow); f.prices?.forEach(allow); allow(f.said);
  const flagged = new Set<string>();
  for (const m of text.matchAll(PRICE)) {
    const base = Number((m[1] ?? m[3]).replace(/,/g, "")), scale = /million|m/i.test(m[2] ?? "") ? 1e6 : m[2] ? 1000 : 1;
    if (!allowed.has(String(base * scale)) && !allowed.has(norm(m[1] ?? m[3]))) { p.push(`The price "${m[0].trim()}" isn't the seller's.`); flagged.add(norm(m[1] ?? m[3])); }
  }
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s?%/g)) if (!allowed.has(norm(m[1])) && !flagged.has(norm(m[1]))) { p.push(`"${m[0]}" isn't in the seller's details.`); flagged.add(norm(m[1])); }
  if (f.numbers) for (const m of text.match(NUM) ?? []) { const n = norm(m); if (!allowed.has(n) && !flagged.has(n) && !/^[0-9]$/.test(n)) { p.push(`The number "${m}" isn't in the seller's details.`); flagged.add(n); } }
  for (const [what, n] of Object.entries(f.counts ?? {})) {
    const rx = new RegExp(`\\b(\\d+|${WORDS.join("|")})[- ]?(?:[a-z]+[- ])?${what}`, "gi");
    for (const m of text.matchAll(rx)) { const v = /^\d/.test(m[1]) ? Number(m[1]) : WORDS.indexOf(m[1].toLowerCase()); if (v !== n) p.push(n == null ? `It says "${m[0]}", but the seller didn't give that.` : `It says "${m[0]}", but the listing says ${n}.`); }
  }
  for (const [what, rx] of Object.entries(f.features ?? {})) { const m = rx.exec(text); if (m && !rx.test(f.said) && !DENIED.test(text.slice(0, m.index))) p.push(`It mentions ${what} ("${m[0]}"), which isn't in the listing.`); }
  return [...new Set(p)];
}

/** Leaves out every sentence the facts don't support; [removed] collects why. Paragraphs are kept. */
export function keepTrue(text: string, f: Facts, removed: string[] = []): string {
  return text.split("\n").map((line) => line.split(/(?<=[.!?])\s+(?=[^\d\s])/).filter((s) => { const why = untrue(s, f); removed.push(...why); return !why.length; }).join(" ")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Every value in the seller's details as text and numbers (nested values too), for [Facts]. */
export function factsIn(...values: unknown[]): { said: string; numbers: number[] } {
  const said: string[] = [], numbers: number[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "number" && Number.isFinite(v)) numbers.push(v);
    else if (typeof v === "string") said.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  values.forEach(walk);
  return { said: said.join(" . "), numbers };
}

/** Car equipment the AI likes to add. Allowed only when it's in the seller's own words. */
export const CAR_FEATURES: Record<string, RegExp> = {
  "leather seats": /\bleather\b/i, "a sunroof": /\b(sun|moon)[- ]?roof|panoramic roof\b/i, "a camera": /\b(reverse|reversing|rear[- ]?view|back[- ]?up|360|dash)[- ]?(camera|cam)\b/i,
  "parking sensors": /\b(parking|park) (sensors?|assist)\b/i, "Bluetooth or a touchscreen": /\b(bluetooth|touch ?screen|apple carplay|android auto)\b/i, "navigation": /\b(sat ?nav|gps|navigation( system)?)\b/i,
  "alloy wheels": /\b(alloys?|alloy (wheels|rims)|mag wheels|new tyres)\b/i, "airbags or ABS": /\b(airbags?|abs)\b/i, "air conditioning": /\b(air[- ]?con(ditioning|ditioned)?|a\/c|climate control)\b/i,
  "cruise control": /\bcruise control\b/i, "keyless entry": /\b(keyless|push[- ]?(button )?start)\b/i, "heated seats": /\bheated seats?\b/i, "electric windows": /\b(electric|power) (windows|mirrors|seats)\b/i,
  "a tow bar or roof rack": /\b(tow ?bar|roof ?rack|bull ?bar|canopy|running boards)\b/i, "a child seat": /\b(child|baby|booster) seats?\b/i, "Wi-Fi": /\bwi-?fi\b/i,
  "insurance": /\b(fully insured|comprehensive(ly)? insur\w+|insurance included)\b/i, "roadside help": /\b(roadside (assistance|help)|24\/7|24[- ]hour)\b/i, "fuel economy": /\b(fuel[- ]efficien\w+|low fuel consumption|economical|fuel saver)\b/i,
  "service records": /\b(well[- ]maintained|regularly serviced|serviced regularly|recently serviced)\b/i, "number of owners": /\b(one|single|first|1)[- ]owner\b/i,
};

/** Property features the AI likes to add. Same rule. */
export const PROPERTY_FEATURES: Record<string, RegExp> = {
  "a pool": /\b(swimming )?pool\b/i, "a garden": /\b(garden|landscaped|lawn)\b/i, "a garage": /\bgarages?\b/i, "parking": /\b(car ?port|parking)\b/i, "a borehole": /\bborehole\b/i, "solar power": /\bsolar\b/i, "a generator": /\b(generator|genset|backup power)\b/i,
  "security": /\b(24[- ]?h(ou)?rs?|cctv|alarm|guard(ed)?|gated|security|electric fence|secure)\b/i, "a wall fence": /\b(wall ?fence|wall(ed)?|fenced)\b/i, "staff quarters": /\b(staff|servants?'?) quarters?\b/i, "internet": /\b(fibre|fiber|wi-?fi|internet)\b/i,
  "air conditioning": /\bair[- ]?con(ditioning|ditioned)?\b/i, "a balcony or veranda": /\b(balcony|veranda|patio|terrace)\b/i, "fitted units": /\b(fitted|built[- ]in|modern) (kitchen|wardrobes?|cupboards?)\b/i, "en-suite rooms": /\ben[- ]?suite|self[- ]contained\b/i,
  "tiles or finishes": /\b(tiled|marble|granite|hardwood|parquet)\b/i, "what's nearby": /\b(close to|near(by)?|minutes? (from|to|away)|walking distance|next to|(easy|quick|good) access)\b/i, "views": /\b(views?|overlooking)\b/i,
  "title papers": /\b(title deeds?|on title|freehold|leasehold)\b/i, "road or services": /\b(tarred|paved|tarmac|serviced plot|mains water|zesco|electricity)\b/i, "renovation": /\b(newly (built|renovated)|renovated|refurbished|recently (built|renovated))\b/i, "furniture": /\b((semi|fully|un)[- ]?)?furnished\b/i,
};
