# Seller withdrawal fees and commission collection

Sellers in every category are credited **100% of their eligible sales proceeds** to the Selo Ledger. Platform
commission, the platform withdrawal fee and any payment-gateway transfer fee are deducted **only when the seller
withdraws**. This replaces the per-sale deduction. There is no second wallet and no second ledger: balances stay in
`sellerStats/{uid}.earningsNgwee` and statement lines stay in `ledgers/{uid}/entries`.

The audit of every deduction point this replaces is in [WITHDRAWAL_FEES_AUDIT.md](WITHDRAWAL_FEES_AUDIT.md).

## The switch

`withdrawalFeeSettings/main.enabled`. **It ships off.** Only a Super Administrator can change it, from the back office
(**Seller withdrawal fees → Switch & rules**). A reason is required and every change is kept in the history.

| | Off (today, unchanged) | On |
|---|---|---|
| At sale | Commission and fees are taken and the net is credited, exactly as before. | The full eligible amount is credited. The commission that sale would have paid is recorded as an accrual (`sellerFeeAccruals/{kind}_{key}`), along with the platform revenue records it would have written. |
| At withdrawal | No new fees. Commission accrued while the switch was on is still collected once. | Commission, the withdrawal fee and the gateway fee are priced, reserved, and then collected on success. |

Turning the switch on or off never changes an existing balance or a completed transaction. A balance credited before
the switch has no accruals, so **it is never charged commission**. A withdrawal fee or gateway fee, if one is
configured, applies to the whole withdrawal.

## Fee engine (`functions/src/payouts/feeRules.ts`, pure)

There are three components. **At most one rule applies per component**, so fees never stack and nothing is charged
twice:

| Component | Basis |
|---|---|
| Platform commission | **ACCRUED** (default; also used when no commission rule exists) collects what accrued at each sale's existing agreed rate (the flat fee, the restaurant contract commission, the vehicle commission plus platform fee, the property commission). **PERCENT** applies a percentage to the commissionable part of the withdrawal (proceeds credited since the switch). **FIXED** charges a fixed amount per withdrawal. |
| Platform withdrawal fee | A percentage of the gross withdrawal, or a fixed amount. |
| Payment gateway transfer fee | Only what an administrator configures from the gateway's published tariff. **With no rule, no gateway fee is deducted.** Lipila's disbursement response carries no fee field, so we never infer one. |

Rules are resolved in this order of priority: **seller-specific › seller category › territory › global**. A country, if
set, must match. Min and max limits, effective dates and expiry dates are supported. Fixed amounts and min/max need a
country, because they are in that country's currency. Gateway rules can name a gateway and the ledgers they apply to
(sellers by default). Commission and withdrawal-fee rules apply only to seller ledgers; agents and riders are never
charged them.

**Deducted by the gateway itself:** tick this when the gateway takes its charge out of the transfer. We then send net +
gateway fee and the gateway keeps its charge. The seller receives exactly the net and the charge is not deducted twice.

The identity always holds: **gross = commission + withdrawal fee + gateway fee + net.** Deductions are capped at the
gross.

## Withdrawal lifecycle (`payments/withdrawals.ts` + `payouts/withdrawalFees.ts`)

1. **Request.** The full balance is withdrawn, and the PIN is checked on the server. The app sends an
   `idempotencyKey`. The withdrawal ID is derived from it (`wd_` + sha256 of uid:key), so a repeat request returns
   the same withdrawal and never pays twice. Two racing requests cannot both start, because the request document is
   created with `create()`.
2. **Lock.** In one transaction:
   - the balance is locked (available → 0, `lockedNgwee`, `activeWithdrawalId`);
   - the seller's open accruals (up to 150; any beyond that wait for the next withdrawal) are read and priced;
   - the accruals are reserved for this withdrawal;
   - the fee snapshot is stored on the request.

   The snapshot holds the rules and context. **Later rule changes never re-price a withdrawal.** If the net would be
   zero or less, the request is refused: "Your balance doesn't cover the withdrawal charges yet."
