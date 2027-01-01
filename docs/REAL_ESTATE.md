# Real Estate Seller (v7.26.0)

Real Estate is an **additional seller category on the existing seller account**. It is not a separate platform. A seller (General, Restaurant, Car dealer or Private car) adds a Real Estate profile on the same login, PIN, Selo Ledger and payout number. Their existing `users.sellerType` is not changed. Buyers browse a full-screen vertical feed (one property per screen, swipe up for the next). Each listing has clear actions: Make offer, Book viewing, Buy now or Apply to rent. Buyers can also search, compare, make offers, reserve and pay in mobile money instalments. Money is held under the country's escrow arrangement.

**Every country starts off.** The switches are turned on in three separate steps. Each needs a draft by one admin and approval by a *different* Super Admin, who must type a confirmation:

1. `TURN ON`: opens listings and discovery in a country.
2. `ESCROW CONFIRMED`: records the country's authorised escrow partner and arrangement reference. Do this only once the arrangement and the legal requirements are confirmed for that market.
3. `ENABLE PAYMENTS`: lets the country take property payments. This is impossible until step 2 is done.

Holding money in an ordinary platform wallet is **not** treated as escrow. Until a market's arrangement is confirmed, sellers can list properties (free), boost a live listing, take viewings, messages and offers, and agree terms. No purchase, deposit or rent money can be collected.

## 1. Audit: what the module reuses

| Existing piece | How Real Estate uses it |
|---|---|
| Seller accounts and auth (`users.role = SELLER`, `requireUser`) | `propertySellers/{uid}` sits beside the account. No second login, wallet or seller identity. |
| Storage paths and rules (from the Mabala repo, unchanged) | Uploads go to `listing-uploads/{uid}/…`. Functions copy them to `listing-media/properties/{id}/` (public photos and video, at most 5 photos). Seller and property documents stay private in `kyc/{uid}/`. Dispute evidence goes in `incidents/{uid}/`. |
| Lipila collections (`lipila.collect`, `processLipilaEvent`) | Boosts and the Verified tick use the reference `SELO-PRF-…`. Listing and renewing are free and never reach the payment provider. Purchase, deposit, rent and service payments use `SELO-RE-{txn}-{seq}`. Callbacks go through the same idempotent path; one pending payment per transaction at a time. |
| Disbursements and refunds (`disburse`) | Refunds, excess payments and deposit returns. |
| Escrow ledger (`escrow_ledger`, `writeLedger`, `escrow_releases`) | `kind: "property"`. Payments are `HELD`. At settlement they are `RELEASED` in legs (seller proceeds, commission, third-party service) or `REFUNDED`. The release guard makes each settlement happen exactly once. |
| Selo Ledger (`sellerStats.earningsNgwee`, `ledgers/{uid}/entries`) | The seller's net is credited only at release (sale) or at move-in (rent). The normal withdrawal flow pays it out. |
| Receipts (`issueReceipt`) | One receipt per confirmed payment, idempotent per reference. |
| Territory Partner revenue (`platformRevenue` → franchise `processRevenue`) | Stream `property_sales`. The partner share (`share.growthPartnerPct`) is set per country in Real Estate settings. |
| Growth Network (`accrue`, category `property`) | The buyer's referrer earns `share.buyerReferrerPct` of the commission as credits, under the programme's rules. Credits can't be redeemed against property payments. |
| Notifications, SMS, audit (`notify`, `audit`) | Every state change and every admin action. |
| Back office admin roles (`requireAdmin`) | Compliance verifies sellers and reviews documents. Moderators handle listings. Finance decides on escrow and bank payments. Super Admin approves settings. |

## 2. Data model (new collections only; no changes to existing records)

