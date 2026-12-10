# SeloNaChipa v7.23 — Send Parcel, cargo, Book a Ride by location

Status: implemented in app 7.23.0 (versionCode 60), functions, rules and back office. This doc covers the UX flows, UI guidance, back-office data model, implementation order and open assumptions.

## 1. Screen-by-screen flows

### 1.1 Home (buyer, seller, agent)
- A **service tile row** sits on every Home screen above the fold:
  - Buyer: below the wallet card.
  - Seller and agent: above the wallet card.
- **Send Parcel** (red, filled) opens the parcel form in one tap (`parcelSend`).
- **Book a Ride** (outlined) appears next to it only when `guardian_status.tripsOn` is true, meaning rides are switched on where the user registered. If rides are off, Send Parcel fills the row.
- The old "Send parcel" quick action on the buyer home was removed, so there is one entry point.

### 1.2 Send Parcel
1. **What are you sending?** Two size tiles: *Small parcel* (up to 30 kg) and *Larger cargo* (30 kg – 8 t).
2. **Weight.** Bands depend on size:
   - Small: Under 1 kg … 15–30 kg.
   - Cargo: 30–100 kg, 100–500 kg, 500 kg–1 t, 1–3 t, 3–8 t.
3. **Pickup and drop-off.** These use the existing address picker, and the route is shown on the map.
4. **Mode of transport.** Each option is a radio card showing:
   - icon, name and a one-line hint;
   - the total price for that mode;
   - the difference against the cheapest option ("+K 6");
   - a *Cheapest* badge on the cheapest option.

   Options by size:
   - Small: Bicycle (5 kg max, short distances), Motorbike, Car, SUV (when tariffed).
   - Cargo: Light van, Truck, Large truck (when tariffed).

   An option that can't carry the chosen weight is not offered.
5. **Price breakdown.** Shown before Pay:
   - base fare, distance, weight charge, surcharges (night, heavy load), platform fee and total;
   - the breakdown updates whenever transport, weight or address changes.
6. **Pay** with mobile money (unchanged flow).

### 1.3 Account, Settings, Support (all roles)
- The account tab is a list of three module rows, each with a subtitle:
  - **Account**: profile, business, payout wallet, verification.
  - **Settings**: PIN, security questions, notifications, language, Guardian.
  - **Support**: help centre, contact, report a problem.
- Each row opens a module screen (`menu/account|settings|support`). The module screen is a list where each item opens a feature in one tap.
- Riders get the same pattern (`acct`, `settings`, `help`). Riders also get a new **Services & vehicle class** item under Account.

### 1.4 Book a Ride (buyer, seller, agent)
1. **Pickup** is pre-filled from the current location (8-second fix). If there is no fix, the user types it. **Destination** comes from the address picker.
2. On every pickup change the app calls `ride_availability`:
   - **Available.** Prices load automatically. Under **Choose your car type**, cards for Ordinary, Comfort and Luxury (plus Bike where it is offered) show a hint, seats and price. Selecting a card shows the breakdown (fare, platform fee, total). Then the user taps **Request ride**.
   - **Not available here.** See 1.5.
3. Guardian features (share trip, SOS, PIN) are unchanged.

### 1.5 Unavailable location
- Card title: "Book a Ride isn't available in {area} yet". Body: "You can't book a ride here at the moment."
- Primary button: **Tell us you want rides here**. This calls `ride_demand` and then shows "Thanks — we've let the team know." If the user already asked in the last 24 hours, it shows "You've already asked for this area. We'll let you know."
- Secondary button: **Send a parcel instead**.
- A user who registered in an activated area but is standing outside it can still see the Book a Ride tile. The booking screen then shows this card for the current area.

### 1.6 Rider onboarding
- On the vehicle page there is a choice of Motorbike or Bicycle, or a larger vehicle (Car, SUV, Pickup, Van, Small/Medium/Heavy truck).
- **Services you offer**: switches for Passenger rides, Small parcels and Larger cargo. Only the services that vehicle can do are shown:
  - bicycle: parcels only;
  - motorbike: parcels and bike rides;
  - cars: passengers and parcels;
  - van/pickup: all three;
  - trucks: cargo.
- **Passenger class** (cars only): Ordinary, Comfort or Luxury. It is confirmed at the vehicle check. After verification, moving up a class needs support.
- Riders can change all of this later under More → Account → Services & vehicle class.

