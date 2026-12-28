# Fashion Creation Studio: build plan

Built on what SeloNaChipa already has. No second marketplace, cart, ledger or payment path.

## What exists today (checked in the code)
| Area | Today | What Fashion needs |
|---|---|---|
| Listings | One price and one `stock` number per listing (`stockTracked`); category "Fashion" exists | Variants: colour × size, each with its own stock, SKU and optional price |
| Stock | `adjustStock` takes stock away per listing when payment succeeds and puts it back on refund | The same rule, but for each variant, in one transaction |
| Cart / checkout | `CartItem(listing, qty)`; order lines `{listingId, qty}`; the server sets the price | Lines carry `variantId`; the server checks the variant exists, is in stock and what it costs |
| AI | Gemini (listing analysis, `ad_generate`), Cloudinary (enhance, background removal, compositions), Runway/ffmpeg (video), on-device Ad Studio with template families (General, Food, Car, Property) | A FASHION family with 15 templates; a fashion analysis prompt that marks uncertain facts as "please confirm" |
| Back office | Category and config pages, Ad Studio settings | Fashion switch, taxonomy, size standards, shoe tables, templates, AI usage and failures |

## Phases (each one tested and shipped before the next)

**1. Variant inventory (server). Money-critical, so it comes first.** ✅ Done (server, tests). Switched off until a Super Admin turns Fashion on.
- `listings/{id}.variants[]`: `{ id, colour, sizeSystem, size, sku, priceNgwee?, stock }`, plus `fashion` attributes (audience, type, brand, material, occasion…).
- Size systems as data, which admins can edit: alpha XXS–8XL and S/M-style ranges; women UK/US/EU/IT/FR numeric; men waist/inseam/collar/chest/suit; children (months, 2T–5T, ages 2–16); baby (preemie/newborn/months, weight/height); shoes UK, US men, US women, EU, JP/cm and Mondopoint, with children's and infant tables kept separate and half sizes supported.
- `order_quote`/`order_create` take `variantId`. The server refuses missing or out-of-stock variants and prices each line from the variant. Stock comes off per variant, inside a transaction, on payment, and goes back on refund (the existing rule).
- Seller ownership checks and an audit log for variant and stock changes. Listings without variants work exactly as now.
- Tests: PRD §18 items 2–13 and 19–21 on the emulator.

**2. App: selling and buying with variants.** ✅ Done in app 7.49.0.
- Seller variant editor: pick the size system, tick sizes and colours, then a stock, price and SKU grid.
- Buyer size and colour chips: sold-out sizes are greyed out, and a size must be picked before Add to cart.
- The cart keeps each variant separately.
- Size guide: the seller's own chart comes first, and standard conversions are labelled "approximate".

**3. Fashion Creation Studio (AI).** ✅ Done (server and app 7.50.0).
- AI Studio → Fashion: pick the audience and product type, upload several photos and videos (reorder, choose the main one, remove).
- Gemini fills in the title, description, features, colours, category, keywords, tags and social copy. Brand, material, size and authenticity are never stated as fact: they show as suggestions for the seller to confirm.
- Cloudinary enhancement and backgrounds that keep the product's real colour. Originals are kept separately.
- The 15 fashion templates in the Ad Studio renderer.
- An assistant that takes instructions such as "premium advert for these sneakers with 15% off".
- Nothing publishes without the seller's approval.

**4. Buyer Fashion hub.** ✅ Done (server and app 7.51.0).
- Men, Women, Boys, Girls, Children, Baby, Shoes and Accessories.
- Filters: size, colour, audience, type, brand, price, material, style, occasion, location, availability and discounts. The server indexes listings by size and colour so the filters give accurate results.
- Product cards show the colours and sizes available.

**5. Back office and collections.** ✅ Done (server and back office; app part in code 7.51.0, not built yet).
- Fashion switch (off until you turn it on), taxonomy, size standards, shoe tables, size-guide and advert templates, upload limits, AI usage and cost, failed generations, and moderation of misleading listings.
- Seller collections ("Summer Collection" and so on): one advert for several products, each keeping its own price and stock.

## Unchanged
Commission, settlement, withdrawal fees, delivery fees, promotions, the ledger and refunds stay as they are. Design takes its general retail ideas from large fashion stores, but uses our own SeloNaChipa branding and layouts.

## Needs an app update
Phases 2 to 4 change the app screens, so they ship in new APKs. Phase 1 and the back office ship with a server deploy.

## Phase 1: what's in place
- `functions/src/fashion/sizes.ts`: 35 built-in size systems (adult alpha and ranges; women US/UK/EU/IT/FR, petite, plus; men waist, waist × inseam, collar in and cm, chest, suit UK/US and EU; baby months and cm; toddler; children age and cm; shoes UK adult, US men, US women, EU adult, JP/cm, Mondopoint, UK/US/EU children, infant). Admins can add their own.
- `functions/src/fashion/variants.ts`: colour × size lines, each with stock, SKU and optional price. Stable ids, validation, the buyer's choice, stock moves that never go negative.
- Callables: `fashion_sizeSystems`, `seller_listingVariants_save` (owner or agent only, logged in `listings/{id}/inventoryLog`), `admin_fashionConfig_save` (Super Admin, audited).
- Checkout: `order_quote` and `order_create` need an in-stock variant for products with sizes, price it from the variant, and keep `variantId`, `variantLabel` and `sku` on the order line.
- Stock: comes off the variant on payment and goes back on refund (the same rule as now). If two buyers pay for the last one at the same moment, stock stops at 0 and a `stockShortfalls` record is written.
- Security rules: the app can't edit `variants` or the total stock of a product with sizes. The inventory log and shortfalls are server-only.
- Tests: `test/fashionVariants.test.ts` (7) and `rules-test/fashionVariants.integration.test.ts` (7, real callables), plus 3 rules tests.

