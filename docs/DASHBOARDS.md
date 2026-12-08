# Dashboards

## Back office Overview and Reports (server-side)

Code: `functions/src/dashboard/rules.ts` (pure, unit-tested in `test/dashboard.test.ts`) and `functions/src/dashboard/admin.ts`.
The pages no longer read whole collections in the browser.

- **Overview** (`admin_dashboard`, any admin role except area-limited admins): a window of today, 7, 30 or 90 days and an
  optional country.
  - **Figures:**
    - sales and escrow held, per currency (never added across currencies; documents without a currency are kwacha);
    - paid orders, including restaurant orders;
    - parcels, split into business and inter-town;
    - delivery success rate;
    - riders online;
    - work queues: payout retries and escalations, KYC, disputes, logistics accounts and claims, Social Fund claims.
  - **Chart and lists:**
    - a gap-free daily chart in Lusaka days;
    - orders by state;
    - every configured country with its activity;
    - the payout retry queue and the KYC queue.
  - **Limits:** it refreshes every minute. It reads at most 20,000 orders and 20,000 parcels in the window, and says so when it hits the cap.
- **Reports** (`admin_reportRows`, finance, operations, analyst, compliance): CSV exports built on the server for 7, 30 or 90 days and an
  optional country. The exports are:
  - orders (with country and currency);
  - parcels (fees, contract saving, return and recurring links);
  - business shipments;
  - logistics claims;
  - rider performance;
  - Social Fund statement.

  Amounts are in minor units of each row's currency. Each export holds up to 10,000 rows.
- **Specialist dashboards** keep their own pages:
  - restaurants;
  - Growth Network;
  - franchise and commissions;
  - the consolidated multi-currency report;
  - logistics (Control Centre: accounts, postpaid, contracts, claims, inter-town);
  - demand.

## App dashboards

Seller, agent and rider screens show money in the account's own currency (`Fees.currency`, set from the profile at
sign-in):
- balance cards: "ZMW 1,234.00", "KES …";
- rider earnings, the earnings chart axis, and statement PDFs and totals;
- Social Fund claim amounts and the weekly target;
- seller listing CSV exports and price editing (the currency's own decimals).
