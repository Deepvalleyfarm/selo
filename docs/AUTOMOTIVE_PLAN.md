# SeloNaChipa Automotive Ecosystem — audit, gap analysis and implementation plan

Covers the master brief: Car Hire & Fleet Management, Automotive Services Marketplace, Fleet Electrification and
Corporate Fleet Services. This is deliverables 1–3 (audit, gap analysis, schema and migration plan) plus the API and
phase plan. Each phase below is built, tested and reported on its own.

**Status:** All 8 phases built — see `docs/CAR_HIRE.md`. Not built (need outside providers): live charger data/charging payments (OCPP), government document verification APIs, iOS app — see `docs/CAR_HIRE.md`.

## 1. What already exists and will be reused

| Need in the brief | Existing SeloNaChipa piece (reused, not duplicated) |
|---|---|
| One business, many modules, staff roles, branches | `orgs` + `orgMembers` (kinds `restaurant`, `corporate`, `courier`) with per-kind roles and permissions; branches/sites; subdomains `<name>.selonachipa.com` via the Cloudflare Worker. A new kind **`automotive`** gives the unified automotive business account. |
| Operator onboarding through the Rider App | Rider sign-up with operator types (bicycle → truck), per-service approvals (`serviceApprovals`), document requirements per country, licence class/expiry checks (`mobility/model.ts`). |
| KYC, document review | User `kycStatus`, documents under `kyc/{uid}/…`, the car-dealer verification flow (`auto_dealerSubmit` → `admin_auto_dealerDecide`), blue-tick enhanced KYC and vetting queue. |
| Vehicle data vocabulary | `auto/core.ts`: makes, body types, fuels, transmissions, drivetrains, document "source" labels (document / seller-declared / inspected / not provided). |
| Payments, prompts, callbacks | Lipila collections with verified webhooks (`payments/lipila-webhook.ts`), retry/idempotent references, receipts, transaction monitor and export. A prompt is never treated as payment today. |
| Escrow-style holding and release | Car sales (`auto/commerce.ts`): pay into escrow, handover code, acceptance, disputes, settlement once. Property: rental **deposit held** and deposit-return proposals (`realestate/deals.ts`). |
| Selo Ledger, payouts | `ledger.ts` (HELD / RELEASED / REFUNDED entries per job), seller and rider wallets, withdrawal state machine with withdrawal fees (`payments/withdrawals.ts`, `payouts/*`). |
| Per-item subscriptions with grace, reminders, expiry | Territory Partner subscriptions (`franchise/model.ts`: PENDING → ACTIVE → RENEWAL_DUE → OVERDUE → GRACE_PERIOD → EXPIRED/SUSPENDED; invoices, reminders, Lipila payment, reconciliation). |
| Versioned commercial settings | Vehicle tariffs: draft → preview → publish → history (`tariffs-admin.ts`); fee rules per country (franchise). Two-person approval exists for property releases and partner activation. |
| Digital agreements | Standard agreement templates, per-country variants, Word export and e-acceptance (`franchise/agreement*`). |
| Live location, history, SOS | Rider location ingestion with live channel and history (`geozones/ingest.ts`), trip live maps, Guardian SOS, overdue check-ins, pickup-reach rules. |
| Corporate accounts | Logistics corporate orgs: members, spend limits, approval workflows, postpaid accounts, consolidated statements; corporate rides. |
| AI assistant over business data | Restaurant `merchant_assistant` (Gemini, read-only over the org's own records). |
| Notifications, reports, exports | Notification engine with de-duplication, monthly reports, transaction export, back-office dashboards. |
| Map places | `places_nearby` (OpenStreetMap, cached): can add `amenity=charging_station` as *reported* stations. |

## 2. Gaps (what has to be built)

1. **Rental domain** — none exists: fleet vehicles for hire, availability calendars with server-side locks, booking
   state machine (14 states in the brief), quotations, expiring holds.
2. **Per-vehicle subscriptions** priced by category, plus category management in the back office (today vehicle
   categories are fixed lists in code).
3. **Commercial policy engine** for every automotive revenue stream (subscriptions, commissions fixed/%/both, booking,
   featured, cancellation, services, charging, corporate, referral) with effective dates, versions and maker-checker.
4. **Ledger categories** for rental payments, commissions, deposit liabilities, deductions, owner/operator shares,
   services, charging, corporate. The current ledger is single-entry per job; the brief asks for double-entry. Plan:
   add a balanced **journal** inside the existing ledger (each posting writes debit/credit lines that sum to zero) and
   keep today's HELD/RELEASED entries working — no second ledger.
5. **Driver details** (licence images, next of kin) with encryption at rest and role-restricted access.
6. **Pre-hire and return inspections** with a damage diagram, evidence, two-sided approval, before/after report.
7. **Rental agreements** generated per booking (PDF), electronic signatures, operator templates subject to approval.
8. **Renter-phone tracking** during the active rental only (today only riders/drivers send location), consent,
   status (live / delayed / offline / revoked / stopped), offline buffering, geofences, overdue alerts.
9. **Operator finance**: rental income, deposits, payable/settled balances, statements, vehicle profitability.
10. **Maintenance and compliance** with auto-unavailability.
11. **Automotive services marketplace**: providers, catalogues, appointments, quotes, job cards, mobile/roadside jobs.
12. **Electrification**: EV attributes, charging stations (manual/reported data; live only from a real provider feed),
    installation jobs, EV maintenance with high-voltage qualification checks, EV rental charge policies.
13. **Owner/operator network** with management agreements and three-way revenue splits.
14. **Fleet AI assistant** (read-only, cites records).

## 3. Constraints and honest limits

- **No iOS app exists** (Android only). Tracking and the Rider/Buyer features ship on Android; iOS is out of scope.
- **Phone tracking can stop** (phone off, battery, permission, OS limits). The app will say so; nothing is shown as
  live when it isn't. No extra GPS hardware.
- **No official verification APIs** (licence, road tax, fitness, insurance) are connected. Documents are reviewed by
  staff and labelled as such; an upload is never shown as "verified".
- **OCPP / live charger availability** needs a charging provider's feed; until then stations are manually updated or
  OpenStreetMap-reported and labelled that way.
- **All prices, commissions and fees start empty and switched off**; the platform never invents them. Each country's
  module switches default OFF.
- **Legal text** (rental agreement, privacy notice for tracking) will be drafted and marked "draft for legal review".
- Financial and tracking features are not deployed until their phase passes the emulator and app tests.

## 4. Data model (new collections; nothing existing is renamed or rewritten)

| Collection | Purpose |
|---|---|
| `autoCategories/{id}` | Vehicle categories (name, kind: rental/service/EV, active, sort) — back-office managed. |
| `commercialPolicies/{id}` + `/versions/{v}` | Versioned price/commission/fee rules by stream, category, period, country, currency, dates; maker-checker state. |
| `orgs/{id}` (kind `automotive`) + `modules` | Unified automotive business; modules: car_hire, services, ev_charging, ev_install, sales (links existing dealer). |
| `fleetVehicles/{id}` | Rental vehicle: org/owner, category, identity (reg, VIN, engine), specs, media, documents, branch, status, EV fields. |
| `fleetVehicles/{id}/calendar/{day}` | Day-level availability locks used inside transactions (no double booking). |
| `vehicleSubscriptions/{id}` + invoices | One per vehicle; period, price snapshot, status, history (pattern from franchise subscriptions). |
| `rentals/{id}` | Booking state machine, quote snapshot (server-priced), holds/expiry, parties, deposit, agreement, tracking state. |
| `rentals/{id}/private/drivers` | Driver and next-of-kin data (encrypted fields; booking parties and assigned staff only). |
| `rentals/{id}/inspections/{pre|post}` | Checklist, readings, damage marks, media, approvals. |
| `rentals/{id}/track/{ts}` | Consent-based location points with original timestamps; retention-limited. |
| `autoCases/{id}` | Disputes and incidents (damage, deposit, payment, service, roadside, tracking) with evidence and decisions. |
| `serviceProviders`, `serviceCatalog`, `serviceJobs` | Automotive services marketplace and job cards. |
| `chargingStations`, `chargingSessions`, `installJobs` | Electrification. |
| `managementAgreements/{id}` | Owner ↔ operator agreements and revenue splits. |
| Ledger | New legs/kinds plus balanced journal postings in the existing ledger collection. |

Migrations: none destructive. New fields are optional with defaults; existing car-sale vehicles, dealers and orders
are untouched. Any backfill (e.g. linking an existing dealer to an automotive org) runs as an idempotent script with a
dry-run report first.

## 5. API outline (callables, `auto_hire_*`, `auto_svc_*`, `auto_ev_*`, `admin_automotive_*`)

Phase 1: categories and policy admin; operator apply/verify (reusing dealer + rider flows); vehicle register/submit/
approve; subscription quote/pay/status; hire search/vehicle/availability; booking request (with hold), operator
confirm/decline, quote issue (server-priced from policies), customer accept, payment collect (Lipila) and callback;
commission calculation recorded at completion. Later phases add drivers, agreements, inspections, deposits, tracking,
maintenance, services, EV, corporate and AI endpoints.

## 6. Phases (each: server → rules/indexes → tests → back office → app → report)

| Phase | Scope | Main reuse |
|---|---|---|
| **1. Foundation & Car Hire marketplace** | Automotive org kind and modules, categories, commercial policy engine (versions, maker-checker), operator onboarding, vehicle registration and approval, per-vehicle subscriptions, hire search, booking holds, operator confirmation timer, quotations, payment, commission on completion. | orgs, dealer KYC, franchise subscriptions, tariffs versioning, Lipila |
| 2. Rental operations | Driver details (encrypted), agreements + e-signature + PDF, pre/post inspections with damage diagram, deposits as liabilities, deposit refunds/deductions via cases, operator dashboard. | franchise agreements, property deposits, auto disputes |
| 3. Tracking & safety | Renter-phone tracking with consent, statuses, offline buffer, geofences, expiry/overdue alerts, SOS. | geozones ingest, trips live map, Guardian |
| 4. Fleet management | Maintenance, compliance reminders, auto-unavailability, branches/staff permissions, vehicle profitability, owner/operator network. | orgMembers roles, reports |
| 5. Automotive services | Providers, catalogue, quotes, appointments, job cards, mobile mechanics and roadside, settlements. | dispatch, reach rules, escrow |
| 6. Electrification | EV attributes, charging stations, sessions, installation jobs, EV maintenance qualification, EV rental charge rules. | places, services module |
| 7. Corporate fleet & AI | Corporate accounts, approvals, spend limits, consolidated invoices, leasing contracts, Fleet AI assistant. | logistics corporate, merchant_assistant |
| 8. Hardening | Security review, performance, full regression, reconciliation, backup checks, deploy, monitoring. | existing suites |

## 7. Decisions needed from the owner (before the phase that needs them)

1. Commercial values per country (subscription prices by category and period, commission rates, fees) — entered in
   the back office; nothing is pre-filled.
2. Booking confirmation window (brief: 24 h, configurable) and pending-hold expiry default.
3. Who may approve commercial changes (maker-checker roles).
4. Legal review of the rental agreement, deposit and tracking-consent texts.
5. A charging provider for live data/OCPP (Phase 6), if any.
