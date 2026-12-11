import { describe, expect, it } from "vitest";
import {
  DEFAULT_MARKET_WEIGHTS, applyEvents, emptyProfile, eventWeight, isColdStart, jitter, marketWeights, priceFit, propertySegment, rankMarket, scoreItem,
  type MarketItem,
} from "../src/discover/marketRank";

const NOW = Date.UTC(2026, 11, 11);
const DAY = 86_400_000;
let n = 0;
function item(o: Partial<MarketItem> = {}): MarketItem {
  n += 1;
  return { key: `PROPERTY:p${n}`, type: "PROPERTY", segment: "HOME", category: "RESIDENTIAL", priceMinor: 150_000_000, currency: "ZMW", town: "Lusaka", province: "Lusaka",
    sellerUid: `s${n}`, verified: false, docsReviewed: false, photoCount: 3, hasVideo: false, publishedAtMs: NOW - 5 * DAY, featured: false, views: 10, saves: 0, available: true, ...o };
}
const car = (o: Partial<MarketItem> = {}) => item({ key: `CAR:c${++n}`, type: "CAR", segment: "CAR", category: "SUV", priceMinor: 30_000_000, ...o });
const land = (o: Partial<MarketItem> = {}) => item({ segment: "LAND", category: "LAND", priceMinor: 20_000_000, ...o });

describe("segments", () => {
  it("maps property categories and purpose to feed segments", () => {
    expect(propertySegment("LAND", "SALE")).toBe("LAND");
    expect(propertySegment("AGRICULTURAL", "SALE")).toBe("LAND");
    expect(propertySegment("RESIDENTIAL", "SALE")).toBe("HOME");
    expect(propertySegment("DEVELOPMENT", "SALE")).toBe("HOME");
    expect(propertySegment("INDUSTRIAL", "SALE")).toBe("COMMERCIAL");
    expect(propertySegment("LAND", "RENT")).toBe("RENT");
  });
});

describe("events and profile", () => {
  it("weighs actions by intent; a quick swipe is mildly negative", () => {
    expect(eventWeight({ key: "x", type: "VIEW", dwellMs: 500 })).toBeLessThan(0);
    expect(eventWeight({ key: "x", type: "VIEW", dwellMs: 9_000 })).toBeGreaterThan(eventWeight({ key: "x", type: "VIEW", dwellMs: 3_500 }));
    expect(eventWeight({ key: "x", type: "OFFER" })).toBeGreaterThan(eventWeight({ key: "x", type: "SAVE" }));
    expect(eventWeight({ key: "x", type: "HIDE" })).toBeLessThan(0);
  });

  it("learns segments, categories, places and price level", () => {
    const c = car({ town: "Ndola", priceMinor: 25_000_000 }), c2 = car({ town: "Ndola", priceMinor: 35_000_000 });
    const p = applyEvents(emptyProfile(), [{ key: c.key, type: "SAVE" }, { key: c2.key, type: "MESSAGE" }, { key: c.key, type: "VIEW", dwellMs: 10_000 }],
      new Map([[c.key, c], [c2.key, c2]]), NOW);
    expect(p.seg.CAR).toBeGreaterThan(8);
    expect(p.cat["CAR:SUV"]).toBeGreaterThan(8);
    expect(p.place.Ndola).toBeGreaterThan(0);
    expect(p.price.ZMW.n).toBe(2);
    expect(Math.pow(10, p.price.ZMW.mean)).toBeGreaterThan(25_000_000);
    expect(p.shownAt[c.key]).toBe(NOW);
    expect(isColdStart(p)).toBe(false);
  });

  it("fades interests with the half-life", () => {
    const c = car();
    const p1 = applyEvents(emptyProfile(), [{ key: c.key, type: "OFFER" }], new Map([[c.key, c]]), NOW);
    const p2 = applyEvents(p1, [], new Map(), NOW + 30 * DAY);
    expect(p2.seg.CAR).toBeCloseTo(p1.seg.CAR / 2, 5);
  });

  it("hides an item, and a seller after two hidden listings", () => {
    const a = item({ sellerUid: "bad" }), b = item({ sellerUid: "bad" }), c = item({ sellerUid: "bad" });
    const m = new Map([[a.key, a], [b.key, b], [c.key, c]]);
    let p = applyEvents(emptyProfile(), [{ key: a.key, type: "HIDE" }], m, NOW);
    expect(rankMarket([a, b, c], p, { now: NOW, seed: "s", count: 5 }).map((r) => r.item.key)).toEqual(expect.not.arrayContaining([a.key]));
    p = applyEvents(p, [{ key: b.key, type: "HIDE" }], m, NOW);
    expect(rankMarket([a, b, c], p, { now: NOW, seed: "s", count: 5 })).toHaveLength(0);
  });

  it("ignores events for unknown items and keeps the profile small", () => {
    const p = applyEvents(emptyProfile(), [{ key: "CAR:gone", type: "OFFER" }], new Map(), NOW);
    expect(p.events).toBe(0);
    const many = Array.from({ length: 60 }, (_, i) => car({ category: `Body${i}`, town: `Town${i}` }));
    const p2 = applyEvents(emptyProfile(), many.map((c) => ({ key: c.key, type: "SAVE" as const })), new Map(many.map((c) => [c.key, c])), NOW);
    expect(Object.keys(p2.cat).length).toBeLessThanOrEqual(30);
    expect(Object.keys(p2.place).length).toBeLessThanOrEqual(30);
  });
});

