import { describe, expect, it } from "vitest";
import { cleanFashionDraft, enhancedVariants, fashionPrompt, FASHION_TYPES, stripClaims } from "../src/fashion/ai-rules";

describe("Fashion Studio AI rules", () => {
  it("the prompt keeps the photos as the source of truth and forbids invented facts", () => {
    const p = fashionPrompt({ audience: "women", productType: "Dresses", instruction: "Create a premium advert with a 15% discount", shop: "Style Hub" });
    expect(p).toMatch(/only source of truth/); expect(p).toMatch(/NEVER state brand, fabric content, authenticity/);
    expect(p).toContain("15% discount"); expect(p).toContain("Dresses");
  });
  it("unprovable claims are removed and listed; brand and material only come back as suggestions", () => {
    const d = cleanFashionDraft({ title: "Genuine Designer Floral Dress", description: "An authentic 100% cotton summer dress. Waterproof and true to size. Lovely red flowers.",
      features: ["Original label", "Puff sleeves"], department: "clothing", productType: "dresses", audience: "women", colours: ["Red", "White", "Red"],
      brandSeen: "Zara", materialGuess: "Cotton", keywords: ["Summer Dress"], tags: ["#Floral"], hashtags: ["#Lusaka Fashion"], whatsapp: "Authentic look 🌸" });
    expect(d.title).toBe("Floral Dress");
    expect(d.description).toBe("Lovely red flowers.");
    expect(d.description).not.toMatch(/authentic|100%|waterproof|true to size/i);
    expect(d.removed).toEqual(expect.arrayContaining(["genuine", "designer", "authentic", "100% cotton", "waterproof", "true to size"]));
    expect(d.features).toEqual(["Puff sleeves"]);
    expect(d.social.whatsapp).toBe("");
    expect(d.productType).toBe("Dresses"); expect(d.department).toBe("clothing"); expect(d.colours).toEqual(["Red", "White"]);
    expect(d.suggestions).toEqual({ brand: "Zara", material: "Cotton" });
    expect(d.tags).toEqual(["floral"]); expect(d.social.hashtags).toEqual(["LusakaFashion"]);
  });
  it("unknown types and audiences are dropped rather than guessed", () => {
    const d = cleanFashionDraft({ productType: "Spaceship", audience: "aliens", title: "" }, "Seller title");
    expect(d.productType).toBeNull(); expect(d.audience).toBeNull(); expect(d.title).toBe("Seller title");
  });
  it("covers clothing, footwear and accessories types from the PRD", () => {
    expect(FASHION_TYPES.clothing).toHaveLength(21); expect(FASHION_TYPES.footwear).toHaveLength(15); expect(FASHION_TYPES.accessories).toContain("Handbags");
  });
  it("enhanced versions never use colour filters (the product keeps its real colour)", () => {
    const v = enhancedVariants("demo", "selo/fashion/u1/abc");
    expect(v.map((x) => x.id)).toEqual(["catalogue_white", "studio_grey", "square_white", "sharpened"]);
    for (const x of v) expect(x.url).not.toMatch(/e_(improve|vibrance|saturation|colorize|tint|hue|auto_color)/);
  });
  it("stripClaims tidies spacing", () => expect(stripClaims("A  genuine leather bag , black.", new Set())).toBe("A bag, black."));
});
