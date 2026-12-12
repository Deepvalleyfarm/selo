# Mobility PRD — repository audit and implementation plan

This audit was written before any mobility code changed. It covers the SeloNaChipa Rider App PRD: intelligent mobility, passenger ride-hailing, carpooling and parcel/cargo transportation. The rule throughout is **extend what exists**: no second booking engine, rider database, escrow ledger or Guardian.

## 1. What already exists

| Area | Where | What it does today |
|---|---|---|
| Accounts and roles | `functions/src/auth.ts`, `users/{uid}` | One account per phone number. Roles are BUYER, SELLER, AGENT and RIDER. Riders start as `PENDING_VERIFICATION` and join `kycQueue`. |
| Rider sign-up | `RegistrationWizard.kt` (11 pages) | Every rider fills in the same form. **Driver's licence front/back is required for everyone, cyclists included.** The rider picks a vehicle (Motorbike, Bicycle, On foot, Car, SUV, Pickup, Van, three truck sizes), the services they want (passenger, parcels, cargo) and a passenger class. |
| Rider approval | `admin.ts` `admin_kycDecide` | **One decision** sets `kycStatus=VERIFIED` and `accountStatus=ACTIVE`. Every service the rider ticked is then live; there is no per-service approval. |
| Services a vehicle can offer | `trips/model.ts` `servicesFor`, `cleanServices` | Passenger rides: Motorbike, Car, SUV, Van. Cargo: Pickup, Van and trucks. Parcels: everything except trucks. |
| Passenger trips | `trips/index.ts`, `trips/model.ts`, `trips/areas.ts` | Quote, request, smart-dispatch waves, accept, arrive (geofenced), 4-digit boarding PIN, start, end (geofenced), passenger confirmation, auto-confirm, refunds, admin settle. Ride tiers are Bike, Ordinary, Comfort and Luxury. Country, province, city and zone switches exist, with a TURN ON confirmation. |
| **When the passenger pays** | `trip_request` → `collect()` → `onTripCollection` | **Lipila collects the full fare at request time** (`PENDING_PAYMENT` → `SEARCHING`), before any driver accepts. This is the risk the PRD removes. |
| Escrow and ledger | `ledger.ts` `writeLedger`, `escrow.ts` `disburse` | The ledger is append-only (HELD / RELEASED / REFUNDED). Disbursements use references (`SELO-REF-…`). Late or duplicate collections are refunded automatically. |
| Guardian | `guardian/`, `safety.ts` | Trusted contacts with OTP, SOS for all roles, a distress PIN, incidents in `sosAlerts`, SMS caps, retention rules, a driver ID QR code (`riderCode`), trip share links and an overdue-trip check-in. |
| Dispatch | `dispatch.ts` `offerInWaves` | Scored waves (distance, rating, acceptance and so on) that grow each round. It is used by both parcels and trips. |
| Parcels and cargo | `parcels.ts`, `parcel-rules.ts`, `tariffs.ts`, `deliveryConfirmation.ts`, `logistics/` | Weight bands from under 1 kg up to 3–8 t. Vehicle tariff categories with a maximum load. Pickup PIN, collection photo, 5-digit delivery code with geofence, failed delivery, return to sender, claims, inter-town hubs, corporate and courier accounts. |
| **Small parcels to big vehicles** | `broadcastParcel`, `tariffs.riderEligible` | Parcels of 5 kg or less go to every rider ("≤ 5 kg: every rider"). A larger category always qualifies for a smaller job, and riders with no `services` field pass every service check. **A 1 kg parcel can reach a van, pickup or (legacy) truck rider.** |
| Back office | `Safety.tsx` (trips operations), `Riders.tsx` (live map), `Kyc.tsx`, `Tariffs.tsx`, `Zones.tsx`, `Demand.tsx` | Trip list, settle and refund, trip settings, ride areas, rider KYC queue, live map, zones and tariffs. |
| Tests | `test/` (722 unit tests), `rules-test/guardian.integration.test.ts` (trips), `parcel-baseline` | The trip lifecycle and parcel baseline are covered on the emulator. |

