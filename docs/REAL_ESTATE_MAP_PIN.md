# Real estate: exact map pin, distance, directions and aerial view (7.41.0)

Verified real estate sellers can pin the exact location of a property on a map. Buyers then see the
pin exactly, how far it is from them, turn-by-turn directions to it and an aerial view. Every other
property shows its approximate area (about 1 km), as before.

## Who gets what

| | Verified seller's property, pin shown | Any other property |
|---|---|---|
| Map position | Exact pin | Area rounded to about 1 km |
| "This property is 34 km from your current location" | Yes | No |
| Turn-by-turn directions (`re_directions`) | Yes | Refused |
| Aerial view | Yes | No |
| "Exact pin only" filter and nearest-first | Included | Left out by the filter |

"Verified" means the SeloNaChipa Verified tick: an approved seller with a paid subscription that is
current or inside its grace period (`verifiedTick` in `functions/src/realestate/core.ts`). The exact
street address still stays private until a viewing is confirmed, as before.

## Seller

- Property form, step 2, **Map location**:
  - Verified sellers tap **Drop a pin on the map**. The map opens on their location. They move the
    map under the pin and confirm. An aerial toggle helps them place the pin on the roof.
  - The pin can go anywhere, not only inside delivery cities.
  - **Show the exact pin to buyers** switches between the exact pin and the area.
  - Sellers without the tick are told buyers see the approximate area. Adding a property never asks them to buy the tick (it is on the seller's ledger tab).
- `re_listingSave` takes `gps {lat, lng}` and `approximate`.
  - The pin is always stored privately (`properties/{id}/private/main.gps`).
  - The public `gpsPublic` is exact only when the seller has the tick and chose to show it.
  - An unverified seller who asks for the exact pin gets `pinNote`, and the area is shown.
  - Coordinates outside ±90/±180, or exactly 0,0, are refused.
- `re_myListings` returns `canPin`.

## The pin follows the tick

| Event | Effect on the seller's listings |
|---|---|
| Verified tick paid (`onPropertyPayment`) | Exact pins shown again |
| Seller suspended or restricted (`admin_re_sellerDecide`) | Pins hidden (area shown) |
| Seller reinstated | Pins shown again |
| Tick lapses after the grace period (`reTick`) | Pins hidden (area shown) |

Listings saved before 7.41.0 have no `pinned` field. They show the area, even if they had an exact
`gpsPublic`, until the verified seller saves them again.

## Buyer

- **Property page → Location**:
  - a map with the pin and the buyer's position;
  - "This property is 5.1 km from your current location" (straight-line distance);
  - **Directions**, **Aerial view** and **Open the full map**.
- **Full map** (`propertyMap/{id}`): pinch to zoom, re-centre on the property, and switch between
  map and aerial view.
- **Directions** (`propertyDirections/{id}`):
  - a road route from `re_directions` (Google Routes, DRIVE);
  - the next manoeuvre and the distance to it, with optional voice prompts;
  - the remaining distance and time, and "You have arrived".
  - Leaving the route asks for a new one at most every 30 seconds. The server also limits each buyer
    to 20 direction requests an hour.
  - When Google is unavailable it falls back to SeloNav's learned streets. When neither is available
    it says so and offers **Open in maps app**.
- **Aerial view**:
  - On the Google map display: satellite imagery with labels and a 45° tilt.
  - On the default OpenStreetMap display, which has no imagery: opens the aerial view in the phone's
    maps app (Google Maps URLs, no key needed).
- **Search filters**: property type, sale or rent, location (town), minimum and maximum price,
  verified sellers only, and exact pin only.
  - Sort by best match, nearest, price up, price down or newest.
  - Exact-pin cards show "📍 3.4 km from you".

Before 7.41.0 the app sent the property type and maximum price under the wrong names (`categories`,
`maxPriceMinor`). The server ignored them, so those filters did nothing. They now use `category`,
`priceMin` and `priceMax`.

## Server API

| Callable | New inputs | New outputs |
|---|---|---|
| `re_listingSave` | `gps`, `approximate` (existing) | `pinned`, `canPin`, `pinNote` |
| `re_listing` | `from {lat, lng}` | `pinned`, `distanceKm`, `distanceText`, `canPin` (owner), `mapNote` |
| `re_search` | `from`, `sort: "nearest"`, `filters.pinnedOnly` | `pinned`, `distanceKm` and `distanceText` on each card |
| `re_directions` | `listingId`, `from` | Route as `route_directions` returns it, plus `destination` and `title` |
| `re_myListings` | — | `canPin` |

## Back office

Real Estate → listing review shows "Exact map pin (verified seller)" or "Approximate area on the
map", with a **View on map** link to OpenStreetMap at the public position.

## Tests

- **Unit** (`test/realestate.test.ts`): pin rule, coordinate checks, distance wording, pinned-only filter.
- **Emulator** (`rules-test/realestate.integration.test.ts`, "map pin"):
  - unverified pin shown as the area;
  - the tick shows the exact pin and distance;
  - type, location and price filters, and nearest-first;
  - directions access rules;
  - suspension and reinstatement;
  - the tick lapsing.
- **Android** (`PropertyMapTest`):
  - distance wording and parsing directions;
  - the pinned and area-only property pages;
  - turn-by-turn and the aerial toggle;
  - the near-me search and filters;
  - the seller's pin section, verified and not.