## Phase 3: what's in place
- Server `functions/src/fashion/ai.ts`:
  - `fashion_analyze` uses Gemini, on up to 4 of the seller's own photos plus an optional instruction.
  - `fashion_enhance` makes catalogue versions through Cloudinary: background, padding and sharpening only, no colour filters. The original is kept.
  - `fashion_applyDetails` is the seller's Apply. Brand and material are saved only when ticked. The enhanced photo leads and the originals go to `originalPhotoUrls` (restorable). Every apply is logged in `listings/{id}/aiLog`.
- Guards (`fashion/ai-rules.ts`):
  - The photos are the only source of truth. Unprovable claims (genuine, authentic, designer, 100% cotton, waterproof, true to size…) are removed: whole sentences from text, words from titles. The seller sees the list of what was removed.
  - Brand and material come back only as "Please confirm" suggestions. Sizes are never suggested.
- Limits and logging: Fashion switch, daily limit per seller (`platformConfig/fashion.aiDailyLimit`, default 30), listing ownership checks. Photos are only read from our own storage or image service. Every run is logged in `fashionAiRuns` (ok or failed, time) for the back office.
- App:
  - Listings → **Fashion AI** opens the studio: photos, audience, the PRD's 21 clothing / 15 footwear / 11 accessory types, an instruction box with quick prompts, an editable draft, "Please confirm", social posts with Copy, catalogue photos, Apply, and Create advert.
  - The Ad Studio gains a **Fashion** family with 15 templates, the best fit first (sneakers, baby, kids, occasion, African, office, sport, sets, men, women).
- Tests:
  - Server: 6 unit tests and 6 emulator tests (the AI model and image upload are stubbed, since the emulator has no network).
  - App: 3 tests, including screenshots of all 15 templates.
- Not tested live yet: real Gemini output and Cloudinary background removal. Background removal needs the Cloudinary background-removal add-on; without it, the "Sharper original" version still works.

## Phase 4: what's in place
- Server `fashion_browse` (`functions/src/fashion/browse.ts`):
  - Reads live Fashion listings in the buyer's country (newest 400, via the existing status + category + date index).
  - Sections: Women, Men, Girls, Boys, Children, Baby, Shoes, Accessories.
  - Filters: type, size in stock, colour in stock (size + colour together must be one in-stock combination), brand, material, style, occasion, price (cheapest in-stock size after the discount), province or district, in stock only, deals.
  - Sorts: newest, price up, price down. Pages of 24. Filter counts per section.
- App:
  - The Home **Fashion** tile opens the Fashion hub: section tabs, sort and Deals chips, a filter sheet, and product cards (photo, price and old price, discount badge, colour swatches, sizes in stock, seller and tick, stock status).
  - Tapping a card opens the product, where the size picker from Phase 2 is used.
- Tests: 6 server unit tests, 3 emulator tests, 2 app tests (with screenshots).
- Limit: the hub filters the newest 400 Fashion listings in memory. That's plenty to start; at large volume it needs a search index.

## Phase 5: what's in place
- Back office **Fashion** page (Content → Fashion), for Super Admin, Operations, Moderators and Finance (only Super Admin can change settings):
  - Figures: live fashion listings, listings with sizes, units in stock, AI-approved listings, 30-day fashion orders, units and sales.
  - Settings: the Fashion switch (still off until you turn it on), AI generations per seller per day (1–500), photos per listing (1–10), extra product types per department.
  - Advert templates: switch any of the 15 fashion templates off (at least one stays on). The app hides switched-off templates.
  - Size standards: the built-in systems, plus your own (add, edit, remove).
  - AI usage for 30 days (analyses and catalogue photos), the latest failed generations, and stock shortfalls.
  - Newest fashion listings, with Pause and Remove (through the existing moderation, so it is audited).
  - Every settings change is audited.
- Seller collections ("Summer Collection", "Men's Office Wear"):
  - Seller app: Listings → **Collections**: create, rename, choose products, delete. Only the seller's own products; up to 60 per collection.
  - Buyer Fashion hub: a row of collections; tapping one shows exactly its live products, each with its own price, sizes and stock.
- The app follows the admin settings: extra product types appear in the Fashion Studio; switched-off templates are hidden in the Ad Studio.
- Tests: 4 emulator tests (admin settings and permissions, overview, collection ownership, buyer browsing by collection), 2 app unit tests, a seller Collections screen test and a hub collections check.
- New indexes: `fashionAiRuns (ok, at)` and `sellerCollections (countryCode, updatedAt)`. They deploy with `firestore:indexes`.

## Instant drafts (server only, no new APK)
- `onFashionListing` writes the AI draft when a fashion listing gets or changes its photos: one version without an instruction and one for each quick prompt. `onFashionStudioOpen` does the same for older listings when their seller opens the studio.
- `fashion_analyze` returns the prepared draft when the photos, audience, type and prompt match. A seller's own instruction, other photos, a different audience or type, or "Create again" within 10 minutes is written live (low thinking, 25-second limit per try).
- The quick prompts are matched by their text: when `FashionStudio.PROMPTS` in the app changes, change `QUICK_PROMPTS` in `prepare-rules.ts` too (a unit test compares them).
- `fashion_analyze` keeps one instance warm. `fashionAiRuns.prepared` shows which answers were instant, and `ms` how long they took on the server.
- Collections `fashionDrafts` and `fashionPrepare` are server only.
