# Car services: SeloNaChipa's 10%

SeloNaChipa earns **10% of the price before tax** on every completed car service. It comes out of the provider's share. The customer pays the quoted price and nothing extra.

## What it covers

| Service | Rate | Where the rate lives |
|---|---|---|
| Mechanics, workshops, mobile jobs, roadside help, EV services (`functions/src/svc`) | 10% | `SERVICE_COMMISSION_PCT` in `svc/model.ts`. An approved *Automotive service commission* policy replaces it. |
| Services a car dealer provides with a sale (transport, inspection and so on) | 10% | `serviceCommissionPct.default` in Automotive → Settings. A rate for one kind of service (`serviceCommissionPct.delivery`) replaces it. |

Not changed: the commission on the car itself (3% by default) and the platform fee per car sale (K100 by default), and every car hire rate (set only by approved policies, so nothing is charged without one).

**Base.** Labour, parts, call-out and other lines all count. Tax on the quotation is passed to the provider in full and carries no commission. A third party's service on a car sale (insurance, road tax and so on) is owed to that provider in full and carries no commission.

## Saved settings that say otherwise

- **An approved policy** keeps working, whatever its rate, because two finance admins agreed it. Back office → Automotive Services → Settings lists every policy and warns when one isn't 10%. Retire it to go back to 10%.
- **A country's Automotive settings** saved before this change hold an empty service table. It now means 10%. A rate saved for a kind of service, 0% included, still applies.

## Jobs already agreed

The rate is stored with each quotation. Quotations, and jobs with quotations, from before this change keep their old commission, and so does extra work on those jobs. A car quotation from before the change keeps the old dealer terms until it expires.

## Sharing the 10%

The shares are a percentage **of the commission**, not of the price. Existing rules decide them:

1. **Territory Partner.** The Automotive rate of the country's commission schedule (20% recommended) for the partner running the area where the car was (mobile and roadside) or where the workshop or dealer is.
2. **Referral partner.** The partner the *provider* is linked to earns the referral rate instead. A referral share takes precedence over the territory share. The territory partner then keeps only the percentage set in the schedule (0% by default). Needs the country's referral commission switch.
3. **A person who referred the customer or provider** (Growth). Up to 5% to a direct referrer in Growth Rewards, on the commission after tax and processing costs. Needs the Growth accrual switch, which is off by default. It is added to a partner's share, not instead of it.
4. Nobody applies: SeloNaChipa keeps the full 10%.

All partner shares on one job together are capped at what is left of the commission after the most Growth can pay. The shares can't exceed the 10% or touch the provider's 90%.

## Example: a K1,000 service

| | Provider | Partner | SeloNaChipa keeps |
|---|---|---|---|
| Neither | K900 | – | K100 |
| Territory Partner, 20% | K900 | K20 | K80 |
| Territory Partner and referral partner, 20% | K900 | K20 to the referral partner, K0 to the territory partner | K80 |
| K400 refunded after a dispute | K540 | K12 | K48 |

## Refunds, disputes and records

- Commission is recorded once, at settlement, on what the provider keeps. A partial refund cuts it in proportion. A full refund or a cancellation leaves none.
- On a split car sale the refund comes off the car first, then the dealer's services (existing rule), so the service commission falls only when the services themselves are refunded.
- Each job writes balanced entries in `escrow_ledger` and `ledger_journal`, one `platformRevenue` record (`rev_svccom_{job}`, or `rev_release_vehicle_svc_{order}` for a car sale), and at most one line per partner in `franchiseCommissions`. Repeats change nothing.
- Partner earnings are held for the schedule's hold period (14 days recommended).

Tests: `functions/test/svcCommission.test.ts`, `functions/rules-test/svcCommission.integration.test.ts`.
