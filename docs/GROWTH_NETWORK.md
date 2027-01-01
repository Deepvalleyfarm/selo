# SeloNaChipa Growth Network

Transaction-funded referral, affiliate and revenue-sharing programme for buyers, sellers (and agents), riders and
restaurant owners. **Reward real business, not recruitment**: nobody earns from a sign-up, a recruit or a fee — only from
the eligible platform contribution of completed, paid, settled transactions. Rewards are closed-loop credits, never cash.

## 1. Architecture audit (before implementation)

| Area | What existed | Decision |
|---|---|---|
| Identity & roles | One `users/{uid}` per phone number; app roles BUYER / SELLER / AGENT / RIDER; restaurant owners are SELLERs owning an `orgs` record (`ownerUid`, `businessType: "restaurant"`); admin roles via custom claims (`super_admin`, `finance`, `operations`, `compliance`, `support`, `analyst`…). | One unified referral identity per user (`growthProfiles/{uid}`); programme role derived (BUYER, SELLER incl. agents, RIDER, RESTAURANT). |
| Referrals | `users.referralCode` (8 hex chars, not unique-checked), optional `referralCode` at sign-up (riders only had a field), legacy flat parcel credit (`users.parcelCreditNgwee`) on the referred user's first parcel. | Existing code reused as the permanent code (made unique via `growthCodes`). Legacy flat credit is switched off while the Growth Network is on (it paid on a first transaction regardless of profitability). |
| Wallets | No buyer wallet; rider/seller earnings wallets are cash (mobile money withdrawals). | A **separate** closed-loop Growth Rewards wallet; never connected to withdrawals. |
| Payments | Lipila/rails collections, `lipila_webhook_events` → `processLipilaEvent`; escrow ledger (`escrow_ledger`), `platformRevenue` docs for every revenue event. | Commission engine reads `platformRevenue` (single source of truth for platform revenue). Checkout redemption reduces the mobile-money collection; the platform funds that part of escrow (ledger leg `growth_credit`). |
| Orders / parcels | Order states … `DELIVERED → COMPLETED` (after dispute window) / `DISPUTED → REFUNDED`; parcels similar (`COMPLETED`, `CANCELLED` = refunded). | Accrue at `COMPLETED`; hold on `DISPUTED`; reverse on `REFUNDED` / `CANCELLED`. Triggers watch the documents — no change to order/parcel state machines. |
| Subscriptions | None recurring. One-time seller/agent registration fee; restaurant contracts with platform commission. | Registration fees never earn (would reward joining). "Subscription / fee discounts" = campaign `fee_discount` benefit: a % of the member's own platform fees returned as credits for 7–365 days, capped. |
| Coupons / promos | SMS coupons, Marketing Centre (seller-funded deals), paid Boosts / Feed Stories. | Promotions are a commission category and a redemption category. |
| Fraud / monitoring | `securityEvents`, `auditLogs`, `activity` logging, rider flags. | Dedicated `growthRiskEvents` / `growthRisk`, Growth audit trail plus general `auditLogs`. |

## 2. Modules enhanced (no parallel systems)

- `auth.ts` – sign-up passes code / link token / device id; sponsor attached server-side after the account exists.
- `escrow.ts` (`order_create`, `onCollection`, `refund`) and `parcels.ts` (`parcel_create`, `markParcelPaid`) – checkout redemption (partial and full), escrow funding entry, receipts line, refunds return credits.
- `ledger.ts` – new leg `growth_credit`.
- `deliveryConfirmation.ts` – legacy referral credit only when the programme is off.
- Back office (`/growth`), Restaurant HQ (`#growth`, owners only), Android (More → My Growth Network, sign-up, checkout).

## 3. Data model (Firestore, all server-only — see `firebase/firestore.rules`)

| Collection | Purpose |
|---|---|
| `growthConfig/main` | Programme configuration (validated by `configProblems`). |
| `growthProfiles/{uid}` | Referral identity: code, sponsor, `ancestors` [L1, L2, L3], per-role activity (`roles.{ROLE}.settledTx`), counts, enrolment, link status. |
| `growthCodes/{CODE}` | Unique code → uid (disable a link here). |
| `growthAttributions/{uid}` | **Immutable** attribution (created with `tx.create`): sponsor, ancestors, source (code/link/invite/admin_correction), campaign, token, time. |
| `growthAttributionCorrections` | Audited corrections (original kept). |
| `growthClicks/{token}`, `growthInvites/{msisdn}` | Link click tokens (install referrer) and phone invitations (first invitation wins, 30 days). |
| `growthSignals/{uid}` | Hashed device / network signals (risk indicators only). |
| `growthCalcs/{source}` | One per settled source — idempotency guard + full contribution calculation. |
| `growthCommissions/{source}_{uid}` | Commission per beneficiary: level, rate, amount, status, hold / reversal reasons. |
| `growthWallets/{uid}` | Balances: pending, available, reserved, redeemed, reversed, expired, debt, lifetime. |
| `growthWalletTx` | **Immutable ledger**: every balance change with exact deltas and references. |
| `growthLots` | Approved credits with expiry and optional category restriction (FIFO by expiry). |
| `growthRedemptions/{kind}_{id}` | Checkout reservation → redeemed → released / restored. |
| `growthTotals/main`, `growthTotals/m_{YYYY-MM}` | Programme and monthly totals (budgets, finance). |
| `growthCampaigns`, `growthCampaignProgress`, `growthGrants/{campaign}_{uid}` | Campaigns, progress, one grant per member per campaign. |
| `growthRisk`, `growthRiskEvents`, `growthAppeals` | Risk levels, fraud signals, appeals. |
| `growthAudit`, `growthAdjustKeys`, `growthReconciliations/{day}` | Admin audit trail, adjustment idempotency, nightly reconciliation. |

