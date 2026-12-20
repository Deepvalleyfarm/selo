# AI Studio visual quality, framing and media rendering

## Root-cause audit (§11): where the zoom and cropping came from

The zoom happened at the source, not only in the buyer screens. Six places cropped or zoomed photos and videos:

| # | Where | What it did | Effect |
|---|---|---|---|
| 1 | Listing Studio photos (`functions/src/studio/edit.ts` `photoTransformation`) | `c_auto,g_auto,w_1080,h_1080`: every photo was cut to a square around what Cloudinary guessed was the subject, and small photos were enlarged | Sleeves, shoes, bumpers and rooms were cropped. The "enhanced" photo looked different from the upload |
| 2 | Listing Studio videos and posters (`videoTransformation`, `posterTransformation`) | `c_fill,g_auto,w_1080,h_1920`: every video was cropped to fill a 9:16 frame | A landscape video kept only its middle third, so it looked heavily zoomed in |
| 3 | Listing Studio AI motion (Runway) | The hero photo was square-cropped (see 1), Runway then cropped it again to 9:16, and the default prompt asked for a "push-in" | Double crop, plus a zoom |
| 4 | On-device Ad Studio renderer (`AdRenderer.kt`) | With no product cut-out (the usual case), the photo was drawn full-bleed with `cover` on the 9:16 canvas, then scaled up a further 4–15% by the camera move. Property ads had at least 1.06×, and the "zoom" transition went to 1.8× | Adverts looked "excessively zoomed in"; a landscape photo showed about a third of its width |
| 5 | Motion Studio ffmpeg render (`motion/core.ts`) | Stills and clips were scaled to fill the frame and cropped, then zoomed up to 1.45× | Same as 4, for server-rendered adverts |
| 6 | Buyer screens | The feed photo used `ContentScale.Crop` and the feed video used `RESIZE_MODE_ZOOM`, on top of 1–5. Cards, galleries, car, property and fashion tiles, Stories and the share web page (`object-fit: cover`) all cropped | Buyers saw a cropped version even of photos that were correct |

What was already fine:
- **Upload:** photos are turned upright using EXIF, kept up to 2560 px, saved as JPEG 90, and never re-saved when already small. Videos are 1080p H.264, converted only when larger.
- **Cloudinary catalogue options in the Fashion Studio:** padding (`c_pad`) and size limits (`c_limit`), no cropping.
- **AI ad generator and car advert images:** use `c_pad`.
- **AI prompts:** already insist the product stays identical.
- **Originals:** the seller's upload is kept (`originalMedia`, `originalPhotoUrls`), and Restore already exists.

## Phase 1: fix at the source (done, in code)

**Server (live after deploy):**
- Studio photos keep their own framing and aspect ratio. They are never enlarged past the source (`c_limit`, 1600 px) and never cropped.
- Studio videos and posters show the whole video in the 9:16 frame over a blurred copy of itself (`c_pad,b_blurred`). Portrait videos fill the frame as before.
- Runway's input is padded to 9:16 with the photo's own edge colour, so Runway has nothing to crop. Every generative prompt ends with: "Keep the whole product in frame… do not zoom in or crop it… real shape, colours, proportions."
- Motion Studio fits every photo and clip over a blurred copy of itself. Stills keep a 6% margin, and camera moves are capped at 1.1× zoom and 4% drift.
- The share web page uses `object-fit: contain`.
- Back office moderation photos (cars, property) show the whole image.
- **Existing listings:** `admin_media_reframe` (Super Admin) rewrites only the crop in old Studio URLs.
  - The stored originals were never changed, so there's no re-upload, no new AI work and no duplicate media.
  - Modes:
    - `dry`: count only.
    - `apply`: keeps the previous URLs on the listing (`mediaReframe.before`). It is idempotent.
    - `rollback`: puts back exactly the previous URLs.
  - It is audited and runs page by page (`next`).

**App (needs the next APK):**
- **Ad Studio renderer:**
  - The product photo is always drawn whole, centred, with its proportions kept, inside the layout's product area. A blurred copy fills the background.
  - The camera move is clamped so the photo never leaves the frame. The zoom transition is soft (1.12×).
  - Framing rules are in `Framing`, which is unit-tested.