| Collection | Contents |
|---|---|
| `propertySellers/{uid}` (+ `private/main`) | Kinds (owner, agent, agency, developer, landlord, property manager), business details, document paths and per-document status, verification status, Verified-tick subscription. The ID number is private (compliance only); an `idHash` is used for duplicate checks. |
| `properties/{id}` (+ `private/main`) | Listing: category, purpose (SALE or RENT), price, specs, approximate GPS, photos and video, services, offer and buy-now settings, document review. The exact address and owner name are private. The exact address is released to a buyer only after a confirmed viewing or an agreed transaction. |
| `propertyCharges` | Boost (`featured`) and Verified-tick fees, plus listing and renewal fees paid before listing became free. `refundDue` marks money to give back. |
| `propertyOffers` | Offers and counter-offers with expiry and history. Accepting one supersedes the others. |
| `propertyTxns/{id}` (+ `payments`, `timeline`, `agreements`) | Sale or rental transaction, instalment plan, escrow references, commission snapshot, release blockers, decision, settlement. |
| `propertyDisputes`, `propertyReviews`, `propertyReports` | Problems (which freeze the money), reviews after completion, and buyer reports on listings. |
| `propertyViewings`, `propertyThreads` | Viewing requests, and in-app messages with an off-platform payment warning. |
| `rentalApplications` | Tenant applications with recorded consent. |
| `propertySaves`, `propertyAlerts` | Saved properties and saved searches. |
| `propertyPayables` | Third-party service amounts owed (for example a valuer or a lawyer), and fee refunds due (`kind: FEE_REFUND`), paid by finance. |
| `reConfig/main` (+ `versions`, `drafts`) | Versioned per-country configuration (maker-checker). |

### Status lifecycles

- **Seller:** DRAFT → PENDING → APPROVED, INFO_REQUIRED or REJECTED. An approved seller can become RESTRICTED, SUSPENDED or EXPIRED, and can be reinstated. Suspension pauses the seller's live listings; reinstatement restores them.
- **Listing:** DRAFT → PENDING_REVIEW (moderation) → ACTIVE, or straight to ACTIVE where the low-risk rule is on. From ACTIVE it can become PAUSED, UNDER_OFFER, RESERVED, SOLD or RENTED, EXPIRED, SUSPENDED or ARCHIVED. PENDING_PAYMENT is an old status, no longer set (see section 3a).
- **Sale transaction:** AGREED → RESERVED or PART_PAID → FULLY_PAID → COMPLETION_PENDING (the seller marks it complete) → BUYER_CONFIRMED → RELEASE_ELIGIBLE. It ends as SETTLED, PARTLY_REFUNDED or REFUNDED, or as CANCELLED. A DISPUTED transaction can be entered from any holding state and freezes the money.
- **Rental transaction:** AGREED → paid → ACTIVE_TENANCY at move-in. The first rent goes to the landlord less commission; the deposit stays held. At the end, the deposit return is proposed and accepted, and the transaction becomes ENDED.

## 3. Key rules

- **Two separate checks.** *Seller verification* confirms identity and business against the country's document registry. *Property document review* is done per listing, and shows buyers "Documents reviewed" with the reviewer's summary and its limits. A review is never a title search, survey or legal opinion. The app shows the two separately.
- **The default Zambia document registry** is a starting point only. Compliance must confirm each document type, issuer and requirement before the country is opened.
- **Offers.** An offer below 40% of the asking price is refused. Offers expire after the hours configured for the country. The seller can accept, counter or decline.
- **Payments.** Payment plans are FULL, TWO (50/50) or FOUR (20/30/30/20), plus custom schedules up to `maxInstalments`. Each payment is at most `maxTxnMinor`; confirm the provider's limit before enabling payments. Large sums can be paid by bank transfer: one finance user records it with the bank reference, and a different finance user confirms it against the statement.
- **Missed instalments.** After `graceDays`, a missed instalment counts as missed. After `missedToCancel` missed instalments the transaction can be cancelled, and money held is refunded under the agreed terms.
- **Before any payment**, the buyer must agree to the terms (agreement version 1, recorded with time and party).
- **Excess and late payments** are never kept. They are marked REFUND_DUE and returned.
- **Release.** Release happens only after the buyer confirms completion, or after an admin decision. Finance proposes RELEASE, PARTIAL or REFUND, and a *different* finance user confirms by typing the outcome. A hold blocks release. Commission is charged only on what is released.
- **Country isolation.** Every record carries `countryCode` and `currency`. Fees and limits come from that country's configuration. Reports and totals never mix currencies.
- **Server-side enforcement.** Access, amounts, state transitions and idempotency are enforced on the server. Firestore rules deny all client writes to the Real Estate collections, and reads are limited to the parties.

## 3a. Listing is free; boosting is optional

