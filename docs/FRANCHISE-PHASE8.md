# Franchise Network — Phase 8: Multi-Country Configuration

Follows Phase 7 (docs/FRANCHISE-PHASE7.md).
- Server:
  - `functions/src/country/model.ts`: the pure rules;
  - `country/routing.ts`: SMS and payment routing by country;
  - `country/admin.ts`: the back office callables.
- Back office: **Global Franchise Control Centre**, two new tabs:
  - **Country configuration** (`backoffice/src/pages/franchise/CountryConfig.tsx`);
  - **FX & consolidated reports**.

## Zambia is unchanged by default
Until a Super Admin saves an **enabled Zambia SMS setup**, Zambian messages take exactly the route they take today:
- Beem;
- or the provider chosen under Payment & SMS providers.

Until a Super Admin turns on **Zambia payment routing**, Zambian payments do the same:
- Lipila;
- or the chosen provider.

Turning payment routing on or off is a **production payment change**. The server refuses it without an explicit confirmation, and the back office shows a warning and a confirm box. Get the change approved first.

## Country profile (spec §10)
Phase 4 already covers currency, precision, timezone, calling code, language, tax and status, edited under Countries & tax. Phase 8 adds:

| Setting | Details |
|---|---|
| Supported currencies | The main currency is always included. |
| Settlement | Currency (must be supported), payout delay in days, notes. |
| Delivery | On or off; distance unit. |
| Compliance | KYC documents required; data-protection notes; regulator notes; the local legal review (status, reviewer, firm, date, note). "Approved" needs a reviewer and a date. Recording a review doesn't make anything legally enforceable. |
| Policies | Terms, privacy and refund links (https only). |
| Operating status | planning, then pilot, then active (or suspended), with a history. |

The **activation checklist** gates the operating status, and the server refuses a change until it passes:
- **Pilot** needs:
  - profile set;
  - tax configured (or confirmed as none);
  - SMS configured;
  - payments configured with live routing on.
- **Active** also needs:
  - KYC documents listed;
  - legal review approved;
  - terms, privacy and refund policies linked;
  - settlement set.

A country in **planning** or **suspended** sends no SMS and takes no payments. Test messages are the only exception.

## SMS per country (spec §11)
Stored in `countrySms/{cc}`, separate from payments.

| Setting | Details |
|---|---|
| Providers | Primary and backup, chosen from the SMS providers under Payment & SMS providers. Credentials stay there, encrypted and write-only. Nothing secret is entered on this page. |
| Sender ID | Per country. It must be registered with the provider. |
| Destinations | Allowed network prefixes and national number lengths. Other numbers are refused. |
| Price | Per SMS segment, with its currency. |
| Retries | Attempts per provider (1–3). Only network errors, timeouts, 5xx and 429 responses are retried. A rejection goes straight to the backup. |
| Failover | Automatic failover to the backup (on or off). |
| Limits | Daily message limit and monthly spend cap (0 means none). Over the limit, messages are refused and logged. |
| Template wording | Per country: `{1}`, `{2}` and so on are the template's values. A missing value falls back to the default text. |
| Delivery reports | On or off. |
| Enabled | On or off. |

How a message is sent:
- **Routing:** each message goes through the setup of the recipient's country, found from the calling code (longest match).
- **No duplicates:** the same text to the same number, for the same event and reference, within 60 seconds is sent once. A failover never sends a message twice, because the backup is tried only when the primary failed. Codes (delivery codes, OTPs, collection codes) are never suppressed; they have their own cooldowns.
- **Costs and reports:**
  - `smsAttempts` holds one row per provider attempt, with the number masked, plus the error and cost;
  - `smsUsage/{cc}_{month}` holds messages, segments, spend and failures, totalled and per provider;
  - `smsUsage/{cc}_{day}` holds the daily count;
  - the tab shows usage by provider, recent errors and provider health.
- **Test SMS:** global operations admins only. Works before the country operates and doesn't count against limits.

