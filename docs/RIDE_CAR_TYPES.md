# Ride car types and parcel vehicles (v7.40.0)

## Passenger rides: choose the car type

Only on the **Book a Ride** screen, the passenger sees "Choose your car": one tile per car type and ride type, e.g.
`Car · Ordinary`, `SUV · Ordinary`, `Minivan · Comfort`. Each tile shows a picture of the car type (painted by ride type:
silver Ordinary, grey Comfort, black Luxury), the minutes for the nearest free driver, its **own fare**, seats, a short
description and how many drivers with that car are nearby. Parcels, marketplace delivery and carpooling don't show it.

### Pricing

- Ride types keep their own prices (Safety → Rides): base fee, per-km rate, minimum, platform %. Ordinary < Comfort < Luxury at every distance.
- Each car type has a **% of the ride type's price** per country (`config/trips.vehiclePricePct`, e.g. `{ ZM: { Car: 100, SUV: 120, Van: 135 } }`).
  Base fee, per-km rate and minimum all scale by it. Missing = 100% (same as before this release). Allowed 50–300%.
- `trip_quote` returns per option: `fareNgwee` (car type's price), `pricePct`, `vehicle`, `tier`, `vehicleHint`. Options are sorted by ride type, then cheapest first.
- `trip_request` charges the car type's fare (the passenger must confirm the price they saw), splits platform / Social Fund / driver from it,
  and records `fees.tariff.vehicle` and `fees.tariff.vehiclePricePct` on the trip. Only drivers with that car type are offered the trip.

**After deploy, fares are unchanged until a Super Admin sets car type prices** in Safety → Rides → "Car types and their prices"
(there is a "Fill example car type prices" button: Car 100%, SUV 120%, Van 135% — examples to review, not live until saved).

### Motorbikes never carry passengers

- The Bike ride type is removed (`RIDE_TIERS` = ordinary, comfort, luxury). Saved Bike prices are dropped when the config loads.
- Motorbikes can't be authorised for passengers in Mobility → Rules (`AUTHORISABLE_PASSENGER_VEHICLES` no longer lists them), and a saved
  list that still has Motorbike is ignored (`passengerVehiclesFor` filters it). A motorbike driver is never offered a trip and gets
  "This trip needs a Car / SUV / Van" if they try to accept one.
- Rider onboarding and "Services you offer": motorcycle operators can offer parcels only.

## Parcels: motorbike, van or truck only

- Parcel quotes offer only the `motorbike`, `van`, `small_truck`, `medium_truck` and `heavy_truck` tariff categories
  (`tariffs.ts PARCEL_CATEGORY_IDS`). Bicycle, car, SUV and pickup prices still apply to **marketplace orders**.
- Small parcels go by motorbike; a small parcel too heavy for a motorbike goes by van. Cargo goes by van or truck.
- A sender choosing bicycle / car / SUV / pickup gets "That vehicle can't carry this parcel".
- Parcel jobs are offered only to riders with a Motorbike, Van, Small/Medium/Heavy truck (`parcelRiderEligible`), and
  `rider_acceptParcel` refuses others ("Parcels go by motorbike, van or truck").
- The Mobility "Cars and SUVs may take parcels" switch is replaced by a note (cars never take parcels now).

## Back office

- **Safety → Rides**: no Bike row; new "Car types and their prices" table per country with the % and a 10 km fare preview for each ride type.
- **Mobility → Rules**: motorbikes not offered for passengers; parcel vehicle note.
- **Tariffs**: "Parcels" column (Yes for motorbike, van, trucks) and a note that the other categories price marketplace orders.

## Tests

- Unit: `test/guardian.test.ts` (car types), `test/mobility.test.ts`, `test/tariffs.test.ts` (parcel vehicles, `parcelRiderEligible`).
- Emulator: `mobility-ridemap` (SUV at 125% quoted, booked and split), `mobility` (no motorbike passengers; 1 kg parcel → motorbike only),
  `logistics-phase2` (20–30 kg → van; bicycle and car refused), `tariffs` (parcel options), `guardian` (car type % range).
- Android: `TripBookScreenTest` (tiles with picture, car type, own price), `RideCarTypesTest`.