- **Free for everyone.** Sellers and agents list and renew any property, for sale or rent, in every country, with no payment step. This is fixed in code (`listingLine` in `core.ts`, and `publish.ts`): amounts left in saved settings are ignored and dropped. Only the days live (`listingFee.saleDays`, `listingFee.rentDays`) can be set.
- **Submitting** (`re_listingSubmit`) runs the same checks as before, then the listing goes to review, or live where the low-risk rule allows it. Submitting twice changes nothing.
- **Renewing** (`re_listingStatus` with `action: "renew"`) gives a full period from today. Tapping it again doesn't add more, so listings nobody looks after still expire. An expired listing goes back through moderation.
- **Boosting** (the `featured` product) is sold only from Manage listing, and `re_chargePay` refuses it unless the listing is live. It can be bought again when the last boost has ended.
- **The Verified tick** is a separate product and is never part of listing.
- **Apps up to 7.59.0** still call `re_listingSubmit` and then `re_chargePay`. The server submits (or renews) for free, sends no payment prompt and answers with a message. "Feature it" ticked on the publish step is not charged. The "Feature it" button on a live listing still works.
- **Listings that were waiting for a fee** (PENDING_PAYMENT) go to review when the seller taps submit, or by themselves on the next 15-minute scheduler run. One with missing details goes back to draft and the seller is told what to add.
- **A listing fee that arrives late** is recorded, the listing proceeds, and the amount is marked `refundDue` and listed under Payables. It is not booked as revenue and not sent back automatically: finance refunds it and records the reference.
- **Fees already paid:** Reports → Fees paid (CSV) has `listing_fees`, `refund_due` and `refund_status` columns.

## 4. API (callables, region and codebase as existing)

- **Seller:** `re_sellerGet`, `re_sellerSave`, `re_sellerSubmit`, `re_fees`, `re_chargePay`, `re_chargeStatus`, `re_listingSave`, `re_listingSubmit`, `re_listingStatus`, `re_myListings`, `re_aiDescribe`, `re_sellerDashboard`, `re_offers`, `re_offerRespond`, `re_viewings`, `re_viewingRespond`, `re_applications`, `re_applicationRespond`, `re_sellerComplete`, `re_growth`.
- **Buyer:** `re_locations`, `re_home`, `re_feed`, `re_search`, `re_listing`, `re_compare`, `re_calc`, `re_assistant`, `re_save`, `re_alerts`, `re_alertSave`, `re_report`, `re_sellerPublic`, `re_viewingRequest`, `re_offer`, `re_offerGet`, `re_buyNow`, `re_agree`, `re_pay`, `re_txn`, `re_myDeals`, `re_confirmComplete`, `re_cancel`, `re_dispute`, `re_disputeRespond`, `re_review`, `re_apply`, `re_moveIn`, `re_tenancyEnd`, `re_orderServices`, `re_thread`, `re_threads`, `re_message`.
- **Back office:** `admin_re_overview`, `admin_re_sellers`, `admin_re_seller`, `admin_re_sellerDecide`, `admin_re_docReviews`, `admin_re_listing`, `admin_re_docReview`, `admin_re_moderation`, `admin_re_moderate`, `admin_re_reportClose`, `admin_re_txns`, `admin_re_txn`, `admin_re_hold`, `admin_re_paymentCheck`, `admin_re_bankRecord`, `admin_re_bankConfirm`, `admin_re_decide`, `admin_re_decideConfirm`, `admin_re_decideCancel`, `admin_re_disputes`, `admin_re_disputeAction`, `admin_re_rentals`, `admin_re_payables`, `admin_re_payablePaid`, `admin_re_config`, `admin_re_configDraft`, `admin_re_configApprove`, `admin_re_configReject`, `admin_re_reconcile`, `admin_re_report`.
- **Scheduler:** `scheduled_realestate` handles offer expiry, listing expiry, instalment reminders and missed instalments, Verified-tick expiry, and reservation expiry.

## 5. Configuration (Back office → Real Estate Management Centre → Fees & settings)

All values are per country. Defaults (Zambia, in ngwee):

| Setting | Default |
|---|---|
| Switches | Everything off |
| Listing and renewing | Free. Sale listings stay live for 90 days, rent for 60 days |
| Boost (featured) | K200 for 14 days, live listings only |
| Verified tick | K2,400 per year for individuals; K6,000 per year for companies |
| Commission | Sale 2%; rental 5% of the first month; services 10% |
| Territory Partner share of commission | 25% |
| Buyer's referrer share | 15% (Growth credits) |
| Payments and offers | Up to K10,000 per payment by default (the mobile money limit; a value already saved for a country stays until it is changed); up to 12 instalments; 7 grace days; cancel after 2 missed; reservations up to 30 days; offer validity 24, 48 or 72 hours |

Every approved change is a new version that keeps the full before and after configuration. **Rollback:** draft the previous version's values and approve it.

## 6. App (Android 7.26.0)

