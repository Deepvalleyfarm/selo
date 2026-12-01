/**
 * Platform activity log against the emulators: successful, refused and crashed calls are recorded (no request data),
 * a crash returns a reference instead of "INTERNAL", the app's own events are stored, and old entries are archived
 * to Storage as gzipped NDJSON and removed from Firestore.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
process.env.ARCHIVE_BUCKET = "demo-selo.appspot.com";
import { gunzipSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let Act: typeof import("../src/activity");
const run = Date.now().toString(36);
const wait = () => new Promise((r) => setTimeout(r, 300));

beforeAll(async () => {
  db = (await import("../src/config")).db;
  Act = await import("../src/activity");
});

describe("activity log", () => {
  it("records ok, refused and crashed calls; a crash gives the user a reference", async () => {
    const { HttpsError } = await import("firebase-functions/v2/https");
    process.env.FUNCTION_TARGET = `test_fn_${run}`;
    const ok = Act.onCall(async () => ({ fine: true }));
    const refused = Act.onCall(async () => { throw new HttpsError("permission-denied", "Not yours."); });
    const crash = Act.onCall(async () => { (undefined as any).toMillis(); });
    const req = (uid: string) => ({ data: { msisdn: "0977344556", pin: "12345" }, auth: { uid, token: { role: "SELLER" } }, rawRequest: { ip: "1.2.3.4" } }) as any;
    expect(await (ok as any).run(req(`u1_${run}`))).toEqual({ fine: true });
    await expect((refused as any).run(req(`u1_${run}`))).rejects.toThrow("Not yours.");
    const err = await (crash as any).run(req(`u1_${run}`)).catch((e: any) => e);
    expect(err.code).toBe("internal");
    const ref = /ref ([0-9A-F]{8})/.exec(err.message)?.[1];
    expect(ref).toBeTruthy();
    await wait();
    const rows = (await db.collection("activityLogs").where("fn", "==", `test_fn_${run}`).get()).docs.map((d) => d.data());
    expect(rows.map((r) => r.outcome).sort()).toEqual(["error", "ok", "refused"]);
    const e = rows.find((r) => r.outcome === "error")!;
    expect(e).toMatchObject({ ref, uid: `u1_${run}`, role: "SELLER", msisdn: "+26097***556", msisdnKey: Act.msisdnKey("+260977344556") });
    expect(e.stack).toMatch(/toMillis/);
    expect(JSON.stringify(rows)).not.toContain("12345"); // the PIN is never logged
    expect(rows.find((r) => r.outcome === "refused")).toMatchObject({ code: "permission-denied", message: "Not yours." });
    delete process.env.FUNCTION_TARGET;
  });

  it("stores the app's own events", async () => {
    const r = await (Act.app_logEvents as any).run({ data: { msisdn: "0977344556", device: { app: "7.3.3", os: "Android 14", model: "SM-A15" },
      events: [{ type: "screen", name: "login", at: Date.now() }, { type: "error", name: "login_failed", detail: "INTERNAL", screen: "login" }, { type: "bogus" }] }, rawRequest: {} });
    expect(r.saved).toBe(2);
    const ev = (await db.collection("appEvents").where("msisdnKey", "==", Act.msisdnKey("+260977344556")).get()).docs.map((d) => d.data());
    expect(ev.some((x) => x.type === "error" && x.detail === "INTERNAL" && x.model === "SM-A15")).toBe(true);
  });

  it("archives old entries to Storage and removes them from Firestore", async () => {
    const { Timestamp } = await import("firebase-admin/firestore");
    const old = Date.now() - 40 * 86_400_000;
    for (let i = 0; i < 3; i++) await db.collection("activityLogs").add({ fn: `old_${run}`, outcome: "ok", at: Timestamp.fromMillis(old + i) });
    await db.collection("activityLogs").add({ fn: `new_${run}`, outcome: "ok", at: Timestamp.now() });
    const r = await Act.archiveCollection({ collection: "activityLogs", field: "at", days: 30 });
    expect(r.moved).toBeGreaterThanOrEqual(3);
    expect((await db.collection("activityLogs").where("fn", "==", `old_${run}`).get()).size).toBe(0);
    expect((await db.collection("activityLogs").where("fn", "==", `new_${run}`).get()).size).toBe(1);
    const a = (await db.collection("logArchives").where("collection", "==", "activityLogs").orderBy("at", "desc").limit(1).get()).docs[0].data();
    const { getStorage } = await import("firebase-admin/storage");
    const [buf] = await getStorage().bucket("demo-selo.appspot.com").file(a.path).download();
    const lines = gunzipSync(buf).toString().trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.filter((l) => l.fn === `old_${run}`)).toHaveLength(3);
  });
});
