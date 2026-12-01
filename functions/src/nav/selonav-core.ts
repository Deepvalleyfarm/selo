/**
 * SeloNav — SeloNaChipa's own navigation knowledge, learned from its riders (pure functions; unit-tested).
 *
 * Every trip a rider makes on a job leaves a GPS trail. Trails are cleaned (accuracy, impossible speeds, gaps) and
 * turned into a road graph:
 *   node = a ~150 m geohash-7 cell that riders actually pass through (with the average position of the fixes in it)
 *   edge = a move from one cell to the next, with how often it was driven, its length and how long it took
 * Graph tiles are geohash-5 squares (~4.9 km), so a city trip loads a handful of tiles.
 *
 * Routing is A* over the learned graph, weighted by the observed travel time. The longer the platform runs, the more
 * streets it knows and the better its distances and ETAs get — without Google. Only trips made while on a job are
 * used, and the graph keeps no rider identity, only aggregate counts.
 */
import { geohash, haversineM } from "../maps/geo-math";

export interface Fix { lat: number; lng: number; t: number; acc?: number | null }
export interface LL { lat: number; lng: number }
export const NODE_PRECISION = 7, TILE_PRECISION = 5;
const MAX_ACCURACY_M = 40, MAX_SPEED_MPS = 33 /* ~120 km/h */, MAX_GAP_M = 600, MAX_GAP_S = 180;

/** Keep fixes that are accurate, in time order, not duplicates, and physically possible. */
export function cleanTrail(fixes: Fix[]): Fix[] {
  const xs = fixes.filter((f) => Number.isFinite(f.lat) && Number.isFinite(f.lng) && Number.isFinite(f.t) && Math.abs(f.lat) <= 90 && Math.abs(f.lng) <= 180
    && (f.acc == null || f.acc <= MAX_ACCURACY_M)).sort((a, b) => a.t - b.t);
  const out: Fix[] = [];
  for (const f of xs) {
    const p = out[out.length - 1];
    if (!p) { out.push(f); continue; }
    const dt = (f.t - p.t) / 1000, d = haversineM(p, f);
    if (dt <= 0 || d < 5) continue;
    if (d / dt > MAX_SPEED_MPS) continue; // GPS jump
    out.push(f);
  }
  return out;
}

export interface EdgeObs { a: string; b: string; m: number; s: number }
export interface NodeObs { cell: string; lat: number; lng: number }
/**
 * Trail → cell transitions. A long hop between two fixes is split into cells along the straight line (short hops on
 * a road are near-straight); gaps that are too long or too slow (stopped, signal lost) break the trail.
 */
export function trailToGraph(trail: Fix[]): { edges: EdgeObs[]; nodes: NodeObs[] } {
  const edges: EdgeObs[] = [], nodes: NodeObs[] = [];
  // Running state across the whole trail: the cell we're in, where we entered it, and when.
  type Cur = { cell: string; at: LL; t: number };
  let cur: Cur | null = null;
  const start = (f: Fix) => { cur = { cell: geohash(f, NODE_PRECISION), at: f, t: f.t }; nodes.push({ cell: cur.cell, lat: f.lat, lng: f.lng }); };
  if (trail[0]) start(trail[0]);
  for (let i = 1; i < trail.length; i++) {
    const p = trail[i - 1], f = trail[i];
    const d = haversineM(p, f), dt = (f.t - p.t) / 1000;
    if (d > MAX_GAP_M || dt > MAX_GAP_S) { start(f); continue; } // signal lost or stopped: don't invent a street
    const steps = Math.max(1, Math.ceil(d / 30));
    for (let k = 1; k <= steps; k++) {
      const at = { lat: p.lat + ((f.lat - p.lat) * k) / steps, lng: p.lng + ((f.lng - p.lng) * k) / steps };
      const t = p.t + ((f.t - p.t) * k) / steps;
      const cell = geohash(at, NODE_PRECISION);
      const c: Cur = cur!;
      if (cell === c.cell) continue;
      edges.push({ a: c.cell, b: cell, m: haversineM(c.at, at), s: Math.max(0.5, (t - c.t) / 1000) });
      nodes.push({ cell, lat: at.lat, lng: at.lng });
      cur = { cell, at, t };
    }
  }
  return { edges, nodes };
}

/** Tile key for a node cell. */
export const tileOf = (cell: string) => cell.slice(0, TILE_PRECISION);

/** A tile as stored: n[cell] = {c: count, la: Σlat, lo: Σlng}; e[a_b] = {c: count, m: Σmetres, s: Σseconds} (all increments). */
export interface Tile { n?: Record<string, { c: number; la: number; lo: number }>; e?: Record<string, { c: number; m: number; s: number }> }

export interface Graph { pos: Map<string, LL>; adj: Map<string, { to: string; m: number; s: number; n: number }[]> }
export function buildGraph(tiles: Tile[]): Graph {
  const pos = new Map<string, LL>(), adj = new Map<string, { to: string; m: number; s: number; n: number }[]>();
  for (const t of tiles) {
    for (const [cell, x] of Object.entries(t.n ?? {})) if (x?.c > 0) pos.set(cell, { lat: x.la / x.c, lng: x.lo / x.c });
    for (const [k, x] of Object.entries(t.e ?? {})) {
      const c = x?.c ?? 0, m = x?.m ?? 0, s = x?.s ?? 0;
      if (c <= 0) continue;
      const [a, b] = k.split("_");
      const add = (x: string, y: string) => { const l = adj.get(x) ?? []; l.push({ to: y, m: m / c, s: Math.max(1, s / c), n: c }); adj.set(x, l); };
      add(a, b); add(b, a); // streets are usable both ways unless we learn otherwise (riders on motorbikes)
    }
  }
  return { pos, adj };
}

