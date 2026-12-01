# Logistics & Courier Enterprise — Phase 1 audit and implementation plan

Date: 1 December 2026 · Scope: the brief "SeloNaChipa Logistics & Courier Enterprise" · Status: **for approval**

Everything below was read from the code in this repository (`functions/`, `android/`, `backoffice/`, `firebase/`).
"A" = exists and is reused as-is, "B" = exists and needs enhancing, "C" = genuinely new.

## 1. Platform as it is today

| Layer | What exists |
|---|---|
| Backend | One Firebase project (`mabala-f2d65`), Cloud Functions v2 (codebase `selonachipa`, ~245 functions, us-central1), named Firestore database on **Enterprise Edition**, Realtime Database for live rider positions, Cloud Storage, Secret Manager. Every callable goes through the activity-logging wrapper (`activity.ts`). |
| Auth | Firebase Auth with custom tokens minted by `auth_loginWithPin` (phone + 5-digit PIN, SMS OTP at sign-up). Roles in the token: BUYER, SELLER, AGENT, RIDER; admin roles: super_admin, operations, finance, compliance, support, moderator, analyst. |
| Organisations | `orgs` + `orgMembers/{orgId}_{uid}` + `orgInvites` + `orgAudit` + `domains/{slug}` (subdomains), `orgs/{id}/branches`, `/brands`, `/contracts`, `/integrations`. Built for restaurants; roles and permissions in `restaurants/model.ts` are restaurant-specific. |
| Payments | Lipila mobile money only (collections, disbursements, signed webhook, status polling), escrow ledger `escrow_ledger` (HELD / RELEASED / REFUNDED legs), `payouts`, `platformRevenue`, receipts. Partner ledger `openLedger/{pid}/entries` for on-account deliveries. |
| Notifications | Push (FCM via `notify`), SMS (Beem templates), in-app inboxes; restaurant notification centre (`orgNotifications`). No email provider. |
| Admin | Back office web app (React) with role-based pages; audit log, activity log, restaurant operations, parcels ops, payouts, developer & integrations. |
| Web portals | Merchant headquarters (`/merchant/`, Cloudflare Worker for `*.selonachipa.com` once the domain is registered), public developer portal, tracking pages. |
| Android | Kotlin/Compose app for buyers, sellers, agents and riders, including the 3-step parcel sender flow, tracking, receiver code screen and the rider job flow. |

## 2. The existing parcel lifecycle (mapped against the brief §3.2)

| # | Step | Today | Where |
|---|---|---|---|
| 1 | Booking | **A** `parcel_create` — buyers, sellers, agents | `parcels.ts` |
| 2 | Sender details | **A** from the account (name, phone) | |
| 3 | Collection address + GPS | **A** map pick / autocomplete, neighbourhood detection | `geo.ts`, `parcel-rules.ts` |
| 4 | Recipient | **A** name + phone (gets the delivery code) | |
| 5 | Destination + GPS | **A**, **same city only** | `sameCityProblem` |
| 6 | Package | **B** description, category, weight band **≤ 5 kg**, handling notes; no dimensions | `WEIGHT_BANDS` |
| 7 | Quotation | **B** distance-based (base + per km + sending fee + insurance + optional SMS); stored on the parcel (`fees`, with rates); no zones, weight, urgency, contract or inter-town pricing; no validity period | `quoteParcel` |
| 8 | Eligible riders | **A** online, city lock, neighbourhoods → whole city after 2 waves, working hours, capacity, smart scoring | `broadcastParcel`, `dispatch.ts` |
| 9–10 | Assignment / acceptance | **A** first rider to accept (transaction), decline list, re-broadcast every 5 min, refund after max wait | `rider_acceptParcel` |
| 11 | Collection | **A** 4-digit pickup PIN from the sender, optional photo | `rider_confirmPickup` |
| 12 | In transit | **A** status + rider pings + live position | `rider_ping` |
| 13–14 | Delivery attempt / success | **A** 5-digit code to the receiver (HMAC-stored, geofenced, rate-limited, SMS/push), escrow released once | `deliveryConfirmation.ts` |
| 15 | Failure / exception | **B** receiver unavailable after a 10-min wait → DELIVERY_FAILED; issue reports; disputes; admin override with evidence. No returns, claims workflow or hub exceptions | |
| 16 | Proof of delivery | **B** code verification record (method, time, rider GPS, channel, attempts), optional photo; no signature or recipient-name capture, no per-organisation policy | |
| 17 | Payment / reconciliation | **B** prepaid only (Lipila into escrow, ledger legs to rider / platform / Social Fund / sending fee); partners on account via `openLedger`; no postpaid accounts, invoices or statements for users/organisations | |
| 18 | Notifications | **A** push + SMS at each step; optional "text the receiver on pickup" | |
| 19 | Tracking + history | **B** `parcels/{id}/timeline` event history, tracking link `/t/{token}` (no phone numbers), in-app tracking; no lookup by tracking number, no hub/movement events | `parcel_track` |

Marketplace and restaurant orders use their own order records (`orders`) and the same riders and delivery-code
confirmation — they don't create parcels (good: no duplicates).

## 3. What already exists for the Enterprise features

