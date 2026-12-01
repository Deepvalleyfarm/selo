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
- Restaurant subdomains go live after `selonachipa.com` is registered (see `cloudflare/merchant-worker/README.md`).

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
