import { describe, expect, it } from "vitest";
import { fit, imageMime, keepTrue, parseModelJson, untrue } from "../src/truth";
import { writeChecked } from "../src/aiwriter";
import { autofillFacts, autofillPrompt, carFacts, cleanHireCar, hireFacts, hireTemplate, propertyFacts, shopFacts, shopTemplate, suggestedPrice, trustedText } from "../src/describe";
import { adFacts, adImageUrl, cleanCopy, honestCopy, layerText } from "../src/adgen";
import { cleanFashionDraft, fillDraft } from "../src/fashion/ai-rules";
import { QUICK_PROMPTS, preparedDrafts } from "../src/fashion/prepare-rules";
import { imageReady } from "../src/studio/providers";
import { templateAd } from "../src/auto/core";
import { templateDescription } from "../src/realestate/core";

const none = { said: "" };
describe("claims need the seller's own words", () => {
  it.each(["Comes with a 1 year warranty.", "Authentic leather bag.", "Free delivery in Lusaka!", "Now 20% off.", "While stocks last.", "The best price in Zambia.", "This cream cures eczema.", "Fully waterproof.",
    "100% cotton.", "Brand new phone.", "Available in all sizes.", "Only K250 today.", "Buy one get one free.", "Certified by ZABS.", "Lose weight in days."])("%s", (t) => expect(untrue(t, none).length).toBeGreaterThan(0));
  it.each(["Red cotton-look dress with long sleeves and a white collar.", "A wooden table with four chairs.", "Pay with mobile money. We deliver to your door.", "Original colour is blue.", "Order on SeloNaChipa.", "Good condition with light scratches.",
    "New in store this week.", "No warranty is given.", "Sold as seen, with no guarantee."])("allows: %s", (t) => expect(untrue(t, none)).toEqual([]));
  it("the same claim is fine once the seller said it", () => {
    expect(untrue("Comes with a 1 year warranty and free delivery.", { said: "1 year warranty, free delivery" })).toEqual([]);
    expect(untrue("Only K1,250.00, that's 15% off!", { said: "15% off", prices: [1250] })).toEqual([]);
    expect(untrue("Only K1,200!", { said: "", prices: [1250] }).join()).toMatch(/K1,200/);
    expect(untrue("Yours for K275k", { said: "", prices: [275000] })).toEqual([]);
  });
  it("only the untrue sentence goes; paragraphs stay", () => {
    const why: string[] = [];
    expect(keepTrue("Blue school bag. Genuine leather! It has two pockets.\n\nMessage us.", none, why)).toBe("Blue school bag. It has two pockets.\n\nMessage us.");
    expect(why.length).toBeGreaterThan(0);
  });
});

