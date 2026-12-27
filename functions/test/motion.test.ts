import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { safeMove, fitGraph, catalogue, cleanOptions, colourName, dt, motionPrompt, planShots, renderArgs, renderLength, restylePrompt, runwaySeconds, type Source } from "../src/motion/core";

const img: Source = { url: "https://x.test/a.jpg", type: "image" }, vid: Source = { url: "https://x.test/v.mp4", type: "video" };

describe("motion options", () => {
  it("validates and fills defaults; unknown values fall back", () => {
    const { options, problems } = cleanOptions({ aspect: "4:3", transition: "nope", effects: ["flames", "bogus", "embers"], durationSec: 99, text: { headline: "x".repeat(80), brandColour: "zzz" } }, [img]);
    expect(problems).toEqual([]);
    expect(options.aspect).toBe("9:16");
    expect(options.transition).toBe("flash");
    expect(options.effects).toEqual(["flames", "embers"]);
    expect(options.durationSec).toBe(30);
    expect(options.text.headline).toHaveLength(40);
    expect(options.text.brandColour).toBe("#F59E0B");
    expect(options.shots).toHaveLength(1);
  });
  it("requires media and a description for a custom background", () => {
    expect(cleanOptions({}, []).problems.join()).toMatch(/at least one/);
    expect(cleanOptions({ background: { scene: "custom", custom: "" } }, [img]).problems.join()).toMatch(/Describe/);
  });
  it("catalogue lists every choice", () => {
    const c = catalogue();
    expect(c.cameraMoves.map((x) => x.id)).toEqual(expect.arrayContaining(["dolly_in", "arc_left", "orbit", "crane_up"]));
    expect(c.effects.map((x) => x.id)).toEqual(expect.arrayContaining(["flames", "embers", "smoke", "splash"]));
    expect(c.transitions.length).toBeGreaterThan(10);
  });
});

describe("prompts and plan", () => {
  const { options } = cleanOptions({ background: { scene: "brand_poster", colour: "#B3121F" }, effects: ["flames", "embers"], defaultCamera: "dolly_in", lifestyle: true }, [img, vid]);
  it("motion prompt has the camera move, effects, scene and product fidelity", () => {
    const p = motionPrompt({ camera: "arc_left", effects: ["flames"], sceneText: "a red poster", lifestyle: false }, options, { product: "fried chicken drumstick" });
    expect(p).toMatch(/fried chicken drumstick/);
    expect(p).toMatch(/arcs smoothly around/);
    expect(p).toMatch(/flames/);
    expect(p).toMatch(/Keep the product identical/);
    expect(p.length).toBeLessThanOrEqual(950);
  });
  it("colour names and restyle prompt", () => {
    expect(colourName("#B3121F")).toBe("deep red");
    expect(colourName("#FFFFFF")).toBe("white");
    expect(restylePrompt({ sceneText: "a marble surface", lifestyle: false })).toMatch(/pixel-faithful/);
  });
  it("plans shots: stills animated, videos restyled only when asked, AI lifestyle shots added, times fit the length", () => {
    const plan = planShots(options, [img, vid], { lifestyleScenes: ["family dinner table"] });
    expect(plan[0]).toMatchObject({ sourceType: "image", generate: "image_to_video", restyle: true });
    expect(plan[1]).toMatchObject({ sourceType: "video", generate: "video_to_video" });
    expect(plan.some((s) => s.lifestyle)).toBe(true);
    const len = renderLength(plan.map((s) => s.seconds), options.transition, options.endCard);
    expect(Math.abs(len - options.durationSec)).toBeLessThanOrEqual(1.5);
    const plain = planShots({ ...options, background: { ...options.background, scene: "original" }, effects: [], shots: [{ source: 1, camera: "static", effects: [], scene: "original" }], lifestyle: false }, [img, vid]);
    expect(plain[0].generate).toBe("none");
    expect(planShots({ ...options, generative: false }, [img])[0].generate).toBe("none");
    expect(runwaySeconds(4)).toBe(5); expect(runwaySeconds(8)).toBe(10);
  });
  it("escapes text for drawtext", () => {
    expect(dt("50% off: K10, today's")).toBe("50\\% off\\: K10\\, today’s");
  });
});

