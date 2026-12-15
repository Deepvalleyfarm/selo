# Agency commissions: seller-direct payments, agent commission ledger, platform fee

Code: `functions/src/agency/rules.ts` (pure rules) and `functions/src/agency/engine.ts` (callables, triggers, sweep).
Back office: **Money → Agency commissions & fees** (`backoffice/src/pages/Agency.tsx`).
App: **Agency** screen (`android/.../ui/screens/agent/AgencyScreen.kt`). Agents open it from the home tiles; sellers open it from Settings → Sales agents.

## The money path

1. **Buyer → seller.** Checkout stamps the order with `agency` (agent, agreement, terms snapshot, commissionable value). The buyer pays escrow as usual, and the agent is never a payee.
2. **Seller credited.** `creditSellerInTx` (ledger.ts) is the only place seller proceeds are credited. In the same transaction it:
   - writes the full seller sale line: buyer reference, listings, agent, agreement, gross, delivery, taxes, escrow status, method, status, settlement ref `sale_{orderId}`;
   - sets the gross commission aside (`agent_commission_reserved` ledger line, posting `SELLER_COMMISSION_OBLIGATION`);
   - credits the seller's balance with the proceeds net of that set-aside.
3. **Commission earned.** Once the order is DELIVERED or COMPLETED and the seller has been credited, `evaluate()`:
   - resolves the platform fee and snapshots it;
   - posts the earn entries;
   - credits the agent's `sellerStats.earningsNgwee` with the net;
   - writes the agent ledger line `commission_credit` and `platformRevenue/rev_agency_fee_{id}`;
   - sets the status to CREDITED.

   It all happens in one transaction with deterministic document ids, so repeated events never duplicate a commission.
4. **Payout.** The agent withdraws through the existing full-balance withdrawal flow, which moves the commission through these statuses:

   | Withdrawal | Commission status |
   |---|---|
   | LOCKED | Withdrawal Requested |
   | SUBMITTED, PENDING or MANUAL_REVIEW | Processing |
   | COMPLETED | Paid, with an `AGENT_PAYOUT` posting and a settlement ref |
   | FAILED | Failed, and the money stays in the ledger |

   The old `scheduled_agentSettlement` job no longer pays anyone. It runs the reconciliation `sweep()` every 30 minutes.

Credited is **not** paid. The app and the back office label each status separately:

| Status | Meaning |
|---|---|
| Pending | The sale is waiting for delivery |
| Eligible, Approved | Intermediate earn steps |
| Payable | Earned, but the seller had no funds set aside or available |
| Credited to Agent Ledger | The net is in the agent's balance |
| Withdrawal Requested, Processing, Paid, Failed | Payout progress |
| Disputed | The sale is under dispute |
| Reversed | Undone after it was earned |
| Cancelled | Never earned |

## Fees

- The fee is charged on the **gross commission**, never on the purchase. It is clamped so the agent's net is never negative.
- The fee is posted only when the commission is earned. Pending, cancelled, unverified and refunded sales carry no fee.
- **Precedence:** country › product category › seller category › global. A configuration that combines dimensions is more specific still.
  - If nothing matches, `platformConfig.agentPlatformCutPct` applies.
- Each configuration sets a type (percentage or fixed), an optional min and max (these need a country), effective and expiry dates, and an enabled flag.
- Every change needs a reason and is recorded in `agencyFeeConfigHistory` (previous, next, admin, reason, effective date and scope) as well as the audit log.
- Earned commissions keep the fee snapshot they were earned under.
- **Who can change fees:**
  - Super Administrators only.
  - A Territory Partner can set a percentage fee for its own country only through an explicit delegation (`agency_feeDelegationSave`), up to a cap.
- **Territory Partner revenue share** comes out of SeloNaChipa's fee through the existing `platformRevenue` → franchise commission path. It is never deducted from the agent.

## Refunds and reversals

- **Refunded or cancelled before the commission is earned:** the set-aside returns to the seller and the commission is Cancelled.
- **Refunded after the commission is earned:** linked reversal entries are written and the commission is Reversed. The reversal:
  - takes the agent's net back;
  - returns the gross to the seller;
  - posts a negative platform revenue record, which also reverses any Territory Partner share;
  - is skipped when the agreement says commission is kept on refund.

Entries are never deleted or overwritten.

