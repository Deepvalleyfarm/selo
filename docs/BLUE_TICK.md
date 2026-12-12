# Blue tick — paid Verified Seller badge

Every marketplace seller (and agent) can buy the blue tick. They pay a configurable, **non-refundable** annual fee and submit
enhanced KYC. Compliance vets it in 1–7 days. The tick switches on **only** when an application is approved in the back office.

## Flow

| Step | Status | Notes |
|---|---|---|
| Seller fills in the application (app → Settings → Verified seller badge) | `DRAFT` | Saved as they go; ID numbers stored separately in `sellerBadges/{uid}/private/kyc` |
| Pay (seller ticks "I understand the fee is non-refundable") | `PAYMENT_PENDING` | One Lipila collect, reference `SELO-VBG-{key}-{attempt}`; a second tap re-uses the open prompt |
| Payment fails / not approved in 30 min | `PAYMENT_FAILED` | Nothing charged; try again (another number allowed) |
| Payment confirmed | `IN_REVIEW` | Revenue `platformRevenue/rev_bluetick_{key}` (`refundable: false`), receipt, "vet by" = paid + 7 days |
| Compliance asks for more | `INFO_REQUIRED` | Seller updates and resubmits **free** (same paid cycle) |
| Compliance approves | `APPROVED` | `users/{uid}.blueTick.untilMs` = later of now/current expiry + 365 days; listings get `sellerVerified: true` |
| Compliance rejects | `REJECTED` | Fee kept. Applying again starts a new cycle with a new fee |
| Compliance removes a live tick | `REVOKED` | Fraud or forged documents; fee kept |

Reminders go 30, 7 and 1 days before expiry. Renewal opens 30 days before expiry and adds a full period from the current
expiry; the tick stays on while the renewal is vetted. At expiry the tick and the listing ticks are removed.

## Enhanced KYC

- Individual or registered business; legal or registered name; trading name (optional)
- ID type and number (NRC, passport, driving licence); TPIN (optional); physical address and town; email (optional)
- Copies: ID front (back optional), selfie holding the ID, proof of address (last 3 months)
- Business: registration number, certificate of registration, every director's name, ID number and ID copy
- Business licence or certification, or "not applicable" (the seller's statement, shown to compliance)

Uploads are photos (images under 5 MB) under `kyc/{uid}/`, readable only by compliance (existing storage rules, unchanged).
Compliance sees duplicate-ID flags; document links expire after 10 minutes and every view is audited.

## Configuration (Super Admin only)

Back office → MAIN → **Blue tick vetting** → "Fee and switch per country": fee, validity (default 365 days), vetting time
(default up to 7 days), open/closed. Stored in `config/sellerBadge`, audited.

- It can't open without a fee above zero, and opening needs the typed confirmation **OPEN**.
- **Until a country is opened**, sellers there keep the old NRC/TPIN tick (`kycStatus: VERIFIED`).
- **Opening** switches that country to paid ticks only: listings of sellers without an approved tick lose the tick.
  Closing again gives the old tick back.

## Where the tick shows

`listings.sellerVerified` (feed cards, search, listing detail) and `shop_profile.verified` (shop page), both from
`sellerTick()` in `functions/src/sellerBadge.ts`. Real estate and car dealers keep their own verification ticks.

## Callables

Seller: `badge_get`, `badge_save`, `badge_submit`. Back office (compliance; super admin): `admin_badge_queue`,
`admin_badge_get`, `admin_badge_decide`, `admin_badge_revoke`; Super Admin: `admin_badge_config`.
Scheduler: `scheduled_sellerBadges` (every 6 hours: expiry, reminders, stale payment prompts).

## Tests

`test/sellerBadge.test.ts` (rules) and `rules-test/sellerBadge.integration.test.ts` (closed → open, legacy ticks cleared,
KYC checks, payment failure and retry, duplicate payment returned, request info → free resubmission, approve, business
directors, reject keeps the fee, reminders, expiry, revoke).
