# Delivery Demand Intelligence

One demand map for every delivery that needs a rider: marketplace orders of any category, restaurant orders, and
parcels (customer, merchant/business, partner API). Built on the existing records; no parallel order, parcel, tracking,
dispatch or map system.

## How it works
- `functions/src/demand/core.ts` (pure, unit-tested) maps `orders/{id}` and `parcels/{id}` to one `UnifiedDeliveryDemand`
  each (`order:{id}` / `parcel:{id}`), so a delivery counts once however many products it holds.
- Eligible: orders `ESCROW_LOCKED`…`AWAITING_DELIVERY_CODE` (not collection orders, not unconfirmed orders past the
  60-minute rule); parcels `AWAITING_RIDER`…`AWAITING_DELIVERY_CODE` (not sandbox, not scheduled > 30 min ahead).
  Unassigned = no rider yet; "ready" = released to riders, "preparing" = seller/kitchen not done.
- Category = the listing category on the order lines (stored on new orders; looked up for older ones). Filter groups come
  from `listings.CATEGORIES` and categories seen on live orders; a new category is picked up automatically.
- `demand_aggregate` (every 2 min) publishes zone counts to `demandMap/current`, adds hourly history to
  `demandHistory/{yyyyMMddHH}` (Lusaka time) and sends busy-zone alerts (`DEMAND_ALERT`, deep link `selo://rider/demand`).
  These collections are server-only (no Firestore rule allows clients).
- Callables: `rider_demandMap`, `rider_setDemandAlerts`, `admin_demandIntelligence` (back office → Demand intelligence).

## Scoring
Zone score = unassigned pressure (ready ×1, preparing ×½) against available riders + ½ incoming riders, plus growth
(share of the last hour's new deliveries in the last 15 min) and the zone's usual demand at this hour (last 7 days).
A rider's score counts only deliveries their vehicle can carry and is reduced by travel time.

## Vehicle eligibility — gap and extension
Riders record a vehicle (On foot, Bicycle, Motorbike, Car → 5/5/15/30 kg). Parcels record a weight band. **Products do
not record weight or size**, so marketplace orders are treated as carriable by any rider, except categories listed in
`platformConfig.demandBulkyCategories` (default Furniture, Building materials), which need a motorbike or car.

## Config (platformConfig/default)
`demandLevelThresholds` [3, 8, 15] · `demandBulkyCategories` · `demandAlertsEnabled` · `demandAlertMinUnassigned` 6 ·
`demandAlertZoneRepeatMin` 60 · `demandAlertGapMin` 20 · `demandAlertMaxPer3h` 3 · `demandAlertMaxKm` 12. Quiet hours 22:00–06:00.

## Tests
- `functions/test/demand.test.ts` (unit): every delivery type, exclusions, dedup, counts and windows, supply, filters
  from the taxonomy, scoring, vehicle eligibility, alerts and their limits, privacy.
- `functions/rules-test/demand.integration.test.ts` (emulator): real order/parcel documents → map, callables, alerts, history.
- `android/.../ui/DemandMapTest.kt` (Robolectric): default ALL CATEGORIES, filter, zone breakdown, alert choice.
