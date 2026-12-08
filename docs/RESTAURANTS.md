# Restaurants on SeloNaChipa (Phases 2–4)

Restaurants use the existing seller accounts, listings, orders, escrow ledger and rider network. What's added:
organisations (brands, branches, staff), a kitchen track on restaurant orders, collection orders, and the
Restaurant Headquarters web portal with a kitchen display.

## For SeloNaChipa admins (back office → Restaurants)

1. A seller applies in the app (sign-up: "Restaurant / Fast food", or Settings → Restaurant headquarters).
2. **Finance** adds the contract rates (commission, processing fee and who pays it, who pays delivery, who funds
   discounts, settlement schedule, start date). Each change is a new dated version; history is never edited.
3. **Operations / compliance** approves with the headquarters name (`name.selonachipa.com`) or rejects with a reason
   the applicant sees. Approval needs rates first.
4. Rename (old name redirects 90 days), suspend with a reason, or resume, from the same page.
5. Config → acceptance window (default 5 min), auto-cancel after a further N min (default 10), default preparation time.

## For restaurants

**Sign in:** open `https://mabala-f2d65.web.app/merchant/` (later `https://<name>.selonachipa.com`) and sign in with the
SeloNaChipa number and PIN. The phone stays signed in. Allow sound and notifications when asked.

**Staff:** Staff → invite by phone number with a role (and branches for branch roles). The person accepts in the app
(Settings → Restaurant headquarters), then signs in on the web.

| Role | Typical use |
| --- | --- |
| Owner / corporate admin | Everything (only the owner changes where money goes) |
| Finance admin / accountant | Figures, reconciliation (Phase 5) |
| Operations admin / branch manager / supervisor | Orders, kitchen, availability, branch hours |
| Cashier | Accept, reject and hand over orders |
| Kitchen | Kitchen display only — no prices |
| Dispatch | Orders and delivery |

**Menu:** add dishes (photos/video) in the app as before. In the portal Menu page set price, availability (everywhere or
per branch), kitchen station, option groups (e.g. Size: Regular/Large +K15), serving times and a daily limit.

**Branches:** hours per day, open/closed, kitchen stations (e.g. Grill, Fryer, Drinks) and preparation time.

**Orders:** a paid order rings until someone accepts it. Accept → a rider is called (delivery). Reject needs a reason;
the customer is refunded in full. Orders not accepted in time are escalated by SMS and push, then cancelled and refunded.

**Kitchen display:** each station ticks its items; packing ticks the bag check; Ready unlocks only when every station
and packing are done. Collection orders are handed over when the customer's 4-digit pickup code is entered; that
releases the payment exactly like a confirmed delivery.

## Limits today

- Payments are mobile money only (Lipila). Bank settlement for large chains needs a provider decision.
- Dashboard figures come from order records; commissions, payables and reconciliation arrive in Phase 5.
- New dishes with media are created in the app; the portal edits menu settings.
- Restaurant subdomains go live after `selonachipa.com` is registered (see `cloudflare/merchant-worker/README.md`). Business (corporate and courier) portal addresses use the same registry and Worker; they have their own switch in the Logistics Control Centre.

## Phase 5 — Sales & Reconciliation Centre

**Contract fees, applied at the moment of the order.** At checkout the restaurant's contract in force that day
(`orgs/{id}/contracts`, `contractOn`) is applied by `applyContract` (`functions/src/restaurants/finance-rules.ts`):

| Contract field | Effect |
|---|---|
| `processingFeePct` + `processingFeeParty: customer` | added to the customer's total |
| `processingFeePct` + `processingFeeParty: restaurant` | not charged to the customer; deducted from the restaurant's proceeds |
| `processingFeePct` + `processingFeeParty: platform` | absorbed by SeloNaChipa (recorded as `platformProcessingNgwee`) |
| `commissionPct` | deducted from the food value at release |
| `deliveryFeeParty` | only `customer` is supported: riders are paid from the customer's delivery charge |

The order keeps a snapshot (`order.finance`, `order.feeSnapshot.restaurant`), so a later contract change never
alters an order already placed. `split()` uses the snapshot, so every release path (delivery confirmation,
counter collection, the pickup policy, dispute release) pays `food − commission − restaurant processing fee`.