## Payment gateways per country (spec §12)
Stored in `countryPayments/{cc}`, separate from SMS. There is **one payment system**. This only chooses which existing provider serves which country. Collections, payouts, webhooks, callbacks, refunds, reconciliation and the event log are the existing ones (`rails/payments.ts`).

Each gateway has:
- provider;
- priority;
- test or production mode;
- enabled;
- currencies (must include the country's currency);
- minimum and maximum amount;
- fees (percentage plus fixed);
- settlement account, stored masked.

Rules:
- Live routing uses **production** gateways only, in priority order, and only those whose limits cover the amount. Above every gateway's maximum, the payment is refused.
- Collections fail over to the next gateway when one is down. **Payouts never fail over by themselves**, as before.
- **Deployment Lipila serves Zambia only.** A number from another country never falls back to Zambian Lipila: without its own routing, the payment and wallet lookup are refused.
- Numbers go to providers in the country's own format: the calling code comes from the country profile, and Zambia's 260 is the default.

## Multi-currency reporting
- **Exchange rates** (`fxRates`) are append-only. Global finance (or Super Admin) records each with its source and the time it applies from; future dates are refused.
- The **consolidated report** reads territory-stamped platform revenue (`franchiseRevenueEvents`) for a period:
  - It keeps the **original amount in each country's currency**.
  - It converts a copy into the reporting currency using the **rate in force at each transaction** (the latest on or before it).
  - It saves the report with the rates used. Transactions with no rate are listed as unconverted, never guessed.
- Source records are never changed (tested).
- Notification charging stays explicit, as in Phase 4b's buyer fees.

## Who can do what
| Action | Role |
|---|---|
| View country configuration | operations, finance, analyst, compliance (and Super Admin) |
| Edit profile, operating status, SMS setup, payment gateways | Super Admin |
| Send a test SMS | global operations |
| Record exchange rates | global finance |
| Run consolidated reports | global finance and analysts |

Every change is in the audit log with its before and after values and a reason. The new collections are server-only in the Firestore rules.

## Tested
| Suite | Tests | Result |
|---|---|---|
| `test/countryModel.test.ts`: numbers to country, destinations, SMS validation, segments, limits, template wording, gateways, checklist, FX, consolidation | 13 | pass |
| `rules-test/country.integration.test.ts`: end to end on the emulator with test countries XM (+888) and XN (+889) | 18 | pass |
| Full unit suite | 556 | pass |
| Full emulator suite (34 files) | 375 | pass |

The emulator tests cover:
- Zambia unchanged;
- profile validation;
- the activation gate for pilot and active;
- no sending while not operating, except tests;
- the production-change confirmation;
- routing with the country sender ID;
- off-network refusal;
- the duplicate guard, with codes exempt;
- retry then failover, and a rejection not retried;
- masked logs;
- usage and cost per provider;
- the daily limit and monthly cap;
- template wording;
- gateway priority and failover, with payouts not failing over;
- amount limits;
- no fallback to Lipila;
- suspension stopping SMS and payments;
- FX permissions;
- historical-rate conversion with originals untouched;
- audit entries.

While testing, I found and fixed a bug: generic SMS and payment providers formatted every number as Zambian (`260…`). They now use the recipient country's calling code. Zambian formatting is unchanged.

Back office: the build passes, and in demo mode both tabs and the gateway editor render with no console errors.

## Sign-up outside Zambia (app 7.17.0)
People in the launch countries can open an account once SeloNaChipa operates there.

**Launch countries.** In the back office, go to **Countries & tax → Add launch countries**. This creates the following in **planning**, with reference data only (name, currency, minor-unit precision, calling code, timezone, language):

| Country | Code | Currency | Calling code | Language |
|---|---|---|---|---|
| Malawi | MW | MWK | +265 | en |
| Botswana | BW | BWP | +267 | en |
| Zimbabwe | ZW | USD (ZWG also supported) | +263 | en |
| Namibia | NA | NAD | +264 | en |
| Mozambique | MZ | MZN | +258 | pt |
| Tanzania | TZ | TZS | +255 | sw |
| South Africa | ZA | ZAR | +27 | en |
| Kenya | KE | KES | +254 | en |
| Uganda | UG | UGX (no decimals) | +256 | en |
| Angola | AO | AOA | +244 | pt |
| Nigeria | NG | NGN | +234 | en |

- Tax is left **not configured**, and no SMS or payment provider is set.
- The action can be run again safely: existing countries are never changed.
- A country added by hand under Countries & tax now also starts in planning. Before this change it counted as active.

**What opens sign-up in a country.** All three must be true:
1. The country is in **pilot** or **active**. The activation checklist already requires its own SMS setup, payment gateways and tax.
2. **Sign-up open** is on, under Country configuration → Profile (on by default; it can be paused at any time).
3. For **sellers and agents** only: a **registration fee** is set, in the country's currency. While no fee is set, only buyers and riders can join there. A fee of 0 makes registration free.

Zambia is always open, as before.

**Phone numbers.**
- Zambian numbers keep their existing rules. A local form such as 097… always means Zambia.
- Other countries' numbers must be entered in international form (+265…). They are checked against Google's phone-number data (libphonenumber) and must be a valid mobile number in a launch country.
- **Only activated countries are offered (app 7.17.1).** The sign-up country list contains Zambia plus the countries a Super Admin has moved to **pilot** or **active** in the back office with **Sign-up open** on. Countries in planning or suspended, or with sign-up paused, are never listed: they drop off the list as soon as their status changes, and return only when re-activated. If the list can't be loaded, the app offers Zambia only. A number typed or pasted for a country that isn't on the list can't continue past the sign-up step ("SeloNaChipa isn't open for sign-up in Kenya yet."), and the server refuses it as well. Logging in isn't restricted by this list. The demo build also offers Zambia only.
- In the app, the country code in front of the phone field becomes a picker ("+260 ▾") once at least one other country is open; the list comes from `public_signupCountries`. While only Zambia is open, the field looks exactly as before.

**Codes and accounts.**
- **SMS codes** for another country go only through that country's own SMS setup, never through the Zambian routes. While the country isn't open, no code is sent and the person sees "SeloNaChipa isn't open for sign-up in Malawi yet."
- **Accounts** record `countryCode` and `currency`.
- **Payout and fee wallets** must be in the same country as the account; a wallet from another country is ignored.
- **The seller or agent fee** is charged in the country's currency through its own gateways, with refunds and receipts in that currency. It never goes through Zambian Lipila.

**Currency guard.** Every collection and payout now carries a currency (kwacha unless stated):
- A gateway is only used for currencies it lists.
- The existing Zambian route only takes kwacha.
- A kwacha price can therefore never be charged as Malawi kwacha, or any other currency, through another country's gateway: the payment is refused instead. Tested.

**Tests.**

| Suite | Tests | Result |
|---|---|---|
| Server unit (international numbers, Zambian forms unchanged, Beem number check) | +3 | pass |
| `rules-test/signup-intl.integration.test.ts` (launch countries, closed and open sign-up, buyer account in Malawi, seller fee in MWK never sent to Lipila, sign-up paused, suspended and planning countries not listed, currency guard, Zambia unchanged) | 10 | pass |
| Android `InternationalNumbersTest` (including: only activated countries can sign up) | 5 | pass |
| Full server unit suite | 560 | pass |
| Full emulator suite (35 files) | 385 | pass |
| Full Android unit suite | 245 | pass |

App 7.17.1 debug build passes.

## Buying and selling in local currency (app 7.18.0)

Code: `functions/src/country/commerce.ts`, used by `escrow.ts` (order quote and create), `listings.ts`, `discovery.ts`
and `order-lifecycle.ts`. Back office: Countries & tax → Country configuration → **Local prices (buying and selling)**.

- **Seller's country sets the currency.** Each listing is stamped with the seller's `countryCode` and `currency`; an order
  is priced, collected, held, released and refunded in that currency (`order.currency`, `order.countryCode`). Amount
  fields keep their "Ngwee" names but hold minor units of the order's currency.
- **No cross-border orders.** Buyer, seller and the paying mobile-money number must all be in the same country. The feed,
  home rails, search and boosts show only the viewer's country. Riders only see and take jobs in their own country.
- **Local fees** come from `countryCommerce/{cc}` in minor units: delivery base, per km and minimum, seller platform fee,
  minimum order, and the buyer service, rider platform, Social Fund and payment-processing percentages. Only a Super
  Admin can save them (reason required, audited `country.commerce_save`). Turning buying and selling on or off needs the
  explicit production-change confirmation. A country can't reach **active** until these are set (new checklist item).
- **Closed until set.** Until a country is pilot or active and its local prices are enabled in its own currency, ordering
  there is refused with "Buying and selling in X isn't open yet."
- **Zambia unchanged:** platform config, vehicle tariffs, restaurant contracts, pickup SMS, coupons and Growth credits.
  These, restaurants and parcels/logistics stay Zambia-only for now.
- **App:** prices, balances, rider earnings, statements and seller exports show the account's currency (`Fees.currency`
  from the user's profile); price inputs convert with the currency's own decimals (UGX none).

## Parcels, logistics and the extras outside Zambia (app 7.19.0)

Everything below stays **off** in every country until a Super Admin switches it on, with a reason, in the back office.
Turning on anything that takes money (parcels, pickup SMS fee, Growth budgets) also needs the production-change
confirmation. Zambia is unchanged.

**Zimbabwe uses US dollars.** New Zimbabwe records default to USD (ZWG stays accepted). If Zimbabwe was already added
with ZWG in production, change its currency to USD under Countries & tax before setting any prices there; local prices
saved in another currency are refused until they are saved again in USD.

| Feature | Where it's switched on | What happens in that country |
|---|---|---|
| Parcels | Country configuration → **Parcels** | Local parcel prices (base, per km, minimum, service fee %, insurance) in the country's currency; service cities from Zones & cities; numbers must be local; payments use the country's payment routing. |
| Business logistics | Follows Parcels | Corporate and courier organisations take the applicant's country and currency. Shipments, postpaid accounts, invoices (local billing periods and due dates), claims and recurring collections (local time) all use it. A charge in another currency is refused. Inter-town routes stay Zambia-only. |
| Delivery tariffs | Delivery tariffs → **Country** selector | Its own draft, publish, history and fuel prices, entered in the country's currency. With no published tariff, deliveries use the country's local delivery prices. |
| Restaurants | Country configuration → **Extras** | Restaurant applications open there; menus and orders in the local currency. |
| Pickup SMS | Extras (with its fee) | The opt-in pickup SMS and its fee in local minor units; times in the country's time zone. |
| Coupons | Extras | SMS coupons for failed pickup SMS, valued in the order's currency. |
| Growth credits | Extras (needs monthly and total budgets) | Growth Rewards earned and spent in the country's currency, with its own budgets and totals; never mixed with kwacha. Campaigns stay Zambian. |

**SMS wording per country.** Every SMS template can be reworded per country under Country configuration → SMS →
template overrides. Templates carry no currency of their own: amounts are passed already formatted in the record's
currency, and times use the country's time zone.

## Still to decide or build
- **Still Zambia-only:** inter-town (hub) logistics and Growth campaigns. Everything else above can be switched on per country.
- **Local prices per country** (`countryCommerce`) are yours to set: none are configured in production.
- **Per country, before pilot:**
  1. confirm the currency (Zimbabwe: USD) and set local prices, parcel prices and tariffs;
  2. set tax;
  3. add SMS and mobile-money providers under Payment & SMS providers;
  4. fill in Country configuration;
  5. set the seller and agent fee;
  6. record exchange rates.
- **Full functions redeploy before the first country goes to pilot.** Functions that weren't redeployed keep the Zambia-only number check (see the deploy note).
- **Providers in each launch country** (decision 12): whether Lipila and Beem cover it, or which local providers to use. These are yours. No provider or rate has been configured in production, and the launch countries hold reference data only. Once decided:
  1. add the country (Add launch countries, or Countries & tax);
  2. add its providers under Payment & SMS providers;
  3. fill in Country configuration;
  4. record exchange rates;
  5. move the country to pilot when the checklist passes.
