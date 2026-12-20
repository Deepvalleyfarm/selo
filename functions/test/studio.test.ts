import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { categoryFraming, withFraming, cleanScript, cloudinarySignature, FRAMING_RULE, layerId, overlayText, photoTransformation, planSteps, posterTransformation, reframeUrl, videoTransformation, wordsToVtt } from "../src/studio/edit";
import { _setStudioTransport, cloudinaryUpload, runwayStart, transcribe, voiceover } from "../src/studio/providers";

const all = { voiceover: true, runway: true, captions: true, backgroundRemoval: false };
describe("studio plan", () => {
  it("edits videos (no generative video) and animates photo-only listings", () => {
    expect(planSteps("video", all)).toEqual(["upload", "transcribe", "script", "voiceover", "render"]);
    expect(planSteps("photo", all)).toEqual(["upload", "script", "animate", "voiceover", "render"]);
    expect(planSteps("photo", { ...all, runway: false })).toEqual(["upload", "script", "render"]);
  });
});

describe("Cloudinary edit recipe", () => {
  it("signs sorted params with the secret (sha1), skipping file/api_key", () => {
    const sig = cloudinarySignature({ timestamp: 1315060510, public_id: "sample", file: "x", api_key: "1" }, "abcd");
    expect(sig).toBe(createHash("sha1").update("public_id=sample&timestamp=1315060510abcd").digest("hex"));
  });
  it("escapes overlay text and layer ids", () => {
    expect(overlayText("Tomatoes, 5 kg / bag")).toBe("Tomatoes%252C%205%20kg%20%252F%20bag");
    expect(layerId("studio/abc/voice")).toBe("studio:abc:voice");
  });
  it("vertical branded edit with voiceover and captions", () => {
    const t = videoTransformation({ headline: "Fresh Chongwe Tomatoes", priceText: "K 85.00", voicePublicId: "studio/l1/voice", captionsPublicId: "studio/l1/captions.vtt" });
    expect(t.startsWith("c_pad,b_blurred:400:15,w_1080,h_1920/du_30/e_deshake/")).toBe(true); // whole video, never cropped
    expect(t).toContain("e_volume:-75/l_audio:studio:l1:voice/fl_layer_apply");
    expect(t).toContain("l_subtitles:arial_44_bold:studio:l1:captions.vtt");
    expect(t).toContain("l_text:Arial_72_heavy:K%2085.00");
    expect(t.endsWith("q_auto,vc_auto")).toBe(true);
  });
  it("photo enhancement recipe", () => {
    expect(photoTransformation()).toBe("c_limit,w_1600,h_1600/e_improve/e_sharpen:60/f_auto,q_auto"); // own framing, never enlarged
    expect(photoTransformation({ backgroundRemoval: true })).toMatch(/^e_background_removal\/b_white\//);
  });
});

describe("captions and script", () => {
  it("builds WebVTT cues from Deepgram words", () => {
    const vtt = wordsToVtt([{ word: "fresh", punctuated_word: "Fresh", start: 0.1, end: 0.4 }, { word: "tomatoes", start: 0.5, end: 1.0 }, { word: "today", punctuated_word: "today.", start: 4.2, end: 4.6 }]);
    expect(vtt).toBe("WEBVTT\n\n00:00:00.100 --> 00:00:01.000\nFresh tomatoes\n\n00:00:04.200 --> 00:00:04.600\ntoday.\n");
  });
  it("cleans the Gemini brief (length limits, safe fallbacks)", () => {
    const s = cleanScript({ headline: "x".repeat(80), voiceover: Array(80).fill("word").join(" "), hashtags: ["fresh", "#lusaka"] }, "Tomatoes");
    expect(s.headline).toHaveLength(40); expect(s.voiceover.split(" ")).toHaveLength(45); expect(s.hashtags).toEqual(["#fresh", "#lusaka"]);
    expect(cleanScript({}, "Tomatoes").runwayPrompt).toMatch(/stays exactly as shown/);
  });
});

describe("providers (mocked HTTP)", () => {
  const calls: { url: string; init: any }[] = [];
  const mock = (body: unknown, status = 200, raw?: ArrayBuffer) => _setStudioTransport((async (url: any, init: any) => { calls.push({ url: String(url), init });
    return raw ? new Response(raw, { status }) : new Response(JSON.stringify(body), { status }); }) as typeof fetch);
  it("Cloudinary signed upload", async () => {
    process.env.CLOUDINARY_URL = "cloudinary://111:sekret@democloud"; mock({ public_id: "studio/l1/source", secure_url: "https://res.cloudinary.com/x.mp4" });
    const r = await cloudinaryUpload("https://example.test/v.mp4", { publicId: "studio/l1/source", resourceType: "video" });
    expect(r.publicId).toBe("studio/l1/source"); expect(calls.at(-1)!.url).toBe("https://api.cloudinary.com/v1_1/democloud/video/upload");
    const f = calls.at(-1)!.init.body as FormData; expect(f.get("api_key")).toBe("111"); expect(String(f.get("signature"))).toMatch(/^[0-9a-f]{40}$/);
  });
  it("Deepgram nova-3 with Token auth", async () => {
    process.env.DEEPGRAM_API_KEY = "dg"; mock({ results: { channels: [{ detected_language: "en", alternatives: [{ transcript: "fresh tomatoes", words: [] }] }] } });
    expect((await transcribe("https://example.test/v.mp4"))?.transcript).toBe("fresh tomatoes");
    expect(calls.at(-1)!.url).toContain("model=nova-3"); expect(calls.at(-1)!.init.headers.Authorization).toBe("Token dg");
  });
  it("ElevenLabs multilingual v2", async () => {
    process.env.ELEVENLABS_API_KEY = "el"; mock(null, 200, new Uint8Array([73, 68, 51]).buffer);
    expect((await voiceover("Hello")).length).toBe(3);
    expect(calls.at(-1)!.init.headers["xi-api-key"]).toBe("el"); expect(JSON.parse(calls.at(-1)!.init.body).model_id).toBe("eleven_multilingual_v2");
  });
  it("Runway image-to-video gen4.5, vertical 5 s", async () => {
    process.env.RUNWAYML_API_SECRET = "rw"; mock({ id: "task-1" });
    expect(await runwayStart("https://img.test/p.jpg", "slow push-in")).toBe("task-1");
    const b = JSON.parse(calls.at(-1)!.init.body); expect(b).toMatchObject({ model: "gen4.5", ratio: "720:1280", duration: 5 });
    expect(calls.at(-1)!.init.headers["X-Runway-Version"]).toBe("2024-11-06");
  });
});

import { sanitizeStudioEdit } from "../src/studio/edit";
describe("Phase 3: studio edit summary and chosen background", () => {
  it("colour background → Cloudinary cut-out onto that colour", () => {
    expect(photoTransformation({ backgroundRemoval: true, background: { kind: "color", id: "red", hex: "C8102E" } })).toMatch(/^e_background_removal\/b_rgb:C8102E\//);
  });
  it("blur or scene was composited on the phone → server keeps it", () => {
    expect(photoTransformation({ backgroundRemoval: true, background: { kind: "scene", id: "ocean", hex: null } })).not.toContain("e_background_removal");
    expect(photoTransformation({ backgroundRemoval: true, background: { kind: "blur", id: "blur", hex: null } })).not.toContain("e_background_removal");
    expect(photoTransformation({ backgroundRemoval: false, background: { kind: "color", id: "red", hex: "C8102E" } })).not.toContain("e_background_removal");
  });
  it("sanitises the app's summary", () => {
    expect(sanitizeStudioEdit(null)).toBeNull();
    const s = sanitizeStudioEdit({ clips: 99, totalMs: 45_000.4, speeds: [0.3, 7, 2], look: "Vivid<script>", transition: "spin",
      overlays: ["price", "badge:percent_off", "<b>"], background: { kind: "color", id: "red", hex: "zzz" } })!;
    expect(s).toEqual({ clips: 10, totalMs: 45_000, speeds: [0.3, 2], look: "vividscript", transition: "none", overlays: ["price", "badge:percent_off", "b"],
      background: { kind: "color", id: "red", hex: null } });
    expect(sanitizeStudioEdit({ background: { kind: "paint" } })!.background).toBeNull();
  });
});

import { alphaCoverage, alphaSampleArgs, maskUsable, replicateOutputUrl, scenePng, VIDEO_SCENES, videoBackgroundArgs, videoBackgroundSupported } from "../src/studio/edit";
import { inflateSync } from "node:zlib";
describe("video backgrounds on the server", () => {
  it("adds the background step right after upload, only when asked", () => {
    const f = { voiceover: true, runway: true, captions: true, backgroundRemoval: false };
    expect(planSteps("video", { ...f, videoBackground: true })).toEqual(["upload", "background", "transcribe", "script", "voiceover", "render"]);
    expect(planSteps("video", f)).not.toContain("background");
    expect(planSteps("photo", { ...f, videoBackground: true })).not.toContain("background");
  });
  it("knows which backgrounds video supports", () => {
    expect(videoBackgroundSupported({ kind: "color", id: "red", hex: "C8102E" })).toBe(true);
    expect(videoBackgroundSupported({ kind: "color", id: "red", hex: null })).toBe(false);
    expect(videoBackgroundSupported({ kind: "scene", id: "ocean", hex: null })).toBe(true);
    expect(videoBackgroundSupported({ kind: "scene", id: "moon", hex: null })).toBe(false);
    expect(videoBackgroundSupported({ kind: "blur", id: "blur", hex: null })).toBe(true);
    expect(videoBackgroundSupported(null)).toBe(false);
    expect(Object.keys(VIDEO_SCENES)).toHaveLength(12);
  });
  it("draws a scene as a valid 1080×1920 gradient PNG", () => {
    const png = scenePng("sunset");
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.readUInt32BE(16)).toBe(1080); expect(png.readUInt32BE(20)).toBe(1920);
    const small = scenePng("studio", 4, 10);
    const idatLen = small.readUInt32BE(33); const raw = inflateSync(small.subarray(41, 41 + idatLen));
    expect(raw.length).toBe((4 * 3 + 1) * 10);
    expect([raw[1], raw[2], raw[3]]).toEqual([255, 255, 255]);                // top colour
    const last = 9 * 13; expect(raw[last + 1]).toBeLessThan(0xe3);            // bottom row darkened by the floor band
    expect(() => scenePng("nope")).toThrow();
  });
  it("builds ffmpeg composites that keep the seller's sound", () => {
    const p = { source: "s.mp4", cutout: "c.webm", scene: "sc.png", out: "o.mp4" };
    const colour = videoBackgroundArgs({ kind: "color", id: "red", hex: "C8102E" }, p).join(" ");
    expect(colour).toContain("color=0xC8102E:t=fill"); expect(colour).toContain("-c:v libvpx-vp9 -i c.webm"); expect(colour).toContain("-map 0:a?");
    expect(colour).not.toContain("sc.png");
    expect(videoBackgroundArgs({ kind: "blur", id: "blur", hex: null }, p).join(" ")).toContain("boxblur");
    const scene = videoBackgroundArgs({ kind: "scene", id: "ocean", hex: null }, p);
    expect(scene.join(" ")).toContain("-loop 1 -i sc.png"); expect(scene.at(-1)).toBe("o.mp4");
    expect(alphaSampleArgs("c.webm", 3).join(" ")).toContain("alphaextract");
  });
  it("rejects masks that missed the product or found no background", () => {
    expect(alphaCoverage(new Uint8Array([255, 255, 0, 0]))).toBe(0.5);
    expect(maskUsable(alphaCoverage(new Uint8Array(100).fill(255)))).toBe(false);
    expect(maskUsable(alphaCoverage(new Uint8Array(100)))).toBe(false);
    expect(maskUsable(0.4)).toBe(true);
  });
  it("reads Replicate output in any shape", () => {
    expect(replicateOutputUrl("https://r/x.webm")).toBe("https://r/x.webm");
    expect(replicateOutputUrl(["https://r/y.webm"])).toBe("https://r/y.webm");
    expect(replicateOutputUrl({ video: "https://r/z.webm" })).toBe("https://r/z.webm");
    expect(replicateOutputUrl("not a url")).toBeNull(); expect(replicateOutputUrl(null)).toBeNull();
  });
});

import { videoBgPrediction, videoBgStart } from "../src/studio/providers";
describe("Replicate video background calls", () => {
  it("asks for a transparent VP9 cut-out and reads the prediction", async () => {
    process.env.REPLICATE_API_TOKEN = "r8_test";
    const seen: { url: string; init: any }[] = [];
    _setStudioTransport((async (url: any, init: any) => { seen.push({ url: String(url), init });
      return new Response(JSON.stringify(init.method === "POST" ? { id: "pred1" } : { status: "succeeded", output: "https://r/o.webm" }), { status: 200 }); }) as any);
    expect(await videoBgStart("https://cdn/v.mp4")).toBe("pred1");
    expect(seen[0].url).toBe("https://api.replicate.com/v1/models/bria/video-remove-background/predictions");
    expect(JSON.parse(seen[0].init.body).input).toEqual({ video: "https://cdn/v.mp4", background_color: "Transparent", output_container_and_codec: "webm_vp9", preserve_audio: false });
    expect(seen[0].init.headers.Authorization).toBe("Bearer r8_test");
    expect(await videoBgPrediction("pred1")).toMatchObject({ status: "succeeded", output: "https://r/o.webm" });
    delete process.env.REPLICATE_API_TOKEN;
  });
});

describe("framing: nothing is cropped or zoomed in", () => {
  it("no Studio transformation crops", () => {
    for (const t of [photoTransformation(), photoTransformation({ backgroundRemoval: true }), videoTransformation({ headline: "x" }), posterTransformation])
      expect(t).not.toMatch(/(^|[\/,])(c_fill|c_crop|c_auto|c_thumb|g_auto)\b/);
  });
  it("old cropped Studio URLs are rewritten to the full picture, other URLs untouched", () => {
    const old = "https://res.cloudinary.com/demo/image/upload/e_background_removal/b_white/c_auto,g_auto,w_1080,h_1080/e_improve/e_sharpen:60/f_auto,q_auto/studio/l1/photo-1";
    expect(reframeUrl(old)).toBe("https://res.cloudinary.com/demo/image/upload/e_background_removal/b_white/c_limit,w_1600,h_1600/e_improve/e_sharpen:60/f_auto,q_auto/studio/l1/photo-1");
    expect(reframeUrl("https://res.cloudinary.com/demo/video/upload/c_fill,g_auto,w_1080,h_1920/du_30/studio/l1/source.mp4")).toContain("c_pad,b_blurred:400:15,w_1080,h_1920/du_30");
    expect(reframeUrl(reframeUrl(old))).toBe(reframeUrl(old)); // idempotent
    expect(reframeUrl("https://firebasestorage.googleapis.com/x/c_auto,g_auto,w_1080,h_1080.jpg")).toContain("c_auto"); // not ours
  });
  it("the generative prompt always carries the framing rule", () => {
    expect(cleanScript({ runwayPrompt: "fast push-in on the shoe" }, "Shoe").runwayPrompt).toContain(FRAMING_RULE);
    expect(cleanScript({}, "Shoe").runwayPrompt).toContain(FRAMING_RULE);
  });
});

describe("category framing (PRD §7)", () => {
  it("names what must stay in frame for each kind of item", () => {
    expect(categoryFraming("Fashion", "Leather boots")).toMatch(/sole and heel/);
    expect(categoryFraming("Fashion", "Summer dress")).toMatch(/sleeves and hem/);
    expect(categoryFraming("Vehicles", "Toyota Hilux")).toMatch(/bumpers, wheels and roof/);
    expect(categoryFraming("Property", "3-bed house")).toMatch(/architectural/);
    expect(categoryFraming("Fast food", "Burger")).toMatch(/complete dish/);
    expect(withFraming("Slow drift.", "Vehicles", "Hilux")).toContain(FRAMING_RULE);
    expect(withFraming("Slow drift.", "Vehicles", "Hilux")).toMatch(/bumpers/);
  });
});
