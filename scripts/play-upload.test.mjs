// node --test scripts/play-upload.test.mjs — against a local stand-in for Google Play.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { explain, parseAccount, upload } from "./play-upload.mjs";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const account = { type: "service_account", client_email: "test@example.com", private_key: privateKey };
let server, base, calls, answer;
before(async () => {
  server = createServer((q, s) => { const b = []; q.on("data", (x) => b.push(x)); q.on("end", () => {
    const c = { method: q.method, url: q.url, body: Buffer.concat(b).toString() }; calls.push(c);
    const [status, json] = answer(c); s.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json)); }); }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r)); base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
const ok = (c) => c.url === "/token" ? [200, { access_token: "t" }] : c.url.startsWith("/upload") ? [200, { versionCode: 1011 }] : [200, { id: "e1" }];
beforeEach(() => { calls = []; answer = ok; });
const run = () => upload({ account, bundle: Buffer.from("aab"), versionCode: 1011, notes: "Test", base, tokenUrl: `${base}/token`, log: () => {} });

test("uploads to the internal track and nowhere else", async () => {
  assert.equal(await run(), "completed");
  const tracks = calls.filter((c) => c.url.includes("/tracks/"));
  assert.equal(tracks.length, 1); assert.match(tracks[0].url, /selo\.Nachipa01\/edits\/e1\/tracks\/internal$/);
  assert.deepEqual(JSON.parse(tracks[0].body).releases[0].versionCodes, ["1011"]);
  assert.match(calls.at(-1).url, /:commit$/);
});
test("falls back to a draft while the app is still a draft in Play Console", async () => {
  answer = (c) => c.url.endsWith(":commit") && JSON.parse(calls.findLast((x) => x.url.includes("/tracks/")).body).releases[0].status === "completed"
    ? [400, { error: { message: "Only releases with status draft may be created on draft app." } }] : ok(c);
  assert.equal(await run(), "draft");
});
test("stops, and withdraws the edit, when the version isn't the one built", async () => {
  answer = (c) => c.url.startsWith("/upload") ? [200, { versionCode: 7 }] : ok(c);
  await assert.rejects(run(), /version code 7/);
  assert.equal(calls.at(-1).method, "DELETE"); assert.ok(!calls.some((c) => c.url.endsWith(":commit")));
});
test("says what to do, and never shows the key", async () => {
  assert.match(explain(404, "Package not found: selo.Nachipa01."), /by hand/);
  assert.match(explain(403, "The caller does not have permission"), /service account/);
  for (const bad of [undefined, "key.json", "{}", '{"type":"service_account"}']) assert.throws(() => parseAccount(bad), /PLAY_SERVICE_ACCOUNT_JSON/);
  answer = () => [401, { error: "invalid_grant" }];
  await assert.rejects(run(), (e) => !e.message.includes("PRIVATE") && /refused/.test(e.message));
});