## 2. Gaps against the PRD

| PRD requirement | Today | Gap |
|---|---|---|
| §3.2 Pay only after the driver arrives, the PIN is verified and the passenger authorises payment | Pays at request | **Critical**: new payment step after PIN, before start |
| Driver can't start an unpaid trip | PIN starts the trip | **Critical**: start requires a confirmed payment |
| Driver cancels after payment → automatic refund | Driver withdrawing sends the trip back to searching with the money still held | **Critical**: refund each payment separately, then reassign unpaid |
| Payment timeout must not start a ride | n/a | Add a timeout; a late success is refunded |
| §3.1 Cyclist and motorcycle never carry passengers by default; van and truck only if the country authorises them | Motorbike (Bike tier) and Van may carry passengers | **Critical**: per-country list of passenger vehicles, default Car and SUV |
| §3.1 A truck never gets a 1 kg parcel | Can happen | **Critical**: minimum and maximum load per vehicle, checked at quote, broadcast and accept |
| §4 Role-adaptive onboarding; cyclists never asked for a licence | Same form for all; licence always required | **Critical**: operator type first, then requirements for that type |
| §4.4 Independent approvals per service | One KYC decision | **Critical**: `serviceApprovals` per service; admin approves, rejects, suspends or reinstates each one |
| Licence class and expiry; document expiry | Not captured | Licence number, class and expiry; insurance and roadworthiness expiry. Expired documents block dispatch. |
| §7.2 / §12.2 Driver reliability: cancellation thresholds, fake arrivals, temporary restriction, safety exemptions | Only acceptance rate | New reliability record and thresholds |
| §5.3 Book for someone else | Passenger is always the booker | Phase C |
| §6 Carpooling with separate escrow per seat | None | Phase C (the PRD itself says launch it after rides are proven) |
| §5.2 Driver offers, passenger choice, negotiated fare | Automatic only | Phase C |
| Scheduled rides, multi-stop, preferences, corporate rides | None for passengers | Phase C/D (corporate reuses `logistics/orgs`) |
| §8 Parcel dimensions | Weight only | Optional dimensions plus per-vehicle maximum dimensions (Phase B) |
| §9 Mobility Control Centre | Spread over several pages | One page: country services, passenger vehicles, load limits, driver service approvals, reliability, live trips |

## 3. How it is built

- **Trip states.** The existing names are kept so the apps and back office keep working. Two states are added:
  `SEARCHING (unpaid) → DRIVER_ASSIGNED → DRIVER_ARRIVED → [PIN verified] AWAITING_PAYMENT → [Lipila confirmed] PAYMENT_CONFIRMED → [driver starts] IN_PROGRESS → AWAITING_CONFIRMATION | COMPLETED → escrow RELEASED`.
  PRD names map onto them: MATCHING = SEARCHING, ACTIVE = IN_PROGRESS, COMPLETION_PENDING = AWAITING_CONFIRMATION, SETTLED = escrow RELEASED.
  Trips created before this change (`payAt` unset) keep their paid-at-request rules until they finish. No data migration is needed.
- **Every payment attempt** is a document at `trips/{id}/payments/{ref}`: requested, paid, failed, refunded. A refund is per attempt and idempotent (`SELO-REF-<ref>`). A second success, a late success after cancellation, or a success after the trip moved on is refunded automatically.
- **Service approvals.** `users.serviceApprovals.{passenger|parcels|cargo|carpool} = {status, reason, at, by}`. Riders approved before this change (KYC VERIFIED, no `serviceApprovals`) are treated as approved for the services they had. Nobody loses work at deploy.
- **Vehicle permissions.** `config/mobility` holds the per-country passenger vehicles (default Car and SUV), whether cars may carry parcels, the per-vehicle load limits (kg and cm) and the reliability thresholds. Dispatch, accept and every state change check them on the server.
- **Operator types.** CYCLIST (Bicycle, On foot), MOTORCYCLE, CAR (Car, SUV), VAN (Van, Pickup), TRUCK (three sizes). Requirements come from a per-type table that a country can override.

