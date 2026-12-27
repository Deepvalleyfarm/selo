/**
 * Motion Studio — pure building blocks (no I/O, unit-tested in test/motion.test.ts).
 *
 * Turns clean product photos and phone videos into animated lifestyle ads like a poster brought to life: the product
 * pushes in on a dolly or arcs around while flames, embers, smoke or splashes play around it, cut together with
 * motion transitions and branded text. Used by SeloNaChipa listings and, through the Open Network API, by Mabala.
 *
 *   options  →  shot plan  →  per shot: background / lifestyle restyle prompt + camera-and-effects motion prompt
 *            →  ffmpeg render graph (normalise, camera-move fallback, look, xfade transitions, text, end card, audio)
 */

import { categoryFraming } from "../studio/edit";
export type Aspect = "9:16" | "1:1" | "16:9";
export const ASPECTS: Record<Aspect, { w: number; h: number; runway: string; label: string }> = {
  "9:16": { w: 1080, h: 1920, runway: "720:1280", label: "Vertical · Stories, TikTok, WhatsApp Status" },
  "1:1": { w: 1080, h: 1080, runway: "960:960", label: "Square · Facebook & Instagram feed" },
  "16:9": { w: 1920, h: 1080, runway: "1280:720", label: "Landscape · YouTube & web" },
};

/** Camera moves: the generative prompt and an ffmpeg fallback (zoom from→to, drift in x/y as a share of the frame). */
export interface CameraMove { label: string; prompt: string; fx: { z0: number; z1: number; dx: number; dy: number } }
export const CAMERA_MOVES: Record<string, CameraMove> = {
  dolly_in: { label: "Dolly in", prompt: "slow cinematic dolly-in, the camera glides steadily toward the product", fx: { z0: 1, z1: 1.28, dx: 0, dy: 0 } },
  dolly_out: { label: "Dolly out (reveal)", prompt: "smooth dolly-out that pulls back to reveal the whole scene around the product", fx: { z0: 1.3, z1: 1, dx: 0, dy: 0 } },
  push_in: { label: "Fast push-in", prompt: "fast dramatic push-in toward the product with a touch of motion blur, then settles", fx: { z0: 1, z1: 1.45, dx: 0, dy: -0.02 } },
  arc_left: { label: "Arc left", prompt: "camera arcs smoothly around the product from right to left, strong parallax between product and background", fx: { z0: 1.15, z1: 1.2, dx: 0.12, dy: 0 } },
  arc_right: { label: "Arc right", prompt: "camera arcs smoothly around the product from left to right, strong parallax between product and background", fx: { z0: 1.15, z1: 1.2, dx: -0.12, dy: 0 } },
  orbit: { label: "Orbit", prompt: "slow half-orbit around the product showing its sides, product stays centred and sharp", fx: { z0: 1.12, z1: 1.18, dx: 0.16, dy: 0 } },
  crane_up: { label: "Crane up", prompt: "crane shot rising from table height and tilting down onto the product", fx: { z0: 1.2, z1: 1.1, dx: 0, dy: -0.12 } },
  crane_down: { label: "Crane down", prompt: "crane shot descending from above to eye level with the product", fx: { z0: 1.1, z1: 1.2, dx: 0, dy: 0.12 } },
  pan_left: { label: "Pan left", prompt: "slow lateral truck/pan to the left across the scene, product stays in frame", fx: { z0: 1.2, z1: 1.2, dx: 0.14, dy: 0 } },
  pan_right: { label: "Pan right", prompt: "slow lateral truck/pan to the right across the scene, product stays in frame", fx: { z0: 1.2, z1: 1.2, dx: -0.14, dy: 0 } },
  tilt_up: { label: "Tilt up", prompt: "camera tilts up from the base of the product to reveal it fully", fx: { z0: 1.2, z1: 1.2, dx: 0, dy: -0.14 } },
  float: { label: "Floating hero", prompt: "product floats and gently rotates in mid-air, camera slowly drifts closer", fx: { z0: 1.05, z1: 1.18, dx: 0.03, dy: -0.03 } },
  handheld: { label: "Handheld lifestyle", prompt: "natural handheld lifestyle camera with subtle sway, documentary feel", fx: { z0: 1.12, z1: 1.16, dx: 0.04, dy: 0.02 } },
  static: { label: "Locked camera", prompt: "locked-off camera; only the product and effects move", fx: { z0: 1.06, z1: 1.06, dx: 0, dy: 0 } },
};