## Ledger accounts

- `seller:{uid}:proceeds` and `seller:{uid}:reserve`
- `agent:{uid}:entitlement`, `agent:{uid}:wallet` and `agent:{uid}:payout`
- `platform:agency_fee`

Every step posts balanced debit/credit pairs to `agencyLedger`.

## Agency Financial Reconciliation

**Back office → Agency commissions → Financial reconciliation.**

**Filters:** date, country, territory, seller, agent, product category, commission status, agreement, fee configuration, transaction and payment date.

**Grouping and export:** group by any of those dimensions, and export the result to CSV.

**Flags:**

| Flag | Meaning |
|---|---|
| `missing_commission` | A stamped order has no commission record |
| `missing_posting` | A posting is missing |
| `duplicate_posting` | A posting appears more than once |
| `wrong_beneficiary` | A posting credits the wrong account |
| `split_mismatch` | Gross ≠ fee + net |
| `fee_before_earned` | A fee was posted before the commission was earned |
| `platform_revenue_mismatch` | Platform revenue doesn't match the fee |
| `agent_ledger_mismatch` | The agent ledger doesn't match the net |
| `seller_ledger_mismatch` | The seller ledger doesn't match the set-aside |
| `unbalanced` | Postings don't balance |
| `paid_without_payout` | The commission is Paid with no payout posting |

## Access separation

- **Agents** see only their own commission records (`agency_mySales`). Buyer identities are masked as `B-XXXXXX`.
  - Agents never see the seller's ledger, balance or bank details.
  - Agents cannot refund: order rejection stays seller-only.
  - Agents cannot withdraw seller funds or change beneficiaries.
- **Sellers** see their own agent-attributed sales with proceeds, set-aside, delivery, fees, escrow and settlement (`agency_sellerSales`).
- **Firestore rules:**
  - `agencyCommissions` can be read by its agent, its seller or an admin.
  - The ledger and fee collections can be read by finance and admin only.
  - All writes are server-only.

## Acceptance tests

Run the emulator suite (it needs the auth emulator):

```bash
cd functions && npx firebase emulators:exec --only firestore,storage,auth --project demo-selo "npx vitest run --config rules-test/vitest.config.ts rules-test/agency.integration.test.ts"
```

Run the pure-rule unit tests:

```bash
cd functions && npx vitest run test/agencyRules.test.ts
```

| Area | Emulator test (`rules-test/agency.integration.test.ts`) |
|---|---|
| Agreements: valid terms, counterparty accepts | agent proposes 5% to the seller… |
| Buyer pays the seller, not the agent; set-aside is a separate line (1–3) | 1–3 · the buyer's payment is credited to the seller… |
| Agent transaction record, no fee while pending (4) | 4 · the agent gets a transaction record… |
| K10,000 × 5% → K500 gross, K50 fee, K450 net (6–10) | 6–10 · delivered → K500 gross… |
| Idempotency (12) | 12 · repeated payment events… never duplicate |
| Unsuccessful or refunded sales earn nothing | refunded before collection…; collected then the delivery failed… |
| Unverified attribution | no active agreement → … unverified |
| Reversal after earning | disputed then refunded… |
| Fee changes are not retroactive | raising the fee to 20%… |
| Super-admin-only fees and Territory Partner delegation | only Super Administrators change the fee… |
| Payout status sync | lock → requested… completed → paid |
| Each party reconciles its own side (14) | 14 · seller and agent each reconcile… |
| Reconciliation balances and flags tampering (15) | 15 · the Agency Financial Reconciliation… |
| Insufficient funds → Payable, then credited once | no set-aside and no balance → Payable… |

## Known gaps

- **Base agreement model.** The base "Seller–Agent Agency Management System" specification isn't in this repository. The agreement model here (propose, accept or decline, end, with percentage or fixed terms) is the minimum the commission ledger needs. Send the base spec and it can be aligned.
- **Order types covered.** Only marketplace orders (general goods, food, agriculture, services) have agent-on-behalf listings.
  - Automotive and real estate have no agent-on-behalf model.
  - A real-estate "AGENT" seller kind is itself the seller account, and real-estate payments stay off until escrow is confirmed per country.
- **Not deployed yet.** The deploy adds new functions, Firestore rules and indexes, and changes `scheduled_agentSettlement`, which stops paying out directly.
