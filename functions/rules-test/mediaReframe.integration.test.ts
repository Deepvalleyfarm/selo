/** Framing fix for old Listing Studio media on the emulator: dry run, apply (reversible, idempotent), rollback. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let M: typeof import("../src/media/reframe");
const T = Date.now().toString(36);
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const admin = (data: Record<string, unknown>, role = "super_admin") => ({ data, auth: { uid: `adm-${T}`, token: { admin: role, email: "ops@example.test" } }, rawRequest: {} });
const CL = "https://res.cloudinary.com/demo";
const oldPhoto = `${CL}/image/upload/c_auto,g_auto,w_1080,h_1080/e_improve/e_sharpen:60/f_auto,q_auto/studio/${T}/photo-1`;
const oldVideo = `${CL}/video/upload/c_fill,g_auto,w_1080,h_1920/du_30/e_deshake/q_auto,vc_auto/studio/${T}/source.mp4`;
const oldPoster = `${CL}/video/upload/so_auto,c_fill,g_auto,w_1080,h_1920/e_improve/f_jpg,q_auto/studio/${T}/source.jpg`;
let id = "", plain = "";

/** Runs the callable over every page of listings and adds up the counts. */
async function run(mode: string, role = "super_admin") {
  let after: string | null = null, changed = 0;
  do { const r: any = await call(M.admin_media_reframe, admin({ mode, after, limit: 400 }, role)); changed += r.changed; after = r.next; } while (after);
  return changed;
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  M = await import("../src/media/reframe");
  id = (await db.collection("listings").add({ title: `Studio shoe ${T}`, status: "live", mediaType: "video", videoUrl: oldVideo, thumbUrl: oldPoster, photoUrls: [oldPhoto],
    studio: { applied: true, videoUrl: oldVideo, posterUrl: oldPoster, photoUrls: [oldPhoto] }, originalMedia: { videoUrl: "https://firebasestorage.googleapis.com/o/v.mp4" } })).id;
  plain = (await db.collection("listings").add({ title: `Plain ${T}`, status: "live", photoUrls: ["https://firebasestorage.googleapis.com/o/p.jpg"] })).id;
});

describe("admin_media_reframe", () => {
  it("only a Super Admin can run it", async () => {
    await expect(call(M.admin_media_reframe, admin({ mode: "apply" }, "operations"))).rejects.toThrow(/role/);
  });
  it("dry run reports but changes nothing; apply rewrites only the crop and keeps the old URLs; a second apply does nothing", async () => {
    expect(await run("dry")).toBeGreaterThanOrEqual(1);
    expect((await db.doc(`listings/${id}`).get()).get("videoUrl")).toBe(oldVideo);
    expect(await run("apply")).toBeGreaterThanOrEqual(1);
    const l = (await db.doc(`listings/${id}`).get()).data()!;
    expect(l.videoUrl).toContain("c_pad,b_blurred:400:15,w_1080,h_1920/du_30");
    expect(l.thumbUrl).toContain("so_auto,c_pad,b_blurred:400:15,w_1080,h_1920");
    expect(l.photoUrls[0]).toContain("c_limit,w_1600,h_1600/e_improve");
    expect(l.studio.videoUrl).toBe(l.videoUrl); expect(l.studio.photoUrls).toEqual(l.photoUrls);
    expect(l.photoUrls[0].endsWith(`studio/${T}/photo-1`)).toBe(true); // same stored original
    expect(l.mediaReframe.before.videoUrl).toBe(oldVideo);
    expect(l.originalMedia.videoUrl).toBe("https://firebasestorage.googleapis.com/o/v.mp4"); // seller's upload untouched
    expect((await db.doc(`listings/${plain}`).get()).get("mediaReframe")).toBeUndefined();
    const again = (await db.doc(`listings/${id}`).get()).data()!;
    await run("apply");
    expect((await db.doc(`listings/${id}`).get()).get("videoUrl")).toBe(again.videoUrl);
    expect((await db.collection("auditLogs").where("action", "==", "media.reframe.apply").get()).size).toBeGreaterThanOrEqual(1);
  });
  it("rollback restores the exact previous URLs", async () => {
    await run("rollback");
    const l = (await db.doc(`listings/${id}`).get()).data()!;
    expect(l.videoUrl).toBe(oldVideo); expect(l.thumbUrl).toBe(oldPoster); expect(l.photoUrls).toEqual([oldPhoto]);
    expect(l.studio.videoUrl).toBe(oldVideo); expect(l.studio.posterUrl).toBe(oldPoster);
    expect(l.mediaReframe).toBeUndefined();
  });
});
