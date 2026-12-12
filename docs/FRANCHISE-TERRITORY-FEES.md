# Territory subscription fees in Territory Partner applications

The Global Franchise Control Centre (GFCC) owns territory subscription pricing. The Territory Partner
Application Engine only **retrieves, displays, quotes, collects and refunds** those fees, through the
existing Lipila mobile money rails. There is no second fee engine and no second fee configuration.

## Where pricing lives

| What | Where it is configured | Code |
|---|---|---|
| Territory fees (fixed by type, market size, per-territory override, bundles, renewal, promotion) | GFCC → Fees → fee rule (unchanged) | `model.ts` `priceTerritories` |
| Business components (fixed, % of territory fee, or by territory type), component bundle | Same fee rule, "Business components" | `model.ts` `priceSubscription` |
| Subscription durations (pro rata of the annual fee, optional discount) | Same fee rule, "Subscription durations" | 〃 |
| Partner subscription categories (% discount or surcharge) | Same fee rule, "Partner subscription categories" | 〃 |
| Quote validity, application processing fee, collect subscription fee with the application, refund terms | Same fee rule, "Applications" | 〃 |
| Tax (mode, rate, label) | GFCC → Countries (unchanged) | `applyTax` |

Fee rules are never edited. Saving creates a new rule (the rule id is the version); the rule in force
for a country and date is the latest active one (`ruleAt`). "New version" in the back office starts a
new rule from an existing one. A rule without the new fields prices exactly as before: with no
components, 12 months and no category, `priceSubscription` equals `priceTerritories` (unit-tested), so
existing subscriptions, invoices and renewals are unchanged.

## How a quote is calculated

