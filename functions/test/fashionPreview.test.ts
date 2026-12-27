import { describe, expect, it } from "vitest";
import { buyerPreview, cleanColourMedia, colourHex, colourKey, cutoutUrl, fitComparison, measureOf, recolourImagePrompt, recolourVideoPrompt } from "../src/fashion/preview";

const ALPHA = ["XS", "S", "M", "L", "XL", "XXL"];

describe("colour previews", () => {
  it("prompts ask for one change and keep everything else, with a hex next to known colour names", () => {
    expect(colourHex("Navy")).toBe("#1B2A4A");
    expect(colourHex("dark green")).toBe("#1F4D2B");
    expect(colourHex("Sunset Blush")).toBeNull();
    const p = recolourImagePrompt("wrap dress", "Emerald");
    expect(p).toMatch(/^Keep this picture exactly as it is and change only the colour of the wrap dress to Emerald \(#11845B\)/);
    expect(p).toMatch(/person, their skin, hair and pose, the background, the light/);
    expect(recolourImagePrompt("shirt", "Sunset Blush")).toContain("to Sunset Blush.");
    const v = recolourVideoPrompt("dress", "Red");
    expect(v).toMatch(/frame for frame/);
    expect(v.length).toBeLessThanOrEqual(950);
  });

  it("keeps only our own media URLs, at most 4 photos, and remembers which are AI", () => {
    const m = cleanColourMedia(" Red ", { images: [{ url: "https://evil.example/x.jpg" }, { url: "https://res.cloudinary.com/c/image/upload/a.jpg", source: "AI", cutoutUrl: "javascript:x" },
      ...Array.from({ length: 6 }, (_, i) => ({ url: `https://firebasestorage.googleapis.com/v0/b/x/o/${i}` }))], video: { url: "http://insecure/x.mp4" } });
    expect(m.colour).toBe("Red");
    expect(m.images).toHaveLength(4);
    expect(m.images[0]).toEqual({ url: "https://res.cloudinary.com/c/image/upload/a.jpg", cutoutUrl: null, source: "AI" });
    expect(m.images[1].source).toBe("SELLER");
    expect(m.video).toBeNull();
    expect(colourKey("Off White / Cream")).toBe("off-white-cream");
  });

  it("cut-outs only for our image service", () => {
    expect(cutoutUrl("https://res.cloudinary.com/demo/image/upload/v1/colourway/j/red.jpg")).toBe("https://res.cloudinary.com/demo/image/upload/e_background_removal/c_limit,w_900/f_png/v1/colourway/j/red.png");
    expect(cutoutUrl("https://firebasestorage.googleapis.com/x.jpg")).toBeNull();
  });
});

describe("size previews", () => {
  it("reads chart values and ranges", () => {
    expect(measureOf("96")).toBe(96);
    expect(measureOf("96–101 cm")).toBe(98.5);
    expect(measureOf("n/a")).toBeNull();
  });

  it("uses the seller's chart when it has numbers for both sizes", () => {
    const chart = [{ size: "M", measurements: { Length: "100", Chest: "96" } }, { size: "L", measurements: { Length: "102", Chest: "101" } }];
    const f = fitComparison({ shownSize: "M", selectedSize: "L", sizes: ALPHA, chart });
    expect(f).toMatchObject({ steps: 1, approximate: false, measure: { name: "Chest", shownCm: 96, selectedCm: 101, diffCm: 5 } });
    expect(f.scale).toBeCloseTo(101 / 96, 3);
    expect(f.label).toBe("Size L · one size up from the M in the photos · 5 cm more at the chest");
  });

  it("falls back to the size order (about 4% a size), says it's approximate, and stays within limits", () => {
    expect(fitComparison({ shownSize: "M", selectedSize: "XS", sizes: ALPHA })).toMatchObject({ steps: -2, scale: 0.92, approximate: true,
      label: "Size XS · two sizes down from the M in the photos (approximate)" });
    expect(fitComparison({ shownSize: "XS", selectedSize: "XXL", sizes: ALPHA }).scale).toBe(1.2);
    expect(fitComparison({ shownSize: "M", selectedSize: "M", sizes: ALPHA })).toMatchObject({ steps: 0, scale: 1, label: "Size M · the size shown in the photos" });
    expect(fitComparison({ shownSize: null, selectedSize: "L", sizes: ALPHA }).label).toMatch(/hasn't said which size/);
    expect(fitComparison({ shownSize: "One size", selectedSize: "One size", sizes: ["One size"] }).label).toBe("One size");
  });

  it("shoes compare foot length", () => {
    const f = fitComparison({ shownSize: "6", selectedSize: "8", sizes: ["5", "6", "7", "8"], footCm: { "6": 23.5, "8": 25.2 } });
    expect(f.measure).toMatchObject({ name: "foot length", diffCm: 1.7 });
    expect(f.label).toMatch(/two sizes up .* 1\.7 cm more at the foot length/);
  });
});

describe("what the buyer sees", () => {
  const l = { photoUrls: ["https://firebasestorage.googleapis.com/main.jpg"], videoUrl: "https://firebasestorage.googleapis.com/main.mp4",
    fashion: { shownSize: "M", sizeChart: [] },
    variantMedia: { blue: cleanColourMedia("Blue", { images: [{ url: "https://res.cloudinary.com/c/image/upload/blue.jpg", source: "AI" }], video: { url: "https://res.cloudinary.com/c/video/upload/blue.mp4", source: "AI" } }) } };

  it("switches to the colour's own media and labels AI previews", () => {
    const p = buyerPreview(l, "Blue", "L", ALPHA);
    expect(p.images[0].url).toMatch(/blue\.jpg$/);
    expect(p.video?.url).toMatch(/blue\.mp4$/);
    expect(p.aiColour).toBe(true);
    expect(p.colourShown).toBe("Blue");
    expect(p.fit?.label).toMatch(/one size up/);
  });

  it("a colour without its own media shows the main photos, and says so", () => {
    const p = buyerPreview(l, "Black", null, ALPHA);
    expect(p.images[0].url).toMatch(/main\.jpg$/);
    expect(p.colourShown).toBeNull();
    expect(p.aiColour).toBe(false);
    expect(p.fit).toBeNull();
  });
});