**Statements.** `statement(order, ledger, payouts)` derives each order's products, options, gross, discount (and who
funded it), food sales, commission, processing fee, refund, payable, released and paid-out amounts from the order,
`escrow_ledger` and `payouts` only — nothing is stored twice. `summarise` gives the period totals; `toCsv` the export.

**Exceptions** (`findExceptions`), stored in `reconExceptions/{orgId}_{orderId}_{type}`:
completed without payment · paid but not completed after 24 h · cancelled after payment without refund · refund
without payment · released/paid amount differs from payable · released but not paid out after 48 h · payout failed ·
payment reference on more than one order. `scheduled_reconcileRestaurants` checks the last 7 days every night at
02:30 Lusaka; finance staff can also run it (`merchant_runReconciliation`). A resolved exception keeps its note and
resolver (audited as `recon.resolved`) and is not reopened unless the amount changes; exceptions that stop occurring
close themselves.

**Callables** (membership-checked; branch roles see their branches only): `merchant_reconciliation`
(`finance.view`), `merchant_reconciliationCsv`, `merchant_orderStatement`, `merchant_settlements`,
`merchant_runReconciliation` and `merchant_resolveException` (`finance.reconcile`).

**Portal:** *Sales & reconciliation* page — period presets, money summary, per-branch table, order statements with a
drill-down (items, ledger, payouts), exceptions with resolve, settlement history, CSV download, print/save as PDF.
**Back office:** Restaurants → *Reconciliation exceptions* across all restaurants (finance admins).

Settlement is per order and immediate (paid to the payout wallet on delivery or collection); the contract's
`settlementSchedule` is recorded but batching isn't implemented yet.

## Phase 6 — Enterprise Integrations Centre (portal → Integrations, `integrations.manage`)

One standard contract; no per-vendor order engine. Connectors that exist and are tested:

| Connector | For | How |
|---|---|---|
| SeloNaChipa POS contract | POS vendors that can send/receive webhooks | signed order events out; signed menu/stock/order-status in |
| Custom REST API | any HTTPS JSON API | endpoints, auth, field/product/branch/status mapping — no code |
| Menu file import (CSV) | systems without an API | `external_id,name,price,available`, dry run then apply |

Named POS products (Lightspeed, Square, Toast, Loyverse, Odoo, Sage, QuickBooks, Xero, Uber Eats, Bolt Food) are
shown as **not yet supported**, with the route that works today — they're only listed once an adapter is tested.

**Wizard (10 steps):** system → events → authentication (none / API-key header / bearer / basic / OAuth2 client
credentials, encrypted with `OPEN_API_ENC_KEY`, never returned — only `••••last4`) → endpoints (+ extra headers) →
product, branch and field mapping (`their.field ← data.our.field`, `=TEXT` constants) → order-status and
payment-status maps, retries → **test connection** → **sample payload** from the latest real order with mapping gaps,
plus "send a test order" → **activate** → monitor.

**Outbound:** `integrationEvents` outbox; deterministic ids (no duplicates); `idempotency-key` and
`webhook-id/-timestamp/-signature` (Standard Webhooks HMAC) on every call; back-off retries up to the configured
attempts, 4xx (except 408/429) fail at once; FAILED = dead letter until "Retry failed events"; failures notify the
restaurant. **SSRF protection:** HTTPS only, ports 443/8443, no credentials in URLs, no local names, the resolved
address of every connection is checked against private/loopback/link-local/CGNAT/metadata ranges (no DNS-rebinding
gap), no redirects, 10 s timeout, 8 KB response read. No custom code ever runs on our servers.

**Inbound:** `POST https://us-central1-mabala-f2d65.cloudfunctions.net/integration_inbound?i=<id>` with
`{type: menu.upsert | stock.update | order.status, data}`, signed with the integration's inbound secret; each
`webhook-id` processed once. The integration acts as a restricted system member (`orgMembers/{org}_integration_{id}`,
supervisor + menu.price) and goes through the same kitchen and menu functions as staff, so permissions, audit and
notifications all apply. Pausing or disconnecting suspends it.

