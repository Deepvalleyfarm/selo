# Car Hire & Fleet — Automotive Phases 1–8

Part of the Automotive Ecosystem plan (`docs/AUTOMOTIVE_PLAN.md`). Server: `functions/src/hire/*`. Back office:
**Car Hire & Fleet** (`backoffice/src/pages/CarHire.tsx`). App: `ui/screens/auto/Hire.kt` (Home → *Car hire*;
Account → *Car hire* and *Rent out your cars*).

## What Phase 1 does

| Area | Behaviour |
|---|---|
| Country switch | Off in every country until a Super Admin opens it. Online booking payments have their own switch (also off). |
| Categories | Managed in the back office (suggested names offered, no prices). Hidden categories aren't offered to operators. |
| Commercial Configuration Centre | Prices for 12 revenue streams (Phase 1 uses vehicle subscription, booking fee and rental commission). Fixed, %, or both, with min/max, country, currency, category, period and dates. Draft → sent for approval → approved by a **different** finance admin (maker-checker, on by default) → active. A new version keeps the old one running until approved, then retires it. Every step is audited. Nothing is priced until a policy is approved, except the rental commission: 10% by default, set by a Super Admin under Automotive → Commission (`docs/CAR_SERVICE_COMMISSION.md`). |
| Operators | Individual or company. Documents go to private `kyc/{uid}/…`; staff review them with 10-minute links. Verify / ask for information / reject / suspend, each with a reason the operator sees. Changing identity documents after verification sends the profile back for review and takes the fleet out of search. |
| Vehicles | Category, identity (registration, VIN, engine no.), specs, rates per hour/day/week/month, deposit, mileage, self-drive/chauffeur/delivery, EV range and connector, 3–8 photos (copied to public `listing-media/hire/…`), documents (ownership, insurance, plus authority letter when the operator isn't the owner). One listing per registration number per country. Review: approve / reject / suspend. Operator can pause or mark maintenance. |
| Per-vehicle subscription | Price from the active policy for the vehicle's category and period (monthly, quarterly, annual). Paid by mobile money (`SELO-HSB-…`). The vehicle appears in search only while operator verified + vehicle approved + subscription paid. Early renewal extends from the current expiry. Reminder 3 days before; after expiry a grace status (still no new bookings), then expired. Existing paid bookings are never affected. |
| Search | Category, town, text, dates (hides cars already held), rental type, chauffeur, transmission, fuel/EV, seats; sort by price. No registration numbers, documents or owner details are exposed. |
| Booking request | Locks every local calendar day the hire touches (`fleetVehicles/{id}/calendar/{YYYYMMDD}`) in the same transaction that creates the booking: two customers can't hold the same day (tested with concurrent requests). Max 3 open requests per customer. |
| Operator confirmation | Default 24 h (configurable). Not confirmed or quoted in time → released automatically, both sides notified. |
| Quotation | Built on the server: operator's rate × units + driver, delivery, out-of-town, additional driver, extras − discount, tax %, then the platform booking fee (policy) and the refundable deposit kept apart. The commission (10% unless a policy says otherwise; set under Automotive → Commission) is previewed to the operator only. Revisions create a new version; the customer must accept the current version. |
| Payment | Customer accepts, then pays by mobile money (`SELO-HRP-…`) within the pay window. The verified callback marks the booking paid exactly once and records the money as **held**: escrow ledger HELD entries (rental, booking fee, deposit) and a balanced double-entry journal posting (`ledger_journal`). A payment that lands after the booking was cancelled, or a second payment, goes to **Payment exceptions** for finance. |
| Cancellation | Customer can cancel before paying (no charge). Paid bookings: through support in Phase 1. |

## Data

`hireConfig/main`, `autoCategories`, `commercialPolicies`, `hireOperators`, `fleetVehicles` (+ `/calendar`),
`hireRegs`, `hireSubPayments`, `rentals` (+ `/timeline`), `hirePayExceptions`, `ledger_journal`. All are
server-only in Firestore rules; clients use callables (`hire_*`, `admin_hire_*`).

Journal accounts used: `asset:payments_clearing`, `revenue:vehicle_subscription`, `liability:escrow:hire`,
`liability:deposits_held`. Debits always equal credits or nothing is written.

## Phase 2: rental operations

| Step | Behaviour |
|---|---|
| Driver details | Customer adds the driver (name, licence number/class/expiry, date of birth, both licence photos) and next of kin; chauffeur hires need next of kin only. The licence must be valid until the hire ends; the vehicle's minimum age is checked. Stored **encrypted** (AES-GCM, key derived from the delivery-code secret) in `rentals/{id}/private/driver`; the operator and staff see it through `hire_driverGet` with 10-minute licence photo links. |
| Agreement | Generated as a PDF (`hire-agreements/{id}/v{n}.pdf`, private) with a SHA-256 fingerprint: parties, vehicle, period, charges, deposit, distance/late terms, damage and deposit rules, accidents, cancellation, the operator's **approved** extra terms, and a "draft for legal review" notice. Changing the driver regenerates it. |
| E-signature | Each side types their full name and accepts; the signature records account, time, IP, version and fingerprint. A changed agreement must be re-read. Both signatures → ready for pick-up. |
| Pick-up inspection | Operator records odometer, fuel/charge (eighths), ≥4 photos, damage diagram marks (20 zones × 8 kinds) and a checklist. The customer reviews and confirms to collect (from 12 h before start) → **on hire**. |
| Overdue | Not returned within the grace period after the end time → **return overdue**, both notified. |
| Return inspection | Same form; the server lists new damage since pick-up and suggests late and extra-distance charges from the agreed terms. Deductions (damage, fuel, late, extra distance, cleaning, fines, other) can't exceed the deposit, and a damage deduction needs new damage marked. |
| Acceptance | Customer accepts (or it's accepted automatically after 48 h, configurable) → **settlement once**: commission and booking fee to platform revenue; hire charges − commission + deductions credited to the operator's **Selo Ledger balance** (withdrawable as usual); the rest of the deposit paid back to the customer's wallet. Escrow ledger entries + balanced journal. |
| Disputes | Either side can report a problem; the customer can dispute deductions. Money stays held. Staff decide in **Disputes**: a deduction (settles) or, before pick-up, a refund (cancels). Audited. |
| Paid cancellation | Before pick-up. Customer: refund minus the cancellation fee (policy, to the operator) and the booking fee unless configured refundable; shown before confirming. Operator: full refund. Days released. |
| Operator dashboard | Counts by stage, earned, held, deposits held, commission, upcoming pick-ups and returns. |

## Phase 3: tracking on the renter's phone

No GPS hardware. During an active hire only, after the customer agrees to the tracking notice (versioned; `TRACK_CONSENT_VERSION`), the app runs a foreground service with a visible notification and a **Stop** button. It records a point a minute, keeps up to 2,000 points on the phone while offline, and uploads them with their original times (`hire_track`). Status is honest: **live** (< 5 min), **delayed** (< 30 min), **phone offline**, **location permission revoked**, **not agreed**, **stopped** (hire not active) — the last point is always shown with its time, never as the car's current position. The operator sees status, last point and recent path; the customer sees only their status. Operators can set an allowed area per vehicle (centre + radius) and require sharing for collection; leaving the area alerts the operator at most hourly. Stopping sharing notifies the operator. Location history is deleted 30 days (configurable) after the hire. Staff views are audited. SOS opens the existing Guardian SOS.

Limits: a phone can be switched off, left behind, or have location disabled; tracking shows that honestly but can't prevent it. Background location on some phones is restricted by battery savers.

## Phase 4: fleet management

- **Maintenance** per vehicle (service, repair, tyres, brakes, battery, bodywork, inspection, cleaning, EV battery check): scheduled / in progress / done, cost, odometer, provider. *In progress* takes the car off new bookings (refused while the car is with a customer); *done* brings it back and updates the mileage.
- **Compliance**: insurance, fitness and road-tax expiry dates. Expired → the vehicle is held from search and new bookings automatically (existing bookings unaffected); reminders 30, 7 and 1 days before, once each (daily job, 06:10 Lusaka).
- **Branches and staff**: the owner adds staff by their SeloNaChipa number with a role — manager (everything except staff), agent (requests and quotes), inspector (inspections), finance (dashboard and profitability). Staff act on the owner's bookings within their role; one business per staff account.
- **Profitability** per vehicle over 30/90/365 days: earned (after commission and any owner share), maintenance and subscription costs, profit, booked days and utilisation.
- **Owner/operator network**: an operator proposes a management agreement for a car (owner's share 1–95% of the operator's earnings); the owner accepts in their app. At settlement the owner's share is credited to the owner's Selo Ledger balance (escrow ledger + balanced journal). Either side can end it; later hires aren't shared.

## Walk-in hires, documents, renewals

- **Walk-in hires** (operator dashboard → *New walk-in hire*): pick a car that is bookable (approved, operator verified, **subscription paid**, no compliance hold), enter the customer's name and mobile money number, period and extras. The quotation is priced on the server and accepted in person; the dates are locked exactly like online bookings. *Send payment request* prompts the customer's phone (or another number they give). From there the normal flow applies; the operator completes the customer's steps on their own phone (driver details, the customer's signature — recorded as signed in person on the operator's device —, confirming the inspection, accepting the return). If the number belongs to a SeloNaChipa account, the booking also appears in that customer's app.
- **Quotation, invoice and receipt PDFs** for any booking (online or walk-in), numbered `QT-<id>-v<n>`, `INV-<id>`, `RCT-<id>`; invoice once the quotation is accepted, receipt once the payment is confirmed. Links last an hour.
- **Subscriptions**: a car without a paid, unexpired subscription is never listed and can't be booked online or at the counter. Operators can pay several periods at once (up to 12 months/quarters or 3 years), stacked onto the current expiry.

## Phase 5: automotive services marketplace

Providers (mechanics, workshops, roadside) register with documents and are verified by compliance; 21 core categories plus 2 EV categories (hideable by Super Admin). Customers book workshop or mobile jobs from a provider, or ask for **roadside help**: the request goes to verified roadside providers within reach, nearest first, and the first to accept takes it. Providers quote (server-priced; commission 10% of the price before tax, see `docs/CAR_SERVICE_COMMISSION.md`); the customer pays into escrow (`SELO-SVP-…`); the provider keeps a **job card** (notes, parts, photos); extra work needs the customer's approval and payment; the customer confirms (or it's accepted automatically after 48 h) → commission to platform, rest to the provider's Selo Ledger. Disputes: staff refund part or all (commission reduced proportionally). Cancel before work: full refund. Optional provider listing subscription (*Provider subscription* policy). Back office: **Automotive Services**.

## Phase 6: electrification

Charging station directory: owners add stations (connectors, power, access, hours, their own pricing); compliance verifies; drivers report working / not working (rate-limited). Status shows who reported it and when; older than 7 days shows as unknown — nothing is presented as live. EV charger installation and EV maintenance only with providers verified for high-voltage work. EV hire: minimum return charge and a per-percent charge, added to the agreement and suggested at return. Not built: live charger availability and charging payments (need a charging provider's OCPP/API feed).

## Phase 7: company accounts and the Fleet assistant

Company accounts with members (admin, approver, booker) and monthly limits; bookings above the company's threshold or a member's limit wait for an approver before payment; corporate booking fee policy; spend report by member and month. Payment stays mobile money (no credit). The **Fleet assistant** answers from the operator's own records (vehicles, bookings, maintenance, compliance, earnings), lists highlights that need attention, cites the records it used, and never changes anything.

## Phase 8: hardening

Firestore rules deny direct client access to every new collection (tested). Reconciliation (`admin_auto_reconcileAll`): every journal posting balances; every paid hire has its payment journal; every settled hire/job has its release guard and settlement journal. Full unit and emulator regression run.

## Honest limits

- Excess beyond the deposit isn't collected automatically; it's a claim through support.
- Documents and licences are checked by people; no government verification API is connected.
- The agreement is a standard draft; it needs legal review before production use.
- Android only (there's no iOS app).

## Tests

- Unit: `functions/test/hireModel.test.ts` (policy validation and resolution, maker-checker, quotes, subscriptions,
  day keys, state machine).
- Emulator: `functions/rules-test/hire.integration.test.ts` — country switch, categories, maker-checker and
  versioning, operator and vehicle review, duplicate registration, subscription payment (live listing, revenue,
  balanced journal, duplicate callback), search privacy, concurrent day locking, quote and accept with version check,
  payment switch, held payment ledger and journal, expiry releasing days, late payment exception, expired
  subscription blocking new bookings, and Firestore rules denying direct client access.

## Go-live order

1. Deploy (functions, rules, indexes, hosting).
2. Back office → Car Hire & Fleet → **Categories**: add the categories you'll use.
3. **Pricing**: a finance admin drafts the subscription prices per category/period (and, if wanted, a booking
   fee); a second finance admin approves them. Check the commission under **Automotive → Commission** (10% by default).
4. **Settings**: a Super Admin opens car hire for Zambia, then switches on online booking payments when ready.
5. Operators sign up in the app, add vehicles; compliance reviews them; operators pay the subscription.

## Fleet management access (app 7.56.0)

Fleet management (car hire operations) opens only once the "Rent out your cars" application is approved:
the user's own operator profile is `VERIFIED`, or they are active staff of a `VERIFIED` operator (`fleetAccess` in
`hire/model.ts`). `hire_operatorGet` returns `access: { fleet, role, status, operatorName }`.

- **App:** the Automotive hub and profile cards show only "Rent out your cars" with the application status until
  approval; every fleet route (fleet, dashboard, walk-in, requests, team, profitability, agreements, assistant,
  vehicle edit/manage) is wrapped in `FleetGate`.
- **Server:** new fleet business is refused before approval: adding a vehicle, walk-in hires, staff, branches,
  owner agreements and the fleet assistant (`requireVerifiedOperator`). Editing existing vehicles and finishing
  hires already in progress are not blocked, so a suspended operator can still complete open hires.
- **Home:** services run left to right: Send Parcel, Book a Ride, Cars for sale, Property, Automotive.
  Car hire and Car services & roadside help are inside Automotive.
