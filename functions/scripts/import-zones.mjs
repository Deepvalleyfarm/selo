// Imports zone boundaries from an OSM (overpass-turbo export) or HDX GeoJSON FeatureCollection.
//   npm run seed:import-zones -- <file.geojson> [--city lusaka] [--source osm|official|manual] [--dry-run]
// Features are matched to existing zones by normalised name; unmatched features are written to a report, never inserted.
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const file = args.find((a, i) => !a.startsWith("--") && !["--city", "--source"].includes(args[i - 1]));
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
if (!file) { console.error("Usage: npm run seed:import-zones -- <file.geojson> [--city lusaka] [--source osm] [--dry-run]"); process.exit(1); }
initializeApp();
const { importBoundaries } = require("../lib/geozones/seed.js");
const db = getFirestore("ai-studio-611c950c-febe-47c1-afff-35dcb0788339");
const rep = await importBoundaries(db, JSON.parse(readFileSync(file, "utf8")), { cityId: opt("city") ?? "lusaka", source: opt("source") ?? "osm", dryRun: args.includes("--dry-run"), by: "cli" });
const out = `import-report-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
writeFileSync(out, JSON.stringify(rep, null, 2));
console.log(`${rep.features} features: ${rep.matched.length} matched${rep.dryRun ? " (dry run, nothing saved)" : ""}, ${rep.unmatched.length} unmatched, ${rep.rejected.length} rejected, ${rep.duplicates.length} duplicates, ${rep.centroidHints.length} centroid hints → ${out}`);