describe("ranking", () => {
  it("puts what the buyer engages with first", () => {
    const cars = [car(), car(), car()], homes = [item(), item(), item()], plots = [land(), land()];
    const all = [...homes, ...plots, ...cars];
    const p = applyEvents(emptyProfile(), cars.map((c) => ({ key: c.key, type: "OFFER" as const })), new Map(all.map((x) => [x.key, x])), NOW - DAY);
    const fresh = { ...p, shownAt: {} };
    const top = rankMarket(all, fresh, { now: NOW, seed: "s", count: 4 });
    expect(top[0].item.segment).toBe("CAR");
    expect(top.filter((r) => r.item.segment === "CAR").length).toBeGreaterThanOrEqual(2);
  });

  it("cold start leans on quality, engagement and freshness", () => {
    const weak = item({ photoCount: 1, publishedAtMs: NOW - 60 * DAY });
    const strong = item({ photoCount: 5, hasVideo: true, verified: true, docsReviewed: true, saves: 12, views: 40, publishedAtMs: NOW - DAY });
    const r = rankMarket([weak, strong], emptyProfile(), { now: NOW, seed: "x", count: 2 });
    expect(r[0].item.key).toBe(strong.key);
  });

  it("prefers the buyer's town at cold start", () => {
    const near = item({ town: "Kitwe" }), far = item({ town: "Livingstone" });
    const a = scoreItem(near, emptyProfile(), { now: NOW, seed: "s", homeTown: "Kitwe" });
    const b = scoreItem(far, emptyProfile(), { now: NOW, seed: "s", homeTown: "Kitwe" });
    expect(a.parts.affinity).toBeGreaterThan(b.parts.affinity);
    expect(a.reason).toBe("Near you in Kitwe");
  });

  it("spreads segments and sellers out", () => {
    const sameSeller = [item({ sellerUid: "one" }), item({ sellerUid: "one" }), item({ sellerUid: "one" })];
    const homes = Array.from({ length: 6 }, () => item({ photoCount: 5, verified: true }));
    const others = [car(), land(), car(), land()];
    const r = rankMarket([...sameSeller, ...homes, ...others], emptyProfile(), { now: NOW, seed: "s", count: 10 });
    for (let i = 2; i < r.length; i++) {
      const run = [r[i - 2], r[i - 1], r[i]].map((x) => x.item.segment);
      expect(new Set(run).size > 1 || i >= r.length - 1 || others.every((o) => r.slice(0, i + 1).some((x) => x.item.key === o.key))).toBe(true);
    }
    const ones = r.map((x, i) => (x.item.sellerUid === "one" ? i : -1)).filter((i) => i >= 0);
    for (let i = 1; i < ones.length; i++) expect(ones[i] - ones[i - 1]).toBeGreaterThan(DEFAULT_MARKET_WEIGHTS.sellerGap - 1);
  });

  it("explores a segment the buyer hasn't shown interest in", () => {
    const cars = Array.from({ length: 8 }, () => car({ sellerUid: `d${++n}` }));
    const plot = land({ photoCount: 1, publishedAtMs: NOW - 80 * DAY });
    const p = applyEvents(emptyProfile(), cars.map((c) => ({ key: c.key, type: "OFFER" as const })), new Map(cars.map((c) => [c.key, c])), NOW);
    const r = rankMarket([...cars, plot], { ...p, shownAt: {} }, { now: NOW, seed: "s", count: 6 }, { ...DEFAULT_MARKET_WEIGHTS, sameSegmentRun: 5 });
    expect(r.findIndex((x) => x.item.key === plot.key)).toBe(DEFAULT_MARKET_WEIGHTS.exploreEvery - 1);
    expect(r[DEFAULT_MARKET_WEIGHTS.exploreEvery - 1].reason).toBeTruthy();
  });

  it("pushes recently shown items down, keeps featured lift small, never shows the viewer's own listings", () => {
    const a = item(), b = item();
    const p = { ...emptyProfile(), shownAt: { [a.key]: NOW } };
    expect(rankMarket([a, b], p, { now: NOW, seed: "s", count: 2 })[0].item.key).toBe(b.key);
    const plain = item({ photoCount: 5, verified: true, docsReviewed: true, hasVideo: true }), paid = item({ photoCount: 0, featured: true });
    expect(rankMarket([plain, paid], emptyProfile(), { now: NOW, seed: "s", count: 2 })[0].item.key).toBe(plain.key);
    const mine = item({ sellerUid: "me" });
    expect(rankMarket([mine], emptyProfile(), { now: NOW, seed: "s", count: 2, viewerUid: "me" })).toHaveLength(0);
  });

  it("price fit centres on the buyer's level", () => {
    const p = { ...emptyProfile(), price: { ZMW: { mean: Math.log10(30_000_000), n: 4 } } };
    expect(priceFit(p, car({ priceMinor: 30_000_000 }))).toBeCloseTo(1, 5);
    expect(priceFit(p, car({ priceMinor: 300_000_000 }))).toBeLessThan(0.05);
    expect(priceFit(p, car({ currency: "MWK" }))).toBe(0.5);
  });

  it("is deterministic for a seed and clamps admin weights", () => {
    expect(jitter("a", "k")).toBe(jitter("a", "k"));
    expect(jitter("a", "k")).not.toBe(jitter("b", "k"));
    const w = marketWeights({ featured: 5, explore: -1, sellerGap: 99, affinity: "x" });
    expect(w.featured).toBe(0.15); expect(w.explore).toBe(0); expect(w.sellerGap).toBe(8); expect(w.affinity).toBe(DEFAULT_MARKET_WEIGHTS.affinity);
  });
});