/** Known node nearest to a point, within [maxM]. */
export function nearestNode(g: Graph, at: LL, maxM = 300): { cell: string; m: number } | null {
  let best: { cell: string; m: number } | null = null;
  for (const [cell, p] of g.pos) { if (!g.adj.has(cell)) continue; const m = haversineM(at, p); if (m <= maxM && (!best || m < best.m)) best = { cell, m }; }
  return best;
}

/**
 * A* over the learned graph, cost = observed seconds. Edges seen only once cost a little more (less certain), so
 * well-travelled streets are preferred, like an experienced rider would.
 */
export function shortestPath(g: Graph, from: string, to: string, maxExpand = 60_000): { cells: string[]; m: number; s: number } | null {
  const goal = g.pos.get(to); if (!goal) return null;
  const h = (c: string) => { const p = g.pos.get(c); return p ? haversineM(p, goal) / 16 : 0; }; // optimistic: ~58 km/h
  const gS = new Map<string, number>([[from, 0]]), gM = new Map<string, number>([[from, 0]]), prev = new Map<string, string>();
  const open: [number, string][] = [[h(from), from]];
  const closed = new Set<string>();
  let n = 0;
  while (open.length && n++ < maxExpand) {
    let bi = 0; for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
    const [, cur] = open.splice(bi, 1)[0];
    if (cur === to) {
      const cells = [cur]; while (prev.has(cells[0])) cells.unshift(prev.get(cells[0])!);
      return { cells, m: gM.get(cur)!, s: gS.get(cur)! };
    }
    if (closed.has(cur)) continue;
    closed.add(cur);
    for (const e of g.adj.get(cur) ?? []) {
      if (closed.has(e.to)) continue;
      const cost = gS.get(cur)! + e.s * (e.n >= 3 ? 1 : e.n === 2 ? 1.08 : 1.2);
      if (cost < (gS.get(e.to) ?? Infinity)) {
        gS.set(e.to, cost); gM.set(e.to, gM.get(cur)! + e.m); prev.set(e.to, cur);
        open.push([cost + h(e.to), e.to]);
      }
    }
  }
  return null;
}

/** Geohash-5 tiles covering the box around two points (plus a margin), capped. */
export function tilesFor(a: LL, b: LL, marginDeg = 0.03, cap = 30): string[] {
  const s = Math.min(a.lat, b.lat) - marginDeg, n = Math.max(a.lat, b.lat) + marginDeg, w = Math.min(a.lng, b.lng) - marginDeg, e = Math.max(a.lng, b.lng) + marginDeg;
  const out = new Set<string>();
  for (let lat = s; lat <= n + 0.044; lat += 0.04) for (let lng = w; lng <= e + 0.044; lng += 0.04) out.add(geohash({ lat: Math.min(lat, n), lng: Math.min(lng, e) }, TILE_PRECISION));
  return [...out].slice(0, cap);
}

export interface LearnedRoute { distanceM: number; durationS: number; path: LL[]; confidence: number; cells: number }
/**
 * Learned route between two points: start/end joined to the nearest known street, path from A*. Returns null when
 * the graph doesn't connect them, or when the result looks implausible (much longer than the straight line).
 */
export function learnedRoute(g: Graph, from: LL, to: LL): LearnedRoute | null {
  const a = nearestNode(g, from), b = nearestNode(g, to);
  if (!a || !b) return null;
  const straight = haversineM(from, to);
  if (a.cell === b.cell) return { distanceM: Math.round(straight * 1.3), durationS: Math.round((straight * 1.3) / 6), path: [from, to], confidence: 0.5, cells: 1 };
  const r = shortestPath(g, a.cell, b.cell);
  if (!r) return null;
  const join = (a.m + b.m) * 1.3;
  const distanceM = Math.round(r.m + join), durationS = Math.round(r.s + join / 6);
  if (straight > 300 && distanceM > straight * 2.2) return null; // detour-only knowledge: don't trust it for pricing
  const seen = r.cells.reduce((s, c, i) => { if (!i) return s; const e = g.adj.get(r.cells[i - 1])?.find((x) => x.to === c); return s + Math.min(3, e?.n ?? 0); }, 0);
  const confidence = Math.min(1, seen / (3 * Math.max(1, r.cells.length - 1))) * (a.m < 120 && b.m < 120 ? 1 : 0.75);
  return { distanceM, durationS, path: [from, ...r.cells.map((c) => g.pos.get(c)!), to], confidence, cells: r.cells.length };
}

/** Aggregate one trail's observations per tile, ready to add to the stored tiles. */
export function tileUpdates(edges: EdgeObs[], nodes: NodeObs[]) {
  const out = new Map<string, Tile>();
  const tile = (cell: string) => { const k = tileOf(cell); const t = out.get(k) ?? { n: {}, e: {} }; out.set(k, t); return t; };
  for (const nd of nodes) { const t = tile(nd.cell); const x = t.n![nd.cell] ?? { c: 0, la: 0, lo: 0 }; x.c++; x.la += nd.lat; x.lo += nd.lng; t.n![nd.cell] = x; }
  for (const e of edges) {
    const [a, b] = e.a < e.b ? [e.a, e.b] : [e.b, e.a];
    for (const owner of new Set([tileOf(a), tileOf(b)])) { // an edge crossing tiles is kept in both, so either tile can route across
      const t = out.get(owner) ?? { n: {}, e: {} }; out.set(owner, t);
      const k = `${a}_${b}`; const x = t.e![k] ?? { c: 0, m: 0, s: 0 }; x.c++; x.m += e.m; x.s += e.s; t.e![k] = x;
    }
  }
  return out;
}