## 4. Phases

| Phase | Scope | Status |
|---|---|---|
| A | Pay at boarding, payment attempts, refunds, timeout, driver cancel and reassign, reliability engine | This round |
| B | Operator types, document requirements, per-service approvals, passenger vehicle authorisation, parcel load and size limits | This round |
| A/B UI | Rider sign-up by operator type, passenger Pay step, driver flow (Verify PIN → wait for payment → Start), Mobility Control Centre | This round |
| C | Book for someone else, carpooling (journeys, seat holds, escrow per seat), driver offers / negotiated fare, scheduled rides | Next |
| D | Corporate rides, passenger preferences, multi-stop, predictive matching | Later |

## 5. Production notes

- Passenger trips are **off by default** (`config/trips.enabled=false`). Nothing changes for customers until a Super Admin turns them on.
- **If Bike rides are already priced and on in a country**, they stop finding drivers after this deploy until a Super Admin adds Motorbike to that country's passenger vehicles. This is the PRD's default; check the Mobility Control Centre before deploying.
- Van riders who carry passengers today are in the same position: Van must be authorised for passengers per country.
- Van, pickup and truck riders stop receiving parcels below their minimum load (defaults are in §3, editable).
- Riders from before this change keep the jobs they had: ID-verified riders with no `serviceApprovals` count as approved for what their vehicle and saved `services` allowed. Riders who never saved `services` keep parcels and cargo, but not passengers; they ask for passengers in the app ("Services you offer").

## 6. Completion report (v7.28.0)

**Built (server, commit a6802b0)**
- Pay at boarding: booking is free. After the PIN check the trip moves to `AWAITING_PAYMENT`, then the passenger pays (`trip_pay`, up to 5 attempts, each `trips/{id}/payments/{ref}`). The Lipila callback moves it to `PAYMENT_CONFIRMED`, and only then can the driver start. The callback is idempotent: duplicate, late or superseded successes are refunded. On timeout the booking is released with no charge.
- Cancellations: a driver hand-back before payment costs nothing and the trip goes back to dispatch. Between payment and start, the payment is refunded automatically. A passenger cancel refunds whatever is held.
- Reliability: events (accept, complete, counted and exempt cancels, false arrivals), warning, pause, staff review alert, admin lift with reason. Safety, breakdown, emergency and passenger no-show cancels never count.
- Operator types and per-service approvals, documents per type (cyclists are never asked for a licence), expiry reminders at 30/7/1 days and on expiry (`scheduled_mobilityExpiry`, new function), and expired documents blocking dispatch.
- Vehicle matrix: passengers by Car and SUV only by default. Widening needs a Super Admin plus `AUTHORISE`. Parcel min/max kg and dimensions per vehicle are enforced at quote, create, broadcast and accept.

**Built (apps and back office, this commit)**
- Rider sign-up starts with "What type of service do you want to provide?". The documents asked for follow the type.
- Rider "Services you offer": status per service, the reason for any pause, "ask to offer", renewed document dates sent for review, the next expiry, and the pause notice. The Rides menu shows only when passengers are approved and allowed.
- Passenger trip screens: no charge at booking, a "Pay at pickup" card with a countdown, and cancel labels ("no charge" / "full refund").
- Driver trip screens: Verify PIN → waiting for payment → Start trip, plus a hand-back with a reason.
- Back office **Mobility Control Centre** (`/mobility`):
  - driver registry with filters (waiting, paused, expiring);
  - approve, reject, suspend and reinstate per service, with the missing documents shown;
  - lift a pause;
  - country passenger vehicles, car parcels, load limits, reliability thresholds and payment timeout.
  - Live rides and refunds stay in the Safety Command Centre.