export interface Effect { label: string; prompt: string; group: "fire" | "water" | "air" | "light" | "celebration" | "food" }
export const EFFECTS: Record<string, Effect> = {
  flames: { label: "Flames", prompt: "real flames lick up around and behind the product", group: "fire" },
  embers: { label: "Embers & sparks", prompt: "glowing embers and sparks drift upward through the frame", group: "fire" },
  smoke: { label: "Smoke", prompt: "wisps of smoke curl softly around the product", group: "air" },
  steam: { label: "Steam (hot food)", prompt: "fresh steam rises from the product as if just cooked", group: "food" },
  sizzle: { label: "Sizzle & crumbs", prompt: "crispy crumbs and seasoning burst outward and fall in slow motion", group: "food" },
  ingredients: { label: "Falling ingredients", prompt: "fresh ingredients fall and tumble around the product in slow motion", group: "food" },
  splash: { label: "Liquid splash", prompt: "a crown of liquid splashes around the product in high-speed slow motion", group: "water" },
  droplets: { label: "Fresh droplets", prompt: "cool water droplets bead and run down the product", group: "water" },
  ice: { label: "Ice & frost", prompt: "ice cubes and frost crystals swirl around the product", group: "water" },
  bokeh: { label: "Bokeh lights", prompt: "soft out-of-focus bokeh lights twinkle in the background", group: "light" },
  light_leaks: { label: "Light leaks", prompt: "warm cinematic light leaks sweep across the frame", group: "light" },
  lens_flare: { label: "Lens flare", prompt: "a gentle anamorphic lens flare passes across the product", group: "light" },
  god_rays: { label: "Light rays & dust", prompt: "sunbeams with floating dust motes stream through the scene", group: "light" },
  neon: { label: "Neon glow", prompt: "neon rim light pulses around the product edges", group: "light" },
  confetti: { label: "Confetti", prompt: "colourful confetti falls around the product", group: "celebration" },
  petals: { label: "Petals", prompt: "flower petals drift gently through the frame", group: "celebration" },
  leaves: { label: "Leaves", prompt: "green leaves flutter past in the breeze", group: "air" },
  glitter: { label: "Sparkle & glitter", prompt: "fine sparkles glint across the product", group: "celebration" },
  rain: { label: "Rain", prompt: "light rain falls in the background, droplets catch the light", group: "water" },
};

/** Backgrounds / scenes for photos (restyled before animation) and videos (video-to-video). */
export interface Scene { label: string; prompt: string; lifestyle?: boolean; colour?: boolean; fashion?: boolean; model?: "woman" | "man" }
export const SCENES: Record<string, Scene> = {
  original: { label: "Keep my background", prompt: "" },
  white_studio: { label: "White studio", prompt: "a seamless bright white photo-studio sweep with soft shadows" },
  colour_studio: { label: "Studio colour", prompt: "a seamless studio backdrop in {colour}", colour: true },
  gradient: { label: "Gradient", prompt: "a smooth premium gradient backdrop in {colour} tones", colour: true },
  brand_poster: { label: "Bold brand poster", prompt: "a bold advertising poster backdrop in {colour} with a subtle repeating pattern and diagonal light streaks", colour: true },
  marble: { label: "Luxury marble", prompt: "a polished white marble surface with soft window light, luxury product shot" },
  wood: { label: "Rustic wood", prompt: "a warm rustic wooden table with natural light" },
  kitchen: { label: "Home kitchen", prompt: "a bright modern home kitchen counter, lifestyle setting", lifestyle: true },
  dining: { label: "Dining table", prompt: "a set dining table with plates and warm evening light", lifestyle: true },
  restaurant: { label: "Restaurant", prompt: "a lively restaurant table with blurred diners in the background", lifestyle: true },
  market: { label: "Market stall", prompt: "a colourful Zambian market stall with fresh produce and shoppers in soft focus", lifestyle: true },
  farm: { label: "Farm field", prompt: "a green Zambian farm field at golden hour", lifestyle: true },
  garden: { label: "Garden", prompt: "a lush garden with dappled sunlight", lifestyle: true },
  golden_hour: { label: "Golden hour outdoors", prompt: "outdoors at golden hour with warm backlight", lifestyle: true },
  city: { label: "City street", prompt: "a modern Lusaka city street with soft bokeh", lifestyle: true },
  living_room: { label: "Living room", prompt: "a cosy modern living room", lifestyle: true },
  office: { label: "Office desk", prompt: "a tidy modern office desk", lifestyle: true },
  salon: { label: "Salon / beauty", prompt: "a clean beauty salon counter with mirrors and soft light", lifestyle: true },
  gym: { label: "Gym", prompt: "a modern gym with dramatic lighting", lifestyle: true },
  beach: { label: "Beach", prompt: "a sunny beach with gentle waves", lifestyle: true },
  neon_night: { label: "Neon night", prompt: "a dark scene with vivid neon lights and reflections" },
  // Fashion: worn by an adult model (never children), or styled without a person.
  on_model_woman: { label: "Worn by a model (woman)", prompt: "a bright, simple city setting that suits the outfit", fashion: true, model: "woman" },
  on_model_man: { label: "Worn by a model (man)", prompt: "a bright, simple city setting that suits the outfit", fashion: true, model: "man" },
  flat_lay: { label: "Flat lay", prompt: "a neat flat lay on a clean, light linen surface, seen from directly above, with one or two simple accessories beside it", fashion: true },
  mannequin: { label: "On a mannequin", prompt: "a plain dressmaker's mannequin in a bright, modern boutique", fashion: true },
  boutique_rail: { label: "On a boutique rail", prompt: "a wooden hanger on a clothes rail in a bright, modern boutique", fashion: true },
  street_style: { label: "Street style", prompt: "a sunny Lusaka street with soft background blur, a street-style fashion photo", fashion: true, lifestyle: true },
  custom: { label: "Describe your own", prompt: "{custom}" },
};