1. Territory prices from `priceTerritories` (override → market size → fixed type; subordinate policy).
2. One line per selected component per territory (a subordinate "included in parent" territory's components are included too).
3. Every list amount × duration months ÷ 12.
4. On the running total, in this order: combined territories, combined components, renewal, promotion, duration discount, category adjustment.
5. The total discount/adjustment and the tax are each shared across the lines in proportion to their list amounts (largest remainder), so **lines always add up exactly to the total** and each selection can be approved, kept or refunded on its own.
6. The application processing fee is a separate amount (with tax), never a subscription line, and is non-refundable.

Payable with the application = processing fee + (subscription total if the rule collects it with the application).
Only upfront payment of the whole term is supported.

Itemised table (back office and Business portal): Territory | Business component | Subscription duration |
Applicable subscription fee | Discounts/adjustments | Applicable taxes | Total subscription fee.

## Quotes: storage, versioning, validity

`franchiseQuotes/{FQ-…}` holds: reference, applicant, application (once submitted), territories,
components, duration, category, every line, adjustments, tax, application fee, currency, fee-rule id and
effective date, created and expiry times, status. A stored quote is never edited.

- **Dedupe:** the same applicant, selection, rule and tax reuse the live quote (`franchiseQuoteKeys`).
- **ACTIVE → LOCKED** when an application is submitted on it; **PAID** once money is collected on it — amounts are then fixed.
- **Rule changes** don't touch stored quotes; new quotes carry the new rule version.
- **Expiry:** an unpaid quote past its validity is recalculated at the rule in force before any payment
  (and before approval). The new quote names the one it supersedes (SUPERSEDED); the applicant sees the
  new amount and must confirm its reference before paying. Nothing is silently changed.
- Amounts sent by the browser are ignored everywhere; the server prices and collects from the stored quote.

## Money flow

| Step | Reference | Ledger (`franchiseLedger`, never platformRevenue) |
|---|---|---|
| Applicant pays processing fee (+ subscription fee if collected now) | `SELO-FAP-{app}-{n}` | `application_fee` (non-refundable), `subscription_deposit` (held, refundable) |
| Late second payment of the same amount | — | returned at once: `duplicate_payment_refund` |
| Selection rejected / pending territory rejected / application rejected / withdrawn / declined | `SELO-FRF-{app}-…` | `subscription_deposit_refund` (negative); `franchiseRefunds` names quote, lines and original payment references |
| Partner accepts the agreement (proceeds) | `SELO-FAP-{app}-APPLIED` | `subscription_payment` (source `application_deposit`) on the first invoice + `subscription_deposit_applied` (negative) |

A second "Pay" tap within 10 minutes returns the pending request instead of charging again. Callbacks are
idempotent per reference. Refunds go out through the existing payout queue (`payouts`, retries, escalation).

## Partial approval

At approval in principle the Super Admin decides each line: a territory is approved, rejected or kept
pending; a component inside an approved territory is approved or rejected.

- The first invoice is built from the approved lines at their quoted amounts (`invoiceFromQuote`), not repriced.
- Rejected lines are refunded immediately.
- Pending territories keep their reservation and their money stays held, separately. Before the partner
  accepts, a pending territory can be approved (invoice and agreement reissued at the quoted amounts) or
  rejected (refunded). After acceptance it can only be rejected and refunded (the partner can apply again).
  Activation waits until nothing is pending.
- Approved money is kept only when the partner proceeds (accepts the agreement). Declining before
  acceptance refunds everything held; the processing fee is kept.

## Operating access and commissions per component

Each business component on the fee rule names the revenue streams it covers (marketplace, restaurant,
delivery/rides, parcel, courier, advertising, property). A stream belongs to at most one component.
Streams no component covers come with the territory rights; a retired component keeps its streams
(they never fall back to the territory rights).

- At purchase the subscription stores, per territory, the streams its approved lines grant
  (`grantedStreams`, plus `grantedLineIds`) — a snapshot, so a later rule change never changes rights
  mid-term. A component rejected on one territory isn't granted (or renewed) there.
- `partnerOperatingAccess(orgId, territoryId, at, stream)` refuses a stream the subscription doesn't
  cover (`component_not_subscribed:<stream>`) and returns the covered streams. The partner portal shows
  them per territory.
- Commissions: a partner earns its schedule rate only on covered streams in the territory; a parent
  territory's override likewise needs the stream. Revenue events record `operatorStreams` and
  `notSubscribedStreams`; a record with no covered stream is stamped `component_not_subscribed`.
- Renewal invoices price the same lines (components still offered); when a renewal is paid, the grants
  follow the renewal invoice. A component dropped from the rule therefore ends with the term.
- Subscriptions without components (created in the back office, or under a rule with no components)
  keep access and commission on every stream, as before.

## Reconciliation

Back office → GFCC → Fees → Applicant quotes → "Reconcile application fees" (`admin_franchise_applicationReconcile`):
payments = fees paid; ledger fee + deposit = payments; deposit held = collected − applied − refunded;
every refund has a disbursed payout; every paid quote's lines add up to its total. Subscription
reconciliation (`admin_subscription_reconcile`) covers the applied deposit like any invoice payment.

## Callables

Applicant: `partner_quote`, `partner_applicationSubmit` (now takes `componentIds`, `durationMonths`,
`categoryId`, `quoteRef`), `partner_applicationQuote`, `partner_applicationPay`, `partner_applicationDecline`,
`partner_applicationWithdraw` (refunds). Admin: `admin_feeRule_save` (new fields), `admin_franchise_quotePreview`,
`admin_franchise_quotes`, `admin_partnerApplication_approve` (`decisions`), `admin_partnerApplication_decidePending`,
`admin_partnerApplication_reject` (refunds), `admin_franchise_applicationReconcile`.

## Open items

- Only upfront payment of the full term is supported (no instalments).
- No amounts are preset: a Super Admin must save a fee rule with components, durations, categories and
  the processing fee before applicants see them. Quotes are blocked while a country's tax isn't configured.
- Applications submitted before this change have no quote and keep the old flow (invoice priced at approval).
- Mobile money receipts are not issued for application payments yet (payment and refund records are kept).
