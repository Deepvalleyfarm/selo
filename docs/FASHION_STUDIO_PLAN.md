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

**1. Variant inventory (server). Money-critical, so it comes first.**
- `listings/{id}.variants[]`: `{ id, colour, sizeSystem, size, sku, priceNgwee?, stock }`, plus `fashion` attributes (audience, type, brand, material, occasion…).
- Size systems as data, which admins can edit: alpha XXS–8XL and S/M-style ranges; women UK/US/EU/IT/FR numeric; men waist/inseam/collar/chest/suit; children (months, 2T–5T, ages 2–16); baby (preemie/newborn/months, weight/height); shoes UK, US men, US women, EU, JP/cm and Mondopoint, with children's and infant tables kept separate and half sizes supported.
- `order_quote`/`order_create` take `variantId`. The server refuses missing or out-of-stock variants and prices each line from the variant. Stock comes off per variant, inside a transaction, on payment, and goes back on refund (the existing rule).
- Seller ownership checks and an audit log for variant and stock changes. Listings without variants work exactly as now.
- Tests: PRD §18 items 2–13 and 19–21 on the emulator.

**2. App: selling and buying with variants.**
- Seller variant editor: pick the size system, tick sizes and colours, then a stock, price and SKU grid.
- Buyer size and colour chips: sold-out sizes are greyed out, and a size must be picked before Add to cart.
- The cart keeps each variant separately.
- Size guide: the seller's own chart comes first, and standard conversions are labelled "approximate".

**3. Fashion Creation Studio (AI).**
- AI Studio → Fashion: pick the audience and product type, upload several photos and videos (reorder, choose the main one, remove).
- Gemini fills in the title, description, features, colours, category, keywords, tags and social copy. Brand, material, size and authenticity are never stated as fact: they show as suggestions for the seller to confirm.
- Cloudinary enhancement and backgrounds that keep the product's real colour. Originals are kept separately.
- The 15 fashion templates in the Ad Studio renderer.
- An assistant that takes instructions such as "premium advert for these sneakers with 15% off".
- Nothing publishes without the seller's approval.

**4. Buyer Fashion hub.**
- Men, Women, Boys, Girls, Children, Baby, Shoes and Accessories.
- Filters: size, colour, audience, type, brand, price, material, style, occasion, location, availability and discounts. The server indexes listings by size and colour so the filters give accurate results.
- Product cards show the colours and sizes available.

**5. Back office and collections.**
- Fashion switch (off until you turn it on), taxonomy, size standards, shoe tables, size-guide and advert templates, upload limits, AI usage and cost, failed generations, and moderation of misleading listings.
- Seller collections ("Summer Collection" and so on): one advert for several products, each keeping its own price and stock.

## Unchanged
Commission, settlement, withdrawal fees, delivery fees, promotions, the ledger and refunds stay as they are. Design takes its general retail ideas from large fashion stores, but uses our own SeloNaChipa branding and layouts.

## Needs an app update
Phases 2 to 4 change the app screens, so they ship in new APKs. Phase 1 and the back office ship with a server deploy.