## 2. UI guidance

| Topic | Guidance |
|---|---|
| Labels | "Send Parcel", "Book a Ride", "Small parcel", "Larger cargo", "Mode of transport", "Choose your car type", "Tell us you want rides here". |
| Live price | Keep the last price on screen while a new quote loads, with "Updating price…" under it. Disable Pay while updating. Never show a blank price. |
| Differences | Show "+K x" against the cheapest option. Put the *Cheapest* badge on one option only. |
| Empty states | No riders nearby: "No riders nearby right now — try again in a few minutes." Cargo not priced in this country: "Cargo delivery by van or truck isn't priced here yet." |
| Errors | Use server messages as written, since they are user-ready. Network failure: "Couldn't get a price. Check your connection and try again." |
| Accessibility | Radio cards are at least 56 dp tall, and the whole card is the touch target. Icon tint is never the only signal; the text label is always present. |

## 3. Back office: location-based activation

### 3.1 Data model
- `config/trips`
  - `enabled` (master switch).
  - `countries{CC: bool}` (legacy country switch).
  - **`areas{key: bool}`**, where key is `country:ZM`, `city:<id>`, `province:<id>` or `zone:<id>` (territory = zone).
- `rideDemand/{areaKey}__{uid}`: one record per user per area, with `requests`, `lastAt`, `role`, `area`.
- `rideDemandAreas/{areaKey}`: `requests`, `uniqueUsers`, `byRole{BUYER,SELLER,AGENT}`, `chain[]`, `label`, `lastAt`.
- Both demand collections deny all client reads and writes. Only callables write them.

### 3.2 Decision logic (`rideAreaOn`)
1. If the master switch is off, rides are off everywhere.
2. Walk the user's area chain (zone → city → province → country). The **most specific explicit switch wins**, so you can turn on a city and turn off one territory inside it.
3. If no area switch is set, fall back to the legacy `countries` map. If that has no entry either, rides are off.

Visibility (`rideAccess`):
- The tile is shown when the user's **registered** area (`users.geo`, or the registered location) is on.
- Booking also needs the **pickup** area to be on. A user who has moved into an off area gets the unavailable card. The server refuses `trip_quote` and `trip_request` there too, so the check can't be bypassed from the client.

### 3.3 Permissions
- Changing area switches: **Super Admin only** (`requireAdmin`; scoped admins are refused). Switching an area on requires typing **TURN ON**, and prices must already be set for that country.
- Demand report (`admin_ride_demand`): super admins see everything. Scoped (territory) admins see only areas inside their scope.

### 3.4 Demand notification flow
App → `ride_demand(lat,lng)` → resolve the area → record it (deduplicated per user per area within 24 h) → aggregate counts → the back office **Safety → Ride locations & demand** tab shows a table by area, with requests, unique users, roles and last request.

## 4. Implementation order (as delivered)
1. Server pricing: bicycle category (derived at 70% of motorbike when none is published), size bands, cargo guard, vehicle ordering validation.
2. Ride tiers (Ordinary/Comfort/Luxury plus Bike), driver classes and rider services.
3. Area switches, `rideAccess`, demand callables and rules.
4. Back office area switches and demand report.
5. App: Home tiles, parcel size/transport/live price, Book a Ride with the unavailable state, Account/Settings/Support modules, rider onboarding services.
6. Tests: 628 unit; parcels, tariffs, guardian and logistics emulator suites pass.

## 5. Open assumptions (please confirm)
1. The **Bike** ride tier stays alongside Ordinary/Comfort/Luxury. The old Minivan tier was dropped, and legacy saloon/suv map to ordinary/comfort.
2. **Luxury** is self-declared at sign-up and confirmed at the vehicle check. Upgrades after verification go through support.
3. **Bicycle price** defaults to 70% of motorbike until an admin publishes a bicycle category. Bicycles carry up to 5 kg.
4. **Cargo** is only offered where a van/truck tariff is published. Maximum 8 t (`parcelCargoMaxKg`).
5. **Territory = zone** in the geo hierarchy.
6. **Demand** counts once per user per area per 24 h.
7. New car drivers must opt in to passenger rides. Riders registered before 7.23 keep receiving every job until they save their services.
8. Ride activation per area starts OFF everywhere until a Super Admin switches it on.
