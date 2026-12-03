// Seeds the geographic hierarchy (Lusaka Province zones, Lusaka city, placeholder cities). Idempotent: upsert by slug.
//   npm run seed:zones                         (GOOGLE_APPLICATION_CREDENTIALS=sa.json for production)
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 GCLOUD_PROJECT=demo-selo npm run seed:zones
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
initializeApp();
const { seedGeoHierarchy } = require("../lib/geozones/seed.js");
const db = getFirestore("ai-studio-611c950c-febe-47c1-afff-35dcb0788339");
const r = await seedGeoHierarchy(db, "cli");
console.log(`Provinces ${r.provinces}, cities ${r.cities}; zones created ${r.zonesCreated.length}, updated ${r.zonesUpdated.length}, unchanged ${r.zonesUnchanged}; legacy zones linked ${r.legacyLinked.length}`);
