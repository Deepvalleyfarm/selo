# Car Hire & Fleet — Phase 1 (Foundation and marketplace)

Part of the Automotive Ecosystem plan (`docs/AUTOMOTIVE_PLAN.md`). Server: `functions/src/hire/*`. Back office:
**Car Hire & Fleet** (`backoffice/src/pages/CarHire.tsx`). App: `ui/screens/auto/Hire.kt` (Home → *Car hire*;
Account → *Car hire* and *Rent out your cars*).

## What Phase 1 does

| Area | Behaviour |
|---|---|
| Country switch | Off in every country until a Super Admin opens it. Online booking payments have their own switch (also off). |
| Categories | Managed in the back office (suggested names offered, no prices). Hidden categories aren't offered to operators. |
| Commercial Configuration Centre | Prices for 12 revenue streams (Phase 1 uses vehicle subscription, booking fee and rental commission). Fixed, %, or both, with min/max, country, currency, category, period and dates. Draft → sent for approval → approved by a **different** finance admin (maker-checker, on by default) → active. A new version keeps the old one running until approved, then retires it. Every step is audited. Nothing is priced until a policy is approved. |
| Operators | Individual or company. Documents go to private `kyc/{uid}/…`; staff review them with 10-minute links. Verify / ask for information / reject / suspend, each with a reason the operator sees. Changing identity documents after verification sends the profile back for review and takes the fleet out of search. |
| Vehicles | Category, identity (registration, VIN, engine no.), specs, rates per hour/day/week/month, deposit, mileage, self-drive/chauffeur/delivery, EV range and connector, 3–8 photos (copied to public `listing-media/hire/…`), documents (ownership, insurance, plus authority letter when the operator isn't the owner). One listing per registration number per country. Review: approve / reject / suspend. Operator can pause or mark maintenance. |
| Per-vehicle subscription | Price from the active policy for the vehicle's category and period (monthly, quarterly, annual). Paid by mobile money (`SELO-HSB-…`). The vehicle appears in search only while operator verified + vehicle approved + subscription paid. Early renewal extends from the current expiry. Reminder 3 days before; after expiry a grace status (still no new bookings), then expired. Existing paid bookings are never affected. |
| Search | Category, town, text, dates (hides cars already held), rental type, chauffeur, transmission, fuel/EV, seats; sort by price. No registration numbers, documents or owner details are exposed. |
| Booking request | Locks every local calendar day the hire touches (`fleetVehicles/{id}/calendar/{YYYYMMDD}`) in the same transaction that creates the booking: two customers can't hold the same day (tested with concurrent requests). Max 3 open requests per customer. |
| Operator confirmation | Default 24 h (configurable). Not confirmed or quoted in time → released automatically, both sides notified. |
| Quotation | Built on the server: operator's rate × units + driver, delivery, out-of-town, additional driver, extras − discount, tax %, then the platform booking fee (policy) and the refundable deposit kept apart. The commission (policy) is previewed to the operator only. Revisions create a new version; the customer must accept the current version. |
| Payment | Customer accepts, then pays by mobile money (`SELO-HRP-…`) within the pay window. The verified callback marks the booking paid exactly once and records the money as **held**: escrow ledger HELD entries (rental, booking fee, deposit) and a balanced double-entry journal posting (`ledger_journal`). A payment that lands after the booking was cancelled, or a second payment, goes to **Payment exceptions** for finance. |
| Cancellation | Customer can cancel before paying (no charge). Paid bookings: through support in Phase 1. |

## Data

`hireConfig/main`, `autoCategories`, `commercialPolicies`, `hireOperators`, `fleetVehicles` (+ `/calendar`),
`hireRegs`, `hireSubPayments`, `rentals` (+ `/timeline`), `hirePayExceptions`, `ledger_journal`. All are
server-only in Firestore rules; clients use callables (`hire_*`, `admin_hire_*`).

Journal accounts used: `asset:payments_clearing`, `revenue:vehicle_subscription`, `liability:escrow:hire`,
`liability:deposits_held`. Debits always equal credits or nothing is written.

## Not in Phase 1 (honest limits)

- **No money is released to operators yet.** Handover, rental agreement and e-signature, pre/post inspection,
  settlement (commission recorded and operator paid), deposit refunds and deductions, and refunds of paid
  cancellations are **Phase 2**. Until then, keep **online booking payments off** in production; subscriptions can be
  taken (they're complete and non-refundable).
- Tracking (Phase 3), maintenance/compliance and branches (Phase 4), services marketplace (5), EV charging (6),
  corporate and AI (7).
- Documents are checked by staff by eye; no government verification API is connected.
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
3. **Pricing**: a finance admin drafts the subscription prices per category/period (and, if wanted, booking fee and
   commission); a second finance admin approves them.
4. **Settings**: a Super Admin opens car hire for Zambia. Leave online booking payments off until Phase 2.
5. Operators sign up in the app, add vehicles; compliance reviews them; operators pay the subscription.
