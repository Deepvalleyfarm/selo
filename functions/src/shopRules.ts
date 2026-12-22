/**
 * Shop vs Cars & Property. Shop (the marketplace feed, rails and search) shows everything except whole cars and
 * property; Cars & Property shows only what car dealers and Real Estate sellers list in their own sections
 * (vehicles/ and properties/). Parts and accessories stay in Shop.
 */
const PROPERTY_CATS = new Set(["property", "properties", "real estate", "real-estate", "land", "houses", "house", "plots"]);
const CAR_CATS = new Set(["vehicles", "vehicle", "cars", "car", "motor vehicles"]);
const MAKES = "toyota|honda|nissan|mazda|mercedes|benz|bmw|ford|hyundai|kia|volkswagen|vw|isuzu|mitsubishi|subaru|suzuki|audi|lexus|land ?rover|range ?rover|jeep|peugeot|renault|chevrolet|haval|byd";
const WHOLE_CAR = new RegExp(`\\b(${MAKES})\\b[^.]{0,60}\\b(for sale|sedan|hatchback|suv|pick-?up|bakkie|double cab|single cab|station wagon|van|minibus|\\d{4}\\s*model|automatic|manual)\\b`, "i");
const PROPERTY = /\b(house|houses|plot|plots|land|apartment|flat|flats|farm|townhouse|bedroom(ed)?|bedrooms|warehouse|office space|shop space)\b[^.]{0,60}\b(for sale|for rent|to rent|to let|on sale)\b|\b\d\s*-?\s*bed(room)?s?\b[^.]{0,40}\b(house|apartment|flat)\b/i;
/** Parts and accessories that mention a car make are fine ("Toyota Corolla brake pads"). */
const PARTS = /\b(part|parts|spare|spares|brake|pads?|tyres?|tires?|rims?|battery|batteries|filter|filters|bumper|headlights?|tail ?lights?|mirror|seat covers?|mats?|wipers?|oil|engine oil|accessor(y|ies)|bulbs?|shocks?|radiator|alternator|starter|gearbox|clutch|spark plugs?|keys?|charger|phone holder|cover)\b/i;

export type ShopKind = "shop" | "car" | "property";

export function shopKind(x: { title?: string; description?: string; category?: string; priceNgwee?: number }): ShopKind {
  const cat = String(x.category ?? "").trim().toLowerCase();
  if (PROPERTY_CATS.has(cat)) return "property";
  if (CAR_CATS.has(cat)) return "car";
  const text = `${x.title ?? ""}. ${String(x.description ?? "").slice(0, 300)}`;
  if (PROPERTY.test(text)) return "property";
  // A whole car: a make plus a body type or "for sale", priced like a car (K20,000+), and not a part.
  if (WHOLE_CAR.test(text) && Number(x.priceNgwee ?? 0) >= 2_000_000 && !PARTS.test(String(x.title ?? ""))) return "car";
  return "shop";
}

export const isShopListing = (x: Record<string, any>) => shopKind(x) === "shop";

export function shopProblem(x: { title?: string; description?: string; category?: string; priceNgwee?: number }): string | null {
  const k = shopKind(x);
  if (k === "car") return "Cars are sold in Cars & Property by car dealers. Register as a car dealer (Account → Seller profiles) to list vehicles. Parts and accessories can be listed here.";
  if (k === "property") return "Houses, land and rentals are listed in Cars & Property by Real Estate sellers. Add a Real Estate seller profile (Account → Seller profiles) to list property.";
  return null;
}