/**
 * How the picture looks like it was taken (realism): each one changes the whole picture. "Phone" and "documentary"
 * add the small imperfections that make an ad look like a real person filmed it (handheld shake, focus that hunts
 * and lands, a slightly crooked frame), instead of a polished render.
 */
export const CAPTURE_STYLES: Record<string, { label: string; look: string; camera: string }> = {
  studio: { label: "Clean studio", look: "a clean studio product photo on a full-frame camera with a 50mm lens, straight on, crisp and true to colour", camera: "steady, smooth studio camera" },
  phone_ugc: { label: "Phone video (like a real customer)", look: "a casual phone photo, framing slightly crooked, a little grain and natural imperfections, like a happy customer took it at home",
    camera: "handheld phone footage with small natural shakes that react to what happens; the focus hunts for a moment and lands" },
  editorial: { label: "Fashion editorial", look: "a fashion magazine editorial photo, medium shot at eye level on an 85mm lens, shallow depth of field, natural skin texture",
    camera: "slow, confident editorial camera that glides gently toward the subject" },
  film_35mm: { label: "35mm film", look: "a 35mm film photograph with soft grain, gentle halation and warm, natural colour", camera: "a slightly handheld film camera, unhurried" },
  documentary: { label: "Documentary", look: "a quiet documentary photo taken from a few metres away, a real unposed moment", camera: "observational handheld camera following the moment, as if nobody planned it" },
  night_flash: { label: "Night flash", look: "a night photo with a hard on-camera flash, crisp shadows behind the subject, glossy highlights", camera: "handheld with a flash-lit look, quick confident moves" },
};

/** Light, written as a source, a direction and a quality (hard or soft, warm or cool). */
export const LIGHTING: Record<string, { label: string; prompt: string }> = {
  auto: { label: "Match the scene", prompt: "" },
  soft_window: { label: "Soft window light", prompt: "soft, warm daylight through a window on the left, gentle shadows to the right" },
  golden_hour: { label: "Golden hour", prompt: "low golden-hour sun from behind, a warm rim of light on the edges, soft fill from the front" },
  softbox: { label: "Studio softbox", prompt: "a large soft studio light from the front left with a gentle fill from the right, even and true to colour" },
  overcast: { label: "Overcast daylight", prompt: "even, cool overcast daylight with soft, low-contrast shadows" },
  hard_sun: { label: "Bright midday sun", prompt: "bright midday sun from above, crisp short shadows, vivid colour" },
  neon: { label: "Neon night", prompt: "coloured neon signs to the side, cool blue and magenta light with reflections" },
};

/** Motion transitions between shots (ffmpeg xfade). */
export const TRANSITIONS: Record<string, { label: string; xfade: string; seconds: number }> = {
  cut: { label: "Hard cut", xfade: "fade", seconds: 0.08 },
  fade: { label: "Cross-fade", xfade: "fade", seconds: 0.6 },
  dissolve: { label: "Dissolve", xfade: "dissolve", seconds: 0.7 },
  flash: { label: "Flash", xfade: "fadewhite", seconds: 0.5 },
  dip_black: { label: "Dip to black", xfade: "fadeblack", seconds: 0.7 },
  whip: { label: "Whip pan", xfade: "smoothleft", seconds: 0.35 },
  slide_left: { label: "Slide left", xfade: "slideleft", seconds: 0.5 },
  slide_up: { label: "Slide up", xfade: "slideup", seconds: 0.5 },
  wipe: { label: "Wipe", xfade: "wipeleft", seconds: 0.5 },
  zoom: { label: "Zoom through", xfade: "zoomin", seconds: 0.5 },
  circle: { label: "Circle reveal", xfade: "circleopen", seconds: 0.6 },
  radial: { label: "Radial", xfade: "radial", seconds: 0.6 },
  blur: { label: "Blur", xfade: "hblur", seconds: 0.5 },
  pixel: { label: "Pixelate", xfade: "pixelize", seconds: 0.5 },
};

/** Colour looks (ffmpeg grade). */
export const LOOKS: Record<string, { label: string; filter: string }> = {
  natural: { label: "Natural", filter: "eq=contrast=1.04:saturation=1.05" },
  vivid: { label: "Vivid", filter: "eq=contrast=1.1:saturation=1.35:brightness=0.02" },
  warm: { label: "Warm", filter: "colorbalance=rs=0.08:gs=0.02:bs=-0.08,eq=saturation=1.15" },
  cool: { label: "Cool", filter: "colorbalance=rs=-0.06:bs=0.08,eq=saturation=1.05" },
  cinematic: { label: "Cinematic", filter: "colorbalance=rs=0.06:bs=-0.04:rh=-0.04:bh=0.06,eq=contrast=1.12:saturation=1.1,vignette=PI/5" },
  moody: { label: "Moody", filter: "eq=contrast=1.18:brightness=-0.04:saturation=0.9,vignette=PI/4" },
  bright: { label: "Bright & airy", filter: "eq=brightness=0.05:contrast=0.98:saturation=1.05" },
  bw: { label: "Black & white", filter: "hue=s=0,eq=contrast=1.15" },
};

export const TEXT_STYLES = ["bold", "elegant", "playful"] as const;
export const TEXT_ANIMATIONS = ["slide", "fade", "pop", "none"] as const;

