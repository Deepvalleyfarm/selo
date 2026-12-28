#!/usr/bin/env node
/**
 * Uploads a signed app bundle to Google Play's INTERNAL TESTING track. No other track can be chosen here: moving a
 * release to production is done by a person in Play Console (docs/PLAY_RELEASE.md).
 *
 *   PLAY_SERVICE_ACCOUNT_JSON='{…}' node scripts/play-upload.mjs app-release.aab 1011 "What changed"
 *
 * Uses only Node, so no third-party action ever sees the service account. Nothing secret is printed.
 */
import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const PACKAGE = "selo.Nachipa01";
const TRACK = "internal";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const b64 = (v) => Buffer.from(v).toString("base64url");

export function parseAccount(raw) {
  let a;
  try { a = JSON.parse(raw ?? ""); } catch { throw new Error("PLAY_SERVICE_ACCOUNT_JSON isn't JSON. Paste the whole key file."); }
  if (a?.type !== "service_account" || !a.client_email || !String(a.private_key ?? "").includes("PRIVATE KEY")) throw new Error("PLAY_SERVICE_ACCOUNT_JSON isn't a service-account key file.");
  return a;
}

/** Google's own message, with what to do about the usual ones. */
export function explain(status, message) {
  const m = String(message ?? "");
  if (/package not found/i.test(m) || status === 404) return `${m} The first bundle has to be uploaded by hand in Play Console (docs/PLAY_RELEASE.md, step 4).`;
  if (/already been used/i.test(m)) return `${m} Push a new commit instead of re-running an old one.`;
  if (status === 401 || status === 403) return `${m} Check that the service account is invited in Play Console with "Release apps to testing tracks" for this app.`;
  return m || `Google Play answered ${status}.`;
}

export async function upload({ account, bundle, versionCode, notes, base = "https://androidpublisher.googleapis.com", tokenUrl = "https://oauth2.googleapis.com/token", log = console.log }) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64(JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: tokenUrl, iat: now, exp: now + 1800 }))}`;
  const assertion = `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(account.private_key, "base64url")}`;
  const t = await fetch(tokenUrl, { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }) });
  const token = (await t.json().catch(() => ({}))).access_token;
  if (!t.ok || !token) throw new Error("Google refused the service account. Check that the key is current and the Google Play Android Developer API is turned on in its project.");

  const call = async (method, path, body, type = "application/json") => {
    const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": type } : {}) }, body, signal: AbortSignal.timeout(10 * 60_000) });
    const json = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(explain(r.status, json?.error?.message)), { raw: String(json?.error?.message ?? "") });
    return json;
  };
  const app = `/androidpublisher/v3/applications/${PACKAGE}/edits`;
  const send = async (status) => {
    const { id } = await call("POST", app, "{}");
    try {
      const up = await call("POST", `/upload${app}/${id}/bundles?uploadType=media`, bundle, "application/octet-stream");
      if (Number(up.versionCode) !== versionCode) throw new Error(`The bundle has version code ${up.versionCode}, not ${versionCode}.`);
      await call("PUT", `${app}/${id}/tracks/${TRACK}`, JSON.stringify({ track: TRACK, releases: [{ status, versionCodes: [String(versionCode)],
        ...(notes ? { releaseNotes: [{ language: "en-GB", text: notes.slice(0, 500) }] } : {}) }] }));
      await call("POST", `${app}/${id}:commit`);
    } catch (e) { await call("DELETE", `${app}/${id}`).catch(() => undefined); throw e; }
  };
  try { await send("completed"); log(`Version ${versionCode} is on the internal testing track.`); return "completed"; }
  catch (e) {
    // Until Google has approved the app for the first time it only takes draft releases.
    if (!/draft app/i.test(e.raw ?? "")) throw e;
    await send("draft"); log(`Version ${versionCode} is on the internal testing track as a draft. Open it in Play Console and roll it out.`); return "draft";
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [file, code, notes] = process.argv.slice(2), versionCode = Number(code);
  try {
    if (!file || !Number.isInteger(versionCode) || versionCode <= 103) throw new Error("Usage: play-upload.mjs <bundle.aab> <versionCode above 103> [notes]");
    await upload({ account: parseAccount(process.env.PLAY_SERVICE_ACCOUNT_JSON), bundle: await readFile(file), versionCode, notes });
  } catch (e) { console.error(`::error::${String(e.message).replace(/\s+/g, " ")}`); process.exit(1); }
}