describe("render graph", () => {
  const { options } = cleanOptions({ transition: "whip", look: "cinematic", text: { brand: "Crunchy King", headline: "Crispy goodness", cta: "Order now", price: "K45" } }, [img, img]);
  const inputs = [{ path: "a.jpg", kind: "still" as const, camera: "dolly_in", seconds: 4, hasAudio: false }, { path: "b.jpg", kind: "still" as const, camera: "arc_left", seconds: 4, hasAudio: false }];
  it("chains xfade transitions with correct offsets and draws the text", () => {
    const a = renderArgs(inputs, options, { out: "o.mp4", font: { bold: "B.ttf", regular: "R.ttf" } });
    const g = a[a.indexOf("-filter_complex") + 1];
    expect(g).toMatch(/xfade=transition=smoothleft:duration=0.35:offset=3.65/);
    expect(g).toMatch(/zoompan/);
    expect(g).toMatch(/CRISPY GOODNESS/);
    expect(a).toContain("-an");
  });
  const ff = spawnSync("ffmpeg", ["-version"]).status === 0;
  const font = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
  it.runIf(ff && existsSync(font))("renders a real MP4 of the planned length", () => {
    const dir = mkdtempSync(join(tmpdir(), "mt-"));
    try {
      const p = join(dir, "p.png");
      spawnSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=orange:s=600x800", "-frames:v", "1", p]);
      const out = join(dir, "o.mp4");
      const r = spawnSync("ffmpeg", renderArgs(inputs.map((i) => ({ ...i, path: p })), { ...options, aspect: "1:1" }, { out, font: { bold: font, regular: font } }), { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      const d = Number(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], { encoding: "utf8" }).stdout);
      expect(Math.abs(d - renderLength([4, 4], "whip", true))).toBeLessThan(0.2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);
});

describe("motion framing", () => {
  it("camera moves are capped so the product stays in frame", () => {
    const m = safeMove({ z0: 1, z1: 1.45, dx: 0.16, dy: -0.2 });
    expect(Math.max(m.z0, m.z1)).toBeLessThanOrEqual(1.1 + 1e-9);
    expect(Math.abs(m.dx)).toBeLessThanOrEqual(0.04); expect(Math.abs(m.dy)).toBeLessThanOrEqual(0.04);
    expect(safeMove({ z0: 1, z1: 1.05, dx: 0, dy: 0 })).toEqual({ z0: 1, z1: 1.05, dx: 0, dy: 0 });
  });
  it("inputs are fitted over a blurred copy, never cropped to fill", () => {
    const g = fitGraph(0, 1080, 1920, true);
    expect(g).toContain("force_original_aspect_ratio=decrease"); // the product: fitted
    expect(g).toContain("boxblur"); // only the backdrop fills the frame
  });
});

describe("Ad Studio realism options", () => {
  it("capture style, lighting and variations are validated; a pick pause needs more than one variation and AI video", async () => {
    const { cleanOptions } = await import("../src/motion/core");
    const src = [{ url: "https://x/p.jpg", type: "image" as const }];
    const a = cleanOptions({ capture: "phone_ugc", lighting: "golden_hour", variations: 9, pickFirst: true }, src).options;
    expect(a).toMatchObject({ capture: "phone_ugc", lighting: "golden_hour", variations: 3, pickFirst: true });
    const b = cleanOptions({ capture: "nonsense", lighting: "x", variations: 0, pickFirst: true }, src).options;
    expect(b).toMatchObject({ capture: "studio", lighting: "auto", variations: 1, pickFirst: false });
    expect(cleanOptions({ variations: 2, pickFirst: true, generative: false }, src).options.pickFirst).toBe(false);
  });

  it("restyle prompts follow the five things and keep the product exact; on-model shots are adults and keep the garment", async () => {
    const { cleanOptions, planShots } = await import("../src/motion/core");
    const src = [{ url: "https://x/p.jpg", type: "image" as const }];
    const o = cleanOptions({ background: { scene: "on_model_woman" }, capture: "editorial", lighting: "soft_window" }, src).options;
    const [s] = planShots(o, src, { product: "green wrap dress" });
    expect(s.restyle).toBe(true);
    expect(s.restylePrompt).toMatch(/^The green wrap dress from the attached photo, reproduced exactly, worn by an adult woman model/);
    expect(s.restylePrompt).toMatch(/Light: soft, warm daylight through a window on the left/);
    expect(s.restylePrompt).toMatch(/The look: a fashion magazine editorial photo/);
    expect(s.restylePrompt).toMatch(/exact colour, fabric texture, cut, length, print and trims; plain, with no added logos or writing/);
    expect(s.motionPrompt).toMatch(/An adult woman model wearing green wrap dress/);
    expect(s.motionPrompt).toMatch(/slow, confident editorial camera/);
    expect(s.motionPrompt.length).toBeLessThanOrEqual(950);
    const ugc = planShots(cleanOptions({ background: { scene: "kitchen" }, capture: "phone_ugc" }, src).options, src, { product: "blender" })[0];
    expect(ugc.restylePrompt).toMatch(/like a happy customer took it/);
    expect(ugc.motionPrompt).toMatch(/handheld phone footage with small natural shakes/);
  });

  it("the catalogue lists the new options", async () => {
    const { catalogue } = await import("../src/motion/core");
    const c = catalogue() as any;
    expect(c.captureStyles.map((x: any) => x.id)).toContain("phone_ugc");
    expect(c.lighting.map((x: any) => x.id)).toContain("golden_hour");
    expect(c.scenes.find((x: any) => x.id === "on_model_man")).toMatchObject({ fashion: true, model: "man" });
    expect(c.maxVariations).toBe(3);
  });

  it("ads_api runs in europe-west1 with a small instance cap", async () => {
    const { ads_api } = await import("../src/adsApi");
    expect((ads_api as any).__endpoint.region).toEqual(["europe-west1"]);
    expect((ads_api as any).__endpoint.maxInstances).toBeLessThanOrEqual(5);
  }, 60_000);
});