export interface ShotOptions { camera: string; effects: string[]; scene: string }
export interface MotionOptions {
  aspect: Aspect;
  durationSec: number;                  // total target length 6–30
  shots: (ShotOptions & { source: number })[]; // which source each shot uses (index into sources)
  background: { scene: string; colour: string; custom: string };
  lifestyle: boolean;                    // add AI lifestyle shots of the product in use
  defaultCamera: string; effects: string[];
  transition: string; look: string;
  text: { headline: string; subheadline: string; cta: string; details: string; price: string; brand: string; brandColour: string; textColour: string;
    style: typeof TEXT_STYLES[number]; animation: typeof TEXT_ANIMATIONS[number]; protectPosterText: boolean };
  voiceover: boolean; keepOriginalAudio: boolean; endCard: boolean;
  generative: boolean;                   // false = fast edit only (camera moves emulated, no AI video)
  capture: string;                       // CAPTURE_STYLES: how the picture looks like it was taken
  lighting: string;                      // LIGHTING
  variations: number;                    // 1–3 stills per restyled shot to choose from
  pickFirst: boolean;                    // pause after the stills so the seller picks before any video is made
}

export interface Source { url: string; type: "image" | "video" }

const HEX = /^#?[0-9a-f]{6}$/i;
const hex = (v: unknown, d: string) => (typeof v === "string" && HEX.test(v.trim()) ? `#${v.trim().replace("#", "").toUpperCase()}` : d);
const str = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : "");
const pick = <T extends string>(v: unknown, allowed: Record<string, unknown> | readonly string[], d: T): T =>
  (Array.isArray(allowed) ? allowed.includes(v as string) : typeof v === "string" && v in (allowed as object)) ? (v as T) : d;

/** Validates and completes options from any client (app, back office, Mabala). Unknown values fall back to safe defaults. */
export function cleanOptions(raw: any, sources: Source[]): { options: MotionOptions; problems: string[] } {
  const r = raw && typeof raw === "object" ? raw : {};
  const problems: string[] = [];
  if (!sources.length) problems.push("Add at least one photo or video.");
  if (sources.length > 6) problems.push("Use up to 6 photos or videos.");
  const effects = (Array.isArray(r.effects) ? r.effects : []).filter((e: unknown) => typeof e === "string" && e in EFFECTS).slice(0, 4);
  const defaultCamera = pick(r.defaultCamera, CAMERA_MOVES, "dolly_in");
  const bg = r.background ?? {};
  const scene = pick<string>(bg.scene, SCENES, "original");
  const custom = str(bg.custom, 300);
  if (scene === "custom" && custom.length < 5) problems.push("Describe the background you want.");
  const durationSec = Math.min(30, Math.max(6, Math.round(Number(r.durationSec) || 10)));
  const rawShots: any[] = Array.isArray(r.shots) && r.shots.length ? r.shots : sources.map((_, i) => ({ source: i }));
  const shots = rawShots.slice(0, 6).map((s, i) => ({
    source: Number.isInteger(s?.source) && s.source >= 0 && s.source < sources.length ? s.source : Math.min(i, Math.max(0, sources.length - 1)),
    camera: pick(s?.camera, CAMERA_MOVES, defaultCamera),
    effects: Array.isArray(s?.effects) ? s.effects.filter((e: unknown) => typeof e === "string" && e in EFFECTS).slice(0, 4) : effects,
    scene: pick(s?.scene, SCENES, scene),
  }));
  const t = r.text ?? {};
  const options: MotionOptions = {
    aspect: pick(r.aspect, ASPECTS, "9:16"), durationSec, shots,
    background: { scene, colour: hex(bg.colour, "#B3121F"), custom },
    lifestyle: r.lifestyle === true, defaultCamera, effects,
    transition: pick(r.transition, TRANSITIONS, "flash"), look: pick(r.look, LOOKS, "vivid"),
    text: { headline: str(t.headline, 40), subheadline: str(t.subheadline, 60), cta: str(t.cta, 40), details: str(t.details, 80), price: str(t.price, 20),
      brand: str(t.brand, 30), brandColour: hex(t.brandColour, "#F59E0B"), textColour: hex(t.textColour, "#FFFFFF"),
      style: pick(t.style, TEXT_STYLES, "bold"), animation: pick(t.animation, TEXT_ANIMATIONS, "slide"), protectPosterText: t.protectPosterText !== false },
    voiceover: r.voiceover === true, keepOriginalAudio: r.keepOriginalAudio !== false, endCard: r.endCard !== false, generative: r.generative !== false,
    capture: pick(r.capture, CAPTURE_STYLES, "studio"), lighting: pick(r.lighting, LIGHTING, "auto"),
    variations: Math.min(3, Math.max(1, Math.round(Number(r.variations) || 1))), pickFirst: false,
  };
  options.pickFirst = r.pickFirst === true && options.variations > 1 && options.generative;
  return { options, problems };
}

/** What Gemini tells us about the product (brief). All optional; the plan works without it. */
export interface Brief { product?: string; category?: string; headline?: string; subheadline?: string; cta?: string; voiceover?: string; posterHasText?: boolean;
  lifestyleScenes?: string[]; suggestedEffects?: string[]; suggestedCamera?: string; hashtags?: string[] }

