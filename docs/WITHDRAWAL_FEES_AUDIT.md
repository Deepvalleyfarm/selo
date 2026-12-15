# Seller withdrawal fees: audit of current seller deductions

This audit covers every place where SeloNaChipa currently takes a cut of a **seller's** proceeds before they reach the Selo Ledger, as of 7.36.0. Rider, Social Fund, buyer-paid and agent deductions are listed only to show they are out of scope.

## Where seller proceeds are credited today

The Selo Ledger balance is `sellerStats/{uid}.earningsNgwee`. Statement lines live in `ledgers/{uid}/entries`. Everything below credits `net = gross − platform cut`, and the cut is recognised as platform revenue at the same moment.

| # | Flow | Code | Cut taken at credit | Revenue record written |
|---|---|---|---|---|
| 1 | Marketplace order, credited at rider pickup (default) | `escrow.ts` `rider_markCollected` → `split()` → `creditSellerInTx` | Flat seller fee (`flatPlatformFeeKwacha`, default K5, per-country `sellerPlatformFeeMinor`) | Escrow ledger `platform_fee` only. **No `platformRevenue` record**, so Territory Partners never get this fee (existing gap) |
| 2 | Marketplace order still HELD at delivery | `deliveryConfirmation.ts` `releaseInTx` | Same flat fee | `platformRevenue/rev_release_order_{id}`, as `breakdown.seller_platform_fee` inside `order_rider_fees` |
| 3 | Order credited after the dispute hold | `deliveryConfirmation.ts` scheduled sweep | Same flat fee. Revenue was already recorded at delivery (#2) | Written at #2 |
| 4 | Restaurant counter collection | `restaurants/orders.ts` `releaseCollectionInTx` | Restaurant contract cut via `restaurantDeduction()` (commission % + processing), or the flat fee | `platformRevenue/rev_release_order_{id}` (`order_collection_fees`) |
| 5 | Restaurant delivered order | Same as #1 and #2. `split()` uses the restaurant contract when `feeSnapshot.restaurant` is set | Contract commission + processing | As #1 and #2 |
| 6 | Car dealer sale | `auto/commerce.ts` `settleInTx` (3 callers) | Sale commission + service commission + platform fee (`settlement()`) | `platformRevenue/rev_release_vehicle_{id}` (`vehicle_sales`) |
| 7 | Property sale or service | `realestate/deals.ts` `settleTxn` → `creditSeller` | Sale commission + service commission | `rev_release_property_{id}` (`property_sales`, carries `partnerSharePct`) and `rev_release_property_svc_{id}` |
| 8 | Property rent (each payment) | `realestate/deals.ts` payment handler | Rental commission | `rev_property_rent_{ref}` |
| 9 | Property move-in | `realestate/deals.ts` | Rental commission | `rev_property_movein_{id}` |
| 10 | Reservation fee forfeited or deposit deductions | `realestate/deals.ts` | None (commission 0) | None |
| 11 | Services | Sold as marketplace listings, so covered by #1 and #2 | | |

## Out of scope (unchanged)

- **Riders:** the rider platform fee (8%), the Social Fund (5%), Hero bonus and rider cover are taken from the delivery fee, not from seller proceeds.
- **Buyers:** the buyer service fee, processing fee and SMS fee are paid by the buyer (`platformRevenue/rev_{reference}`, `order_fees`).
- **Agents:**
  - The agent's commission is set aside from the seller's proceeds as an obligation to the agent, not as a platform fee (`agency/engine.ts`).
  - SeloNaChipa's fee on agent commission is taken when the commission is earned, under the agent commission rules. That stays.
- **Trips and carpool:** these are driver earnings, not seller ledgers.

## Withdrawals today

The withdrawal flow is in `payments/withdrawals.ts`:

- It is full balance only and protected by a PIN.
- The sequence is: lock the balance, then disburse through Lipila, then complete or fail.
- One withdrawal can be in flight at a time, and failures and timeouts are handled safely.
- **No deductions:** the ledger line is written with `fee: 0`.
- No idempotency key is accepted from the client. A random id is generated per request, so the in-flight guard is the only duplicate protection.
- Lipila's disbursement response carries **no fee field** in our integration (`lipila.ts`), and Lipila's charges are not documented in the repo. Gateway fees can't be read from the gateway today, so they have to be configured by an administrator from Lipila's actual tariff. The default is none.

## Consequences for the change

- **Five code paths** credit seller proceeds net of a cut: `creditSellerInTx` callers (#1–#5), `settleInTx` (#6) and `creditSeller` (#7–#10). All of them must credit 100% once the new mode is on, and the old deduction must not keep running alongside it.
- **Territory Partner commissions are computed from `platformRevenue`.** Moving seller commission to withdrawal time means the same per-sale revenue records must be written when the commission is actually collected. The same `source`, `kind`, `orderId` and breakdown must be used, so territory attribution and partner rates are unchanged.
- **Existing balances were already charged.** They must not be charged again. Only proceeds credited after the switch are commissionable.