3. **Disburse.** The net is sent, or net + gateway fee when the gateway deducts its own charge.
4. **Completed** (provider callback). In one transaction:
   - the reserved accruals become COLLECTED;
   - commission revenue is written pro rata into `platformRevenue/rev_wd_{withdrawalId}_{originalRevenueId}`. These
     keep the original source, order and breakdown, so Territory Partner commissions are still attributed;
   - the withdrawal fee becomes `platformRevenue/rev_wdfee_{id}`;
   - the gateway fee becomes `gatewayCharges/{id}`. This is **not revenue**;
   - a balanced double-entry journal is written to `withdrawalJournal/{id}_{n}`;
   - one statement line `ledgers/{uid}/entries/wd_{id}` is written with gross, each deduction, net, destination,
     reference and status.

   **Revenue is recognised only here.**
5. **Failed.** The full balance is restored and the accruals go back to OPEN. No revenue, gateway charge or journal is
   written. Callbacks are idempotent.

## Statement (`wallet_statement`, app: Seller / Agent home → **Statement**)

The statement shows:
- the opening and closing balance;
- sales proceeds with order and payment references, and the commission deferred;
- each withdrawal with its gross, commission, withdrawal fee, gateway fee, total deductions, net, destination,
  reference, date and status;
- any withdrawal still in progress.

You can choose a date range and download it as PDF (built on the device) or CSV (built on the server). The withdrawal
screen itself shows only the balance, amount, destination, status and reference. **The breakdown is shown only in the
statement**, as specified.

## Back office: MONEY → Seller withdrawal fees

- **Switch & rules:**
  - the switch, with a reason;
  - rules for each component and level, including min/max, calculation basis, effective dates, gateway and
    "deducted by gateway";
  - change history (who changed what, the before and after values, the time and the reason).

  Only Super Administrators can save; finance can read.
- **Dry run:** writes nothing. For each seller it shows the balance, the part from before the switch, the
  commissionable part, and what a withdrawal now would deduct and pay, as if the switch were on. It can be exported to
  CSV. This is the before/after balance report.
- **Reports:**
  - filters: ledger, seller, category, territory, country, gateway and period;
  - group by status, seller, category, territory, country, gateway or day;
  - totals for proceeds credited, gross, commission, withdrawal fees, gateway charges (shown separately), net, and
    withdrawals in progress or failed;
  - reconciliation issues, where gross ≠ deductions + net;
  - CSV export.

## Cut-over

1. Deploy (functions, rules, indexes, back office). The switch stays **off**, so nothing changes for anyone.
2. In **Seller withdrawal fees → Rules**, configure the withdrawal fee, if any. Configure a gateway fee only from
   Lipila's published tariff; leave it out until you have one.
3. Run the **Dry run** and review the before/after figures. Existing balances show as "before switch" and carry no
   commission.
4. Turn the switch on, with a reason. From that moment new sales are credited in full in every category.
5. Watch **Reports** for reconciliation issues. Turning the switch off returns to deduction at sale time; commission
   already accrued is collected once on the next withdrawal.

## Unchanged by design

The following are not affected:
- escrow holds and releases;
- delivery codes;
- rider earnings and the rider leg's own fee;
- the Social Fund;
- restaurant settlement timing;
- vehicle and property escrow;
- agent commissions (agency/engine.ts);
- refunds and disputes;
- Territory Partner revenue shares (attribution now happens when the commission is collected);
- buyer charges.

## Known gaps

- At pickup (`rider_markCollected`), the per-sale flat fee was never written to `platformRevenue` in sale mode, so
  Territory Partners did not share it. Sale mode keeps that behaviour unchanged. In withdrawal mode the accrual
  carries a revenue record, so it is attributed when collected.
- Rider and agent ledgers use the same withdrawal path. They have no accruals and no seller fee rules apply to them;
  a gateway fee applies to them only if a gateway rule names their role.

## Tests

- `functions/test/withdrawalFeeRules.test.ts` (unit tests) covers:
  - priority and no stacking;
  - min and max limits;
  - the gateway deducting its own fee;
  - the switched-off and accrued case;
  - allocation and journal balance;
  - validation.
- `functions/rules-test/withdrawalFees.integration.test.ts` (emulator) covers acceptance tests 1–10:
  - full credit;
  - a single deduction at withdrawal, with no breakdown in the response and the breakdown on the statement;
  - riders unaffected;
  - a failed withdrawal restoring everything;
  - idempotency;
  - restaurant, car dealer and real estate sellers;
  - journal and revenue reconciliation;
  - legacy balances and switching off;
  - agents not charged;
  - a gateway that deducts its own fee.

  It runs on its own, because it switches the global setting on.