export interface PlannedShot { index: number; source: number; sourceType: "image" | "video"; camera: string; effects: string[]; scene: string; sceneText: string;
  lifestyle: boolean; restyle: boolean; generate: "image_to_video" | "video_to_video" | "none"; seconds: number; motionPrompt: string; restylePrompt: string | null }

/** Fills {colour}/{custom} in a scene prompt. */
export function sceneText(scene: string, colourHex: string, custom: string, lifestyleHint?: string): string {
  const s = SCENES[scene] ?? SCENES.original;
  if (scene === "original") return "";
  return s.prompt.replace("{colour}", colourName(colourHex)).replace("{custom}", custom || lifestyleHint || "");
}

/** Rough colour words for prompts ("#B3121F" → "deep red"). */
export function colourName(h: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h); if (!m) return "deep red";
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d < 0.08) return l > 0.85 ? "white" : l < 0.18 ? "black" : l > 0.55 ? "light grey" : "charcoal grey";
  let h0 = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4; h0 = (h0 * 60 + 360) % 360;
  const name = h0 < 15 || h0 >= 345 ? "red" : h0 < 40 ? "orange" : h0 < 65 ? "yellow" : h0 < 160 ? "green" : h0 < 200 ? "teal" : h0 < 255 ? "blue" : h0 < 290 ? "purple" : "pink";
  return `${l < 0.42 ? "deep " : l > 0.7 ? "light " : ""}${name}`;
}

/** Product fidelity: the product is always the one in the attached photo, never a new one. */
const FIDELITY = "Keep the product identical to the photo: same shape, colours, fabric, print, proportions, label and logo. No morphing.";

/** The generative motion prompt for one shot: what happens, the camera, the light, the look, effects and the fidelity rules. */
export function motionPrompt(shot: { camera: string; effects: string[]; sceneText: string; lifestyle: boolean; scene?: string }, o: MotionOptions, b: Brief = {}): string {
  const cam = CAMERA_MOVES[shot.camera] ?? CAMERA_MOVES.dolly_in;
  const cap = CAPTURE_STYLES[o.capture] ?? CAPTURE_STYLES.studio;
  const light = LIGHTING[o.lighting]?.prompt;
  const sc = shot.scene ? SCENES[shot.scene] : undefined;
  const fx = shot.effects.map((e) => EFFECTS[e]?.prompt).filter(Boolean);
  const subject = sc?.model ? `An adult ${sc.model} model wearing ${b.product || "the garment"} from the photo, moving naturally (a small step, a turn, a hand brushing the fabric)` : `Advert of ${b.product || "the product"}`;
  const parts = [
    `${subject}.`,
    `Camera: ${cam.prompt}; ${cap.camera}.`,
    shot.sceneText ? `Setting: ${shot.sceneText}.` : "",
    light ? `Light: ${light}.` : "",
    fx.length ? `Effects: ${fx.join("; ")}.` : "",
    shot.lifestyle ? "A natural moment of the product in real use." : "",
    "Keep the whole product in frame at all times; never zoom in so far that any part of it is cut off.", categoryFraming(b.category, b.product),
    FIDELITY, sc?.model ? "The fabric keeps its colour and print in every frame and drapes and moves like real cloth." : "",
    o.text.protectPosterText ? "Any printed text, logos and lettering stay perfectly still and legible; do not add new text." : "Do not add any text or watermarks.",
  ];
  return parts.filter(Boolean).join(" ").replace(/\s+/g, " ").slice(0, 950);
}

/**
 * The still restyle prompt, written as the five things in order: what it is, where it is, the light, what else is in
 * the frame, and the look (how it was shot). Short (about 60–100 words), and it says what is there rather than listing
 * what isn't, apart from clothes, which models like to decorate: "plain, with no added logos or writing".
 */
export function restylePrompt(shot: { sceneText: string; lifestyle: boolean; scene?: string }, b: Brief = {}, o?: Pick<MotionOptions, "capture" | "lighting">): string {
  const sc = shot.scene ? SCENES[shot.scene] : undefined;
  const product = b.product || "the product in the photo";
  const cap = CAPTURE_STYLES[o?.capture ?? "studio"] ?? CAPTURE_STYLES.studio;
  const light = LIGHTING[o?.lighting ?? "auto"]?.prompt || "soft, natural light that matches the setting, from one clear direction";
  const what = sc?.model
    ? `The ${product} from the attached photo, reproduced exactly, worn by an adult ${sc.model} model with a relaxed, natural pose; the garment fits as it would in real life.`
    : `This exact product (${product}) ${shot.lifestyle ? "in a natural moment of real use" : "as the hero of the picture"}.`;
  return [what,
    shot.sceneText ? `Where: ${shot.sceneText}.` : "",
    `Light: ${light}.`,
    "In the frame: realistic contact shadows and reflections, correct scale, and at most one or two simple things that suit the setting, kept clear of the product.",
    `The look: ${cap.look}.`,
    sc?.fashion ? "Keep the garment's exact colour, fabric texture, cut, length, print and trims; plain, with no added logos or writing." : "Keep the product pixel-faithful: identical shape, colours, packaging, label text and logo.",
    "No added text or watermarks."].filter(Boolean).join(" ");
}

