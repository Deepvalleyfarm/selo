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

## Agents, agent-posted listings and the verified ranking lift (7.38.0)

**Agents get the blue tick on the same terms as sellers.** Same application, same non-refundable fee, same vetting
queue. An agent's tick shows on every listing they post for a seller (`listings.agentVerified`), kept in step by
`syncListings`, which now updates both `sellerVerified` (listings where `sellerUid` is the user) and `agentVerified`
(listings where `agentUid` is the user). Opening the paid programme clears legacy ticks on both fields. Agents reach it
from the agent home screen; sellers from their profile.

**Every listing an agent posts says so.** `listing_publish` stamps `postedBy: "AGENT"`, `agentName` and `agentVerified`.
Buyers see:
- in the feed, a "Posted by agent <name>" pill under the seller name, with the agent's own tick;
- on the detail page, a "Posted by" row and a note: "You pay through SeloNaChipa, never to the agent directly".

Listings published before this release carry only `agentUid`. They still show "Posted by an agent".
**Back office → Blue tick → Label older agent listings** (`admin_badge_stamp_agents`, compliance or Super Admin) adds
the name and tick. It is idempotent.

**Ranking lift.** Verified listings (seller or agent) get a multiplicative lift in the personalised feed (`rank`) and in
search relevance. It is set by `platformConfig/default.verifiedRankBoost`: the default is 0.15, it is clamped to 0–0.5, and
0 turns it off. It is a tie-breaker that compounds with real engagement, not a pin: a weak verified listing still ranks
below a strong unverified one (unit-tested). Search also has a "Verified sellers and agents only" filter
(`filters.verifiedOnly`). Cars and property discovery already weighted verification separately (`marketRank.ts`).

**Measured, not promised.** New counters: `stats.carts` (add to cart, from behaviour events) and `stats.orders` (paid
orders, decremented on refund; counted on every listing, while stock moves only when it is tracked). **Back office →
Blue tick → Conversion** (`admin_badge_conversion`) compares verified with unverified live listings, and agents'
listings separately. For each group it shows detail-tap, add-to-cart, enquiry and paid-order rates per view, plus the
verified ÷ unverified lift. Cart and order counters start from deployment, so early figures are thin. Tune
`verifiedRankBoost` on what this shows.

New index: `listings (status, countryCode, publishedAt desc)`.