describe("reading and shortening the AI's answer", () => {
  it("reads fenced or wrapped JSON and refuses anything else", () => {
    expect(parseModelJson('Sure:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(() => parseModelJson("[1]")).toThrow(); expect(() => parseModelJson("")).toThrow(); expect(() => parseModelJson(undefined)).toThrow();
  });
  it("cuts at a sentence or word and never through an emoji", () => {
    expect(fit("One two three. Four five six seven", 22)).toBe("One two three.");
    expect(fit("Beautiful handmade basket", 20)).toBe("Beautiful handmade");
    for (let n = 1; n < 12; n++) expect(() => encodeURIComponent(fit("Hot 🔥🔥🔥 deal", n))).not.toThrow();
    expect(fit(null, 5)).toBe(""); expect(fit({}, 5)).toBe("");
  });
  it("knows PNG and WebP photos", () => { expect(imageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe("image/png"); expect(imageMime(Buffer.from("RIFF0000WEBP"))).toBe("image/webp"); expect(imageMime(Buffer.from([0xff, 0xd8]))).toBe("image/jpeg"); });
});

describe("a wrong answer is written again once", () => {
  const run = (answers: (string | Error)[], check: (j: any) => string[]) => { const prompts: string[] = []; let i = 0;
    return writeChecked({ feature: "t", parts: [], prompt: "P", check, generate: async (p: any) => { prompts.push(p.contents[0].parts.at(-1).text); const a = answers[i++]; if (a instanceof Error) throw a; return { text: a }; } }).then((r) => ({ ...r, prompts })); };
  const check = (j: any) => (j.ok ? [] : ["not ok"]);
  it("good first answer: one call", async () => expect(await run(['{"ok":true}'], check)).toMatchObject({ tries: 1, problems: [] }));
  it("bad then good; the mistake is pointed out", async () => { const r = await run(['{"ok":false}', '{"ok":true}'], check); expect(r).toMatchObject({ answer: { ok: true }, problems: [], tries: 2 }); expect(r.prompts[1]).toMatch(/- not ok/); });
  it("unreadable then good", async () => expect((await run(["oops", '{"ok":true}'], check)).answer.ok).toBe(true));
  it("second call fails: the first answer and its problems are kept", async () => expect(await run(['{"ok":false}', new Error("503")], check)).toMatchObject({ answer: { ok: false }, problems: ["not ok"] }));
  it("never readable: throws, so the caller uses the factual text", async () => { await expect(run(["x", "y"], check)).rejects.toThrow(); });
});

describe("shop products", () => {
  it("the prompt says what to leave out for every kind of product and carries the seller's notes safely", () => {
    const p = autofillPrompt({ images: 1, mediaType: "photo", place: "Lusaka", labels: "", notes: 'size 40 "new"', categories: ["Fashion"], conditions: ["New"] });
    expect(p).toMatch(/1 image is/); expect(p).toContain('size 40 \\"new\\"'); expect(p).toMatch(/Never invent a brand/); expect(p).toMatch(/battery health/);
  });
  it("words printed on the pack may be used", () => expect(untrue("Organic honey, 500 ml.", autofillFacts("", { printedOnIt: ["ORGANIC", "500ml"] }))).toEqual([]));
  it("the category's middle price never replaces the price of this item", () => {
    // A K15,000 laptop in "Electronics", where the middle price is a K200 charger: was K4,640.
    expect(suggestedPrice({ low: 12e5, price: 15e5, high: 18e5 }, { medianNgwee: 20_000, samples: 40 })).toEqual({ priceNgwee: 15e5, lowNgwee: 12e5, highNgwee: 18e5, usedMarket: false });
    expect(suggestedPrice({ low: 18_000, price: 20_000, high: 25_000 }, { medianNgwee: 22_500, samples: 9 })).toEqual({ priceNgwee: 21_000, lowNgwee: 18_000, highNgwee: 25_000, usedMarket: true });
    expect(suggestedPrice({ low: 0, price: 0, high: 0 }, { medianNgwee: 22_500 }).priceNgwee).toBe(0);
    expect(suggestedPrice({ low: NaN, price: 500, high: 100 }, {})).toMatchObject({ lowNgwee: 500, highNgwee: 500 });
  });
});

describe("ad generator", () => {
  const o = { name: "Leather sandals", price: "K 250", offer: "", shop: "Mama Shoes", cta: "Order on SeloNaChipa" };
  it("takes out invented deals and keeps the rest", () => {
    const c = honestCopy({ productName: "Leather sandals", headline: "50% off today", description: "Brown sandals with a buckle strap. Free delivery anywhere. Easy to wear every day.", whatsapp: "🔥 Brown sandals for K250. Order on SeloNaChipa",
      facebook: "Brown sandals with a strong buckle strap for K250.\n\nMessage us to order.", tiktok: "Only K199!", hashtags: ["Lusaka", "BestPrice"] }, o);
    expect(c.headline).toBe("Leather sandals"); expect(c.description).toBe("Brown sandals with a buckle strap. Easy to wear every day.");
    expect(c.whatsapp).toContain("K250"); expect(c.tiktok).toBe("Leather sandals · K 250. Order on SeloNaChipa."); expect(c.facebook).toContain("\n\n"); expect(c.hashtags).toEqual(["#Lusaka"]);
  });
  it("still makes a full, true advert when the AI gives nothing", () => {
    const c = honestCopy({}, { ...o, offer: "Buy 2 save K50" });
    for (const t of [c.productName, c.headline, c.description, c.whatsapp, c.facebook, c.tiktok]) { expect(t.length).toBeGreaterThan(5); expect(untrue(t, adFacts({ ...o, offer: "Buy 2 save K50" }))).toEqual([]); }
  });
  it("the offer is never drawn over a long headline, and emoji never break the image", () => {
    const y = (h: string) => Number(/b_rgb:FFD54F.*?y_(\d+)/.exec(adImageUrl("c", "p", { w: 1080, h: 1920, headline: h, price: null, offer: "10% off" }))![1]);
    expect(y("Shoes")).toBe(330); expect(y("Beautiful handmade leather sandals now i")).toBeGreaterThan(330);
    expect(layerText("🔥 Hot, 10% off")).toBe("Hot%252C%2010%25%20off"); expect(cleanCopy({ headline: "🔥".repeat(60) }, "x").headline.length).toBeLessThanOrEqual(40);
  });
});

describe("fashion", () => {
  it("an invented discount goes; one the seller asked for stays; nothing is left blank", () => {
    const raw = { title: "Red Floral Dress", description: "Now 30% off. Free delivery.", features: ["Puff sleeves", "Belt"], colours: ["Red"], productType: "Dresses", audience: "women", whatsapp: "15% off this dress!", facebook: "x", tiktok: "" };
    const d = fillDraft(cleanFashionDraft(raw)); expect(d.description).toBe("Red Floral Dress for women. Colour: red. Details: puff sleeves and belt. Check the sizes on this listing or ask us before you order.");
    expect(d.social.whatsapp).not.toMatch(/%/); expect(d.social.tiktok).not.toBe("");
    expect(cleanFashionDraft(raw, "", "Promotional advert with a 15% discount").social.whatsapp).toBe("15% off this dress!");
  });
  it("prepared drafts keep the 15% only in the discount version", () => {
    const copy = { title: "Red Dress", description: "A red dress with short sleeves. Get 15% off.", whatsapp: "Red dress, 15% off", facebook: "Red dress, 15% off", tiktok: "15% off" };
    const p = preparedDrafts({ ...copy, versions: Object.fromEntries(QUICK_PROMPTS.map((_, i) => [`p${i}`, copy])) });
    expect(p.base.description).not.toMatch(/15%/); expect(p.p2.description).toMatch(/15%/); expect(p.p0.social.whatsapp).not.toMatch(/15%/);
  });
});

describe("real estate", () => {
  const l = { purpose: "SALE", category: "RESIDENTIAL", title: "House in Woodlands", town: "Lusaka", suburb: "Woodlands", priceMinor: 285_000_000, facilities: ["Borehole", "Wall & gate"],
    specs: { bedrooms: 3, bathrooms: 2, floorArea: { value: 240, unit: "m2", m2: 240 }, tenure: "Title deed (freehold)" } };
  const f = propertyFacts(l);
  it.each(["A 4 bedroom house.", "Four spacious bedrooms.", "It has a swimming pool.", "Close to schools and shops.", "24 hour security.", "A 300 m² home.", "Fitted kitchen.", "Newly renovated.", "Double garage."])("refuses: %s", (t) => expect(untrue(t, f).length).toBeGreaterThan(0));
  it("accepts what the seller entered", () => {
    expect(untrue("A 3 bedroom house with 2 bathrooms in Woodlands, Lusaka. 240 m² of floor area, a borehole and a wall and gate. It has a title deed.", f)).toEqual([]);
    expect(untrue(templateDescription({ purpose: "SALE", category: "RESIDENTIAL", specs: l.specs, town: l.town, suburb: l.suburb, facilities: l.facilities }), f)).toEqual([]);
  });
  it("no bedrooms given: none may be claimed", () => expect(untrue("A 2 bedroom house.", propertyFacts({ ...l, specs: {} })).join()).toMatch(/didn't give/));
});

describe("cars for sale", () => {
  const specs: any = { make: "Toyota", model: "Fortuner", trim: "GD-6", year: 2017, body: "SUV", transmission: "Automatic", fuel: "Diesel", engineCc: 2755, mileageKm: 98_000, drivetrain: "2WD", steering: "Right-hand", colour: "White", condition: "Used", registration: "Registered", notes: "Reverse camera fitted" };
  const f = carFacts(specs, { place: "Kabwe, Zambia", priceMinor: 27_500_000 });
  it.each(["Leather seats throughout.", "It has a sunroof.", "Well maintained.", "One owner.", "4x4 capability.", "7 seater.", "Air conditioning and Bluetooth.", "Fuel efficient.", "Priced at K250,000."])("refuses: %s", (t) => expect(untrue(t, f).length).toBeGreaterThan(0));
  it("accepts the specification, the seller's notes and the factual template", () => {
    expect(untrue("White 2017 Toyota Fortuner GD-6, 2.8 diesel automatic, 98,000 km, with a reverse camera. K275,000 in Kabwe.", f)).toEqual([]);
    expect(untrue(templateAd(specs, "Kabwe", false).description, f)).toEqual([]);
  });
});

describe("car hire and car services", () => {
  const car = cleanHireCar({ make: "Toyota", model: "Hiace", year: 2019, colour: "White", seats: 14, fuel: "Diesel", transmission: "Manual", town: "Ndola", chauffeur: true, delivery: true, mileageKmPerDay: 200, minDriverAge: 25 });
  it.each(["Air-conditioned comfort.", "Comprehensive insurance included.", "Seats 16 passengers with 16 seats.", "300 km a day.", "Free delivery.", "K900 per day."])("hire refuses: %s", (t) => expect(untrue(t, hireFacts(car)).length).toBeGreaterThan(0));
  it("the factual hire text is complete and true", () => {
    const t = hireTemplate(car); expect(t).toBe("White 2019 Toyota Hiace for hire in Ndola. 14 seats, manual, diesel. Hire it to drive yourself or with a driver. We can deliver and collect the car. 200 km a day included. Drivers must be at least 25.");
    expect(untrue(t, hireFacts(car))).toEqual([]); expect(hireTemplate(cleanHireCar({ make: "Toyota", model: "Vitz" }))).toBe("Toyota Vitz for hire. Self-drive hire.");
  });
  const shop = { businessName: "Banda Motors", town: "Kitwe", hours: "08:00-17:00", services: ["Brakes", "Batteries"], mobile: true, roadside: false, notes: "" };
  it.each(["Our qualified mechanics.", "10 years of experience.", "Genuine parts only.", "Open 24/7.", "Roadside help.", "Affordable prices."])("services refuses: %s", (t) => expect(untrue(t, shopFacts(shop)).length).toBeGreaterThan(0));
  it("the factual services text is true", () => { const t = shopTemplate(shop); expect(t).toBe("Banda Motors offers brakes and batteries in Kitwe. We come to you. Open: 08:00-17:00. Send a request with your car's details for a quotation."); expect(untrue(t, shopFacts(shop))).toEqual([]); });
  it("too little true text left: the factual version is used", () => {
    expect(trustedText("Leather seats. Sunroof.", hireFacts(car), "PLAIN", 500)).toMatchObject({ text: "PLAIN", source: "TEMPLATE" }); expect(trustedText(undefined, hireFacts(car), "PLAIN", 500).text).toBe("PLAIN");
    expect(trustedText("This white Toyota Hiace has 14 seats, so it suits group trips, church outings and airport runs. Leather seats.", hireFacts(car), "PLAIN", 500)).toMatchObject({ source: "AI" });
  });
});

describe("pictures are ready before they're shown", () => {
  const go = (codes: (number | Error)[]) => { let i = 0; const get = (async () => { const c = codes[Math.min(i++, codes.length - 1)]; if (c instanceof Error) throw c; return new Response(c === 200 ? "x" : null, { status: c }); }) as unknown as typeof fetch;
    return imageReady("https://x", 120, { get, pauseMs: 1 }); };
  it("waits while it's being made", async () => expect(await go([423, 423, new Error("reset"), 200])).toBe("ready"));
  it("a design that can't be made is refused", async () => expect(await go([400])).toBe("refused"));
  it("a slow service isn't a failure", async () => expect(await go([423])).toBe("waiting"));
});
