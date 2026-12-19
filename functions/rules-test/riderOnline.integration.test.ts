/** Riders and drivers stay online until they tap Go offline: no GPS, closed app or other screens never take them offline. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.SELO_RTDB_OFF = "1";
import { beforeAll, describe, expect, it } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

let db: FirebaseFirestore.Firestore;
let I: typeof import("../src/geozones/ingest"), P: typeof import("../src/parcels");
beforeAll(async () => {
  db = (await import("../src/config")).db;
  I = await import("../src/geozones/ingest"); P = await import("../src/parcels");
});

const loc = (uid: string, silentMs: number) => db.doc(`riderLocations/${uid}`).set({ status: "online", lat: -15.4, lng: 28.3, lastOnlineLat: -15.4, lastOnlineLng: 28.3,
  lastSeenAt: Timestamp.fromMillis(Date.now() - silentMs), lastOnlineAt: Timestamp.fromMillis(Date.now() - silentMs) });

describe("online until the rider taps Go offline", () => {
  it("no location for hours: still online for dispatch, one reminder only", async () => {
    const uid = `on-${Date.now()}`;
    await db.doc(`riderPresence/${uid}`).set({ isOnline: true, lastPingAt: Timestamp.fromMillis(Date.now() - 3 * 3600_000) });
    await P.autoOffline(Date.now());
    await P.autoOffline(Date.now() + 60_000);
    const p = (await db.doc(`riderPresence/${uid}`).get()).data()!;
    expect(p.isOnline).toBe(true);
    expect(p.gpsReminderAt).toBeTruthy();
    const items = await db.collection(`notifications/${uid}/items`).get();
    expect(items.docs.map((d) => d.get("type"))).toEqual(["GPS_REMINDER"]);
    // A new silence after a later ping gets a new reminder.
    await db.doc(`riderPresence/${uid}`).set({ lastPingAt: Timestamp.fromMillis(Date.now() - 2 * 3600_000 + 5 * 60_000) }, { merge: true });
    await db.doc(`riderPresence/${uid}`).set({ gpsReminderAt: Timestamp.fromMillis(Date.now() - 2 * 3600_000) }, { merge: true });
    await P.autoOffline(Date.now());
    expect((await db.collection(`notifications/${uid}/items`).get()).size).toBe(2);
    expect((await db.doc(`riderPresence/${uid}`).get()).get("isOnline")).toBe(true);
  });

  it("the live map keeps online riders online at their last position; riders who went offline turn grey", async () => {
    const on = `map-on-${Date.now()}`, off = `map-off-${Date.now()}`;
    await db.doc(`riderPresence/${on}`).set({ isOnline: true });
    await db.doc(`riderPresence/${off}`).set({ isOnline: false });
    await loc(on, 10 * 60_000); await loc(off, 10 * 60_000);
    await I.sweepRiderLocations();
    expect((await db.doc(`riderLocations/${on}`).get()).get("status")).toBe("online");
    expect((await db.doc(`riderLocations/${off}`).get()).get("status")).toBe("offline");
  });
});

describe("ringing job alerts: which phones get them", () => {
  const call = (fn: any, req: any) => fn.run(req);
  const as = (uid: string, data: any) => ({ auth: { uid, token: { role: "RIDER" } }, data, rawRequest: { ip: "127.0.0.1", headers: {} } });
  it("only app versions that say they ring are put on the ringing list; logout removes both", async () => {
    const A = await import("../src/auth");
    const uid = `ring-${Date.now()}`;
    await call(A.user_registerFcmToken, as(uid, { token: "new-app", jobAlerts: true }));
    await call(A.user_registerFcmToken, as(uid, { token: "old-app" }));
    let d = (await db.doc(`users/${uid}/private/devices`).get()).data()!;
    expect(d.fcmTokens.sort()).toEqual(["new-app", "old-app"]);
    expect(d.jobAlertTokens).toEqual(["new-app"]);
    await call(A.user_unregisterFcmToken, as(uid, { token: "new-app" }));
    d = (await db.doc(`users/${uid}/private/devices`).get()).data()!;
    expect(d.fcmTokens).toEqual(["old-app"]);
    expect(d.jobAlertTokens).toEqual([]);
  });
});
