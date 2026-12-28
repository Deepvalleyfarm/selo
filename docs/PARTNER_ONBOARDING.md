# Partner onboarding (GFCC)

Built from the "GFCC partner onboarding" requirements document, with the stakeholder answers given on 18 Dec 2026.
Server: `functions/src/franchise/modules.ts` (pure rules) and `functions/src/franchise/partnerOnboarding.ts`, plus changes in
`partners.ts` (approval, activation), `commissions.ts` (referral basis), `succession.ts` (exit) and `auth.ts` (sign-up).

## Decisions applied

| Question | Decision | Where it lives |
| --- | --- | --- |
| Referral rate per stream | Configurable per country in the commission schedule. Blank = the territory rate for that stream (recommended start). | GFCC → Commissions & payouts → New version |
| Territory partner's share on a line a referral partner wins | Configurable (0–100% of its territory line). Default 0 (one share per revenue line). | Same schedule: "Territory partner keeps on a referred line" |
| Module add-on fee per country | Configurable on the dashboard: the five modules are fee-rule business components priced per territory. | GFCC → Fee rules & quote → "Use the five business modules" |
| Agreements cover referral commission and module licences | Yes. Schedule A lists module licences; Schedule B lists referral rates, precedence and the keep-share. Standard draft clauses 6.10–6.13 (for counsel). | `partners.ts` schedulesText, `standardAgreement.ts` |
| Partners see customer names | Yes. Names and masked phone numbers only. **No export of customer data** (no CSV, no download). | Business portal → My customers |
| Withholding tax on referral commission | Same as territory commission: referral lines go into the same earnings and payouts. | Commission schedule withholding tax |
| Who approves in principle | Super Admin or a **Country Director** for their countries. Activation stays Super Admin. | New admin role `country_director` (must be limited to countries) |
| Customers told who their partner is | Yes: the partner name shows at sign-up when a partner code is entered, in a notification after linking, and under Account → "My SeloNaChipa partner" with the partner's approved support contacts. | App + `me_partner` |
| Customers of a terminated partner with no successor | Configurable per country: stay with SeloNaChipa (default) or go to the next partner activated in their territory. | GFCC → Partners → Partner referral programme |

## Flow

1. **Register** (GFCC → Partner applications → Register partner): operations, compliance or a Country Director saves a draft and submits it.
   Submit runs the same checks as a self-service application (territories open, quote from the fee rule in force, 14-day hold) plus:
   modules (1–5, Restaurant Operations needs Restaurants), unique tax ID and registration number, soft-match flags for compliance.
   The owner is chosen from a drop-down of **active SeloNaChipa accounts** (search by number in any format, or by name; scoped admins see
   their countries only). Choosing one fills the owner's full name, email, NRC or passport number, number, address, and — when empty —
   the business address, TPIN and payout number. The details lookup (`admin_partnerOwner`) is audited; the search returns names and numbers only.
2. **Documents**: the owner uploads ID and business certificate in the Business portal; identity/business can't be verified before.
3. **Approve in principle**: Super Admin or the Country Director of that country — never the person who registered it.
4. **Accept agreement** (owner) and **pay** the first invoice.
5. **Activate** (Super Admin, not the registrar): assigns territories, locks modules and streams from the granted subscription
   lines, issues the referral code, adopts orphaned customers (territory-partner policy only). Re-running it never issues a second code.

## Referral codes and attribution

- Code `P` + country + 6 characters (no look-alike characters), shown as `PZM-7KQ3XD`; field agents get a sub-code (`PZM-7KQ3XD-A4`).
  Link `https://mabala-f2d65.web.app/p/CODE` (landing page, install-referrer token). QR = the link (partner portal → Referral code & QR).
- Sign-up: the app's existing referral field and install referrer carry the code/token; the server routes partner codes (`P…`)
  and Growth codes (`SN…`) separately. A typed or scanned code beats a link opened earlier; the latest link within 7 days counts.
- First touch, permanent. Later codes are logged and ignored. Not linked: suspended/exited partner, other country, rotated code past grace,
  the partner's own team or owner (phone/ID), switched-off programme. Shared wallet or device with the partner team → linked for review (no commission until cleared).
- Late code: within 72 hours of sign-up and before the customer's first transaction.
- Records: `partnerAttributions/{uid}` (original, never changed), `partnerCustomers/{uid}` (current), `partnerAttributionChanges`, `partnerSignals`.

## Commission

- Modules: Restaurants (restaurant buyer fees), Restaurant Operations (restaurants' own fees), Logistics (delivery, parcels, courier, rides),
  Automotive (vehicle sales), Real Estate (property). Marketplace and advertising come with territory rights.
- Each fee goes to the partner of the customer who pays it (buyer fees → buyer's partner; seller fees → seller's; the platform's cut of a
  rider's/driver's fare → theirs). The partner must be active with a live subscription, hold the module, and be in the same country.
- One partner share per revenue line: referral beats territory; the territory partner keeps the configured share (default 0); same partner = paid once.
- Same hold, dispute hold, proportional reversal, withholding tax and payout rules as territory commission.
- New streams: `restaurant_ops` (split from restaurant; old schedules pay it at their restaurant rate, so no partner's earnings change),
  `mobility` (trip and carpool fees), `automotive` (vehicle sales, car hire and the car service commission, which also carries a territory stamp). Rides, carpools and vehicle sales earn on the referral basis only (no territory stamp yet).

## Switches (default OFF, per country)

GFCC → Partners → Partner referral programme: link new customers (attribution), pay referral commission (needs attribution),
orphan policy, late-code hours, link window, rotated-code grace. **Nothing links or pays until a Super Admin switches it on for a country.**
Set referral rates in the commission schedule before switching on commission.

## Admin tools

- Partner → "Modules, code & customers": module suspend/reinstate/remove (with history), code rotation (old code works 30 days),
  review queue (clear/unlink), customer moves (portfolio transfer, or correction with evidence; fraud reverses unreleased lines; never reopens paid lines).
- Partner exit (status → exited): codes retired; customers go to the successor from the completed succession case, else follow the orphan policy.

## Not built

- Adding a module to an active partner: it is priced, so it goes through a variation (new quote, invoice, agreement); there is no pro-rata module invoice.
- Territory stamping (location) for rides, carpools and vehicle sales.
- The Business portal pages were type-checked and their server calls are covered by emulator tests, but they were not checked visually (the portal has no demo mode).

## Tests

- Unit: `functions/test/partnerOnboarding.test.ts` (19), updated `franchiseQuote.test.ts`.
- Emulator: `functions/rules-test/partnerOnboarding.integration.test.ts` (22): registration, maker-checker, Country Director scope, activation
  idempotency, attribution precedence and edge cases, a real Zambian sign-up, payer-based referral lines, keep-share, module gating,
  suspension, reversal, dashboard isolation by role, fraud correction, exit.
- Android: `PartnerCodeTest`, `MyPartnerScreenTest` (screenshot).
