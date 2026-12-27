# Ad Studio: realistic ads, and colour & size previews for fashion (app 7.57.0)

Inspired by the Higgsfield workflow (structured prompts, realism, pictures before video, the product always taken
from the seller's photo) and the ads-studio feature set, built on Selo's own Motion Studio pipeline
(`motionJobs`, Gemini image editing, Runway video, ffmpeg render).

## Realistic AI ads (Motion Studio)

New options on `motion_create` (validated in `motion/core.ts → cleanOptions`):

| Option | Values | What it does |
|---|---|---|
| `capture` | studio, phone_ugc, editorial, film_35mm, documentary, night_flash | How the picture looks like it was taken. Phone and documentary add the small imperfections that make an ad look filmed by a real person (handheld shake, focus that hunts and lands, a slightly crooked frame). |
| `lighting` | auto, soft_window, golden_hour, softbox, overcast, hard_sun, neon | Light written as source + direction + quality. |
| scenes | + on_model_woman, on_model_man, flat_lay, mannequin, boutique_rail, street_style | Fashion settings. Worn-by-a-model shots use an adult AI model wearing the exact garment; refused for children's clothing (listing `fashion.audience`). |
| `variations` | 1–3 | Stills per restyled shot. |
| `pickFirst` | bool | The job pauses (`status: awaiting_pick`, client status `choose`) so the seller picks one still per shot before any video is made. Cheap pictures first, video only for the pick. A choice left for 24 h continues with the first picture. |

Prompts:

- **Stills** follow five things in order: what it is, where, the light, what else is in the frame, the look.
- **Video prompts** add the camera feel of the capture style.
- **Fidelity:** both always say the product is the one in the attached photo, reproduced exactly.
- **Clothes:** fashion stills say "plain, with no added logos or writing".

## Colour previews

On `listings/{id}.variantMedia[colourKey]`: `{ colour, images[{url, cutoutUrl, source}], video{url, posterUrl, source} }`.

- **Seller's own:** photos and a video per colour (`variantMedia_save`). They replace AI previews of that colour.
- **AI colour preview:** a `motionJobs` job with `kind: "colourway"` (`colourways_start`).
  - **Photo:** the main photo is recoloured per colour with Gemini, one change only: "Keep this picture exactly as it is and change only the colour of the dress to Navy (#1B2A4A)…".
  - **Video:** optionally recoloured with Runway video-to-video.
  - **Approval:** the seller must approve each colour (`variantMedia_approve`), and it is logged in `listings/{id}/aiLog`.
  - **Labelling:** buyers see "AI colour preview" and a note that shades can differ.

## Size previews

- **Size shown:** the seller sets `fashion.shownSize`, the size in the photos (`fit_save`).
- **Comparison:** when a buyer picks a size, the preview compares it with that size (`fitComparison`, also in Kotlin `FashionPreview`).
  - **Seller's chart:** used when it has a number for both sizes (chest, bust, waist, hips, length…). Example: "Size L · one size up from the M in the photos · 5 cm more at the chest".
  - **Shoes:** compared by foot length.
  - **Otherwise:** by size order, about 4% per size, held to 0.8×–1.3× and marked "(approximate)".
- **What the buyer sees in the size and colour picker:**
  - the chosen colour's photo or video, with the colour and size tagged on it;
  - a **Size view**: the size in the photos as a faint outline, with the chosen size drawn in front at the compared scale. It uses the background-removed cut-out (Cloudinary `e_background_removal`) when there is one.

## Calls

All new calls go through **`ads_api { fn, data }` in europe-west1** (us-central1 is at its Cloud Run quota):
`fashionPreview_get, colourways_start, colourways_status, variantMedia_approve, variantMedia_save, variantMedia_remove, fit_save, motion_pick`.
The job work runs in the existing `onMotionJob` worker; `motion_poll` also resumes abandoned picks.

## Limits and costs

- **Recolouring:** counted in `motionUsage/{day}.recolour` (cap `colourwayImageDailyCap`, default 300 a day).
- **Videos:** counted under the existing Runway cap.
- **Jobs:** colour jobs count toward the seller's daily Motion Studio job limit.
- **Colours:** up to 6 per job, and up to 4 photos per colour.
