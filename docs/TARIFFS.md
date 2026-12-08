# Vehicle-based delivery tariffs and the weekly target bonus

Status: built and tested, **not deployed**. Until a Super Admin publishes tariffs, checkout keeps using the platform-wide
delivery fee (marketplace `deliveryBaseFee` + `deliveryFeePerKm`; parcels `parcelBaseFee` + `parcelPerKmRate`, min
`parcelMinFee`). The proposed starting values below are a draft for approval and are not applied to production.

## 1. Audit: what existed and what was reused

| Existing piece | Where | How tariffs use it |
|---|---|---|
| Marketplace fee `deliveryFee(km, cfg)` and `split()` | `functions/src/domain.ts` | Unchanged formula. Tariffs swap in the category's base, per-km, minimum and platform % through `feeConfigFor()`. `deliveryMinFee` and `deliverySurchargeNgwee` were added, and both default to 0. |
| Order fee snapshot `order.feeSnapshot` | `escrow.ts` → release in `deliveryConfirmation.ts` | Release still pays from the order's own snapshot, so prices published later never change an order. |
| Parcel fee `quoteParcel()` | `parcel-rules.ts` | Fed the category's values through `parcelConfigFor()`. The heavy-parcel start weight and fee are now configurable. |
| Rider vehicle `users.vehicle` | `rider.ts`, registration | The allowed vehicle list is extended (`RIDER_VEHICLES`). Dispatch and accept check `riderEligible()`. |
| Platform config `platformConfig/default` | `config.ts` | Published sets are stored in `vehicleTariffs` and `vehicleTariffsNext`. Fuel prices are stored in `fuelPrices`. |
| Audit log `audit()` | `util.ts` | Every draft, publish, switch-off and fuel change is audited. |

No second pricing engine was built.

## 2. Rules

- **Fee:** `max(minimum, base + km × per-km)`, plus any surcharges, rounded to the ngwee.
- **Category:** the buyer may pick any active category that can carry the load. By default checkout uses the smallest
  suitable one. Parcels always use the smallest category for their weight band.
- **Split:** the platform takes its % of the delivery fee. The rider gets the rest, less the Social Fund %, exactly as today.
- **Surcharges** (all off by default):
  - extended distance: per km beyond a threshold;
  - hard-to-reach drop-off zones;
  - heavy parcel: per kg above a weight.

  Extra stop, waiting time and loading assistance are configurable but **not charged yet**. Nothing in the order flow
  records them, and the screen says so.
- **Operating cost:** an estimate only, and never charged. It is fuel (litres/100 km × fuel price) + maintenance + tyres
  + depreciation + other, multiplied by (1 + return-trip factor), plus driver time.

  The screen flags any category whose rider payout is below this cost at 3, 8, 15 or 30 km. **It never changes a price
  automatically.**
- **Immutability:** an order stores `deliveryTariff` (category, rates, version, surcharges) and its `feeSnapshot`.
  Release pays from those, and a later publish never touches them. Re-publishing is covered by an emulator test.
- **Stale price guard:** the app sends `expectedDeliveryNgwee`. If the server price differs, `order_create` refuses with
  "The delivery price is now K…". The app then re-quotes and shows the new total before the buyer pays again.
- **Vehicle matching:** an order or parcel booked for a category is offered only to riders whose vehicle is in that
  category or one that carries more. The same check runs again at accept. Orders without a category (legacy) are unchanged.

## 3. Proposed starting values (draft, for approval)

| Category | Rider vehicles | Max kg | Base | Per km | Min | Platform % |
|---|---|---|---|---|---|---|
| Motorbike | Motorbike, Bicycle, On foot | 15 | K10 | K3.50 | K20 | 8 |
| Car / sedan | Car | 30 | K20 | K6.50 | K35 | 8 |
| SUV / crossover | SUV | 60 | K25 | K7.50 | K40 | 8 |
| Pickup truck | Pickup | 1,000 | K35 | K9 | K50 | 8 |
| Delivery van | Van | 1,200 | K40 | K10 | K60 | 8 |
| Small truck | Small truck | 3,500 | K65 | K14 | K90 | 8 |
| Medium truck | Medium truck | 8,000 | K90 | K17 | K120 | 8 |
| Heavy truck | Heavy truck | 30,000 | K120 | K22 | K160 | 8 |

Fuel price defaults are petrol K34.63/l and diesel K38.18/l. Update these from the Fuel prices tab before relying on
the cost check.

With the default return-trip factor, the cost check flags most categories at 8 km and beyond. That is a finding for
the pricing decision, not a bug: the cost assumptions are estimates to review alongside the prices.

## 4. Data

| Path | What |
|---|---|
| `platformConfig/default.vehicleTariffs` | The published set: categories, surcharges, scope (marketplace/parcels), return-trip factor, version, effective from, published by, reason. |
| `platformConfig/default.vehicleTariffsNext` | A scheduled set. It is used once its effective time passes. |
| `platformConfig/default.fuelPrices` | `{ petrol, diesel, updatedBy, updatedAtMs }` |
| `tariffVersions/draft` | The working draft. It is never live. |
| `tariffVersions/v{n}` | Every publish or switch-off, with the `previous` values. Status is published, scheduled, superseded or disabled. |
| `fuelPriceHistory/*` | Every fuel price change, with the previous prices. |
| `orders/*.deliveryTariff`, `orders/*.deliveryVehicleCategory` | The snapshot each order was sold with. |
| `parcels/*.fees.tariff` | The same, for parcels. |
| `riderWeeks/{uid}_{weekId}` | Weekly target bonus (§7). |

## 5. Permissions