- **Buyers.** Open Property from Parcels & services or from Account. This shows the vertical feed (Buy or Rent), with a side rail for Save, Share, Message, Video and Details, and action buttons. Also in the app:
  - plain-language search with filters, a map and compare;
  - property detail (seller checks and document review shown separately, safety box, report);
  - offers and counter-offers;
  - deal page (terms, schedule, payments by purpose, escrow steps, confirm completion, dispute, review);
  - rental application, move-in and deposit return;
  - My property (saved items, offers, deals, viewings, messages).
- **Sellers.** Choose Seller type → Real estate. Setup has three steps (kinds, details and ID with payout number, then documents). The dashboard has six tabs (home, properties, offers, rentals, viewings, ledger). The Add property wizard has four steps (category and specs, location with 5 photos and a video, ownership documents, then submit for free). There are also listing actions (pause, renew for free, boost a live listing, sold or rented) and the Growth Network page.
- **Links.** `selo://property/...` opens the right screen.

## 6a. Selo AI Studio real estate templates (app 7.34.0)

Sellers make a video ad for a property on the phone: **My properties → a listing → "Video ad · Selo AI Studio"**, or
**Photos are always seen.** Public addresses are built in one place, `functions/src/media/publicUrl.ts` (property, cars and car hire),
from the Admin SDK's default bucket, which is where files are written. Never build one from the project ID. Addresses saved earlier with
the wrong bucket (enquiries, offers, transactions, hire bookings, car enquiries) are corrected when they are read, so no data script is
needed. Listings with photos under the older literal `"media.photos"` key are read with `photosOf()`. In the app, picked photos are saved
to the listing as soon as they finish uploading (with **Try again** if the upload or the save fails), an unpublished listing with no photos
shows **Add photos** (route `propertyEdit/<id>?photos=1`), and a photo that can't load shows "Tap to retry" instead of a blank box.

**"Make a video ad in Selo AI Studio"** on the photos step of the listing form (route `adstudio/property:<id>`).

- **Layouts** (own SeloNaChipa design, in the style of the leading property portals and agencies): listing card with a facts
  bar (size, plot, beds, baths), photo gallery with a thumbnail grid and Beds/Baths/Size/Plot columns, lightbox with a
  coloured "House for sale in …" header and pager dots, "just listed" / "new price" board, open-house card, "to let" board
  on posts, luxury estate frame, land & plots sheet.
- **20 templates** chosen for the listing (`PropertyAdDirector`): rentals lead with the to-let board, land with the plot
  sheet, commercial with the business gallery, developments with the development header, apartments with the city lightbox,
  pools / 5+ bedrooms with the luxury frame, gardens with the garden board.
- **Honesty rules**: every fact comes from the listing (`re_listing`, owner view adds `rawSpecs` and `previousPriceMinor`).
  "New price" appears only when the listing's price history has a higher earlier price. The rental deposit and minimum term
  come from the rental terms. A sale payment estimate and an open-house date/time appear only if the seller types them —
  Selo AI never estimates repayments. Highlights are the listing's facilities plus real statuses (documents reviewed,
  verified seller).
- **Photos** are shown whole and full-frame with a gentle pan or push-in; property photos are never cut out or placed on a
  drawn scene.
- **Applying the ad**: `re_listingPromo({ listingId, videoPath, posterPath, design })` (owner only; `remove: true` takes it
  down) copies the MP4 and poster to `listing-media/properties/<id>/promo-<ts>.*`, apart from the genuine photographs, and
  saves the design. Buyers see it in `re_listing.media.promo` labelled "Seller's video ad (made with Selo AI Studio from the
  listing photos)".
- Tests: `PropertyAdsTest` (facts, fit rules, round trip, response parsing, renders every template and format to
  `android/app/build/outputs/adstudio/property/`), and "Selo AI Studio video ad on a property" in
  `functions/rules-test/realestate.integration.test.ts`.

### Land, farm and commercial templates (app 7.35.0)

Three more layouts follow the conventions of the main land, farm and commercial property portals: a photo, then a data sheet of the facts buyers filter on.

| Layout | Used for | What it shows |
|---|---|---|
| `land_sheet` (Land data sheet) | Plots, stands, residential and commercial land | Photo, headline, place, price, price per area, a two-column details table (size, dimensions, land use, tenure, survey, road access, water, electricity, subdivision) |
| `farm_board` (Farm board) | Farms and smallholdings (`AGRICULTURAL`) | Photo with an organic edge, price per hectare or acre, icon tiles for land size, tenure, use, water, electricity and road access |
| `commercial_sheet` (Commercial sheet) | Offices, warehouses, industrial, retail | Photo, a For sale / For lease bar, price per m², metric tiles (building size, land size, use, floors, units, parking bays, power, loading, storage, zoning, tenancy) |

