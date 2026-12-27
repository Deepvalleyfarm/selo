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
    return new Response(JSON.stringify({ public_id: pid, secure_url: `https://res.cloudinary.com/democloud/${video ? "video" : "image"}/upload/${pid}.${video ? "mp4" : "jpg"}`, duration: video ? 12 : undefined }), { status: 200 });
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
    // Gemini isn't configured in tests: brief and background change quietly fall back — no provider errors shown to users.
    expect(j.notes).toEqual([]);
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
    expect(j.notes.join(" ")).not.toMatch(/HTTP|credits|quota|error/i);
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

describe("Ad Studio: colour and size previews for fashion, and picking a still before video", () => {
  const SELLER = "cw-seller";
  const req = (uid: string, data: any) => ({ auth: { uid, token: { role: "SELLER" } }, data }) as any;
  let A: typeof import("../src/fashion/previewApi").ADS_FNS;

  beforeAll(async () => {
    A = (await import("../src/fashion/previewApi")).ADS_FNS;
    const mp = await import("../src/motion/providers");
    mp._setRestyleImage(async (_img, prompt) => ({ data: Buffer.from(prompt.slice(0, 40)), type: "image/png" }));
    await db.doc("platformConfig/fashion").set({ enabled: true }, { merge: true });
    await db.doc("listings/cw-dress").set({ sellerUid: SELLER, status: "live", title: "Wrap dress", photoUrls: ["https://storage.test/p.jpg"], videoUrl: "https://storage.test/c.mp4",
      fashion: { audience: "women", productType: "wrap dress", sizeChart: [{ size: "M", measurements: { Chest: "96" } }, { size: "L", measurements: { Chest: "101" } }] },
      variants: ["Red", "Blue"].flatMap((c) => ["M", "L"].map((s) => ({ id: `${c}_${s}`, colour: c, sizeSystem: "alpha", size: s, sku: "", priceNgwee: null, stock: 3 }))) });
    await db.doc("listings/cw-kids").set({ sellerUid: SELLER, status: "live", title: "Kids tee", photoUrls: ["https://storage.test/p.jpg"], fashion: { audience: "children" } });
  });

  it("recolours the photo and video into the chosen colours; nothing reaches buyers until the seller approves", async () => {
    const before = runway.length;
    await expect(A.colourways_start(req(SELLER, { listingId: "cw-dress", colours: ["Green"] }))).rejects.toThrow(/isn't one of this product's colours/);
    await expect(A.colourways_start(req("someone-else", { listingId: "cw-dress", colours: ["Blue"] }))).rejects.toThrow(/not found/i);
    const { jobId } = await A.colourways_start(req(SELLER, { listingId: "cw-dress", colours: ["Blue"], video: true })) as any;
    const j = await runToEnd(jobId);
    expect(j.status, j.internalError).toBe("done");
    const calls = runway.slice(before);
    expect(calls.map((c) => c.url.split("/v1/")[1])).toEqual(["video_to_video"]);
    expect(calls[0].body.promptText).toMatch(/only the colour of the wrap dress changed to Blue \(#1E5AA8\)/);
    expect(j.results.blue).toMatchObject({ status: "ready", imageUrl: expect.stringMatching(/colourway\/.+\/blue\.jpg$/), videoUrl: expect.stringMatching(/blue_video\.mp4$/) });
    // Not on the listing yet
    expect((await db.doc("listings/cw-dress").get()).get("variantMedia")).toBeUndefined();
    const st = await A.colourways_status(req(SELLER, { jobId })) as any;
    expect(st).toMatchObject({ status: "ready", colours: [expect.objectContaining({ colour: "Blue", status: "ready" })] });
    await A.variantMedia_approve(req(SELLER, { jobId, colour: "Blue" }));
    const vm = (await db.doc("listings/cw-dress").get()).get("variantMedia.blue");
    expect(vm.images).toEqual([expect.objectContaining({ source: "AI" })]);
    expect(vm.video).toMatchObject({ source: "AI" });
    expect((await db.collection("listings/cw-dress/aiLog").where("kind", "==", "colour_preview_approved").get()).size).toBe(1);
    const g = await A.fashionPreview_get(req(SELLER, { listingId: "cw-dress" })) as any;
    expect(g).toMatchObject({ colours: ["Red", "Blue"], sizes: ["M", "L"], hasPhoto: true, hasVideo: true });
    expect(g.jobs[0].id).toBe(jobId);
  }, 240_000);

  it("the seller says which size the photos show; the buyer's comparison uses the chart", async () => {
    await expect(A.fit_save(req(SELLER, { listingId: "cw-dress", shownSize: "XXL" }))).rejects.toThrow(/product's sizes/);
    await A.fit_save(req(SELLER, { listingId: "cw-dress", shownSize: "M" }));
    const l = (await db.doc("listings/cw-dress").get()).data()!;
    const { buyerPreview } = await import("../src/fashion/preview");
    const p = buyerPreview(l as any, "Blue", "L", ["M", "L"]);
    expect(p.aiColour).toBe(true);
    expect(p.fit?.label).toBe("Size L · one size up from the M in the photos · 5 cm more at the chest");
    await A.variantMedia_remove(req(SELLER, { listingId: "cw-dress", colour: "Blue", what: "video" }));
    expect((await db.doc("listings/cw-dress").get()).get("variantMedia.blue.video")).toBeNull();
  });

  it("several stills to pick from: the job waits for the seller's pick, then makes video from it", async () => {
    const id = await M.startMotion({ kind: "seller", uid: SELLER }, [{ url: "https://storage.test/p.jpg", type: "image" }],
      { durationSec: 6, background: { scene: "white_studio" }, variations: 2, pickFirst: true, capture: "phone_ugc" }, { listingId: "cw-dress", title: "Wrap dress" });
    let j = await runToEnd(id);
    expect(j.status).toBe("awaiting_pick");
    expect(M.motionView(id, j).status).toBe("choose");
    expect(j.shots[0].styledOptions).toHaveLength(2);
    await expect(A.motion_pick(req("someone-else", { jobId: id, picks: [{ shot: 0, option: 1 }] }))).rejects.toThrow(/not found/i);
    await expect(A.motion_pick(req(SELLER, { jobId: id, picks: [{ shot: 0, option: 5 }] }))).rejects.toThrow(/Choose one of the pictures/);
    await A.motion_pick(req(SELLER, { jobId: id, picks: [{ shot: 0, option: 1 }] }));
    j = await runToEnd(id);
    expect(j.status, j.internalError).toBe("done");
    expect(j.shots[0].styledUrl).toBe(j.shots[0].styledOptions[1]);
    expect(runway.at(-1).body.promptImage).toBe(j.shots[0].styledOptions[1]);
  }, 240_000);

  it("worn-by-a-model shots are refused for children's clothing", async () => {
    await expect(M.startMotion({ kind: "seller", uid: SELLER }, [{ url: "https://storage.test/p.jpg", type: "image" }],
      { background: { scene: "on_model_woman" } }, { listingId: "cw-kids", title: "Kids tee" })).rejects.toThrow(/adult clothing/);
  });
});