| Action | Roles |
|---|---|
| View tariffs, preview, economics report | finance, operations, analyst (and super_admin) |
| Save draft | finance, operations (and super_admin) |
| Publish, schedule, switch off, update fuel prices | **super_admin only** |

A publish needs a reason of at least 5 characters, runs in a transaction, and is audited.

## 6. Screens

**Back office › System › Delivery tariffs** (`backoffice/src/pages/Tariffs.tsx`) has six tabs:

- Tariffs & publish: editable table, cost assumptions, surcharges, comparison with live prices, and publish with a
  reason and an optional effective time.
- Fee preview: runs the real calculators for any distance, weight band and drop-off.
- Operating costs.
- Delivery economics: charges, payouts, platform revenue, estimated cost, delivery as a % of goods, unpaid or
  cancelled orders, and rider utilisation. Filters: dates, vehicle, status, area and rider.
- History.
- Fuel prices.

**App checkout** (`PaymentScreens.kt`):

- The delivery line names the vehicle, and any surcharges are listed under the total.
- When more than one vehicle fits the order, the buyer sees vehicle chips, each with its price.
- The app sends the price the buyer saw. If that price is stale, the app re-quotes and asks the buyer to review the new total.

**Rider app:** registration and profile offer Car, SUV, Pickup, Van, and Small, Medium and Heavy truck, as well as
Motorbike, Bicycle and On foot.

## 7. Weekly Earnings Target bonus

A rider sets a weekly target **above K3,000** and reaches it in a week (Monday to Sunday, Lusaka time). The rider is
then paid **20% of the platform's share of the delivery fees of their own deliveries that week**.

**Payment**
- Paid automatically on Monday at 00:20 by `scheduled_targetBonus`. Settlement is idempotent.
- The bonus goes into the rider's available balance.
- It is recorded as a ledger line `target_bonus_{week}` and a negative `platformRevenue` entry.
- The rider gets a notification.

**Rules**
- A target changed mid-week applies from the next Monday, so a rider can't lower the target to qualify.
- A target of exactly K3,000 does not qualify.
- Config: `weeklyTargetBonusPct` (0 switches it off) and `weeklyTargetBonusMinTargetNgwee`.

## 8. Tests

| Suite | Count | Covers |
|---|---|---|
| `functions/test/tariffs.test.ts` | 44 | Validation, active and scheduled set, category eligibility, rider matching, surcharges, fee and parcel config, operating cost, comparison |
| `functions/test/targetBonus.test.ts` | 9 | Bonus rule, threshold edges, rounding, Lusaka weeks |
| `functions/rules-test/tariffs.integration.test.ts` | 12 | See below |
| `functions/rules-test/targetBonus.integration.test.ts` | 5 | A real delivery feeds the week, pays once, threshold and unreached target, re-run safety, mid-week target lock |

`tariffs.integration.test.ts` covers:
- the draft is not live;
- role checks;
- publish with version, history and audit;
- quote and order snapshot;
- the buyer choosing a van;
- an invalid vehicle;
- the stale price guard;
- a re-publish leaving existing orders unchanged;
- heavy parcels;
- a motorbike rider refused for a van order while a van rider is accepted;
- fuel updates, which change no price;
- switch-off.

The full unit suite passes: 486 tests.

## 9. Deploy and rollout

1. Deploy these functions:
   - `order_quote`, `order_create`, `rider_acceptOrder`, the dispatch functions, `parcel_quote`, `parcel_create`, `rider_acceptParcel`, `rider_updateProfile`;
   - `admin_tariffs*`, `admin_fuelPrices_update`, `admin_deliveryEconomics`;
   - `rider_targetBonus`, `scheduled_targetBonus`.

   Also deploy the Firestore rules and indexes (`riderWeeks`), and back-office hosting.
2. Nothing changes for buyers until a Super Admin publishes.
3. Then:
   - set the fuel prices;
   - review the draft and the cost flags;
   - publish, optionally with an effective time;
   - watch Delivery economics.
4. To roll back, use **Switch off vehicle tariffs**. Checkout returns to the platform-wide fee, and paid orders keep theirs.
5. App 7.16.0 sends the vehicle choice and the expected price. Older apps still work: they get the smallest suitable
   vehicle and have no stale-price check.

## 10. Completed / tested / outstanding

**Completed**
- Tariff engine wired into the existing marketplace and parcel pricing.
- Draft, publish, schedule, switch-off, history and fuel prices.
- Preview, operating-cost check and economics report.
- Vehicle matching in dispatch and accept.
- Checkout vehicle choice and stale-price guard.
- Extended rider vehicle list.
- Weekly target bonus.

**Tested**
- Everything in §8, on unit tests and the Firestore emulator.

**Outstanding**
- Not deployed.
- Extra stop, waiting time and loading assistance are not charged.
- The app's parcel flow doesn't offer a vehicle choice: parcels use the smallest category for their weight.
- The proposed values and cost assumptions need business approval.
- Fuel prices must be kept up to date by hand.
- Delivery economics reads up to 4,000 records per query and warns when it truncates.

## 11. Tariffs per country (outside Zambia)

The Delivery tariffs page has a **Country** selector. Each country has its own draft, published version, history,
next-version schedule and fuel prices, all stored on `countryCommerce/{cc}` (versions in `tariffVersions/{cc}_v{n}`,
drafts in `tariffVersions/draft_{cc}`). Amounts are entered in the country's own currency (major units, e.g. USD 1.50 for
Zimbabwe). The "per km looks wrong" check (over 200 per km) applies to kwacha only. With no published tariff in a
country, its deliveries use the country's local delivery prices. Zambia's tariffs are unchanged.

Known limit: the economics assessment table on the tariff page shows amounts for currencies with no decimals (UGX)
scaled by 100; the price preview is correct.
