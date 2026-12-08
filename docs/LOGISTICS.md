# Logistics & Courier Enterprise (Phases 2–6)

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

## Corporate Logistics API (Phase 5)

An organisation's own systems (ERP, online shop, warehouse) book and track shipments on its account. It is the
existing Open Network, not a second API: the integration is an `openPartners` record linked to the organisation
(`ptn_<orgId>`, `orgId` set), so OAuth client credentials, scopes, rate limits, Idempotency-Key, request audit and
signed, retried webhooks are the gateway's (`functions/src/open/*`).

- **Turn on / credentials** — Business portal → API (account owner, or anyone granted `api.manage`):
  `logistics_apiEnable / apiDisable / apiCredentials (create | rotate | revoke) / apiWebhook / apiTest / apiReplay / apiStatus`.
  Secrets are shown once and stored hashed; rotating stops the old secret at once; turning the API off stops every token.
- **Scopes** — `shipments:quote`, `shipments:write`, `shipments:read`, `org:read`, `invoices:read`, `webhooks:manage`.
  Partner-platform scopes (`delivery:*`, `products:*` …) are not granted to organisations and vice versa.
- **Endpoints** (`/api/v1`, `functions/src/open/corporate.ts`): `POST /shipments/quotes` (one or up to 50),
  `POST /shipments`, `POST /shipments/bulk` (≤ 100; on account each is charged against the credit limit; by mobile money
  one payment covers the batch), `GET /shipments`, `GET /shipments/{id}` (history, proof of delivery, payment, live rider
  position), `POST /shipments/{id}/cancel`, `GET /org` (sites, departments, weight bands), `GET /invoices`.
- **One booking core** — every API booking goes through `createOrgShipment → createParcelFor`, the same path as the
  portal: same price, pickup PIN, dispatch, delivery code, credit checks, invoices, audit (`bookedBy: api:<partnerId>`).
  The same `externalRef` (or Idempotency-Key) always returns the original shipment (`duplicate: true`), never a second one.
- **Sandbox** — simulated shipments (`env: sandbox`, `sandboxOrgId`), real prices, never charged, never offered to riders,
  never in the organisation's portal lists, reports or invoices; the simulator moves them one status a minute.
- **Webhooks** (`open/orgEvents.ts`, `onOrgParcelWrite`): `shipment.booked / assigned / collected / hub_arrival /
  in_transit / out_for_delivery / delivered / failed / returned / cancelled`, `payment.received` (shipment payments and
  invoice payments) and `invoice.generated` (from the billing run). Portal and API bookings both emit. Event ids are
  deterministic per status, so a re-run trigger never sends twice.
- **Docs** — `GET /api/v1/openapi.json` (tag "Corporate shipments" / "Organisation").

## Inter-town logistics (Phase 6) — configuration only

Off until SeloNaChipa names its first transport operator. `logisticsConfig/intertown.enabled` is false; routes start as
drafts; the switch (Logistics Control Centre → Inter-town) refuses to turn on until an active operator with a payout
wallet, two active hubs and an active route exist. Code: `logistics/intertown-rules.ts` (pure) and `logistics/intertown.ts`.

- **Records** — `hubs` (location, hours, staff by SeloNaChipa number), `transportOperators` (vehicles, payout wallet,
  staff, balance and entries), `linehaulRoutes` (origin hub → destination hub, operator, base + per-kg price, operator
  share %, transit hours, departures), `manifests`. All server-only in the rules; read through callables.