**Tests**
- 743 unit tests, including 21 mobility tests.
- Full emulator suite: 43 files, 539 tests, including 14 mobility acceptance tests for PRD §16. They cover pay-at-boarding, timeout, double callbacks, cancellations, reliability, onboarding, the vehicle matrix, load ranges, and malicious calls (paying for someone else's trip, starting without payment, self-approval, config writes by non-super-admins).
- The back office was checked in demo mode.

**Security notes**
- Every state change is checked on the server. The app's buttons are convenience only.
- A rider can't write `serviceApprovals`, `operator` or `reliability`: they go through callables, and the existing user rules block direct writes.
- Only a Super Admin changes `config/mobility`. Widening needs `AUTHORISE`, and every change is audited.
- The licence number is stored only in `private/kyc`.

**Not done in 7.28.0** (built in Phase C/D, §7)
- Book for someone else, carpooling (the switch exists and stays off), driver offers, scheduled rides, corporate rides, preferences and multi-stop.
- Passenger rides stay off until a country has verified drivers, Lipila collections and Guardian on (PRD launch rule).

## 7. Phase C/D completion report (v7.29.0)

Everything extends the existing trip engine, escrow ledger, Lipila routing, dispatch and Guardian. Each option is **off per country** until a Super Admin switches it on in the Mobility Control Centre (Rules & booking options). Driver offers, business rides and carpooling also need `AUTHORISE`. "Book for someone else" is on unless switched off, but it only works where passenger rides are on.

**Phase C**
- **Book for someone else.** The booker gives the traveller's name and number and chooses who pays.
  - The traveller is texted the boarding PIN and trip link, then the driver, car and plate.
  - The driver sees the traveller's name.
  - If the traveller pays, the payment prompt goes to their phone automatically once the driver checks the PIN.
  - One active ride per traveller number.
- **Scheduled rides.** Status `SCHEDULED`: 30 minutes to 7 days ahead, and no drivers are offered it.
  - At about 45 minutes before pickup, eligible online drivers in the city get a heads-up.
  - At 15 minutes before pickup it moves to `SEARCHING` and normal dispatch runs. The search timeout runs from the pickup time.
  - It is free to cancel and doesn't block booking a ride now.
- **Driver offers / negotiated fare.**
  - The passenger can propose a fare.
  - Notified drivers offer within 80–150% of the platform fare; offers expire after 180 s.
  - The passenger chooses, and the driver is re-checked in a transaction.
  - Fees are recomputed on the agreed fare (platform % and Social Fund unchanged). That agreed fare is what Lipila collects at boarding.
  - Accept is refused in offers mode. Expired offers, drivers who weren't offered the ride and declined drivers are refused. Auto-assign stays the default.
- **Carpooling** (`carpoolJourneys`, `carpoolSeats`).
  - **Publishing:** a driver approved for the carpool service publishes a journey: 15 minutes to 7 days ahead, seats up to the vehicle's capacity, one open journey at a time.
  - **Price per seat:** capped at 60% of the Ordinary solo fare for the route.
  - **Search:** passengers search by pickup and drop-off. A journey fits only if the order is right and the detour is within min(3 km, 25%).
  - **Seat holds:** a booking holds seats in one transaction, so a journey can't be overbooked (tested with simultaneous bookings). The driver has 10 minutes to accept; otherwise the hold expires and the seats are freed.
  - **Each seat:** driver arrives (geofence) → PIN → that passenger pays (`SELO-COL-CPL-…`) → held in escrow per seat → boarded (needs `PAID` + `HELD`) → dropped.
  - **Release:** that seat's money is released at drop-off. If the drop is away from the destination, it waits for the passenger's confirmation or auto-confirms; a reported problem holds it for staff.
  - **Refunds:** stale or duplicate payments are refunded, never double-refunded. A cancelled journey refunds every paid seat.
  - **Staff:** they settle a seat on its own (release or refund, with a reason, audited).

**Phase D**
- **Business rides.** These use the existing corporate accounts (Logistics).
  - Authorised bookers are members with `shipments.book`.
  - The account sets per-trip and monthly limits and whether a booking reference is required (`org_mobilitySettings`).
  - Monthly spend counts paid rides and comes off when a ride is refunded.
  - Finance gets `org_rideStatement`.
  - Rides are paid by mobile money at pickup. **Postpaid billing for rides is not enabled.**
- **Preferences.** Air conditioning, luggage, child seat, wheelchair accessible, pet friendly and quiet ride.
  - Each country lists only the preferences it offers; anything not offered is refused.
  - Drivers tick their vehicle's real features in the app.
  - Only drivers with every requested feature are offered or can accept the ride.
  - Women-preferred matching is **not** offered: there is no driver gender data, and it needs legal review first.
- **Multi-stop.** Up to 2 stops in the same city. The fare covers pickup → stops → destination, with 3 minutes added per stop.
- **Smarter matching.** Dispatch adds a bonus from the driver's reliability score (−6 to +6) to the existing distance, rating and load score.

**Apps (7.29.0)**
- **Passenger booking.** Shows only the options that are on: who's travelling and who pays, now or later (day and time), fixed fare or driver offers (optional own price), preferences, stops, and bill to personal or a business account with its reference.
- **Live trip.** Scheduled state, traveller, stops, preferences, business, the offers list with Choose, and a note when the traveller is paying.
- **Driver.** Make an offer (at the passenger's price or another), and vehicle features in "Services you offer".
- **Carpool.**
  - Passenger: search, book, and a seat screen (PIN, pay at pickup, cancel, confirm, report).
  - Driver: publish within the cap, then manage seat by seat (accept/decline, arrived, PIN, no-show, on board, drop, finish, cancel).
  - Carpool shows only where it is on.
- **Back office.**
  - Rules & booking options: per-country switches, preferences, offer, schedule and stop limits, and carpool rules.
  - A Carpools tab with per-seat escrow and release or refund.

**Tests**
- 758 unit tests, including 15 for the Phase C/D rules.
- Full emulator suite: 44 files, 557 tests. `mobility-phasecd.integration.test.ts` has 18 end-to-end scenarios on the real callables covering each feature above, its off switch, the AUTHORISE requirement and malicious calls.
- Android compiled and the APK was built; the screens have **not** been exercised on a device against the emulator.
- The back office was checked in demo mode only.

**Deploy**
- New functions: `trip_offers`, `trip_chooseOffer`, `rider_tripBid`, `org_mobilitySettings`, `org_rideStatement`, `carpool_*` (18), `admin_carpools` and `admin_carpoolSettle`.
- Also new: Firestore rules for the carpool collections and `orgRideSpend`, and 12 indexes.
- Launch order (PRD): carpooling only after passenger rides are proven in that country.

## Ride booking follow-ups (car type, no-driver handling, Guardian sharing, live trip map)

**Server (reaches the current 7.29.0 app once functions are deployed)**
- **Car type.** `trip_quote` now gives one option per vehicle switched on for passengers in the country (Mobility Control Centre), e.g. "Car · Ordinary" or "SUV · Comfort", with ids like `ordinary.Car`.
  - `trip_request` stores the chosen vehicle, and dispatch offers the trip only to drivers with that vehicle (`driverProblem`).
  - A bare ride-type id from an older app still books, open to any vehicle for that ride type.
- **No drivers nearby.**
  - Each quote option shows how many drivers are free right now. When there are none, the option's hint (which the current app already shows) says "No drivers free nearby right now", and `noDriversNote` lists what to do.
  - When a request finds nobody free, the passenger gets a single push with their options: keep waiting, cancel at no charge, or book later or for a set time.
  - When the search times out, they get a push saying whether they were charged or refunded, and suggesting they try again in 10–15 minutes, schedule, pick another car type, or send a parcel.
- **New callables:**
  - `trip_nearbyDrivers`: for the passenger only, while a driver is being found. It returns drivers within 8 km with positions rounded to about 100 m, plus distance and rough ETA. No names or numbers.
  - `trip_route`: the road route from the car to the pickup, then to the destination. For the passenger or driver only. It is cached in `trips/{id}/private/route` and recomputed only when the leg changes or the car leaves the route, at most once a minute and 40 times per trip. It tries Google, then SeloNav, then a straight line.
  - `trip_shareContacts`: shares the trip with verified Guardian contacts at any time. If the trip has started, they are texted now; otherwise when it starts. Each contact is texted once. If there are no verified contacts, the error explains what to do.

**App (in the next build; compiled but no APK built)**
- The live trip screen now has the new layout:
  - full-screen map with back and Home buttons, the blue route from the car to the pickup, and a red SOS button;
  - a yellow status and ETA pill;
  - a bottom sheet with the PIN chip, the driver and vehicle, and call, SMS and WhatsApp buttons.
- While a driver is being found, the map shows the available drivers, the search radius and a nearest-driver ETA.
- When no driver is found, the screen offers: try again, schedule, carpool, or send a parcel.
- The booking screen loads a fresh Guardian status. With no verified contacts, the dead checkbox is replaced by a "Verify / Add trusted contacts" row that opens Guardian. The live trip screen has a "Share with my trusted contacts" button.

**Tests:** `rules-test/mobility-ridemap.integration.test.ts` has 6 end-to-end scenarios covering the items above.

## Real Estate activation by one Super Admin
- New callable `admin_re_activate`, for Super Admins only. One Super Admin can open Real Estate in a country (typed TURN ON) so listings and discovery appear in the app, or close it, which hides it in the app and switches property payments off. Each change is saved as a new config version and audited.
- Config drafts: a Super Admin may now approve their own draft (fees, features, opening a country). Recording or changing the escrow arrangement, and switching on property payments, still need a **different** Super Admin.
- Back office: the Real Estate config page has a "Real Estate in the app" panel with Activate / Close.

## Parcels: pay at pickup (like rides)

App parcels sent by mobile money are no longer charged at booking. The sender pays when the rider collects the parcel, so
a parcel that never finds a rider costs nothing and needs no refund.

| Step | Status | Money |
|---|---|---|
| Book | `AWAITING_RIDER` (`payAt: "PICKUP"`, `paymentStatus: "NOT_DUE"`) | nothing charged; riders are offered the job at once |
| Rider accepts | `RIDER_ASSIGNED` | nothing charged; the sender can still cancel for free |
| Rider enters the sender's Pickup PIN | `AWAITING_PAYMENT` | one Lipila collect from the sender's wallet; `payDueByMs` = now + `parcelPayWindowMin` (default 10, minimum 3) |
| Payment confirmed | `IN_TRANSIT` | escrow HELD, receipt issued, rider told "Paid · start the delivery", receiver SMS/push |
| Delivery code | `COMPLETED` | escrow released as before |

- **Payment fails:** the parcel stays `AWAITING_PAYMENT`; the sender retries with another wallet (`parcel_retryPayment`). The
  delivery code can't be requested until it's paid.
- **Not paid in time:** the dispatch scheduler cancels it (`refundParcel` → nothing to refund), frees the rider, and restores
  credits, coupon and Growth redemption. A payment approved after that is sent back automatically; so is any duplicate.
- **No rider:** the max-wait clock runs from `createdAt`; the parcel is cancelled with no Lipila call.
- **Switch:** `config/platform.parcelPayAtPickup` (default `true`). Set it to `false` to go back to paying at booking.
  `parcel_quote` returns `payAtPickup` and `payWindowMin` so the app shows the right button ("Book · pay K… at pickup").
- **Unchanged:** account/postpaid, bulk batches, partner (API) and inter-town parcels, and parcels fully covered by reward credits.
- **Apps already installed:** they keep working. Senders see the existing retry-payment screen. Riders get the job back once
  it's paid, and the delivery code is refused until then. The new screens (sender "approve the payment" banner and timeline,
  rider "waiting for the sender's payment") ship in the next APK.
- **Tests:** `rules-test/parcel-baseline.integration.test.ts` (rewritten for pay-at-pickup, 12 cases) and `logistics-phase2`.
