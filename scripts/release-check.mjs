#!/usr/bin/env node
/**
 * Compares what is live in Firebase with this checkout (docs/SMSALA.md, "Release plan"). Read-only: it sends GET requests only.
 * Run by the Deploy workflow with mode "check". The log may be public, so it prints names, dates and differences, never data,
 * settings or keys, and only counts functions that belong to another codebase in this shared project.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const PROJECT = "mabala-f2d65", CODEBASE = "selonachipa", root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const store = [JSON.parse(read("firebase.json")).firestore].flat()[0], DATABASE = store.database ?? "(default)";

/** One text per index, so the file and the live list can be compared. Firestore adds __name__ at the end by itself. */
export const indexKey = (group, scope, fields) => {
  const f = fields.map((x) => `${x.fieldPath}:${x.order ?? x.arrayConfig ?? (x.vectorConfig ? "VECTOR" : "?")}`);
  if (f.length > 1 && f.at(-1).startsWith("__name__:")) f.pop();
  return `${group} [${scope ?? "COLLECTION"}] ${f.join(", ")}`;
};
export const compare = (live, file) => ({ onlyLive: [...live].filter((x) => !file.has(x)).sort(), onlyFile: [...file].filter((x) => !live.has(x)).sort() });

async function main(token, get = fetch) {
  let failed = false;
  const api = async (url) => {
    const r = await get(url, { method: "GET", headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}: ${(await r.json().catch(() => null))?.error?.message ?? "no reason given"}`);
    return r.json();
  };
  const all = async (url, field) => { const out = []; let page = "";
    do { const r = await api(page ? `${url}${url.includes("?") ? "&" : "?"}pageToken=${encodeURIComponent(page)}` : url); out.push(...(r[field] ?? [])); if (r.unreachable?.length) throw new Error("some regions could not be read"); page = r.nextPageToken ?? ""; } while (page);
    return out; };
  const show = (title, rows) => { console.log(`\n${title}: ${rows.length}`); for (const r of rows) console.log(`  ${r}`); };
  const section = async (name, f) => { console.log(`\n=== ${name} ===`); try { await f(); } catch (e) { failed = true; console.log(`COULD NOT CHECK: ${e.message}`); } };

  await section("Functions", async () => {
    const live = await all(`https://cloudfunctions.googleapis.com/v2/projects/${PROJECT}/locations/-/functions?pageSize=300`, "functions");
    const mine = live.filter((f) => f.labels?.["firebase-functions-codebase"] === CODEBASE).map((f) => { const p = f.name.split("/"); return { id: `${p[3]}/${p[5]}`, at: f.updateTime ?? "", state: f.state }; });
    let region = "";
    const want = new Set(read("docs/SMSALA_DEPLOY_LIST.md").split("\n").flatMap((l) => { const h = /^## (\S+)/.exec(l); if (h) region = h[1]; return l.startsWith("- ") ? [`${region}/${l.slice(2).trim()}`] : []; }));
    console.log(`live in this codebase: ${mine.length}; in other codebases (not listed): ${live.length - mine.length}; in the deploy list: ${want.size}`);
    const d = compare(new Set(mine.map((f) => f.id)), want);
    show("In the deploy list but not live (would be new)", d.onlyFile); show("Live but not in the deploy list", d.onlyLive);
    show("Not in the ACTIVE state", mine.filter((f) => f.state !== "ACTIVE").map((f) => `${f.id} ${f.state}`));
    const days = {}; for (const f of mine) days[f.at.slice(0, 10)] = (days[f.at.slice(0, 10)] ?? 0) + 1;
    show("Last updated, by day", Object.entries(days).sort().map(([k, n]) => `${k}: ${n}`));
    console.log("\nEvery function:"); for (const f of mine.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))) console.log(`  ${f.at.slice(0, 16)} ${f.id}`);
  });

  const db = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/${DATABASE}`, file = JSON.parse(read(store.indexes));
  await section("Firestore indexes", async () => {
    const live = await all(`${db}/collectionGroups/-/indexes`, "indexes");
    const d = compare(new Set(live.map((i) => indexKey(i.name.split("/")[5], i.queryScope, i.fields))), new Set(file.indexes.map((i) => indexKey(i.collectionGroup, i.queryScope, i.fields))));
    console.log(`live: ${live.length}; in the file: ${file.indexes.length}`);
    show("Live but not in the file (a forced deployment would DELETE these)", d.onlyLive); show("In the file but not live (would be created)", d.onlyFile);
    show("Not ready", live.filter((i) => i.state !== "READY").map((i) => `${indexKey(i.name.split("/")[5], i.queryScope, i.fields)} ${i.state}`));
  });
  await section("Firestore field settings", async () => {
    const q = encodeURIComponent("indexConfig.usesAncestorConfig=false OR ttlConfig:*");
    const live = (await all(`${db}/collectionGroups/-/fields?filter=${q}`, "fields")).map((f) => f.name.split("/")).filter((p) => p[5] !== "__default__").map((p, i, a) => a[i].slice(5).join("/").replace("/fields/", " "));
    const d = compare(new Set(live), new Set((file.fieldOverrides ?? []).map((f) => `${f.collectionGroup} ${f.fieldPath}`)));
    console.log(`live: ${live.length}; in the file: ${file.fieldOverrides?.length ?? 0}`);
    show("Live but not in the file (a forced deployment would DELETE these)", d.onlyLive); show("In the file but not live (would be created)", d.onlyFile);
  });
  await section("Firestore rules", async () => {
    const R = "https://firebaserules.googleapis.com/v1/", rel = await api(`${R}projects/${PROJECT}/releases/cloud.firestore${DATABASE === "(default)" ? "" : `/${DATABASE}`}`);
    const text = (await api(`${R}${rel.rulesetName}`)).source.files.map((f) => f.content).join("\n").trim();
    console.log(`last released: ${rel.updateTime}`);
    const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
    if (text === read(store.rules).trim()) return console.log("live rules are the same as this checkout");
    const same = git("log", "--format=%h %cs", "--", store.rules).trim().split("\n").find((l) => git("show", `${l.split(" ")[0]}:${store.rules}`).trim() === text);
    console.log(same ? `live rules are the version from commit ${same}` : "live rules do not match any version in this history");
    const lines = (s) => new Set(s.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("//"))), d = compare(lines(text), lines(read(store.rules)));
    show("Lines only in the live rules (would be removed)", d.onlyLive); console.log(`\nLines only in this checkout (would be added): ${d.onlyFile.length}`);
  });
  if (failed) { console.log("\nThe check is incomplete."); process.exitCode = 1; }
}
export { main };
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { GoogleAuth } = createRequire(new URL("functions/package.json", root))("google-auth-library");
  await main(await new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] }).getAccessToken());
}
