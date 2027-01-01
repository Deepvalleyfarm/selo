# Automotive commission

SeloNaChipa's commission comes out of the seller's, operator's or provider's share. The customer pays the agreed price and nothing extra.

**Installing this screen changed no rate.** One change favours operators: hire commission no longer counts the tax they add. Until a Super Admin changes them: car sales 3% of the car price plus K100 per sale (or what was saved for the country), and car hire and car services only what was already approved under Pricing, which is nothing when no rate was approved. The planned 10% is not in force: the Seller Terms (4.2) and the Rider and Agent Terms (5.3) promise 14 days' notice first.

| | Percentage of | Limit | Where the rate is stored | Who changes it |
|---|---|---|---|---|
| Car sales | The agreed car price. An extra fee per sale can be added (K100 by default). | 0–20% | `autoConfig/main` → `countries.{cc}.commissionPct`, `platformFeeMinor` | Super Admin, at once |
| Car hire | The hire charges before tax, after any discount. Not the deposit or the booking fee. | 0–30% | The active `rental_commission` policy with no category or rental type. None = no commission. | Super Admin, then a second admin approves |
| Car services (mechanics, workshops, roadside, EV) and services a dealer provides with a sale | The price before tax. A rate approved before this screen existed stays on the price including tax, and dealer services then keep the country's own table (none by default) | 0–30% | The active `service_commission` policy with no category. None = no commission. | Super Admin, then a second admin approves |

## The screen

Back office → **Automotive → Commission**, per country (`functions/src/auto/commission.ts`, `backoffice/src/pages/AutoCommission.tsx`). It is the only place that changes these rates:

- Staff with a finance, operations, compliance, analyst or support role can look. The server refuses a change from anyone but a Super Admin.
- A change needs a reason and a typed confirmation (`SET 10%`), after a worked example. It is refused if the rate changed since the page was opened.
- Hire and services keep the second-person approval of the pricing policies (`hireConfig.makerChecker`, on by default). The second person can be another Super Admin, or finance when a Super Admin proposed the change. Car sale settings have never needed a second person, and still don't.
- The history shows who changed what, when, the old and new rates, the reason and the approver. Every change is also in the audit log.
- Automotive → Settings no longer edits the sale commission, and saving that page keeps the current one. Car Hire & Fleet → Pricing refuses a country-wide commission. There a Super Admin can add a different rate for one category or rental type; the Commission screen lists those exceptions.

Subscription, booking and cancellation fees for car hire are separate. They have no built-in amounts: each is charged only while an approved policy for it exists.

## Values to check after deploying

The defaults apply only where nothing was saved. For each open country, look at Automotive → Commission:

1. **Car sales** reads 3% + K100, or the rate saved for the country.
2. **Car hire** and **Car services** read 0%, or the rate finance had approved.
3. No exceptions are listed under a rate. Retire any in Car Hire & Fleet → Pricing.

Give sellers and operators notice before raising a rate. The Seller Terms (4.2) promise at least 14 days. A change can't be scheduled on this screen: it applies when saved or approved.

## Agreed terms are kept

- **Car sales.** The rate and fee are stored when the seller accepts an offer, and with every quotation and order. A part-paid car keeps its own. A quotation or accepted offer from before this change that has none stored uses the rate saved for the country, or the old 3% and K100 if nothing was saved.
- **Car hire.** Stored with the quotation. A new version of a quotation uses the rate at that time.
- **Services.** Stored with the quotation, and extra work on the same job keeps it. Jobs quoted before this screen keep their old terms.

Tax on a hire quotation is passed to the operator in full and carries no commission, whenever the rate was approved. With a rate set on this screen, the same goes for tax on a service quotation. A third party's service on a car sale (insurance, road tax and so on) is owed to that provider in full and carries no commission.

## Sharing the commission

The shares are a percentage **of the commission**, not of the price. Existing rules decide them:

1. **Territory Partner.** The Automotive rate of the country's commission schedule (20% recommended) for the partner running the area where the car was (hire, mobile and roadside) or where the workshop or dealer is. Car sales now count here too; before, they paid referral partners only.
2. **Referral partner.** The partner the *provider* is linked to earns the referral rate instead. A referral share takes precedence over the territory share. The territory partner then keeps only the percentage set in the schedule (0% by default). Needs the country's referral commission switch.
3. **A person who referred the customer, seller, operator or provider** (Growth). Up to 5% to a direct referrer in Growth Rewards, on the commission after tax and processing costs. Needs the Growth accrual switch, which is off by default. It is added to a partner's share, not instead of it.
4. Nobody applies: SeloNaChipa keeps the full commission.

All partner shares on one sale, hire or job together are capped at what is left of the commission after the most Growth can pay. The shares can't exceed the commission or touch the provider's share.

## Examples

If a Super Admin sets 10%, with the recommended 20% partner share:

| | Customer pays | Seller, operator or provider | Commission | Partner | SeloNaChipa keeps |
|---|---|---|---|---|---|
| Car sold | K185,000 | K166,500 | K18,500 | K3,700 | K14,800 |
| Car hired | K3,000 | K2,700 | K300 | K60 | K240 |
| Car service | K1,000 | K900 | K100 | K20 | K80 |

A K1,000 service in more detail:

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

Tests: `functions/test/svcCommission.test.ts`, `functions/rules-test/svcCommission.integration.test.ts`, `functions/rules-test/autoCommission.integration.test.ts`.
