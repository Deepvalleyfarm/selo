/**
 * Rider profile pictures "as captured": the sign-up selfie (private kyc/) becomes the profile photo (profiles/),
 * a photo the rider set themselves is never replaced, and what a customer sees on a parcel or an order.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
import { beforeAll, describe, expect, it } from "vitest";

let R: typeof import("../src/riderPhoto");
let db: FirebaseFirestore.Firestore;
let bucket: any;

beforeAll(async () => {
  ({ db } = await import("../src/config"));
  R = await import("../src/riderPhoto");
  bucket = (await import("firebase-admin/storage")).getStorage().bucket();
});

async function rider(uid: string, extra: Record<string, unknown> = {}, portrait = true) {
  await db.doc(`users/${uid}`).set({ role: "RIDER", fullName: "Mwila Banda", vehicle: "Car", vehicleDetails: { make: "Toyota", model: "Corolla", colour: "White", plate: "BAE 1234" }, ...extra });
  if (portrait) {
    await bucket.file(`kyc/${uid}/portrait.jpg`).save(Buffer.from(`face-${uid}`), { contentType: "image/jpeg" });
    await db.doc(`users/${uid}/private/kyc`).set({ documents: { portrait: `/kyc/${uid}/portrait.jpg`, idFront: `/kyc/${uid}/id.jpg` } });
  }
}

describe("rider photo from the captured portrait", () => {
  it("copies the portrait to the profile folder and sets it as the profile photo, once", async () => {
    const uid = `rp-${Date.now()}`;
    await rider(uid);
    const url = await R.ensureRiderPhoto(uid);
    expect(url).toMatch(/firebasestorage\.googleapis\.com\/v0\/b\/demo-selo\.appspot\.com\/o\/profiles%2F.*token=/);
    const u = (await db.doc(`users/${uid}`).get()).data()!;
    expect(u.photoUrl).toBe(url);
    expect(u.photoSource).toBe("signup_portrait");
    expect(u.photoPath).toMatch(new RegExp(`^profiles/${uid}/photo-captured-`));
    const [buf] = await bucket.file(u.photoPath).download();
    expect(buf.toString()).toBe(`face-${uid}`);
    expect(await R.ensureRiderPhoto(uid)).toBe(url); // no second copy
  });

  it("never replaces a photo the rider set, and is null without a portrait", async () => {
    const a = `rp-own-${Date.now()}`;
    await rider(a, { photoUrl: "https://example.test/mine.jpg" });
    expect(await R.ensureRiderPhoto(a)).toBe("https://example.test/mine.jpg");
    const b = `rp-none-${Date.now()}`;
    await rider(b, {}, false);
    expect(await R.ensureRiderPhoto(b)).toBeNull();
    expect((await db.doc(`users/${b}`).get()).get("photoUrl")).toBeUndefined();
  });

  it("ignores a portrait path outside the rider's own kyc folder", async () => {
    const uid = `rp-bad-${Date.now()}`;
    await rider(uid, {}, false);
    await db.doc(`users/${uid}/private/kyc`).set({ documents: { portrait: "/kyc/someone-else/portrait.jpg" } });
    expect(await R.ensureRiderPhoto(uid)).toBeNull();
  });

  it("what the customer sees: name with make and model, plate and photo", () => {
    const r = { fullName: "Mwila Banda", vehicle: "Motorbike", vehicleDetails: { make: "Honda", model: "CB125", plate: "ABZ 99" } };
    expect(R.riderShown(r, "https://p")).toEqual({ riderName: "Mwila Banda · Honda CB125", riderFullName: "Mwila Banda", riderVehicle: "Honda CB125", riderPlate: "ABZ 99", riderPhotoUrl: "https://p" });
    expect(R.riderShown({ fullName: "Ana", vehicle: "Van" }, null)).toMatchObject({ riderName: "Ana · Van", riderPlate: "", riderPhotoUrl: null });
    expect(R.riderShown({ fullName: "Ana" }, null).riderName).toBe("Ana");
  });
});

describe("back-fill for riders who signed up earlier", () => {
  it("sets the photo for riders without one and leaves the rest", async () => {
    const a = `rp-bf-a-${Date.now()}`, b = `rp-bf-b-${Date.now()}`;
    await rider(a);
    await rider(b, { photoUrl: "https://example.test/own.jpg" });
    const r = await R.backfillRiderPhotos();
    expect(r.set).toBeGreaterThanOrEqual(1);
    expect((await db.doc(`users/${a}`).get()).get("photoSource")).toBe("signup_portrait");
    expect((await db.doc(`users/${b}`).get()).get("photoUrl")).toBe("https://example.test/own.jpg");
  });
});