Composite indexes are in `firebase/firestore.indexes.json`.

## 4. Commission calculation (`functions/src/growth/core.ts`)

```
Eligible contribution = platform revenue on the transaction (platformRevenue, refunds netted)
                        − pass-through (parcel insurance premiums)
                        − VAT (16.5 % from 1 January 2027, inclusive; the rate saved in Growth settings wins)
                        − payment processing (2.5 % of money collected)
                        − variable cost (K0.50)
                        − reward credits used to pay  (no commission on credit-funded value)
                        − platform-funded extras
                        (never below 0 — a loss-making transaction earns nothing)
Pool                  = eligible × allocationCapPct (default 20 %, max 50 %)
Each sponsor          = eligible × level rate (default direct 5 %, second level 2 % — OFF until legal approval)
```

- Participants per category (configurable): product & restaurant → buyer's and seller's/restaurant owner's sponsors;
  delivery → rider's sponsors; parcels → sender's and rider's sponsors; promotions → seller's sponsors.
- If the total exceeds the pool or `maxRewardPerTxNgwee`, everything is scaled down pro rata; the engine throws if paid > pool.
- Fee-discount benefits are bounded by `eligible − paid`, so retained contribution is never negative.
- No reward for: a party to the transaction, the same person on both sides, unqualified participants (e.g. a rider's first 5 deliveries), unenrolled / suspended / disqualified sponsors, disabled roles or categories, beyond the monthly / total budget or the member's monthly cap, below the minimum, while the emergency switch is off.
- Exactly once: `growthCalcs/{source}` is created in the same transaction as the commissions; concurrent triggers produce one set (tested).
- Example (tested): K116 fees on a K1,000 order → eligible K74.50 → direct K3.72, second level K1.49, platform keeps K69.29.

Registration and subscription fees are **excluded** (config validation refuses enabling them).

## 5. Rewards wallet accounting

| Event | Wallet deltas | Totals |
|---|---|---|
| Accrue (settled transaction) | pending + | accrued, pending |
| Approve (after settlement delay; source re-checked) | pending −, available + (after debt offset), debt − | approved |
| Reject (review) | pending −, reversed + | reversed |
| Reverse pending (refund/cancel/fraud) | pending −, reversed + | reversed |
| Reverse approved | available − (clawback), debt + (if already spent), reversed + | reversed, clawedBack, debt |
| Reserve at checkout | available −, reserved + | — |
| Payment confirmed | reserved −, redeemed + | redeemed |
| Checkout not paid / order not created | reserved −, available + (same lots) | — |
| Paid order refunded | redeemed −, available + (lots restored, ≥30 days to use) | redeemed − |
| Expiry | available −, expired + | expired |
| Campaign credit / admin adjustment | available + / − | campaign / adjustments |

- Accounting meaning: accrual = **accrued referral liability**; approval = **approved liability**; reservation/redemption = **settlement of the liability against platform-funded escrow** (`escrow_ledger` leg `growth_credit`, party `platform`) — never cash received; expiry and reversals release the liability; fee discounts and campaigns are **promotional expense**, costed per grant.
- Credits are never transferable, withdrawable or convertible: there is no endpoint for it (tested), and refunds of credit-paid orders return credits, not mobile money.
- Spent credits that are later reversed become `debtNgwee`, offset against future rewards only — never taken from cash balances.

## 6. Qualification

States: registered → verification pending → verified → active → revenue-generating; inactive (no settled transaction for
`inactiveDays`), suspended (account status), disqualified (admin). Revenue-generating after N settled transactions in the
role (buyer 1, seller 1, restaurant 1 + org active, rider 5). A participant's transactions earn for sponsors only once
that count is reached.

## 7. Attribution

- Code typed or scanned (QR = the link), link click token through the Play install referrer (`gref`), App Link `/g/{code}`
  (code carried into sign-up), phone invitation (works on any device), campaign id on links (`/g/CODE?c=…`).
- Attached once, at account creation (≤30 min old), server-side; immutable afterwards. Self-referral, loops and disabled
  links are refused (recorded as risk events) and never block sign-up. Corrections: Super Admin, reason ≥15 chars,
  original kept, downline chains rebuilt, past commissions unchanged.
- Corporate restaurant chains: the business owner is the referral; branches never create additional referrals; Restaurant HQ shows active branches and settled orders per referred restaurant.

## 8. Fraud prevention rules

| Rule | Action |
|---|---|
| Self-referral, referral loop, disabled link | Attribution refused + risk event |
| Device shared with sponsor | Medium risk signal (not proof; no block) |
| More than `maxSignupsPerSponsorPerDay` sign-ups (3× → high) | Risk signal on sponsor |
| Same person on two sides of a transaction | No commission + high-risk signal |
| Connected parties (sponsor/downline or same sponsor) trading ≥ `pairTxPerWeek` in 7 days | Commissions held for review + signal |
| Connected parties sharing a device | Held for review |
| Delivery completed by admin override | Held for review |
| Dispute opened | Pending commissions held; released if completed, reversed if refunded |
| Refund / cancellation | Reversal (clawback or debt) |
| Beneficiary at a hold risk level | Held (`risk_*`); redemption blocked at suspicious / under investigation |
| Amount above manual review threshold, or auto-approve off | Held; ≥10× threshold needs finance |
| Rewards are never removed without a recorded decision; members can appeal (`growth_appeal`). |

## 9. Security

All Growth collections deny every client read/write (including admins — only audited callables write). Amounts, rates,
sponsors and balances are never taken from the client; redemption amount is recomputed in a transaction keyed by the
order id (no double reservation). Members see only first name + initial, account type, status and activity of their own
network. Rules tests: `rules-test/rules.test.ts` (Growth Network block).

## 10. Tests and results (2 Dec 2026)

- Unit: `functions/test/growth.test.ts` (config validation, contribution, pool distribution incl. the prompt example, qualification, lots/FIFO, redemption caps, clawback/debt, tiers, buckets) — **366/366 unit tests pass**.
- Emulator lifecycle: `functions/rules-test/growth.integration.test.ts` — **25 scenarios**, full suite **211/211 pass** (+ rules 34/34).
  Covered: 1, 4, 5, 6/9, 8/24, 10, 11, 12/13, 14, 15/28, 16, 17, 18/19, 20, 21, 22, 23, 26, 27, enrolment gating, emergency switch, config rejection, idempotent adjustments, network privacy, reconciliation.
  Not separately automated: 2, 3, 7, 25 (same code paths as 1/4/8 with different roles — covered by the role mapping tests), live webhook duplication (covered by the existing `processLipilaEvent` idempotency + `growthCalcs` guard).
- Android unit tests (incl. `GrowthAttributionTest`) pass; back office typechecked and checked in a browser at 1360 px and 390 px (no horizontal overflow).

## 11. Deployment

1. `gh workflow run deploy.yml --ref main -f only=firestore` (rules + indexes; wait for indexes to build).
2. Functions: `growth_*`, `admin_growth*`, `onGrowthOrder`, `onGrowthParcel`, `onGrowthRevenue`, `scheduled_growth`, `scheduled_growthReconcile`, and the changed `auth_register`, `order_create`, `parcel_create`, `onLipilaWebhookEvent` path (escrow), `scheduled_deliveryConfirmation`, plus `growth_link`/`growth_claim` (hosting rewrites `/g/**`, `/g-claim`).
3. Hosting (back office + Restaurant HQ).
4. App 7.11.0 (45).

Defaults on first deploy: programme **on** (codes, links, attribution, dashboards), **new rewards OFF**
(`accrualEnabled: false`), level 2 **OFF**, budgets K50,000 total / K5,000 monthly.

**Go-live checklist (production dependencies):** Zambian legal & regulatory review (record it in Configuration before
enabling level 2), finance sign-off of costs (VAT, Lipila fees) and budgets, then a Super Admin switches on
"New rewards accruing".

## 12. Rollback

- Immediate, no deploy: **Emergency stop** in the Control Centre (stops accrual and campaign rewards; balances stay usable), or turn the programme off in Configuration (legacy referral credit resumes).
- Disable redemption: Configuration → "Members can pay with reward credits" off.
- Code rollback: redeploy the previous commit's functions; Growth collections are additive and can stay. Orders/parcels created with `growthCreditNgwee` keep working (fields are ignored by older code except checkout totals, which were already reduced).

## 13. Production monitoring

Control Centre → Overview (liabilities, budget, contribution after rewards, held/appeals/high-risk counts, last
reconciliation) and Reconciliation & audit (wallet ↔ ledger ↔ lots check nightly at 03:15 and on demand). Cloud logs:
`growth hourly`, `growth reconciliation exceptions`, `growth order` / `growth parcel` errors.

## 14. Known limits / incomplete items

- Email notifications are not sent (no email channel on the platform); in-app + push always, SMS for invitations only (`notifySms` reserved).
- Restaurant HQ web orders placed by staff (`merchant_order`) don't offer credit redemption; buyer app checkout does.
- Promotions (Boosts) earn commission but can't yet be paid with credits at purchase.
- Inter-town parcels don't offer credit redemption yet.
- Restaurant reconciliation statements show the mobile-money amount collected; orders part-paid with credits carry `growthCreditNgwee` / `grossTotalNgwee` for finance.
- Achievement levels are shown but do not change rates.
- No production data yet: nothing here has been verified with live transactions; accrual stays off until the go-live checklist is done.