**Monitor:** status, health (healthy / degraded / down), last success, last received, failed in 24 h, waiting,
credential expiry warnings (daily), events with retry history, in/out log; test, pause, resume, retry failed, edit,
revoke credentials, disconnect. Super admins see every integration and can block integrations per restaurant
(Back office → Restaurant operations). Global switch: config `restaurantIntegrations`.

## Phase 7 — Delivery and AI

**Delivery (existing rider network):** riders are called at *ready-by − lead time* (`restaurantRiderLeadMinutes`,
default 12) instead of at acceptance; "ready" calls one at once if not yet called. Deliveries page: preparing →
awaiting rider → rider assigned → approaching (≤1.5 km) → at the branch (≤150 m) → collected → delivered / failed,
with rider distance. Actions (`delivery.manage`, audited): call a rider now, offer to more riders, replace a rider
who hasn't collected after 10 minutes (they're told and won't be offered it again). Ready orders still without a
rider after 10 minutes notify dispatch.

**AI Restaurant Assistant (Assistant page, `reports.view`):** facts are built only from the person's branches, and
money only with `finance.view`; the model answers only from those facts and labels figures, recommendations and
estimates separately. Rule-based insights (rising cancellations per branch, slow preparation, best sellers, peak
hour, repeated sell-outs, open exceptions, outstanding settlements, quiet hours to promote, falling volume) work
without the model. 40 questions per person per day. Switch: config `restaurantAssistant`.

## Notifications, reports, settlements, super admin

- **Notification centre** (`orgNotifications`, 90-day TTL): new order, accepted, cancelled/rejected, payment failed,
  ready, rider assigned, no rider for a ready order, delivered, refund request/dispute, settlement paid/failed,
  integration failure, reconciliation exception. Owners/corporate admins choose the roles told for each, and SMS.
  Push goes to staff phones; the portal shows unread counts. New orders keep the sound alarm and SMS escalation.
  Email is not connected to SeloNaChipa yet (the setting says so).
- **Reports** (Reports page): sales by day/week/month, branches, products, meal combinations, payment methods
  (mobile money network), cancellations, refunds, commission, settlements, preparation, delivery, staff — filters for
  brand, branch, staff, dates, product; CSV and print/PDF. Money reports need `finance.view` and use the same
  statements as Sales & reconciliation.
- **Settlements:** still per order and immediate; a settlement is "paid" only on the provider's confirmation.
  Restaurants can ask SeloNaChipa to chase a failed payout (settlement request → Back office → Restaurant operations).
- **Super admin** (Restaurant operations): per-restaurant 24 h orders, cancellations, overdue acceptances, failed
  payouts, open exceptions, integrations, settlement requests; read-only figures behind a reason (audited); block or
  allow integrations; link older orders (below). Nothing there edits historical financial records.

## Phase 8 — Production readiness

- **Tests:** unit (rules for contracts, statements, exceptions, reports, integrations, SSRF, mapping, notifications,
  delivery, assistant; 3,000-order performance) and emulator (end-to-end integrations incl. signatures, retries,
  dead letter, inbound, CSV; tenant-isolation sweep across every merchant endpoint; privileged-view audit; ledger
  integrity: released + refunded ≤ held for every order; migration dry run/apply/rollback; Firestore rules for every
  new collection).
- **Migration:** `admin_restaurantBackfill` (super admin): dry run with counts, duplicate payment references and a
  sample; apply never overwrites an existing `orgId`, records the run in `migrations/` for rollback, and verifies.
- **Controlled rollout:** `restaurantIntegrations` and `restaurantAssistant` switches, per-restaurant
  `integrationsAllowed`, connectors marked by environment (test/production). Suggested order: one pilot restaurant
  with the POS contract in *test*, then production, then more restaurants.
- **Service targets to watch** (Back office → Activity log and Restaurant operations; not guarantees): order
  accepted within the acceptance window ≥ 95%; integration events delivered within 5 minutes ≥ 99%; settlement
  confirmations within 1 hour of release ≥ 95%; zero open reconciliation exceptions older than 48 hours.
- **Backups:** Firestore point-in-time recovery / scheduled exports are configured in Google Cloud, not in code —
  confirm they're on for the named database before go-live.
