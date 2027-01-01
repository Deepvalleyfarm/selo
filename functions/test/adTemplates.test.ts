import { describe, expect, it } from "vitest";
import { AD_TEMPLATES, buildTemplateDesign, formatK, offerPriceNgwee, pickTemplate, templateDesignFor } from "../src/motion/adTemplates";

// Ids the app's renderer understands (AdCatalogue in AdDesign.kt).
const SCENES = ["original", "blur", "studio", "colour", "gradient", "poster", "spotlight", "marble", "wood", "golden", "fresh", "nature", "neon_night", "party", "sunburst", "kitchen"];
const CAMERAS = ["dolly_in", "dolly_out", "push_in", "arc_left", "arc_right", "orbit", "crane_up", "crane_down", "pan_left", "pan_right", "float", "spin", "handheld", "static"];
const EFFECTS = ["flames", "embers", "smoke", "steam", "crumbs", "ingredients", "splash", "droplets", "ice", "bokeh", "light_leaks", "lens_flare", "god_rays", "neon", "confetti", "petals", "leaves", "sparkle", "rain", "snow", "bubbles"];
const TRANSITIONS = ["flash", "fade", "dip", "whip", "slide_left", "slide_up", "wipe", "zoom", "circle", "glitch", "cut"];
const LOOKS = ["vivid", "natural", "warm", "cool", "cinematic", "moody", "bright", "vintage", "bw"];
const FONTS = ["bold", "condensed", "elegant", "rounded", "script", "mono"];
const ANIMS = ["rise", "pop", "slide", "fade", "type", "none"];

const pizza = { id: "L1", title: "Large Pepperoni Pizza", category: "Fast food", sellerName: "Mama's Kitchen", priceNgwee: 24900, photoUrls: ["a", "b", "c", "d", "e", "f", "g"] };

describe("ad studio promo templates", () => {
  it("has seven unbranded templates using only renderer ids", () => {
    expect(AD_TEMPLATES).toHaveLength(7);
    expect(new Set(AD_TEMPLATES.map((t) => t.id)).size).toBe(7);
    for (const t of AD_TEMPLATES) {
      expect(SCENES).toContain(t.scene); expect(TRANSITIONS).toContain(t.transition); expect(LOOKS).toContain(t.look);
      expect(FONTS).toContain(t.font); expect(ANIMS).toContain(t.anim);
      t.cameras.forEach((c) => expect(CAMERAS).toContain(c)); t.effects.forEach((e) => expect(EFFECTS).toContain(e));
      expect(JSON.stringify(t)).not.toMatch(/kfc|hungry lion|coca|coke|fruiticana|streetwise|debonairs|mika/i);
    }
  });

  it("formats prices like the app", () => {
    expect(formatK(24900)).toBe("K249.00"); expect(formatK(124950)).toBe("K1,249.50");
    expect(offerPriceNgwee({ priceNgwee: 20000, discountPct: 25 })).toBe(15000);
    expect(offerPriceNgwee({ priceNgwee: 20000, discountNgwee: 3000 })).toBe(17000);
  });

  it("builds the AdDesign.toJson shape from the listing", () => {
    const d = buildTemplateDesign(AD_TEMPLATES[0], { ...pizza, promoLabel: "Buy one get one free", discountPct: 20 });
    expect(Object.keys(d).sort()).toEqual(["aspect", "effects", "endCard", "intensity", "look", "name", "scene", "sceneColour", "sceneColour2", "shots", "text", "transition"].sort());
    expect(d.shots).toHaveLength(4);
    d.shots.forEach((s, i) => { expect(s.source).toBe(i); expect(s.scene).toBeNull(); });
    expect(d.text).toMatchObject({ brand: "Mama's Kitchen", headline: "Buy one, get one free", price: "K199.20", oldPrice: "K249.00", offer: "20%", layout: "poster", showPrice: true });
  });

  it("a template never adds an offer, free item, stock level or service the listing doesn't have", () => {
    for (const t of AD_TEMPLATES.filter((x) => x.id !== "day_bogo")) {
      const { headline, description, details } = buildTemplateDesign(t, pizza).text;
      expect(`${headline} ${description} ${details}`).not.toMatch(/free|combo|drinks|stock|limited|today|deal|saving|install|durable|get one/i);
    }
  });

  it("menu board uses up to six photos; combo fills the product name", () => {
    expect(buildTemplateDesign(AD_TEMPLATES[4], pizza).shots).toHaveLength(6);
    expect(buildTemplateDesign(AD_TEMPLATES[3], pizza).text.headline).toBe("Large Pepperoni Pizza");
    const noPhotos = buildTemplateDesign(AD_TEMPLATES[1], { title: "Wrap", priceNgwee: 0 });
    expect(noPhotos.shots).toHaveLength(1); expect(noPhotos.text.showPrice).toBe(false);
  });

  it("picks templates for food, BOGO promos; none for other goods", () => {
    expect(pickTemplate(pizza)).not.toBeNull();
    expect(pickTemplate({ ...pizza, id: "L1" })!.id).toBe(pickTemplate(pizza)!.id); // stable per listing
    expect(pickTemplate({ title: "Phone charger", category: "Electronics", promoLabel: "Buy 1 Get 1 Free" })!.id).toBe("day_bogo");
    expect(pickTemplate({ title: "Chicken wraps", category: "Fast food", promoLabel: "Black Friday" })!.id).toBe("bogo_black_friday");
    expect(pickTemplate({ title: "Phone charger", category: "Electronics" })).toBeNull();
    expect(pickTemplate({ id: "n1", title: "Roofing nails 3 inch", category: "Hardware" })!.group).toBe("hardware");
    expect(pickTemplate({ id: "d1", title: "Dam liner 500 microns", category: "Building materials" })!.group).toBe("hardware");
    expect(buildTemplateDesign(AD_TEMPLATES[5], { title: "Roofing Nails", photoUrls: ["a", "b", "c", "d", "e", "f"], priceNgwee: 3500 }).shots).toHaveLength(6);
    expect(buildTemplateDesign(AD_TEMPLATES[6], { title: "Dam Liner", priceNgwee: 986000 }).text).toMatchObject({ headline: "Dam Liner", price: "K9,860.00", layout: "lower_third" });
    expect(templateDesignFor({ title: "Shoes", category: "Fashion" })).toBeNull();
    expect(JSON.parse(templateDesignFor(pizza)!.design).text.brand).toBe("Mama's Kitchen");
  });
});

describe("car and real estate sellers never start from food, promo or hardware templates", () => {
  it("cars and property get no server template; neither do sellers working in their car or real estate profile", async () => {
    const { pickTemplate } = await import("../src/motion/adTemplates");
    expect(pickTemplate({ id: "a", title: "Toyota Corolla 2015", category: "Vehicles" } as any)).toBeNull();
    expect(pickTemplate({ id: "b", title: "Begin your next journey", category: "Vehicle & Bumper", description: "Buy 1 get 1 free" } as any)).toBeNull();
    expect(pickTemplate({ id: "c", title: "3 bedroom house for rent", category: "Property" } as any)).toBeNull();
    expect(pickTemplate({ id: "d", title: "Chicken wings combo", category: "Fast food" } as any, "CAR")).toBeNull();
    expect(pickTemplate({ id: "e", title: "Chicken wings combo", category: "Fast food" } as any, "PROPERTY")).toBeNull();
    expect(pickTemplate({ id: "f", title: "Chicken wings combo", category: "Fast food" } as any, "GENERAL")?.group).toBe("food");
  });
});
