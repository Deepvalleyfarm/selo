# Automotive Marketplace & Car Dealer Enterprise (v7.25.0)

Car dealers and private car sellers list cars on the **same seller account**: same login, PIN and Selo Ledger. Buyers search, negotiate, pay in mobile money installments into **Selo Escrow**, inspect the car, accept it in the app, and only then give the dealer a 6-digit handover code that releases the money.

Every country starts **off**. A Super Admin opens car sales per country (type `TURN ON`), then payments separately (type `ENABLE PAYMENTS`) after confirming the providers' per-transaction limits.

## 1. Audit: what the module reuses

| Existing piece | How the automotive module uses it |
|---|---|
| Seller accounts (`users.role = SELLER`) | `users.sellerType` = `CAR_DEALER` or `PRIVATE_CAR` is added beside General and Restaurant. Nothing else about the account changes. |
| Storage paths and rules (from the Mabala repo, unchanged) | `listing-uploads/{uid}/…` (owner upload) is copied by functions to `listing-media/vehicles/{id}/` and `listing-media/dealers/{uid}/` (public). Dealer documents go to `kyc/{uid}/` and dispute evidence to `incidents/{uid}/` (private). |
| Lipila collections and disbursements | `lipila.collect` for each installment (`SELO-VEH-{order}-{seq}`), routed by `processLipilaEvent`. Refunds and excess payments go out through `disburse` (`SELO-REF-…`). |
| Escrow ledger (`escrow_ledger`) | `kind: "vehicle"`. Each payment is `HELD`; on completion it is `RELEASED` in legs: seller_proceeds, commission, platform_fee, third_party_service. Refunds use `REFUNDED`. |
| Receipts (`issueReceipt`) | One receipt per confirmed payment (kind `vehicle`), idempotent per reference. |
| Seller ledger (`sellerStats`, `ledgers/{uid}/entries`) | The dealer's net is credited only at release, so the existing withdrawal flow pays it out. Nothing can be withdrawn while money is in escrow. |
| Delivery-code secret (`DELIVERY_CODE_SECRET`, `hashCode`) | The handover code is HMAC-hashed for checking and AES-GCM sealed so only the buyer can see it. |
| AI advert stack (Gemini, Cloudinary, `adQuota`) | Advert text plus a light-and-colour-only image enhancement (`e_improve`, `e_auto_color`). If either service is down or not configured, the listing falls back to a factual template and the original photos. |
| Geography (`geoData`, `serviceCities`) | Provinces and towns for listings, search and dealer locations. |
| Notifications, SMS and audit (`notify`, `sendSms`, `audit`) | Offers, payments, handover codes, disputes and admin decisions. |

## 2. Data model (all new collections; additive, no migrations)

`dealers/{uid}`, `vehicles/{id}` (+ `private/main`: minimum price, VIN, plate), `vehicleThreads/{id}/messages`, `vehicleQuotes`, `vehicleOrders/{id}` (+ `payments`, `timeline`, `code/main`, `acceptance/main`), `vehicleDisputes`, `vehicleReviews`, `vehicleInspections`, `vehicleRequests`, `vehicleSaves`, `vehicleServicePayables`, `autoConfig/main` (+ `versions`), `autoStats`, `users/{uid}/recentVehicles`.

Firestore rules deny all client access to these collections; everything goes through callables. `autoStats` is readable by admins. 32 composite indexes were added.

### Order states

`RESERVED → PART_PAID → FUNDED → HANDOVER_STARTED → ACCEPTED → COMPLETED`. Side states: `PAYMENT_OVERDUE`, `DISPUTED`, `PARTLY_REFUNDED`, `REFUNDED`, `CANCELLED`, `EXPIRED`.

Money is released only by:
- **the buyer's code** after the buyer accepts in the app, with every release check passing; or
- **an explicit finance decision** in the back office.

Nothing is released on a timer.

## 3. Key rules

- **Photos and video:** at most 5 photos, one per position (side, front, rear, interior, detail), plus an optional walkaround video. Originals are always shown next to any AI-enhanced image.
- **Honesty check:** AI text is checked against the specification for numbers, claims and discounts. If it fails, the factual template is used instead. The dealer must approve the advert before it goes live.
- **Discounts:** a "was" price shows only within the country's maximum discount. A "was" price the car was never listed at is labelled "Original price stated by the seller".
- **Minimum price:** the seller's lowest acceptable price is private. It is used only to suggest counter-offers to the dealer.
- **Specification sources:** every history fact carries a source label: Document attached, Seller-declared or Not provided.
- **Commission:** 3% of the car price plus K100 per sale by default, from the seller's share. A Super Admin sets it under Automotive → Commission. Accepted offers, quotations and orders keep the rate they were made with. See `docs/CAR_SERVICE_COMMISSION.md`.
- **Offers:** offers expire (24 h by default). Accepting one locks the price (48 h by default).
- **Optional services:** each service is a separate quotation line with its payee. Third-party money is held, then recorded as a payable to the provider on completion; it is never paid to the dealer.
- **Installments:** split at the per-transaction limit, e.g. K10,000 in Zambia gives K24,000 = 10,000 + 10,000 + 4,000. The amount of each payment is computed on the server, and never leaves a balance under K100. Transport is added only when the buyer picks it.
- **Overpayments:** a late or excess payment is refunded automatically.
- **Purchase limits:** each buyer can have at most 3 active purchases.
- **Handover code:** valid for 24 h. It locks after 3 wrong tries and can be issued at most 5 times. Only the buyer can see it; admins see its status only.
- **Acceptance record:** stores the checklist, the explicit acknowledgement, the time, the device, the app version and the IP address.
- **Disputes:** money stays locked. Finance decides RELEASE, PARTIAL (the refund cuts the car line first, then dealer services, then third-party services), REFUND or RESUME.

