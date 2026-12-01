# SeloNav — SeloNaChipa's own maps and navigation

**Goal:** the platform learns its own streets, travel times and real doors from its riders, so it gets smarter with
every delivery and keeps working when Google Maps is unavailable, capped or too expensive.

## Map display (app)
- All maps (address pin, rider route and navigation, live tracking, shops near me) draw on **OpenStreetMap**
  (osmdroid): every road with its name, no API key. Tiles seen once are cached on the phone and work offline.
- Config: `mapEngine` = `osm` (default) or `google`; `mapTileUrl` = an `https://…/{z}/{x}/{y}.png` tile host to use
  instead of the public OpenStreetMap servers (recommended at scale: OSM's public tiles are for light use).

## What is learned (server, `functions/src/nav/`)
| Source | Becomes |
|---|---|
| A rider's GPS trail while on a job (a point every ~15 m, sent with each 30-second ping) | Road graph tiles `navTiles/{geohash5}`: street cells (~150 m) and the moves between them, with how often each was driven, its length and how long it took |
| Where the rider stood when a parcel/order was **collected** | A collection point in the shared address store (`addresses`, source `collected`, verified count) |
| Where the rider stood when the delivery code was **verified** | The real door in the address store (source `delivered`); repeat deliveries raise its verified count |

Only trips made on a job are used. The graph stores counts, lengths and times — no rider identity and no raw trails.

## How it is used
- **Prices and ETAs** (`routeDistance`): SeloNav's learned route first when it is confident (connected, well-travelled,
  not a detour); Google Routes only when SeloNav doesn't know the way yet; straight line × 1.3 as the last resort.
  Config: `selonavRouting` (default on), `selonavMinConfidence` (default 0.6).
- **Rider navigation**: if Google directions are unavailable, the rider gets SeloNav's learned path to each stop.
- **Address search and pin drop**: learned collection points and doors appear in search and snap pins, free.
- `nav_route` (app) returns a learned route; `admin_navStats` shows how much has been learned.

As coverage grows, Google is called less and less; with enough trips a city runs on SeloNav alone.
