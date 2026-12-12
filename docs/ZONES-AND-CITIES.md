# Zones & cities set-up (back office)

The back office page **Zones & cities** works in three steps.

1. **Country.** Zambia comes first, then every country set up in the Global Franchise Control Centre (Countries & tax),
   including launch countries added with "Add launch countries". Each tile shows how many cities and zones are live.
2. **City.** The country's main cities are listed straight away from a reference catalogue:
   - Zambia: the 20 gazetteer cities in `functions/src/data/cities.json`, with their neighbourhoods offered as zone suggestions;
   - the launch countries (MW, BW, ZW, NA, MZ, TZ, ZA, KE, UG, AO, NG): `functions/src/data/main_cities.json`.

   A catalogue city is written to `geoCities` only when it gets its first zone, or when someone adds it. A city that isn't
   listed can be added by name. Its centre is typed in, or found by name when Google Maps is on.
3. **Zones.** Pick suggested areas or type names (one per line or comma-separated), then choose **Add and activate**.
   - Leave a zone's centre blank and it's found by name inside that city (Geocoding API, cached and metered).
   - A zone that can't be found stays in the list and asks for its latitude and longitude.
   - Edit a zone to change its centre, radius, fee tier or boundary.

A city, and its province or region, is **live while it has at least one active zone**. Deactivating its last zone takes it
out of service again. Live cities are what the rest of the platform uses (`serviceCities`: parcels, logistics,
real estate and cars locations, trip areas).

Setting up cities and zones **doesn't open a country**. Sign-up, SMS and payments still follow the country's operating
status (planning, pilot, active, suspended).

## Rules enforced on the server

| Rule | Where |
|---|---|
| Zambian zone centres must be inside Zambia (unchanged). Elsewhere a centre must be within the city radius plus 25 km of the city centre. Boundaries follow the same rule. | `admin_geoSaveZone`, `admin_geoImportBoundaries` |
| Zone names are unique per city. Radius is 200 m – 20 km. | `admin_geoSaveZone` |
| Ids: Zambian cities keep their gazetteer ids (`lusaka`, `kapiri_mposhi`). Elsewhere ids carry the country code (city `ke-nairobi`, region `za-western-cape`). The same id can't be reused in another country. | `countries.ts` |
| Cities can only be added once the Zambia hierarchy is seeded. Before that, the gazetteer stands in for all cities. | `addCity` |
| Listing is open to operations and dispatcher admins, filtered by area scope. Adding cities and zones needs the operations role. Adding a city is audit-logged. | `admin_geoCountries`, `admin_geoCountry`, `admin_geoCityAdd` |

## Callables

- `admin_geoCountries` → `{ countries: [{ code, name, operating_status, main_cities, cities_listed, cities_set_up, cities_active, zones, zones_active }] }`
- `admin_geoCountry { countryCode }` → `{ country, seeded, cities: [{ id|null, key, name, region, centroid, radius_m, set_up, is_active, main, zones[], suggestions[] }] }`
- `admin_geoCityAdd { countryCode, key? | name, region?, lat?, lng?, radiusKm? }` → `{ id, created, name }` (safe to repeat)
- `admin_geoSaveZone { cityId, name, type, lat?, lng?, ... }` → `{ id, centroid, found }`. `found` is true when the centre was looked up by name.

## Notes

- Catalogue centres are approximate city centre points (±2 km) and the radii are rough service areas. They are reference
  data only. Refine them by importing boundaries (Advanced › import boundaries).
- Zambia's Lusaka Province seed (Advanced › Seed) is unchanged.
