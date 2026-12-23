/**
 * Places on the map (restaurants, lodges, filling stations…): pure helpers. Data comes from OpenStreetMap via the
 * Overpass API, fetched by the server per map area ("cell") and cached, so phones never call Overpass themselves.
 * Data © OpenStreetMap contributors (ODbL) — the app shows this attribution on the map.
 */

export type PlaceCategory = "food" | "lodging" | "fuel" | "health" | "money" | "shopping";
export interface Place { id: string; name: string; cat: PlaceCategory; lat: number; lng: number; }

export const CATEGORIES: { id: PlaceCategory; label: string; tags: [string, string[]][] }[] = [
  { id: "food", label: "Restaurants", tags: [["amenity", ["restaurant", "fast_food", "cafe", "food_court"]]] },
  { id: "lodging", label: "Lodges & hotels", tags: [["tourism", ["hotel", "guest_house", "motel", "hostel", "chalet", "apartment"]]] },
  { id: "fuel", label: "Filling stations", tags: [["amenity", ["fuel"]]] },
  { id: "health", label: "Health", tags: [["amenity", ["hospital", "clinic", "pharmacy", "doctors"]]] },
  { id: "money", label: "Banks & ATMs", tags: [["amenity", ["bank", "atm", "bureau_de_change"]]] },
  { id: "shopping", label: "Supermarkets & malls", tags: [["shop", ["supermarket", "mall", "department_store"]]] },
];

/** Cell size in degrees (~5.5 km at the equator). A request covers its cell and the 8 around it. */
export const CELL_DEG = 0.05;
export const MAX_PLACES = 800;

export function validPoint(lat: unknown, lng: unknown): lat is number {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 85 && Math.abs(lng) <= 180;
}

export function cellOf(lat: number, lng: number): { key: string; south: number; west: number; north: number; east: number } {
  const i = Math.floor(lat / CELL_DEG), j = Math.floor(lng / CELL_DEG);
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  // 3×3 block centred on the point's cell
  return { key: `${i}_${j}`, south: r((i - 1) * CELL_DEG), west: r((j - 1) * CELL_DEG), north: r((i + 2) * CELL_DEG), east: r((j + 2) * CELL_DEG) };
}

/** Overpass QL for every category in a bounding box: named nodes and ways (ways reported at their centre). */
export function overpassQuery(b: { south: number; west: number; north: number; east: number }): string {
  const box = `(${b.south},${b.west},${b.north},${b.east})`;
  const parts = CATEGORIES.flatMap((c) => c.tags.map(([k, vals]) => `nwr["${k}"~"^(${vals.join("|")})$"]${box};`));
  return `[out:json][timeout:25];(${parts.join("")});out center ${MAX_PLACES * 2};`;
}

export function categoryOf(tags: Record<string, string> | undefined): PlaceCategory | null {
  if (!tags) return null;
  for (const c of CATEGORIES) for (const [k, vals] of c.tags) if (tags[k] && vals.includes(tags[k])) return c.id;
  return null;
}

/** Turns an Overpass JSON answer into places: named only, deduplicated, capped. ATMs without a name use the operator. */
export function parseOverpass(json: unknown): Place[] {
  const els = (json as { elements?: unknown[] } | null)?.elements;
  if (!Array.isArray(els)) return [];
  const out: Place[] = [];
  const seen = new Set<string>();
  for (const e of els as any[]) {
    const tags = e?.tags as Record<string, string> | undefined;
    const cat = categoryOf(tags);
    if (!cat) continue;
    const lat = typeof e.lat === "number" ? e.lat : e.center?.lat;
    const lng = typeof e.lon === "number" ? e.lon : e.center?.lon;
    if (!validPoint(lat, lng)) continue;
    const name = String(tags!.name ?? (tags!.amenity === "atm" ? (tags!.operator ? `${tags!.operator} ATM` : "") : "")).trim().slice(0, 80);
    if (!name) continue;
    const id = `${String(e.type ?? "n")[0]}${e.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, cat, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 });
    if (out.length >= MAX_PLACES) break;
  }
  return out;
}
