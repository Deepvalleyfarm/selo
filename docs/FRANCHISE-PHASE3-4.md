# Franchise Network — Phases 3, 4 and 4b

Built on the Phase 1–2 audit (Franchise Network — Phase 1 Audit & Architecture). Nothing here is deployed yet.

## Completed

### Phase 3 — admin upgrade
- **Geographic admin scopes.** A Super Admin can limit an operations, finance, analyst, compliance or dispatcher admin to one or more areas: a country, province, city or zone (`country:ZM`, `province:<id>`, `city:<id>`, `zone:<id>`). The scope is validated against the geo hierarchy and stored in `admins/{uid}.scope`. The `adminScoped` claim is set, refresh tokens are revoked and the change is audited (`admin_setRole`).
- **Default-deny.** Area-limited admins are refused by:
  - `requireAdmin`, so every endpoint that does not filter by area turns them away;
  - the Firestore, Storage and RTDB rules, so they cannot read data directly.
- **Endpoints that filter by area:**
  - geo hierarchy, city map, country map (cities fully inside the area), rider trail and rider phone reveal;
  - demand intelligence and delivery economics;
  - franchise territories, subscriptions, quotes and overview.
- **Back office:**
  - The nav has a new **Global Franchise Control Centre** group, which also holds Growth Network.
  - Area-limited admins see only Riders & live map, Demand and Franchise, and are shown an "area-limited" badge. Their live map polls the area-filtered API instead of the realtime-database channel.
  - The Admins page has an "Area" column and an area picker.
  - The franchise pages share one filter (country, partner, subscription status, search), kept for the browser session.

### Phase 4 — countries, territories, subscriptions
- **Countries:** currency, timezone, tax mode and rate, renewal/grace policy and reminder days. Tax defaults to `not_configured`, which **blocks invoicing** until finance sets it (decision B7).
- **Territories:** country, province, city, zone or custom, made of geo areas, optionally inside a parent territory. Each territory has:
  - a subordinate pricing policy (included in the parent, charged separately, or a combined %);
  - an exclusive-rights flag, with overlap checks against other exclusive territories;
  - a market size (S–XL) and partner terms.
- **Operators:** every territory always has one. A new territory is platform-managed. Each handover closes the current assignment and appends a new one in `territoryAssignments`, which is append-only and shown as the operator history.
- **Fee rules:** prices come from the territory override first, then the market size, then the fixed fee for the territory type. Rules also carry bundle, renewal and promo discounts and the fee parties (owed by the partner, collected by SeloNaChipa, recorded as franchise subscription revenue). Rules are never edited; a new rule takes over from its effective date. The back office has a live quote.
- **Subscriptions:**
  - Created PENDING with an invoice: lines, discounts, tax, and an optional negotiated fee with a reason.
  - Finance sends a **Lipila mobile money** request (reference `SELO-FRS-…`). The Lipila webhook records the payment idempotently, writes `franchiseLedger` and activates the term when the invoice is paid in full.
  - Status flow: renewal due, overdue, grace period, expired.
  - A daily job (06:40 Lusaka) sends reminders and issues renewal invoices.
  - A Super Admin can suspend, reinstate or terminate, each with a reason.
  - Reconciliation checks invoices against payments against the ledger.
- **Operating access** (`partnerOperatingAccess`): only the territory's current partner, and only while its subscription allows access.

### Phase 4b — buyers never pay to access the platform
- Order, quote and parcel endpoints refuse any subscription, membership, access, franchise, joining or registration fee field.
- The configuration cannot switch on a buyer service or processing percentage.
- **Notification fee table:**
  - Currently one service, pickup SMS. A Super Admin can make it free or set a fee, and a charged fee needs disclosure text.
  - Each billable event is recorded once in `notificationCharges/{service}_{eventId}`; a second charge fails.
  - Receipts itemise goods, delivery and the notification fee.

## Tested
| Suite | Tests | Result |
|---|---|---|
| `test/franchiseModel.test.ts` (pricing, tax, status, reminders) | 18 | pass |
| `test/franchiseScope.test.ts` (area chains, scope checks) | 10 | pass |
| `rules-test/franchiseScope.integration.test.ts` (direct API + rules) | 8 | pass |
| `rules-test/franchise.integration.test.ts` (acceptance tests 1–11) | 15 | pass |
| `rules-test/buyerFees.integration.test.ts` (acceptance tests 12–20) | 8 | pass |
| Full unit suite | 514 | pass |
| Full emulator suite | 312 | pass* |

\* One full run had 2 failures in `logistics-enterprise` (postpaid). That file passes on its own and together with the franchise suites, and the next full run passed, so the failure was a timing-dependent flake. It is noted here and not hidden.

Back office: the build passes. Every franchise tab and the admin area picker were exercised in demo mode with no console errors.

## Outstanding
- **Not deployed.** The deploy needs the new functions, the Firestore/Storage/RTDB rules and the new indexes, and goes out only when asked. Before invoicing, set tax for Zambia under Countries & tax.
- **Partner organisations:** there is no admin screen to create Growth Partner organisations yet. The partner applications flow is Phase 5. Assigning a territory takes an existing `orgs/{id}` with `kind: "growth_partner"`.
- **Partner-facing screens** (the partner sees its subscription and pays): Phase 5, waiting on B8.
- **Future-dated handover and succession:** Phase 7. Handovers are immediate today.
- **Filter scope:** the shared filter covers the franchise pages only. Demand and delivery economics still use their own filters.
- **Area-limited admins:** no realtime live map (they use polling), and the country map shows only cities that lie entirely inside their area.
- **Bank transfer for subscriptions:** not built. Mobile money via Lipila only (B6 as recommended).
- **Commissions and overrides** (B2): Phase 6.

## Decisions still open
| # | Decision | Needed by |
|---|---|---|
| B1 | Product name for franchise partners ("Growth Partner" clashes with the Growth Network; "Territory Partner"; "Selo Franchise Partner") | Phase 5 |
| B2 | Can a parent partner earn an override on subordinate territory revenue? | Phase 6 |
| B3 | Agreement template: counsel-approved text, or a draft marked pending review for a pilot only | Phase 5 |
| B4 | First country after Zambia | Phase 8 |
| B5 | Payment and SMS providers in that country | Phase 8 |
| B6 | Subscription payment methods: built as mobile money via Lipila only. Bank transfer reconciled by finance not built. | Phase 4 (resolved as built) |
| B7 | Tax on subscriptions: built per country (none, inclusive or exclusive, with a rate). The actual Zambia setting is finance's call. | Phase 4 (rate open) |
| B8 | Where partners log in: the existing business portal (recommended) or the mobile app | Phase 5 |

Nothing here makes a claim about legal enforceability; agreement text waits on B3.
