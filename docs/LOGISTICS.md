# Logistics & Courier Enterprise (Phases 2–4)

Everything runs on the existing backend: one parcel record and lifecycle (`parcels`), one rider network and dispatch,
one escrow ledger, one organisation model (`orgs` / `orgMembers` / `orgInvites` / `orgAudit`, shared with restaurants
and marked with `kind`), one sign-in (SeloNaChipa number + PIN). See `LOGISTICS-AUDIT.md` for the audit and decisions.

## Business Logistics portal — `/business`

Web portal for corporate accounts, courier companies and courier customers. Sign in with a SeloNaChipa number and
PIN (any account type; the phone stays signed in). From the home screen: accept invitations, open an account, or
apply for a corporate or courier account.

| Corporate | Courier | Courier customer |
|---|---|---|
| Overview (reports), Book, Shipments (history, labels with QR, cancel, CSV), Bulk booking, Approvals, Sites & departments, Team, Billing (postpaid, invoices, pay), Settings & documents | Same, plus Customers (pricing, portal access, statement, payments received), Fleet (own riders), Pricing & support tickets, customer-portal branding | Send a parcel (priced by the courier, paid by mobile money), My shipments, Help |

## Organisations and roles

`logistics_apply` → `pending_review` → Back office **Logistics Control Centre** (operations/compliance) approves,
rejects (reason shown) or suspends; documents are uploaded from Settings and opened by compliance through a signed,
audited link. Roles (corporate): account owner, account admin, logistics manager, site manager, department manager,
booking officer, finance officer, auditor. Courier adds dispatcher, customer service, fleet manager. Site/department
managers and booking officers are limited to their sites/departments. Each member can have an approval limit or
"every booking needs approval"; requests go to managers in scope (never self-approved).

Restaurant functions refuse logistics members and invitations, and the business portal never lists restaurants.

## Booking

`createParcelFor` (in `parcels.ts`) is the single create path for organisation, courier and customer bookings — same
quote, fees, pickup PIN, delivery code, dispatch, tracking and refunds as app parcels:

| Payment | What happens |
|---|---|
| Mobile money | Waits for Lipila approval (`SELO-COL-PCL-…`), then escrow held per fee leg and dispatch |
| On account (postpaid) | Charged to the account at booking (credit checked in the same transaction), escrow recorded as held against the account, dispatched at once |
| Bulk batch | All rows created `PENDING_PAYMENT`; one Lipila payment `SELO-BULK-{batch}` confirms them all |

Idempotency: bookings with an idempotency key, approved requests and bulk rows get deterministic tracking numbers, so
retries never create a second shipment. Bulk: CSV template, row validation (phone, weight, address by lat/lng or a
known neighbourhood + city), in-file duplicate detection, priced preview, confirm books valid rows only.

Every registered user can also send parcels from the app (Phase 2); individuals can get a personal postpaid
account (`postpaid_apply` without an organisation) and book with `payment: "account"`.

## Postpaid accounts

`postpaidAccounts/{orgId | u_uid}` with entries CHARGE / REVERSAL / PAYMENT / ADJUSTMENT (deterministic ids) and
`postpaidInvoices`. Finance approves with a limit, cycle (monthly / weekly) and payment terms; limits and adjustments
need a reason and are audited. Daily job (05:20): invoices closed periods, updates status, reminds 3 days before and
after the due date, and holds booking on account when an invoice is more than `postpaidGraceDays` (default 7) overdue.
Payments: mobile money from the portal (`SELO-INV-…`, applied once on confirmation, partial allowed) or bank transfers
recorded by finance. Delivery and payment are separate: a parcel can be delivered while its invoice is open.

## Courier companies

- **Customers** (`orgs/{id}/customers`): contact, usual address, pricing (standard tariff, % discount or fixed price),
  portal access. The courier's own ledger with each customer records charges and payments received.
- **Pricing:** customer price = SeloNaChipa's charge + courier markup (min margin), never below SeloNaChipa's charge.
- **Booking for a customer:** the courier pays SeloNaChipa's charge (account or mobile money); the customer's price
  is charged in the courier's own customer ledger.
- **Customer portal:** customers book and pay SeloNaChipa's charge + the courier margin by mobile money. The margin is
  a separate `courier_margin` escrow leg, paid to the courier's payout wallet when the parcel is delivered (once) and
  refunded with everything else if cancelled. It never counts as platform revenue.
- **Own fleet:** couriers invite registered riders (normal rider sign-up); riders accept in the app (More → Courier
  fleet). Fleet riders are only offered that courier's shipments — not public parcels or marketplace/restaurant orders —
  and shipments marked "own riders" only go to the fleet. Leaving returns the rider to the shared network.

## Not yet (later phases)

Corporate Logistics API for organisations (Phase 5 — extends the existing Open Network), inter-town hubs, routes,
manifests and scanning (Phase 6), recurring collections, returns and claims, contract pricing (Phase 7). Email
notifications need an email provider. Organisation subdomains for the portal follow when `selonachipa.com` is live.