## 4. Integrations and credentials

| Integration | Status |
|---|---|
| Lipila (collections, disbursements, status) | Reused; already configured. |
| `DELIVERY_CODE_SECRET`, SMS secrets | Reused; already configured. |
| `GEMINI_API_KEY` | Optional. Without it, adverts use the factual template. |
| `CLOUDINARY_URL` | Optional. Without it, buyers see the original photos only. |
| **Provider per-transaction limits** | **Must be confirmed** with Airtel, MTN and Zamtel through Lipila before `ENABLE PAYMENTS`. Set `maxTxnMinor` in Automotive Control Centre → Settings. Per-network limits (`maxTxnByProvider`) are supported by the server but not yet editable in the back office. |
| Independent inspectors | No provider is integrated. Operations schedules inspections manually in the back office, and the buyer is told the price first. |
| Vehicle registry (RTSA) and VIN decoding | Not integrated. The VIN is stored privately and shown masked. No registry check is claimed. |

## 5. App (Android 7.25.0)

**Buyer**
- Entry points: home tile "Cars for sale"; Account → My cars and Cars for sale; Support → Car Buyer Protection Centre.
- Screens: marketplace (search, natural-language query, filters, sort), car detail (originals vs AI images, price guide, facts with sources, dealer card), negotiation thread, quotation with services, order (installments, handover code, inspection checklist and acceptance, problem report with photo evidence, review), garage, request a car, compare, public dealer page.

**Seller**
- Entry points: Seller → More → "Sell cars · seller type" and "My car sales"; Account → Sell cars.
- Screens:
  - Seller type picker.
  - Three-step onboarding: details; location and branding; private documents.
  - Dealer dashboard: ledger, escrow, sales and attention list; cars, orders, enquiries and buyer requests.
  - Add a car in three steps: 5 photo slots and video; specification, history sources, private minimum price and services; AI advert review, then approve and publish, or publish with originals.

**Deep links**
- `selo://cars`, `selo://cars/{id}` and `selo://cars/garage`
- `selo://cars/orders/{id}` and `selo://cars/thread/{id}`
- `selo://dealer…`

### Selo AI Studio car templates (app 7.33.0)

Dealers open **Selo AI Studio** from *My cars → Video ad* or from the AI advert step. The studio loads the car's own
photos and details and offers 21 car templates: showroom sky hero, online stock page (spec bar), dealer sheet (gold and
clean), certified pre-owned, festive season, hangar and tarmac, off-road (dunes), workhorse bakkie, family SUV,
luxury night, sport launch, just arrived, price drop, weekend special, hybrid and electric, low mileage, brand new,
first car, city nights and open road. Five car layouts (showroom, spec bar, dealer sheet, launch board, price tag) and
six drawn scenes (sky and skyline, showroom floor, hangar, open road, dunes, city at night) can be mixed freely.

Rules: every word comes from the listing. Specs and highlights are taken from the car's details. Finance lines appear
only if the dealer types them. "Price drop" is offered only when the car has a "was" price, "Low mileage" only under
50,000 km, "Brand new" only for brand-new cars, and "Hybrid & electric" only for those fuels. The car is shown as
photographed and placed on a drawn scene. The finished video is stored as `media.promo` by `auto_vehiclePromo`,
apart from the seller's walkaround video, and buyers see it labelled "Dealer's video ad".

## 6. Back office

**Main → Automotive Control Centre** (`/automotive`) has these tabs:
- **Overview:** KPIs, money by currency, orders by status, countries.
- **Dealers:** verification queue with signed document links (viewing is audited); verify, reject, suspend or reinstate.
- **Listings:** flagged listings; suspend, restore or clear flags.
- **Orders:** payments with a provider status check, hold or lift hold, handover code reset, escrow ledger and timeline.
- **Disputes:** evidence and finance decisions.
- **Payables:** third-party services owed to providers.
- **Inspections:** schedule, add a report, cancel.
- **Settings:** versioned per country; Super Admin only, with typed confirmations.
- **Reports:** CSV export and reconciliation.

## 7. Tests

- `functions/test/auto.test.ts`: 27 unit tests (installment split, discounts, honesty check, query parsing, settlement, partial refunds, state machine).
- `functions/rules-test/auto.integration.test.ts`: 35 emulator tests covering PRD §22 acceptance tests 1–25 and the financial stress tests from the prompt.
- Android screenshot tests `V1`–`V10` in `ScreensScreenshotTest` (demo data).

## 8. Deployment and rollback

```bash
cd ~/selo && firebase deploy --only functions:selonachipa,firestore:rules,firestore:indexes,hosting:backoffice --project mabala-f2d65
```

After deploying, nothing is visible to buyers until a Super Admin turns a country on. To roll back, turn the country's car sales off in Settings (a new version is saved). Open orders keep working, because callbacks, refunds and releases don't depend on the switch. The new collections are additive, so redeploying an earlier functions version leaves existing data untouched.