| Brief requirement | Existing asset | Class |
|---|---|---|
| Corporate Logistics API (§11) | **Open Network** (`open/*`): OAuth client credentials per partner, scopes (`delivery:quote/write/read`, `coverage:read`, `webhooks:manage`, `settlements:read`), rate limits, idempotency keys, request audit (`openAudit`), signed webhooks with retries/dedup/replay (`openEvents`), sandbox simulation, OpenAPI spec and public developer portal, partner deliveries through the parcel engine (`createPartnerParcel`) | **A/B** — extend to organisations instead of a new API |
| Postpaid for API partners | `openLedger` (DELIVERY_CHARGE / REVERSAL / SETTLEMENT, deterministic ids) | **B** — generalise into postpaid accounts |
| Organisations, members, branches, invitations, audit, subdomains | Restaurant org model | **B** — add an organisation *kind* (corporate, courier, transport) with its own roles; keep restaurants unchanged |
| Integration builder, outbound/inbound signed webhooks, SSRF-safe client | Restaurant Integrations Centre | **A** for webhooks infrastructure |
| Notification centre with recipient rules | `orgNotifications` | **A** (generalise the types) |
| Reports, CSV, statements | Restaurant reports + reconciliation | **B** |
| Super Admin | Back office | **B** — add a Logistics Control Centre section |
| Activity / audit logging, archiving | `activityLogs`, `auditLogs`, `orgAudit`, nightly archive | **A** |
| Tracking page | `parcel_track` | **B** |

## 4. Genuinely new (C)

Corporate and courier organisation kinds and their roles; departments and collection points; approval rules
(limits); postpaid accounts (application, limit, available credit, billing cycle, invoices, statements, reminders,
suspension, partial payments); invoice payment by mobile money; bulk booking (CSV) with validation and batch
summary; labels with QR codes; courier customers and customer-specific pricing; courier-owned fleets
(organisation-scoped riders); courier customer portal; inter-town: hubs/depots, routes, transport operators,
movements, manifests, scanning, inter-town lifecycle; recurring collections; returns linked to the original parcel;
claims; zone/weight/urgency/contract pricing; Logistics Control Centre.

## 5. Risks

| Risk | Mitigation |
|---|---|
| Changing `parcel_create` / `broadcastParcel` breaks riders and payments | Regression baseline (below) runs on every change; new behaviour behind feature flags and new fields with defaults that reproduce today's behaviour exactly |
| Lifting the 5 kg / same-city limits sends unsuitable jobs to motorbikes | Vehicle suitability rules in dispatch (weight/size → vehicle); inter-town never goes to a local rider except first/last mile |
| Postpaid parcels skip escrow, so rider pay must come from platform funds | Separate ledger legs: rider paid on delivery from the platform float as today; the organisation's charge is recognised as a receivable; reports separate charges, cash and outstanding |
| Courier-owned riders leaking into the public network (and vice versa) | `fleetOrgId` on rider records; dispatch filters by fleet; rules tests |
| Cross-tenant access | Every new record carries `orgId`; server-side membership checks; Firestore rules server-only; isolation sweep test like the restaurant one |
| Restaurant module regressions (shared org model) | Organisation *kind* defaults to restaurant; restaurant roles/permissions untouched; restaurant test suites run on every change |
| Duplicate shipments from retries (API, bulk, recurring) | Idempotency keys (API already has them), deterministic ids for bulk rows and recurring occurrences |
| Enterprise Edition Firestore rejects per-field index settings | Learned today; composite indexes only |

## 6. Regression baseline (done)

`functions/rules-test/parcel-baseline.integration.test.ts` — 9 end-to-end tests through the real functions:
booking with a saved quote → Lipila confirmation → escrow held → eligible riders offered → single acceptance →
wrong/right pickup PIN → in transit → delivery code to the receiver only → delivered and released once →
tracking link without phone numbers → complete timeline; plus riders can't book, today's 5 kg and same-city limits,
failed payment stays out of dispatch, a duplicate payment is refunded and not re-dispatched. Together with the
existing delivery QA suite (QA 1–12), the restaurant suites and the Open Network suite, this is the baseline for
every Logistics change. Result today: **all passing** (emulators).

## 7. Implementation plan

| Phase | Deliverable | Reuses |
|---|---|---|
| 2 Universal parcel access | Parcels for every role incl. restaurant staff; parcel history; tracking by number; prepaid unchanged; postpaid eligibility hook | parcels, tracking |
| 3 Corporate Logistics | Corporate org kind + roles, approval in back office, branches/departments/collection points, employee invitations, booking as the organisation, approval limits, bulk CSV + labels/QR, postpaid accounts + invoices/statements, corporate reports, portal pages | orgs, orgMembers, notifications, reports |
| 4 Courier Enterprise | Courier org kind, customers and pricing, courier-owned fleet scoping in dispatch, shared-network option, customer portal | dispatch, riders, portal |
| 5 Corporate Logistics API | Open Network partner ↔ organisation link, org-scoped credentials from the portal, parcel/bulk/quote/track/POD/invoice endpoints, webhooks for the new events, docs | `open/*` |
| 6 Inter-town | Hubs, routes, operators, movements, manifests, QR scanning, inter-town statuses on the same parcel record, last-mile hand-off | parcel timeline, dispatch |
| 7 Advanced | Recurring collections, returns, claims, contract pricing, analytics | |
| 8 Validation | Full regression, financial reconciliation, API security, isolation, restaurant regression, deployment/rollback docs | |

## 8. Decisions needed before Phase 2–3

1. **Postpaid invoices** — how organisations pay: Lipila mobile money only, or also bank transfer recorded by finance?
2. **VAT** — should quotations and invoices show VAT (16%)? Is SeloNaChipa VAT-registered (TPIN)?
3. **Weight and vehicles** — the new upper limit and which rider vehicles may carry which weights (today: 5 kg, Motorbike / Bicycle / Car / On foot).
4. **Courier-owned riders** — do they register through the normal rider sign-up (and pay the same fee) and then get linked to their company?
5. **Card payments** — the brief mentions cards; the platform is mobile money only by your earlier decision. Keep it that way?
6. **Inter-town partners** — is there a first transport operator (e.g. a bus company) and first route to configure, or should Phase 6 ship with configuration only?
