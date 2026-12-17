# Banner studio (7.42.0)

Admins build the sponsored banners on the app's welcome and home screens in the back office: **Banner studio**
(the page that was "Banners & content"). They pick a design template for the business type, add a photo, type
the words, choose what the button opens and publish. Phones show the change within seconds.

## In the back office

Slots 1 to 10. Each slot shows its banner as phones see it, with Live, Paused, Ended or Empty, and where it shows.
**Create banner** or **Edit banner** opens the studio:

1. **Pick a design.** 11 business types with 3 templates each (33 in all): Food & restaurants, Groceries &
   fresh produce, Clothing & fashion, Cars & vehicles, Real estate, Electronics & phones, Beauty & health,
   Home & furniture, Solar & energy, Hardware & building, Services & events. The gallery shows each template
   filled with the admin's own words, or a sample if they haven't typed any yet.
2. **What the button opens.** A product, a car, a property, a shop, a web page outside the app (https only) or
   nothing (no button). For a product, car, property or shop, search live items by name or paste an ID. Picking
   one fills in any empty headline, advertiser line and price, and uses the item's own photo if there is no
   photo yet. Button text: Shop now, Buy now, Order now, Book now, View car, Test drive, View property,
   Book a viewing, See menu, Learn more, Get offer or Call now, or any custom text up to 16 characters.
3. **Photo and words.** Upload a photo (JPG, PNG or WebP, under 5 MB, best 1200 × 720). Headline (48
   characters), advertiser and location (60), price (24, written as it should show, for example K2,450 or
   KES 1,250,000) and an optional badge (14, for example -10%, NEW or HOT).
4. **Where and when.** Welcome screen (before log in), home screen or both. Optional end date. Show in app on or
   off.

The preview on the right shows the banner exactly as phones draw it. **Save & publish** checks everything on the
server and lists anything to fix in plain words. **Take down** empties a slot.

### Layouts

| Layout | Look |
|---|---|
| split | Colour background, words on the left, round photo on the right |
| photo | Full photo with a dark fade and white words (a photo is required) |
| card | Light card, words on the left, photo panel on the right |
| deal | Bold colour with a big round badge, for offers and discounts |

Template colours live in `functions/src/banners/templates.json`. Add a template there (id, type, name, layout,
colours) and it shows in the studio after the next back office and functions deploy. The app needs no update:
each published banner stores its own layout and colours.

## In the app

- **Welcome screen:** banners set to show there. Tapping a product, car, property or shop banner remembers it and
  opens it right after log in or sign up. A web page opens straight away in the browser.
- **Home screen (buyers):** banners set to show there, under Quick actions. Tapping opens the product, car,
  property or shop, or the web page.
- Banners slide every 6 seconds. A banner with an end date stops showing after that day.
- Banners saved before 7.42.0 still show, in their old design, on both screens.

## Rules (server)

`admin_bannerSave`, `admin_bannerRemove` and `admin_bannerTargets` (moderator role; super admins always pass).

- The template must exist; a full photo template needs a photo.
- Photos must be uploaded in the studio (Firebase Storage `content/banners/`), or be the linked item's own photo,
  which the server reads from the item. Other image links are refused.
- Web addresses must be https, a public domain name (no IP addresses or localhost) and have no user name or
  password.
- A linked product, car, property or shop must be live (product `live`; car `AVAILABLE` or `RESERVED`; property
  `ACTIVE`, `UNDER_OFFER` or `RESERVED`; shop: a seller account).
- A button needs text unless it opens nothing. The end date must be in the future.
- Every save and take-down is written to the audit log (`banner.save`, `banner.remove`).

Stored in `contentBlocks/advert-{slot}` (`type: "advert"`), the same documents older apps read. Older apps keep
working: they get `category`, `priceNgwee` (from a K price) and `listingId` as before.

Storage: the `content/` folder is already public-read and moderator-write in the Mabala repo's storage rules
(`storage.rules`, SeloNachipa section). No storage rules change is needed.

## Files

- Server: `functions/src/banners/` (`templates.json`, `rules.ts`, `index.ts`)
- Back office: `backoffice/src/pages/Content.tsx`, `backoffice/src/lib/banners.tsx` (uses the server's catalogue
  and checks), `backoffice/src/pages/bannerDemo.ts`
- App: `ui/components/Banners.kt` (templates, carousel, tap handling), `data/model/Models.kt` (`Advert`),
  `FirebaseBackend.adverts()`, welcome screen and buyer home
- Tests: `functions/test/banners.test.ts`, `functions/rules-test/banners.integration.test.ts`,
  `android/app/src/test/.../ui/BannerStudioTest.kt`
