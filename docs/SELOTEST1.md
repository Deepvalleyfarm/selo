# SELOTEST1 — Permanent K1 Delivery Promotion: implementation report

Status: built and tested on the Firebase emulator. **Not yet deployed or tested in production** (needs the deploy below,
then a Super Admin to create the code and run one live order).

## Business rule
The customer pays **K1.00 for delivery** whatever the distance; the rider is credited **exactly K1.00** after the
delivery is confirmed with the customer's 5-digit code. No expiry; on until a Super Admin switches it off.

## Configuration (created from Back office → Money → Delivery promotions → "Create SELOTEST1")
| Field | Value |
|---|---|
| Code | SELOTEST1 |
| Name | Permanent K1 Delivery Test Promotion |
| Type | Fixed delivery fee |
| Customer delivery fee | K1.00 |
| Rider wallet credit | K1.00 (always equals the customer's delivery fee) |
| Expiry | None (an expiry date is refused) |
| Distance limits | None |
| Eligible | Delivery orders in Zambia (ZMW); not collection orders |
| Product discount | None · seller commission unchanged |
| Redemption limits | None by default; total and per-customer limits can be set |

## How it works
- **Checkout** (`order_quote`): the server checks the code and replaces the delivery fee with K1.00. The app shows
  "Promotion successfully applied. Your delivery fee is K1.00." and "Delivery · … km · promo SELOTEST1" in the price.
  The transaction (payment processing) percentage is recalculated on the new total; nothing else changes.
- **Order** (`order_create`): the code is checked again on the server (the app's price is never trusted) and counted
  inside the same transaction that creates the order; a disabled or used-up code is refused with the reason and the
  normal fee applies.
- **Rider credit**: the order's fee snapshot carries 0 % rider platform fee, 0 % Social Fund and 0 % hero bonus, so
  the existing escrow release pays the rider exactly K1.00 — at delivery-code confirmation only (pending at accept,
  nothing at collection), once (the existing release guard). No rider-cover premium and no weekly-bonus accrual on
  these jobs, so the platform adds nothing.
- **Seller**: same proceeds and commission as without the promotion.
- **Audit**: create, edit, switch on, switch off → `auditLogs` (Super Admin only; finance can view).
- **Reconciliation**: per order, delivery paid vs rider credited from the escrow ledger (BALANCED / OPEN / MISMATCH,
  duplicates flagged), with CSV export. Failed code applications are listed with the reason.

| Item | Amount |
|---|---:|
| Customer delivery payment | K1.00 |
| Rider delivery wallet credit | K1.00 |
| Difference | K0.00 |

## Tests (emulator, real callables)
`functions/rules-test/deliveryPromo.integration.test.ts` and `functions/test/deliveryPromo.test.ts`:
Super Admin only; no expiry; K1.00 at two distances; success message; unknown code keeps the normal fee; full order
→ payment → pack → accept (pending K1, available 0) → collect (still 0) → delivery code verified → available K1.00,
exactly one rider_earnings ledger entry of K1.00, no hero bonus / Social Fund / rider platform fee; repeat confirmation
harmless; seller proceeds unchanged; reconciliation BALANCED; non-promo order keeps the distance fee; per-customer
limit; switched-off code refused and logged; switching back on works; audit entries written.

## Still to do in production (not done here)
1. Deploy server + back office (command below) and install app 7.48.0 (checkout has the promotion code field).
2. Super Admin: Back office → Delivery promotions → Create SELOTEST1.
3. Run the PRD §9 live test with a real mobile-money payment, at two distances, and record: order ID, payment
   reference (`SELO-COL-…`), delivery confirmation, rider ledger entry ID — all shown in "Usage & reconciliation".
4. Place one order without the code and check the normal fee.

```
cd ~/selo && git pull origin main && firebase deploy --only functions:selonachipa,firestore:rules,firestore:indexes,hosting:backoffice --project mabala-f2d65
```