- **Buyer screens:**
  - A new shared `ProductImage` shows the whole photo (`ContentScale.Fit`, like CSS `contain`) over a blurred or neutral backdrop.
  - It is used in the feed, search and rail tiles, Stories, the Fashion hub, the cars and property feeds and cards, and the cart.
  - The feed video uses `RESIZE_MODE_FIT` with a blurred poster behind it.
  - `Crop` remains only for decoration: avatars, shop banners and promo backgrounds.

**Tests:**
- Server unit tests:
  - no Studio transformation crops;
  - old URLs are rewritten correctly and only on our Cloudinary;
  - the rewrite is idempotent;
  - prompts carry the framing rule;
  - motion moves are capped;
  - fit, not crop.
- The Motion test renders a real ffmpeg video with the new framing.
- Emulator tests for the migration: dry run, apply, idempotent apply, rollback, Super Admin only.
- App tests:
  - `Framing` keeps every shape (landscape, portrait, square, panoramic) inside every frame (9:16, 1:1, 16:9) at any camera scale or drift, with the aspect ratio kept.
  - A landscape photo with red and blue edges keeps both edges visible in every frame of four camera moves.

## Phase 2: buyer gallery and AI Studio controls (done, app 7.51.0)
- **Full-screen gallery for buyers (`MediaViewer`):**
  - Every photo opens whole, and the buyer controls the zoom: pinch, or double-tap for 2.5× and again to go back, up to 5×.
  - Panning is limited so the photo can't be dragged off screen. The pager only swipes when the photo isn't zoomed.
  - Next and previous arrows, a "2 / 5" counter, and thumbnails to jump to any photo. Videos play in the same gallery at their own proportions, with controls.
  - It opens from the feed's new **View** button, the photo strip at the top of product details, the property photo pager and the car photos (AI-enhanced or original).
- **Seller compare screen (`CompareScreen`), used in the Fashion Studio's catalogue photos:**
  - A before-and-after slider (drag or tap) with both photos shown whole in the same place.
  - "As buyers see it": the feed and a product card, drawn with the same `ProductImage` the buyer screens use.
  - Full-screen view of both photos.
  - The real dimensions, orientation and quality of the original and the enhanced photo. The app downloads each one at full size and checks its sharpness on the phone, with plain advice when a photo is small or blurry, and a note if the enhanced version is larger than the source.
  - Use as main photo, Regenerate, and Restore my original.
  - "Clean background" or "Keep my background".
  - Catalogue thumbnails are now shown whole (not cropped).
- **Category framing rules (PRD §7) in every generative prompt** (Listing Studio Runway and Motion Studio):
  - fashion: the complete garment, sleeves and hem, never a cropped model;
  - footwear: the whole shoe including sole and heel;
  - vehicles: bumpers, wheels and roof;
  - property: the complete room with true proportions;
  - food: the complete dish, natural colours;
  - anything else: the complete product, centred.
- **Tests:**
  - quality levels and orientation;
  - sharpness tells crisp from blurry;
  - zoom pan limits;
  - gallery screenshots (landscape and portrait photos whole, counter, arrows);
  - compare and buyer-preview screenshots with real image files;
  - server tests for the category rules.
- The blur threshold was measured on test images. Treat it as advice to the seller, not a hard rule.

## Phase 3: media versions and delivery
- Store the dimensions (width, height, orientation) of each photo and video on the listing at upload, so screens reserve the right space and avoid layout jumps.
- **Three versions, recorded explicitly:**
  - the original (immutable);
  - the enhanced master (`c_limit`, `q_auto:best`);
  - delivery sizes made from the master (`f_auto` gives WebP or AVIF where the phone supports it, with widths of 480, 800, 1200 and 1600 chosen by screen size).
  - The app asks for the width it needs, instead of always the full image.
- **Video:** adaptive streaming (`sp_auto` HLS) for Studio videos where Cloudinary supports it, with MP4 as fallback.
- **Retry:** failed media processing can be retried safely. The Studio job already resumes; we add an admin retry.

## Phase 4: back office and QA
- A back office media page: run the reframe migration with a progress view, see media failures, and compare original, enhanced and buyer view side by side.
- The §12 acceptance checks run on real seller photos from staging, chosen with you. I won't use production data without your say.

## Deploy and rollback
- The server changes go out with the normal functions deploy. Only new Studio jobs use the new framing.
- To fix old listings, run `admin_media_reframe` with `dry`, then `apply`. To undo, run `rollback`.
- The app changes need the next APK.