/**
 * Shot plan: one shot per chosen source, optional AI lifestyle shots, each with its scene, camera and effects, and
 * seconds that add up to the target duration (minus transitions). Videos are restyled with video-to-video only when a
 * new background or effects were asked for.
 */
export function planShots(o: MotionOptions, sources: Source[], b: Brief = {}): PlannedShot[] {
  const base = o.shots.map((s) => ({ ...s, lifestyle: false }));
  if (o.lifestyle && sources.some((s) => s.type === "image")) {
    const firstImage = sources.findIndex((s) => s.type === "image");
    const scenes = (b.lifestyleScenes ?? []).filter(Boolean).slice(0, 2);
    (scenes.length ? scenes : ["kitchen"]).forEach((hint, k) => base.push({ source: firstImage, camera: k % 2 ? "arc_right" : "handheld", effects: [], scene: hint in SCENES ? hint : "custom", lifestyle: true,
      ...(hint in SCENES ? {} : { customHint: hint }) } as any));
  }
  const shots = base.slice(0, 6);
  const tr = TRANSITIONS[o.transition] ?? TRANSITIONS.fade;
  const endCard = o.endCard ? 2.2 : 0;
  const usable = Math.max(3, o.durationSec - endCard + tr.seconds * Math.max(0, shots.length - 1 + (o.endCard ? 1 : 0)));
  const each = Math.max(2.5, Math.min(10, usable / Math.max(1, shots.length)));
  return shots.map((s: any, index) => {
    const src = sources[s.source] ?? sources[0];
    const text = sceneText(s.scene, o.background.colour, s.customHint ?? o.background.custom);
    const wantsChange = !!text || s.effects.length > 0;
    const generate = !o.generative ? "none" : src.type === "image" ? "image_to_video" : wantsChange ? "video_to_video" : "none";
    const restyle = src.type === "image" && (!!text || s.lifestyle);
    const shot = { camera: s.camera, effects: s.effects, sceneText: text, lifestyle: !!s.lifestyle, scene: s.scene };
    return { index, source: s.source, sourceType: src.type, camera: s.camera, effects: s.effects, scene: s.scene, sceneText: text, lifestyle: !!s.lifestyle, restyle,
      generate, seconds: Math.round(each * 10) / 10, motionPrompt: motionPrompt(shot, o, b), restylePrompt: restyle ? restylePrompt(shot, b, o) : null };
  });
}

/** Runway clip length to ask for: 5 s, or 10 s for long shots. */
export const runwaySeconds = (shotSeconds: number) => (shotSeconds > 5.5 ? 10 : 5);

/* ------------------------------------------------------------------ ffmpeg render graph */

