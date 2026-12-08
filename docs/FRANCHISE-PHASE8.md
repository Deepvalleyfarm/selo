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

## Still to decide or build
- **Sign-up and accounts outside Zambia.** Phone numbers are still validated as Zambian (`normaliseMsisdn`), so people in another country can't register yet. Opening sign-up needs an app release and is a separate change.
- **Decision 11, the next country** (Malawi or Zimbabwe), and **decision 12, providers there** (whether Lipila and Beem cover it, or which local providers to use). These are yours. No country, provider or rate has been configured in production. Once decided:
  1. add the country under Countries & tax;
  2. add its providers under Payment & SMS providers;
  3. fill in Country configuration;
  4. record exchange rates;
  5. move the country to pilot when the checklist passes.