15 new templates (35 in total) are picked by what the listing says:

- **Land:** Land data sheet, Build your dream home (residential land), Serviced plot (only when the listing gives both water and electricity), Titled land (only when tenure is a title deed or certificate of title), Your piece of land, Commercial land (land use is commercial, industrial or mixed).
- **Farms:** Farm board, Borehole on site (only when a borehole is listed in facilities or water), Room to grow.
- **Commercial:** Commercial data sheet, For lease (rent listings), Office space, Warehouse & industrial, Retail & shop, Tenanted investment (only when the listing names a tenant; never for "vacant").

Honesty rules:

- Every badge ("Water & power", "Title deed", "Borehole on site", "Tenanted", "For lease") is shown only when the listing data supports it. A detail of "none", "no" or "n/a" counts as not provided.
- The price-per-area line ("≈ K60,000 / ha") is the asking price divided by the listed size. It is not a valuation. It is left out when the size is 1, the unit is unknown or there is no price.
- The details table is filled from the listing. The seller can edit, add or remove rows in the studio (up to 10), and the edits are kept when they switch template.
- No server change: `re_listing` already returns `rawSpecs` to the owner.

## 7. Back office: Real Estate Management Centre (`/realestate`)

The centre has these sections:

- **Overview:** KPIs, money by currency, and country switches.
- **Sellers:** verification with private document links (15 minutes, audited) and per-document status.
- **Documents:** property document reviews.
- **Moderation:** pending, flagged and reported listings.
- **Transactions:** ledger totals, payments (with status checks), bank payments (maker-checker), escrow decisions (maker-checker), holds and timeline.
- **Disputes, Rentals and Payables** (service amounts and fee refunds due).
- **Fees & settings:** drafts, approval with typed confirmations, the document registry and version history.
- **Reports:** CSV reports and reconciliation.

## 8. Tests

- **Unit** (`functions/test/realestate.test.ts`): 42 tests covering configuration defaults and validation, free listing, boost and tick prices, commission bands and the sharing split, instalment plans, offer floors, state transitions, partial outcomes and country isolation.
- **Emulator lifecycle** (`functions/rules-test/realestate.integration.test.ts`): 33 scenarios. They cover:
  - configuration maker-checker;
  - the same account keeping its car-dealer type;
  - compliance approval;
  - free listing and renewal, the 7.59.0 app flow, boosting only when live, listing fees in flight, and moderation;
  - feed and search;
  - viewing that reveals the address;
  - offers and counters;
  - paying only after agreeing, with failed and duplicate callbacks, partial and full payment;
  - completion → maker-checker release → seller net, ledger balance 0, Territory Partner revenue and Growth accrual;
  - reconciliation;
  - refund on cancellation;
  - dispute freeze, late payment becoming REFUND_DUE, and a PARTIAL decision;
  - rental move-in and deposit return;
  - expiry by the scheduler.
- **Regression:** the full emulator suite (516 tests) and the 708 unit tests pass with Real Estate added.
- **Android:** screenshot tests RE1 to RE11, and `PropertyFreeListingTest` (RE15 to RE17).

See also [MARKET_FEED.md](MARKET_FEED.md) for the combined Cars & Property feed.

## 9. Deployment and rollback

1. Deploy (additive; no existing records are changed):
   ```bash
   cd ~/selo && firebase deploy --only functions:selonachipa,firestore:rules,firestore:indexes,hosting:backoffice --project mabala-f2d65
   ```
2. Wait for the new indexes to finish building (Firebase console → Firestore → Indexes).
3. In the back office, compliance confirms the country's document registry and drafts any fee changes. A different Super Admin approves `TURN ON`. Listings and viewings then work, but nothing can be paid into escrow yet.
4. Only after the authorised escrow partner arrangement and the legal requirements are confirmed for that market: draft the partner name and arrangement reference, and tick the confirmation. A different Super Admin approves by typing `ESCROW CONFIRMED`. Then draft payments on and approve with `ENABLE PAYMENTS`. Start with a low `maxTxnMinor` and a small pilot.
5. Run Reports → Reconciliation daily during the pilot.

**Rollback.** Turning a country's payments or Real Estate off (draft and approve) stops new activity immediately. Transactions already in progress keep their money in escrow and can still be decided and released by finance. The functions are additive: redeploying the previous release removes the callables without touching other sellers' data.
