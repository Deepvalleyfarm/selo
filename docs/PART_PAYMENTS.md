# Large orders: paying in parts, and cars or property without delivery

Built on the car purchase rules (`docs/AUTOMOTIVE.md`). The server decides every amount. All money stays in Selo Escrow until the full price is in.

## 1. The rules

| Rule | How it works |
|---|---|
| Limit | One mobile money payment is at most **K10,000** by default. Set it in back office → Fees & config → Payments (`maxPaymentKwacha`, and a lower limit per network). Other countries: Country settings → Local prices. A country with no limit set keeps one payment per order. |
| K10,000 or less | One payment, exactly as before. "Total" means everything collected: goods, delivery and fees, less Growth Rewards. |
| Above the limit | Several payments. Each is the smallest of the limit, the balance and what the buyer asks for. The smallest payment is K100, and no payment may leave a balance under K100. So K10,000.01 is K9,900.01 then K100.00, and K24,000 is K10,000 + K10,000 + K4,000. |
| One at a time | A new payment can't start while one from the last 10 minutes waits for approval. |
| Callbacks | Each payment has its own reference (`SELO-ORP-{order}-{n}`) and is credited once, however often or late the result arrives. Money above the balance, or for a closed order, goes back to the wallet that paid it. |
| While part-paid | The order stays `INITIATED`. It can't be packed, dispatched, handed over or released, and no code exists. The seller sees "Part-paid, not yet released". |
| Stock | Counted stock (and the size or colour) is held from checkout. A car or property is held for that buyer. It is released if the order closes. |

## 2. When the seller is paid

| Purchase | Seller is paid |
|---|---|
| Goods up to the limit | At rider pickup, as before |
| Goods above the limit | When the rider enters the buyer's **5-digit delivery code** at the door. The same code pays the rider. |
| Car or property | When the seller enters the buyer's **6-digit release code** at the handover |

There is only ever one code. For delivered goods a second code would confuse buyers, and the rider is already standing at the door acting for the seller, so the existing delivery code does both jobs.

The release code is created only after full payment, when the seller taps **Start handover**. It is sent to the buyer by SMS and shown in the buyer's order on request. Only a keyed hash and an encrypted copy for the buyer are stored. It lasts 24 hours, allows 3 tries and can be issued 5 times. The seller, admins, logs and analytics never see it. Asking again while a code is valid sends the same code; a new one is made only after it expires or locks. The encrypted copy is deleted when the code is used, locked or expired.

## 3. Cars and property bought as ordinary listings

`order_quote` and `order_create` classify the listing (`shopKind`). For a whole car or a property they ignore any address, vehicle, promo or pickup SMS sent by the client and charge no delivery. This covers Buy now, cart, shared links, the web checkout, guest links and older apps. Car parts are ordinary goods.

- A cart that mixes a car or property with anything else is refused, with a message naming what to remove.
- A car dealer's transport service is added only if the buyer picks it, even if the dealer marked it "always included".
- **Property keeps its legal gate:** no payment on any route until the country's escrow partner is confirmed and payments are approved (`docs/REAL_ESTATE.md`).

## 4. Deadline, cancelling, refunds and disputes

- **72 hours** to finish paying for goods (`partPayHours`), **7 days** for cars and property (`partPayHandoverHours`, 168). A Super Admin can change both for new orders in Fees & config. Reminder in the last 24 hours. After the deadline the order is overdue for **24 hours** (`partPayGraceHours`), then it closes and everything is refunded. The seller can add 1–168 hours at a time.
- An order nobody paid anything on closes after 30 minutes, as before.
- Buyer or seller can cancel before full payment. The buyer gets everything back. Nothing is forfeited.
- Refunds go to the wallets that paid, each payout within the limit.
- The 60-minute "seller didn't confirm" rule starts at full payment. It doesn't apply to handovers.
- For a handover, the buyer can report a problem any time after full payment. The money freezes, and support can refund, release, or return part and release the rest.
- For large delivered orders, a dispute before release can now be refunded in full from escrow.

## 5. Ledger

Each payment writes `HELD` entries in `escrow_ledger` (goods first, then delivery and fees) and a balanced `ledger_journal` posting. Release, refund and excess each write matching entries, so `liability:escrow:order` returns to zero for every closed order. Platform revenue is recorded once, at full payment (buyer fees) and at release (seller and rider fees).

## 6. Installed apps

Apps without this feature send no `partPay` flag. If the total is above the limit they get "Update the SeloNaChipa app to pay in parts. Nothing has been charged." Nothing is reserved or charged. Their "Try again" button on a part-paid order starts only the next allowed payment, and Confirm & pack on a handover order never calls a rider.

## 7. Code

`functions/src/payments/partPay.ts` (rules), `functions/src/payments/orderPlan.ts` (payments, closing, codes; one deployed function, `order_api`, in europe-west1), `escrow.ts` (checkout, lock, refund), `deliveryConfirmation.ts` (release at the door). `scheduled_cancelUnpaid` runs the deadlines and now needs the SMS and Lipila secrets.

Tests: `functions/test/partPay.test.ts`, `functions/rules-test/partPayments.integration.test.ts`, `LargeOrdersTest.kt`.
