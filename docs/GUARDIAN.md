# Guardian (personal safety) and passenger trips

Guardian adds emergency contacts, SOS for every role, a silent SOS, a distress PIN and a Safety Command Centre.
Passenger trips run on the existing tariff, dispatch and escrow engine, with Passenger Guardian on top.

**Both are off by default.** Nothing changes for users until a Super Admin turns them on per country in
Back office → Safety Command Centre → Guardian settings (typing `TURN ON`). This is a production change.

## Before switching on

| Item | Who | Where |
|---|---|---|
| Emergency numbers for each country (ZM ships with Police 999, Ambulance 991) | Super Admin | Guardian settings → Emergency numbers |
| SMS caps (per incident, per user per day, platform per day, verification codes per contact per day). The platform pays for these SMS. | Super Admin | Guardian settings → SMS caps |
| Data retention: counsel's decision and a reference | Compliance admin | Guardian settings → Retention |
| Rides: ride prices per country (Bike, Saloon car, SUV, optional Minivan) | Super Admin | Safety Command Centre → Guardian settings → Rides |

You can't switch a country on until it has emergency numbers. Retention purging does nothing until a compliance admin
records counsel's decision (`confirmedAt` and `counselRef`). Until then, location history is kept.

## What users get (app 7.20.0)

- **Guardian screen** (Account → "Guardian · SOS & trusted contacts"; riders: More). It appears only when Guardian is on for the user's country.
  - Press and hold SOS. Verified contacts get an SMS with a live-location link; the Command Centre gets an alert.
  - Share my live location.
  - "I'm safe" closes the alert and tells the contacts.
  - Up to 3 trusted contacts. Each one verifies with a 6-digit SMS code (15 minutes, 5 attempts). Unverified contacts are never texted.
  - **Silent alert** (opt-in): raises an incident with nothing shown on screen. It can't be closed from the phone.
  - **Distress PIN** (recommendation 4): 4–6 digits, different from the login PIN in at least 2 digits, and needs the current PIN to set.
    Logging in with it opens the normal home screen and quietly raises a `distress_pin` incident with the last known location.
- **Heartbeat:** while Guardian is on and location is already allowed, the app pings every ~2 minutes. That's how silent and
  distress incidents keep a live position. The reply is identical whether or not an incident is open.
- **Emergency numbers** (recommendation 6) come from the country list. They're shown on the SOS screen, the trip screen,
  the public tracking page and in the SOS SMS. The rider Safety Centre now uses them too, instead of a fixed 999.
- **Ride** (Account → "Ride · book a trip", shown only when trips are on):
  - Pickup, destination and passenger count, then a price per vehicle option and payment by mobile money.
  - The price is held in escrow. If the price changed since the quote, the request is refused and the new fare shown.
  - Driver card. **Scan the driver's ID QR** (recommendation 2: ML Kit barcode scanning, on-device, uses the camera permission).
    A mismatch alerts operations.
  - Boarding PIN. The trip can't start without it, and the driver never sees it.
  - Share trip, SOS during the trip (names the driver and plate), "Are you OK?" check-in when overdue.
  - Confirm arrival, or report a problem (holds the driver's payout).
  - Cancel before the start for a full refund.
- **Rider → More → Passenger trips:**
  - Offers go to free, ID-verified drivers whose vehicle is in the category and who are online in the city.
  - Accept or decline; "I've arrived" (radius check); start with the passenger's PIN.
  - End at the destination releases the fare once: driver share, platform fee and Social Fund.
  - Ending elsewhere waits for the passenger to confirm (auto-release after the configured hours).

## Rides are separate from parcels

- **Rides carry people only.** They have their own price list per country in `config/trips.rides`, and never use the goods (parcel) vehicle tariff.
  - Each ride type is carried only by its own driver vehicle: Bike → Motorbike, Saloon car → Car, SUV → SUV, Minivan → Van.
  - Pickups, trucks and bicycles never carry passengers.
- **Parcels carry goods only.** They keep the vehicle tariff (motorbike up to truck).
- **Price follows the transport chosen:** max(minimum, base + km × per-km), at that type's own rates. The passenger sees every type with its price and picks one.
- **Order rule (server-enforced):** a Bike must cost less than a Saloon car, and a Saloon car less than an SUV (then a Minivan).
  - Prices are checked at 1, 3, 8, 15 and 30 km.
  - Settings that break the order are refused, so the order holds at short and long distances.
- No prices are preset. The back office offers example Zambia starting prices to edit, and a country can't be switched on without valid prices.

## Server

`functions/src/guardian` and `functions/src/trips` (the model files are pure and unit-tested).

| Callable | Purpose |
|---|---|
| `guardian_status` | On/off, `tripsOn`, contacts, settings, visible open incident, emergency numbers |
| `guardian_contactAdd` / `Resend` / `Verify` / `Remove` | Trusted contacts with SMS codes (stored hashed) |
| `guardian_settings` | Silent alert; distress PIN (bcrypt, needs the current PIN) |
| `guardian_sos`, `guardian_sosUpdate`, `guardian_ping` | Raise, update location / I'm safe, heartbeat |
| `admin_guardian_*` | Command Centre: incidents (scoped), detail and phone reveal (audited), actions, config, rider-contact import |
| `trip_*` | Passenger: quote, request, retry payment, get, mine, verify driver, cancel, confirm, report, check-in OK |
| `rider_tripOffers`, `rider_acceptTrip` / `declineTrip` / `withdrawTrip` / `tripArrived` / `tripStart` / `tripEnd` | Driver flow |
| `admin_trips`, `admin_trip_settle`, `admin_trip_config` | Ops list, release or refund with a reason (audited), switch |

Schedules:

- `scheduled_trips` (every minute): re-offers, no-driver refunds, auto-release, overdue check-ins.
- `guardian_retention` (daily 02:17 Lusaka): only after counsel's decision is recorded.

Public pages:

- `/s/{token}`: SOS live location.
- `/r/{token}`: trip. Expires after `linkHoursAfterClose`.

Rules:

- `sosAlerts`: silent and distress incidents are never readable by the device.
- `users/{uid}/guardianContacts` and `guardianUsage`: functions only.
- `trips`: passenger, assigned driver or admin read; never written by clients; the boarding PIN lives in a function-only subcollection.

## Tests

- `functions/test/guardian.test.ts`: unit tests.
- `functions/rules-test/guardian.integration.test.ts`: 27 emulator scenarios, covering the switch, contacts and codes,
  SOS and caps, silent SOS, distress login, Command Centre scope, import, retention, the full trip lifecycle with escrow,
  offers, refund and Firestore rules.

## Deploying

Not deployed. These are security and payment features: deploy only when asked. The deploy includes functions,
Firestore rules and indexes (new trips indexes), and hosting (the `/r/**` rewrite).
