/** Demo-mode stand-ins for the live map callables (same payload shapes as functions/src/geozones/admin.ts). */
const ZONES = [
  ["lusaka-cbd", "Lusaka CBD", "CBD", -15.4167, 28.2833, 1500], ["kabulonga", "Kabulonga", "suburb", -15.4067, 28.3436, 2000],
  ["woodlands", "Woodlands", "suburb", -15.4306, 28.3197, 2000], ["matero", "Matero", "township", -15.3778, 28.2531, 2000],
  ["kanyama", "Kanyama", "compound", -15.455, 28.24, 2000], ["chelston", "Chelston", "suburb", -15.3833, 28.3833, 2000],
  ["roma", "Roma", "suburb", -15.37, 28.31, 2000], ["chilenje", "Chilenje", "township", -15.445, 28.3, 1800],
] as const;
const NAMES = ["Mwila Banda", "Chanda Phiri", "Bwalya Mulenga", "Natasha Zulu", "Kelvin Tembo", "Mutale Lungu", "Joseph Daka", "Ruth Mwansa", "Peter Sakala", "Grace Ngoma",
  "Elijah Chola", "Mercy Bwalya"];
const START = Date.now();

function riders() {
  const t = (Date.now() - START) / 1000;
  return NAMES.map((name, i) => {
    const z = ZONES[i % ZONES.length];
    const status = i % 5 === 0 ? "offline" : i % 3 === 0 ? "on_delivery" : "online";
    const drift = status === "offline" ? 0 : 0.004 * Math.sin(t / 40 + i);
    const seen = status === "offline" ? Date.now() - (i + 1) * 47 * 60_000 : i === 4 ? Date.now() - 7 * 60_000 : Date.now() - (i % 4) * 9_000;
    return { rider_id: `demo-r${i + 1}`, name, phone_masked: `+260 97*** **${String(10 + i * 7).slice(-2)}`, vehicle: i % 4 === 0 ? "Bicycle" : "Motorbike", plate: i % 4 === 0 ? null : `BAJ ${4100 + i * 13}`,
      status, lat: z[3] + drift + (i % 3) * 0.003, lng: z[4] + drift * 0.8 - (i % 2) * 0.004, zone_id: z[0], city_id: "lusaka",
      last_seen_at: new Date(seen).toISOString(), is_last_known: status === "offline", last_online_at: new Date(seen).toISOString(),
      stale: status !== "offline" && Date.now() - seen > 300_000, heading: null };
  });
}
const counts = (list = riders()) => {
  const c: Record<string, { active: number; on_delivery: number; inactive: number }> = {};
  for (const r of list) { const x = c[r.zone_id] ??= { active: 0, on_delivery: 0, inactive: 0 }; if (r.status === "online") x.active++; else if (r.status === "on_delivery") x.on_delivery++; else x.inactive++; }
  return c;
};
const zoneOut = (c = counts()) => ZONES.map(([id, name, type, lat, lng, r]) => ({ id, name, type, centroid: { lat, lng }, radius_m: r, is_active: true, boundary_geojson: null,
  boundary_source: "centroid_radius", delivery_fee_tier: null, rider_counts: c[id] ?? { active: 0, on_delivery: 0, inactive: 0 } }));
const CITIES = [
  { id: "lusaka", name: "Lusaka", centroid: { lat: -15.4167, lng: 28.2833 }, default_zoom: 12, radius_m: 15000, is_active: true },
  { id: "kitwe", name: "Kitwe", centroid: { lat: -12.8024, lng: 28.2132 }, default_zoom: 12, radius_m: 12000, is_active: false },
  { id: "ndola", name: "Ndola", centroid: { lat: -12.9587, lng: 28.6366 }, default_zoom: 12, radius_m: 12000, is_active: false },
  { id: "livingstone", name: "Livingstone", centroid: { lat: -17.8419, lng: 25.8543 }, default_zoom: 12, radius_m: 10000, is_active: false },
];
const sum = (c: Record<string, { active: number; on_delivery: number; inactive: number }>) =>
  Object.values(c).reduce((a, x) => ({ active: a.active + x.active, on_delivery: a.on_delivery + x.on_delivery, inactive: a.inactive + x.inactive }), { active: 0, on_delivery: 0, inactive: 0 });

