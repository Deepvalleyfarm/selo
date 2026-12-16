# Seller profiles on one account (7.39.0)

A seller registers once: one mobile number, one PIN and one Selo Ledger. On that account they can run up to three
independent profiles and switch between them:

| Profile | Individual | Corporate | Where its data lives | Post | Studio templates |
|---|---|---|---|---|---|
| Shop (general products and services) | always present | — | `users/{uid}`, `listings` | `addListing` | product styles; car and real estate rows too |
| Car sales | Private car seller (`dealers.kind = PRIVATE`) | Car dealer (`DEALERSHIP`) | `dealers/{uid}`, `vehicles` | `dealerVehicle/new` | car dealer templates |
| Real estate | owner, landlord, agent | agency, developer, company (`propertySellers.kinds`) | `propertySellers/{uid}`, `properties` | `propertyEdit/new` | real estate templates |

Each profile has its own details, verification, listings, enquiries and offers. Adding a profile never changes the shop.
Earnings from every profile go to the same Selo Ledger.

**Server:** `functions/src/sellerProfiles.ts`
- `seller_profiles` lists the profiles (name, individual or corporate, status, listing count, dashboard and posting
  routes), which one is active, and which can still be added (each with individual and corporate options).
- `seller_profileSwitch` sets `users.activeSellerProfile`. The profile must exist on the account.

**App:** profile chips sit at the top of the shop home, the car sales dashboard and the real estate home: Shop · Car
sales · Real estate · Add profile. The "My seller profiles" screen lists them and adds a car or real estate profile as
an individual or a company. After login the seller lands on the profile they last used.

## Offers on cars and property

Offers are the seller's choice. When posting, the seller switches **Open to offers (negotiable)** on or off. New
listings start with it off (fixed price); listings posted before 7.39.0 keep their setting.
- Cars (`auto_offer`): the buyer offers; the seller accepts, declines or counters; the buyer accepts, declines or
  counters, for as many rounds as they like. Each offer expires after the configured hours
  (`offerExpiryHours`). Accepting locks the price for a quotation.
- Property for sale (`re_offer`, `re_offerRespond`): the same rounds, with the buyer choosing the validity from the
  country's allowed hours. Accepting opens the transaction.
- Every step notifies the other side in the app, with a link straight to the offer.
- Rentals use applications, not offers.
