/** Motion Studio pipeline (emulator) with mocked Cloudinary / Runway / downloads and the real ffmpeg render. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.OPEN_API_ENC_KEY = "it-enc-key-0123456789";
process.env.CLOUDINARY_URL = "cloudinary://123:secret@democloud";
process.env.RUNWAYML_API_SECRET = "rw-test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore; let M: typeof import("../src/motion/motion");
const dir = mkdtempSync(join(tmpdir(), "mi-"));
const ff = join(__dirname, "../node_modules/ffmpeg-static/ffmpeg");
let jpg: Buffer, mp4: Buffer;
const uploads: string[] = [], runway: any[] = [];
let runwayFails = false;

beforeAll(async () => {
  spawnSync(ff, ["-y", "-f", "lavfi", "-i", "color=c=orange:s=640x800", "-frames:v", "1", join(dir, "p.jpg")]);
  spawnSync(ff, ["-y", "-f", "lavfi", "-i", "testsrc=s=720x1280:r=24:d=5", "-f", "lavfi", "-i", "sine=d=5", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(dir, "c.mp4")]);
  jpg = readFileSync(join(dir, "p.jpg")); mp4 = readFileSync(join(dir, "c.mp4"));
  db = (await import("../src/config")).db;
  M = await import("../src/motion/motion");
  const studio = await import("../src/studio/providers"), mp = await import("../src/motion/providers");
  studio._setStudioTransport((async (url: any, init: any) => {
    const form = init.body as FormData; const pid = String(form.get("public_id")); uploads.push(pid);
    const video = String(url).includes("/video/");
    return new Response(JSON.stringify({ public_id: pid, secure_url: `https://cdn.test/${pid}.${video ? "mp4" : "jpg"}`, duration: video ? 12 : undefined }), { status: 200 });
  }) as typeof fetch);
  mp._setMotionTransport((async (url: any, init: any) => {
    const u = String(url);
    if (u.includes("runwayml.com")) {
      if (init?.method === "POST") { runway.push({ url: u, body: JSON.parse(init.body) }); return runwayFails ? new Response("{}", { status: 500 }) : new Response(JSON.stringify({ id: `task${runway.length}` }), { status: 200 }); }
      return new Response(JSON.stringify({ status: "SUCCEEDED", output: ["https://runway.test/out.mp4"] }), { status: 200 });
    }
    return new Response(u.endsWith(".mp4") ? mp4 : jpg, { status: 200, headers: { "content-type": u.endsWith(".mp4") ? "video/mp4" : "image/jpeg" } });
  }) as typeof fetch);
});

async function runToEnd(id: string) {
  for (let i = 0; i < 20; i++) {
    const s = (await db.doc(`motionJobs/${id}`).get()).data()!;
    if (["done", "failed"].includes(s.status)) return s;
    if (s.status === "waiting") await db.doc(`motionJobs/${id}`).update({ status: "queued" });
    await M._advanceMotion(id);
  }
  return (await db.doc(`motionJobs/${id}`).get()).data()!;
}

describe("Motion Studio pipeline", () => {
  it("photo + video → AI clips with camera moves and effects → rendered ad with transitions and text", async () => {
    const id = await M.startMotion({ kind: "partner", pid: "mabala-test", env: "production", externalRef: "mkt-1" },
      [{ url: "https://storage.test/p.jpg", type: "image" }, { url: "https://storage.test/c.mp4", type: "video" }],
      { aspect: "9:16", durationSec: 10, transition: "flash", effects: ["flames", "embers"], defaultCamera: "dolly_in", background: { scene: "brand_poster", colour: "#B3121F" },
        text: { brand: "Crunchy King", headline: "Crispy goodness", cta: "Order now" } }, { title: "Fried chicken" });
    const j = await runToEnd(id);
    expect(j.status, j.error).toBe("done");
    // Runway: image-to-video for the still (dolly + flames), video-to-video for the video (new background + effects)
    expect(runway.map((r) => r.url.split("/v1/")[1])).toEqual(["image_to_video", "video_to_video"]);
    expect(runway[0].body.promptText).toMatch(/dolly-in/);
    expect(runway[0].body.promptText).toMatch(/flames/);
    expect(runway[0].body.ratio).toBe("720:1280");
    expect(j.result.videoUrl).toMatch(/motion\/.+\/ad\.mp4$/);
    expect(j.result.generativeShots).toBe(2);
    // Gemini isn't configured in tests: brief and background change are skipped with a note, not a failure.
    expect(j.notes.join(" ")).toMatch(/brief skipped|background change skipped/);
    const view = M.motionView(id, j);
    expect(view).toMatchObject({ status: "ready", progress: 100, externalRef: "mkt-1" });
    expect((await db.collection("openEvents").where("subject", "==", id).get()).docs.map((d) => d.get("type"))).toContain("media.video.ready");
  }, 240_000);

  it("Runway down → the ad is still made with emulated camera moves", async () => {
    runwayFails = true;
    const id = await M.startMotion({ kind: "partner", pid: "mabala-test", env: "production" }, [{ url: "https://storage.test/p.jpg", type: "image" }],
      { durationSec: 6, defaultCamera: "arc_left", effects: ["smoke"], text: { headline: "Fresh" } });
    const j = await runToEnd(id);
    runwayFails = false;
    expect(j.status, j.error).toBe("done");
    expect(j.result.generativeShots).toBe(0);
    expect(j.notes.join(" ")).toMatch(/camera move added in the edit/);
  }, 240_000);

  it("sandbox partners get a sample without paid providers; invalid requests and daily caps are refused", async () => {
    const before = runway.length;
    const id = await M.startMotion({ kind: "partner", pid: "mabala-test", env: "sandbox" }, [{ url: "https://storage.test/p.jpg", type: "image" }], {});
    const j = await runToEnd(id);
    expect(j.result.sample).toBe(true);
    expect(runway.length).toBe(before);
    await expect(M.startMotion({ kind: "partner", pid: "x" }, [], {})).rejects.toThrow(/at least one/);
    await db.doc("platformConfig/default").set({ motionMaxJobsPerSellerPerDay: 1 }, { merge: true });
    await M.startMotion({ kind: "seller", uid: "s1" }, [{ url: "https://storage.test/p.jpg", type: "image" }], {});
    await expect(M.startMotion({ kind: "seller", uid: "s1" }, [{ url: "https://storage.test/p.jpg", type: "image" }], {})).rejects.toThrow(/limit/);
    await db.doc("platformConfig/default").set({ motionMaxJobsPerSellerPerDay: 5 }, { merge: true });
  }, 60_000);
});