export const liveMapDemoFns: Record<string, (d: any) => unknown> = {
  admin_geoHierarchy: () => { const c = counts();
    return { country: { code: "ZM", name: "Zambia" }, seeded: true, provinces: [
      { id: "lusaka-province", name: "Lusaka Province", centroid: CITIES[0].centroid, is_active: true, cities: [{ ...CITIES[0], zones: zoneOut(c).map((z) => ({ ...z, rider_counts: { active: z.rider_counts.active + z.rider_counts.on_delivery, inactive: z.rider_counts.inactive } })), rider_counts: sum(c) }] },
      { id: "copperbelt-province", name: "Copperbelt Province", centroid: null, is_active: false, cities: CITIES.slice(1, 3).map((x) => ({ ...x, zones: [], rider_counts: { active: 0, inactive: 0 } })) },
      { id: "southern-province", name: "Southern Province", centroid: null, is_active: false, cities: [{ ...CITIES[3], zones: [], rider_counts: { active: 0, inactive: 0 } }] }] }; },
  admin_mapCity: (d) => {
    if (d.cityId && d.cityId !== "lusaka") { const city = CITIES.find((c) => c.id === d.cityId) ?? CITIES[0]; return { city, zones: [], riders: [], next: null, at: new Date().toISOString() }; }
    let rs = riders();
    if (d.status === "active") rs = rs.filter((r) => r.status !== "offline"); else if (d.status === "inactive") rs = rs.filter((r) => r.status === "offline");
    if (d.zoneId) rs = rs.filter((r) => r.zone_id === d.zoneId);
    return { city: CITIES[0], zones: zoneOut(counts(rs)).filter((z) => !d.zoneId || z.id === d.zoneId), riders: rs, next: null, at: new Date().toISOString() };
  },
  admin_mapCountry: (d) => { const rs = riders().filter((r) => d.status === "active" ? r.status !== "offline" : d.status === "inactive" ? r.status === "offline" : true); const c = sum(counts(rs));
    return { mode: "clusters", cities: CITIES.map((x) => ({ ...x, rider_counts: x.id === "lusaka" ? c : { active: 0, on_delivery: 0, inactive: 0 } })), riders: [],
      clusters: rs.length ? [{ id: "lusaka", lat: -15.41, lng: 28.29, count: rs.length, active: c.active, on_delivery: c.on_delivery, inactive: c.inactive }] : [], at: new Date().toISOString() }; },
  admin_riderTrail: (d) => { const r = riders().find((x) => x.rider_id === d.riderId); if (!r) return { rider_id: d.riderId, points: [] };
    const now = Math.round(Date.now() / 1000);
    return { rider_id: d.riderId, points: Array.from({ length: 24 }, (_, i) => [r.lat - 0.012 + i * 0.0005, r.lng - 0.01 + Math.sin(i / 3) * 0.002 + i * 0.0004, now - (24 - i) * 600, "o", r.zone_id]) }; },
  admin_revealRiderPhone: (d) => ({ msisdn: `+26097${String(1000000 + Number(String(d.riderId).replace(/\D/g, "")) * 7919).slice(-7)}` }),
  admin_geoSeed: () => ({ provinces: 6, cities: 7, zonesCreated: [], zonesUpdated: [], zonesUnchanged: 45, legacyLinked: [] }),
  admin_geoImportBoundaries: (d) => { const fc = typeof d.geojson === "string" ? JSON.parse(d.geojson) : d.geojson; const n = fc?.features?.length ?? 0;
    return { features: n, matched: (fc?.features ?? []).slice(0, Math.max(0, n - 1)).map((f: any) => ({ zone: String(f.properties?.name ?? "zone").toLowerCase(), feature: String(f.properties?.name ?? "feature"), areaKm2: 3.2 })),
      unmatched: n ? [{ feature: String(fc.features[n - 1].properties?.name ?? "feature"), geometry: "Polygon" }] : [], rejected: [], duplicates: [], centroidHints: [], dryRun: d.dryRun === true }; },
  admin_geoSaveZone: (d) => ({ id: d.id || String(d.name ?? "zone").toLowerCase().replace(/[^a-z0-9]+/g, "-") }),
};
