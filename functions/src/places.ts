import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { db } from "./config";
import { requireUser } from "./util";
import { CATEGORIES, cellOf, overpassQuery, parseOverpass, Place, validPoint } from "./places-rules";

/**
 * places_nearby: restaurants, lodges, filling stations, health, banks/ATMs and supermarkets around a point, from
 * OpenStreetMap. Each area is fetched from Overpass at most once per TTL and cached in placesCells/{cell} (server-only);
 * a daily cap protects the public Overpass service. If Overpass is down, the last cached copy is returned.
 */
interface PlacesCfg { enabled: boolean; overpassUrl: string; ttlDays: number; dailyFetchCap: number; }
const DEFAULTS: PlacesCfg = { enabled: true, overpassUrl: "https://overpass-api.de/api/interpreter", ttlDays: 14, dailyFetchCap: 1500 };

async function cfg(): Promise<PlacesCfg> {
  const d = (await db.doc("config/places").get()).data() ?? {};
  return {
    enabled: d.enabled !== false,
    overpassUrl: typeof d.overpassUrl === "string" && /^https:\/\//.test(d.overpassUrl) ? d.overpassUrl : DEFAULTS.overpassUrl,
    ttlDays: Number.isFinite(d.ttlDays) && d.ttlDays > 0 ? d.ttlDays : DEFAULTS.ttlDays,
    dailyFetchCap: Number.isFinite(d.dailyFetchCap) && d.dailyFetchCap >= 0 ? d.dailyFetchCap : DEFAULTS.dailyFetchCap,
  };
}

/** Reserves one Overpass fetch against today's cap; false when the cap is reached. */
async function takeFetchSlot(cap: number): Promise<boolean> {
  const ref = db.doc(`placesStats/${new Date().toISOString().slice(0, 10)}`);
  return db.runTransaction(async (tx) => {
    const n = Number((await tx.get(ref)).get("fetches") ?? 0);
    if (n >= cap) return false;
    tx.set(ref, { fetches: n + 1 }, { merge: true });
    return true;
  });
}

async function fetchOverpass(url: string, query: string): Promise<Place[]> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 30_000);
  try {
    const r = await fetch(url, { method: "POST", body: new URLSearchParams({ data: query }).toString(), signal: ctl.signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "SeloNaChipa/1.0 (marketplace map)" } });
    if (!r.ok) throw new Error(`Overpass ${r.status}`);
    return parseOverpass(await r.json());
  } finally { clearTimeout(t); }
}

export const places_nearby = onCall(async (req) => {
  requireUser(req);
  const { lat, lng } = req.data ?? {};
  if (!validPoint(lat, lng)) throw new HttpsError("invalid-argument", "A valid location is needed.");
  const c = await cfg();
  const categories = CATEGORIES.map((x) => ({ id: x.id, label: x.label }));
  if (!c.enabled) return { places: [], categories, attribution: "© OpenStreetMap contributors", off: true };
  const cell = cellOf(lat, lng as number);
  const ref = db.doc(`placesCells/${cell.key}`);
  const snap = await ref.get();
  const cached = snap.exists ? (snap.data() as { places?: Place[]; fetchedAtMs?: number }) : undefined;
  const fresh = cached?.fetchedAtMs && Date.now() - cached.fetchedAtMs < c.ttlDays * 86_400_000;
  let places = cached?.places ?? [];
  let stale = false;
  if (!fresh) {
    if (await takeFetchSlot(c.dailyFetchCap)) {
      try {
        places = await fetchOverpass(c.overpassUrl, overpassQuery(cell));
        await ref.set({ places, fetchedAtMs: Date.now(), bbox: [cell.south, cell.west, cell.north, cell.east] });
      } catch (e) {
        console.warn("places_nearby: Overpass failed", cell.key, String(e));
        stale = true;
      }
    } else stale = true;
  }
  return { places, categories, attribution: "© OpenStreetMap contributors", stale: stale && places.length > 0, unavailable: stale && places.length === 0 };
});