- **Same parcel record** — booking passes `intertown: { routeId, mode: door | hub_collect }` to `createParcelFor` (from
  the app's `parcel_create`, the portal and the API). Price = first-mile delivery + line-haul + last-mile delivery +
  the usual service fee and insurance (charged once). New statuses: `AT_ORIGIN_HUB`, `IN_TRANSIT_INTERTOWN`,
  `AT_DESTINATION_HUB`; `leg` is `first_mile → linehaul → last_mile | hub_collect`.
- **First mile** — a normal rider job to the origin hub (pickup PIN as today). The receiver code can't be requested on
  this leg; the hub's receipt scan is the proof and releases the first-mile rider's earnings, platform fee and Social
  Fund (guard `escrow_releases/parcel_<id>_first_mile`). The fee snapshot then switches to the last mile.
- **Manifests** — opened by origin-hub or operator staff (vehicle, driver); a parcel is loaded only from the hub's
  custody, on the right route, and never on two manifests (transaction); depart → every parcel `IN_TRANSIT_INTERTOWN`;
  arrive; scan off at the destination; close → reconciliation (received / missing / damaged / unexpected).
- **Line-haul money** — released at close for each parcel received (operator payout + SeloNaChipa margin, once per
  parcel, guard `…_linehaul`) into the operator's balance; finance pays it out by mobile money
  (`admin_operatorPayout`, payout ref `SELO-OPR-…`). Missing parcels are not paid: they're flagged, alerted to
  operations and resolved as found (received and paid then), lost (dispute → refund/claim) or damage accepted.
- **Last mile** — door: dispatched from the destination hub with a new pickup PIN shown in the hub console; delivered with
  the existing receiver code, which releases the last-mile rider, service fee and insurance. Hub collection: a one-time
  5-digit collection code by SMS (hash stored, 5 attempts); hub staff enter it to complete.
- **Escrow** — HELD at payment per leg (`delivery_fee`, `linehaul_fee`, last-mile `delivery_fee`, `sending_fee`,
  `insurance`); RELEASED across the legs equals HELD to the ngwee (emulator test).
- **Hub console** — Business portal → Hub console (shown to hub and operator staff): scan by camera (BarcodeDetector) or
  typed tracking number; one scan does what is due at that hub; manifests; rider hand-overs with PIN; counter release.
- **Tracking** — public page and the app show the hub stages; webhooks emit `hub_arrival` (origin and destination),
  `in_transit` (line-haul) and `out_for_delivery` (last mile).

## Phase 7 — recurring collections, returns, claims and contract pricing

Code: `logistics/phase7-rules.ts` (pure, unit-tested) and `logistics/phase7.ts`. Portal: Recurring, Claims & contract,
and Return / Claim in a shipment's details. Back office: Logistics Control Centre → Contract pricing and Claims.

- **Contract pricing** — `logisticsContracts/{orgId}` set by finance (reference to the signed contract, % off or a fixed
  service fee, start/end dates, reason; audited `logistics.contract_save`). It lowers only SeloNaChipa's service (sending)
  fee on that organisation's quotes and bookings (portal, bulk, API, recurring). The delivery fee — the rider's pay — and
  insurance never change. A fixed fee is never above the standard one. Quotes show `contractSavingNgwee`.
- **Recurring collections** — `recurringCollections/{id}`: a saved shipment (site, destination, receiver, weight) and a
  daily or weekly cadence in Lusaka time. `scheduled_recurringCollections` (every 15 minutes) books each due slot on the
  postpaid account only (nobody is there to approve a mobile money prompt), with an idempotent id per slot
  (`pclFrom("rec|id|slot")`), so a retried run never books twice. The person who set it up must still be allowed to
  book. After 3 failures in a row the schedule pauses and they're notified; they can pause, resume or cancel it.
- **Returns** — from a delivered or failed shipment, within 14 days: a new shipment from the receiver back to the site
  it came from (receiver code goes to the site's contact phone), on account or mobile money. One per shipment
  (`pclFrom("ret|parcelId")`); linked both ways (`returnOf` / `returnParcelId`).
- **Claims** — `logisticsClaims/{id}` (one per shipment and type), within 30 days. Lost (not delivered), damaged or late
  (after delivery). Cap: lost/damaged = fees paid plus the declared value if insured; late = the service fee. Flow:
  submitted → under review → approved (amount ≤ cap, note) or rejected (note) → paid. Operations or finance review and
  decide; only finance settles, as an ADJUSTMENT credit on the postpaid account or a mobile money payout
  (`SELO-CLM-<id>`) to the organisation's payout number. Every step is audited and the claimant is notified.

## Claim photos, email and portal addresses (round 2)

- **Claim photos** — up to 6 JPEG/PNG/WebP photos (4 MB each) per claim while it is submitted or under review. The
  portal sends each photo to `logistics_claimPhotoUpload`; the server stores it privately in Cloud Storage
  (`claimPhotos/{claimId}/…`), so no Storage rule change is needed. Members who can see the claim
  (`logistics_claimPhotos`) and operations/finance/compliance (`admin_logisticsClaimPhotos`, audited) get 10-minute links.
- **Email** — postpaid notices go to the organisation's billing contact, and claim decisions to its contact email,
  through the email provider chosen under Payment, SMS & email providers. With no email provider active (the
  default), nothing is emailed.
- **Portal addresses** — an active organisation can claim `<name>.selonachipa.com` under Settings → Portal address, from
  the same registry as restaurant headquarters (a name is never held twice; a changed name redirects for 90 days). The
  Worker serves the business portal for these. **Off** until a Super Admin switches it on in the Logistics Control Centre,
  which needs `selonachipa.com`, the wildcard DNS record and the Worker to be live (`cloudflare/merchant-worker/README.md`).
- **Outside Zambia** — see FRANCHISE-PHASE8.md: parcels and logistics follow the country's switch, currency, time zone
  and service cities. Inter-town routes stay Zambia-only.

## Not yet

Inter-town routes and hubs outside Zambia.
