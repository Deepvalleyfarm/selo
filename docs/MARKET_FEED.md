# Cars & Property feed (v7.27.0)

A full-screen, swipe-up feed for buyers that mixes **cars, homes, land, commercial property and rentals**. It is ranked by a discovery algorithm that learns from what each buyer does.

## Where buyers find it
- **Discover tab:** use the switch at the top (**Shop | Cars & Property**).
- **Home:** the "Cars & Property feed" tile.
- **Account:** the "Cars & Property feed" row.
- **Segment tabs:** For you, Cars, Homes, Land, Commercial, Rent. Only segments with live listings in the buyer's country are shown.

## Seller onboarding
Step 1 of seller sign-up ("What do you sell?") now has four choices:
- Restaurant / Fast food
- Retail / General merchandise
- **Car dealer / Vehicles.** The seller also chooses dealership or private seller.
- **Real estate / Property**

The category chips, labels and review screen change to match the choice. After sign-up, car sellers go to dealer onboarding and property sellers go to property setup. The pending-approval screen also links to both setups.

The server stores this choice as `users/{uid}.businessCategory`. `sellerType` is left unchanged.

## Server (`functions/src/discover/`)
| Callable | Who | What |
|---|---|---|
| `market_feed` | anyone | Ranked page. Inputs: `segment`, `exclude`, `seed`, `countryCode`. |
| `market_event` | signed-in buyer | Up to 25 events per call: VIEW, DETAILS, SAVE, UNSAVE, SHARE, MESSAGE, OFFER, VIEWING, BUY, APPLY, HIDE. |
| `market_profile` | signed-in buyer | "Why am I seeing this?" summary; `{reset:true}` clears it. |
| `admin_market_config` | read: super_admin, analyst, operations; write: super_admin | Ranking weights in `discoverConfig/market`. Values are clamped and every change is audited. |

**Ranking** (`marketRank.ts`, pure functions):
- **Affinity** to segment, category, town and price range. Interest decays with a 30-day half-life.
- **Quality:** photos, video, verified seller, documents reviewed.
- **Engagement**, **freshness**, and a capped, labelled **featured** lift.
- **Exploration:** a deterministic jitter, and one explore slot in every 5 items.
- **Seen penalty.**
- **Diversity:** at most 2 of one segment in a row, and 3 items between two listings from the same seller.
- **Cold start:** buyers with no history are ranked by town, quality and freshness.
- **Hiding:** hiding 2 listings from one seller hides that seller.
- **Daily cap:** past the existing discovery guardrails' daily cap, the feed falls back to newest-first.

**What the feed includes:** only listings from countries where car sales (Automotive) or Real Estate are switched on. A buyer never sees their own listings, and their views don't count toward them. The feed only shows Buy now when payments are on for that module and country. Real Estate payments stay off until escrow is confirmed for the country.

## Back office
**Discovery algorithm → Cars & Property feed** tab. Analysts and operations admins can view the 12 ranking settings, each with its default and allowed range. A Super Admin can edit and save them or reset them to the defaults. Out-of-range values are blocked in the form and clamped by the server. Every save is audited as `market_feed_weights_changed`.

## Tests
- `functions/test/marketRank.test.ts`: 14 unit tests.
- `functions/rules-test/market.integration.test.ts`: 9 emulator tests.