/** Escapes text for drawtext (':' '\'' '\\' '%' ','). */
export function dt(text: string): string {
  return text.replace(/\\/g, "\\\\\\\\").replace(/'/g, "\u2019").replace(/:/g, "\\:").replace(/%/g, "\\%").replace(/,/g, "\\,");
}
const colour = (h: string, a = 1) => `0x${h.replace("#", "")}${a < 1 ? `@${a}` : ""}`;

/**
 * Camera moves are kept gentle so they never push the product out of the frame: zoom at most 1.1× and drift at most
 * 4% of the frame (the product sits inside a 6% margin, see fitGraph). Before this, moves zoomed up to 1.45× on a
 * photo that had already been cropped to fill the frame.
 */
export function safeMove(m: { z0: number; z1: number; dx: number; dy: number }) {
  const over = Math.max(m.z0, m.z1) - 1;
  const k = over > 0.1 ? 0.1 / over : 1;
  const c = (v: number) => Math.max(-0.04, Math.min(0.04, v));
  return { z0: 1 + (m.z0 - 1) * k, z1: 1 + (m.z1 - 1) * k, dx: c(m.dx), dy: c(m.dy) };
}

/** Camera move emulated on a still or a clip (used when there's no generative video, and as gentle motion on videos). */
export function cameraFilter(move: string, w: number, h: number, fps: number, seconds: number, still: boolean): string {
  const m = safeMove((CAMERA_MOVES[move] ?? CAMERA_MOVES.dolly_in).fx);
  const n = Math.max(1, Math.round(seconds * fps));
  const z = `(${m.z0.toFixed(4)}+(${m.z1.toFixed(4)}-${m.z0.toFixed(4)})*on/${n})`;
  const x = `(iw-iw/zoom)/2+${m.dx}*iw*(on/${n}-0.5)`;
  const y = `(ih-ih/zoom)/2+${m.dy}*ih*(on/${n}-0.5)`;
  return `zoompan=z='${z}':x='${x}':y='${y}':d=${still ? n : 1}:s=${w}x${h}:fps=${fps}`;
}

/**
 * Frames input k for a w×h shot WITHOUT cropping it: the whole picture is scaled to fit (keeping its proportions)
 * and centred over a blurred, darkened copy of itself. Stills get a 6% margin so the gentle camera move stays inside
 * the frame; they are framed at 1.5× so zoompan doesn't jitter.
 */
export function fitGraph(k: number, w: number, h: number, still: boolean): string {
  const W = still ? Math.round(w * 1.5 / 2) * 2 : w, H = still ? Math.round(h * 1.5 / 2) * 2 : h;
  const fw = still ? Math.round(W * 0.88 / 2) * 2 : W, fh = still ? Math.round(H * 0.88 / 2) * 2 : H;
  return `[${k}:v]split=2[f${k}a][f${k}b];` +
    `[f${k}a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=28:2,eq=brightness=-0.08[f${k}bg];` +
    `[f${k}b]scale=${fw}:${fh}:force_original_aspect_ratio=decrease[f${k}fg];` +
    `[f${k}bg][f${k}fg]overlay=(main_w-overlay_w)/2:(main_h-overlay_h)/2`;
}

/** Text overlays: brand top, headline + subheadline, price badge, CTA + details at the bottom, animated in. */
export function textFilters(o: MotionOptions, w: number, h: number, font: { bold: string; regular: string }, total: number): string[] {
  const t = o.text, out: string[] = [];
  const u = h / 1920; // scale for aspect
  const size = (px: number) => Math.round(px * Math.min(u, w / 1080));
  // Fit a line to 90% of the frame width (uppercase bold ≈ 0.72 em per character).
  const fit = (px: number, text: string) => Math.max(18, Math.min(size(px), Math.floor((w * 0.9) / (0.72 * Math.max(1, text.length)))));
  const anim = (base: string, delay: number) => t.animation === "slide" ? `x='if(lt(t,${delay}),-w,if(lt(t,${delay}+0.5),-w+(${base}+w)*(t-${delay})/0.5,${base}))'`
    : t.animation === "pop" ? `x='${base}'` : `x='${base}'`;
  const alpha = (delay: number) => t.animation === "none" ? "" : `:alpha='if(lt(t,${delay}),0,if(lt(t,${delay}+0.5),(t-${delay})/0.5,1))'`;
  const face = t.style === "elegant" ? font.regular : font.bold;
  const centre = "(w-text_w)/2";
  if (t.brand) out.push(`drawtext=fontfile='${font.bold}':text='${dt(t.brand.toUpperCase())}':fontsize=${fit(58, t.brand)}:fontcolor=${colour(t.textColour)}:x=${centre}:y=${Math.round(h * 0.045)}:shadowcolor=black@0.5:shadowx=2:shadowy=2${alpha(0.1)}`);
  if (t.headline) out.push(`drawtext=fontfile='${face}':text='${dt(t.headline.toUpperCase())}':fontsize=${fit(112, t.headline)}:fontcolor=${colour(t.brandColour)}:${anim(centre, 0.3)}:y=${Math.round(h * 0.12)}:borderw=${size(4)}:bordercolor=black@0.35${alpha(0.3)}`);
  if (t.subheadline) out.push(`drawtext=fontfile='${face}':text='${dt(t.subheadline.toUpperCase())}':fontsize=${fit(60, t.subheadline)}:fontcolor=${colour(t.textColour)}:${anim(centre, 0.6)}:y=${Math.round(h * 0.12) + size(130)}:shadowcolor=black@0.5:shadowx=2:shadowy=2${alpha(0.6)}`);
  if (t.price) out.push(`drawtext=fontfile='${font.bold}':text='${dt(t.price)}':fontsize=${size(64)}:fontcolor=${colour("#111111")}:box=1:boxcolor=${colour(t.brandColour, 0.95)}:boxborderw=${size(22)}:x=w-text_w-${size(60)}:y=${Math.round(h * 0.62)}${alpha(1)}`);
  if (t.cta) out.push(`drawtext=fontfile='${font.bold}':text='${dt(t.cta.toUpperCase())}':fontsize=${fit(46, t.cta)}:fontcolor=${colour(t.brandColour)}:x=${centre}:y=h-${size(t.details ? 210 : 150)}:shadowcolor=black@0.6:shadowx=2:shadowy=2${alpha(1.2)}`);
  if (t.details) out.push(`drawtext=fontfile='${font.regular}':text='${dt(t.details.toUpperCase())}':fontsize=${fit(36, t.details)}:fontcolor=${colour(t.textColour)}:x=${centre}:y=h-${size(130)}:shadowcolor=black@0.6:shadowx=2:shadowy=2${alpha(1.4)}`);
  void total;
  return out;
}

export interface RenderInput { path: string; kind: "still" | "clip"; camera: string; seconds: number; hasAudio: boolean }

/**
 * The whole render as ffmpeg arguments: every input normalised to the frame (stills get the camera move, clips a gentle
 * one), graded, joined with xfade transitions, text drawn over the joined video, an end card (brand colour + CTA) and
 * audio (voiceover over the lowered original sound, or silence).
 */
export function renderArgs(inputs: RenderInput[], o: MotionOptions, files: { out: string; voice?: string | null; font: { bold: string; regular: string } }, fps = 24): string[] {
  const { w, h } = ASPECTS[o.aspect];
  const tr = TRANSITIONS[o.transition] ?? TRANSITIONS.fade;
  const look = (LOOKS[o.look] ?? LOOKS.natural).filter;
  const args: string[] = ["-y", "-hide_banner", "-loglevel", "error"];
  const f: string[] = [];
  // A still is one frame: zoompan turns it into the whole shot (d = frames). Clips are read up to their shot length.
  inputs.forEach((i) => { if (i.kind === "still") args.push("-i", i.path); else args.push("-t", String(i.seconds), "-i", i.path); });
  const endSec = 2.2;
  const brandHex = (o.text.brandColour || "#F59E0B").replace("#", "");
  const segs: { label: string; seconds: number }[] = [];
  inputs.forEach((i, k) => {
    const cam = i.kind === "still" ? `${fitGraph(k, w, h, true)},${cameraFilter(i.camera, w, h, fps, i.seconds, true)}` : `${fitGraph(k, w, h, false)},fps=${fps}`;
    f.push(`${cam},${look},format=yuv420p,setsar=1,trim=duration=${i.seconds},setpts=PTS-STARTPTS[v${k}]`);
    segs.push({ label: `v${k}`, seconds: i.seconds });
  });
  if (o.endCard) {
    f.push(`color=c=0x${(o.background.colour || "#B3121F").replace("#", "")}:s=${w}x${h}:r=${fps}:d=${endSec},format=yuv420p,setsar=1[vend]`);
    segs.push({ label: "vend", seconds: endSec });
  }
  // xfade chain: offset = running length − transition
  let cur = segs[0].label, len = segs[0].seconds;
  for (let k = 1; k < segs.length; k++) {
    const d = Math.min(tr.seconds, segs[k].seconds / 2, len / 2);
    const out = `x${k}`;
    f.push(`[${cur}][${segs[k].label}]xfade=transition=${tr.xfade}:duration=${d.toFixed(2)}:offset=${(len - d).toFixed(2)}[${out}]`);
    cur = out; len = len - d + segs[k].seconds;
  }
  const text = textFilters(o, w, h, files.font, len);
  const endStart = Math.max(0, len - endSec);
  const end = o.endCard ? [
    `drawtext=fontfile='${files.font.bold}':text='${dt((o.text.cta || o.text.brand || "Order now").toUpperCase())}':fontsize=${Math.max(18, Math.min(Math.round(80 * Math.min(h / 1920, w / 1080)), Math.floor((w * 0.9) / (0.72 * Math.max(1, (o.text.cta || o.text.brand || "Order now").length)))))}:fontcolor=0x${brandHex}:x=(w-text_w)/2:y=(h-text_h)/2:enable='gte(t,${endStart.toFixed(2)})'`,
  ] : [];
  f.push(`[${cur}]${[...text, ...end].join(",") || "null"}[vout]`);
  // audio
  const clipsWithAudio = o.keepOriginalAudio ? inputs.map((i, k) => (i.kind === "clip" && i.hasAudio ? k : -1)).filter((k) => k >= 0) : [];
  let audioMap: string[] = [];
  if (files.voice) {
    const vi = inputs.length; args.push("-i", files.voice);
    if (clipsWithAudio.length) { f.push(`[${clipsWithAudio[0]}:a]volume=0.25,apad[bed]`, `[${vi}:a]volume=1.0,apad[vo]`, `[bed][vo]amix=inputs=2:duration=longest:normalize=0,atrim=duration=${len.toFixed(2)}[aout]`); }
    else f.push(`[${vi}:a]apad,atrim=duration=${len.toFixed(2)}[aout]`);
    audioMap = ["-map", "[aout]"];
  } else if (clipsWithAudio.length) {
    f.push(`[${clipsWithAudio[0]}:a]apad,atrim=duration=${len.toFixed(2)}[aout]`); audioMap = ["-map", "[aout]"];
  }
  args.push("-filter_complex", f.join(";"), "-map", "[vout]", ...audioMap, "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", ...(audioMap.length ? ["-c:a", "aac", "-b:a", "128k"] : ["-an"]), "-t", len.toFixed(2), files.out);
  return args;
}

/** Total length of a render (for the UI and tests). */
export function renderLength(seconds: number[], transition: string, endCard: boolean): number {
  const tr = TRANSITIONS[transition] ?? TRANSITIONS.fade;
  const segs = [...seconds, ...(endCard ? [2.2] : [])];
  let len = segs[0] ?? 0;
  for (let k = 1; k < segs.length; k++) { const d = Math.min(tr.seconds, segs[k] / 2, len / 2); len = len - d + segs[k]; }
  return Math.round(len * 100) / 100;
}

/** Public catalogue for clients (labels only). */
export function catalogue() {
  const lab = (o: Record<string, { label: string }>) => Object.entries(o).map(([id, v]) => ({ id, label: v.label }));
  return { aspects: Object.entries(ASPECTS).map(([id, v]) => ({ id, label: v.label })), cameraMoves: lab(CAMERA_MOVES),
    effects: Object.entries(EFFECTS).map(([id, v]) => ({ id, label: v.label, group: v.group })),
    scenes: Object.entries(SCENES).map(([id, v]) => ({ id, label: v.label, lifestyle: !!v.lifestyle, colour: !!v.colour, fashion: !!v.fashion, model: v.model ?? null })),
    captureStyles: lab(CAPTURE_STYLES), lighting: lab(LIGHTING), maxVariations: 3,
    transitions: lab(TRANSITIONS), looks: lab(LOOKS), textStyles: [...TEXT_STYLES], textAnimations: [...TEXT_ANIMATIONS],
    limits: { maxSources: 6, minSeconds: 6, maxSeconds: 30, maxEffects: 4 } };
}
