# selonachipa.com: partner landing page, applications and logins

## Pages

| Address | What it is |
|---|---|
| `/` | Public landing page (backoffice/index.html, src/site): Territory Partner one-pager content, Africa map, application form |
| `/admin` (and every back office page) | Back office (backoffice/admin.html); Overview moved from `/` to `/admin` |
| `/business` | Partner portal (and corporate/courier accounts): partners and their staff sign in with their SeloNaChipa number and PIN |
| `https://<partner>.selonachipa.com` | A partner's own address, claimed at activation; opens that partner's workspace |

Hosting: `index.html` serves `/`; the catch-all rewrite now goes to `/admin.html`.

## Africa map

Shapes come from Natural Earth (public domain), via world-atlas `countries-50m.json`, projected once into
`src/site/africa.json`.

| Colour | Meaning |
|---|---|
| Red `#CC0023` | Countries operating on SeloNaChipa (`countries/{code}.operatingStatus` pilot or active, plus Zambia) |
| Pink | Configured countries being set up |
| Grey | Everything else |

## Onboarding flow (simplified)

Partners apply on selonachipa.com, or a **Super Admin registers them** in the back office (Partner applications → Register partner, same details and documents). Then:

1. **Review** (`WEB_RECEIVED`). Open the application, open each document and mark it **Verified** or **Not acceptable** (with a note). The ID is always required; the company registration when one was submitted.
2. **Approve** (`WEB_APPROVED`). Tick **all or some of the business modules applied for** and the **territories** (cities applied for are starred; only published territories not run by another partner can be ticked). "Show the fees" prices the selection from the fee rule in force. **Approve and email the payment link**:
   - locks the quote (application fee + territory subscription for the approved territories and modules);
   - emails the branded approval: what was approved, what wasn't, the fees, and a **personal payment link** (`selonachipa.com/?pay=SNP-…&t=…`, valid 30 days; "Email a new payment link" replaces it).
   - A selection the fee rule prices at 0 is refused: set the fees first.
3. **Payment** (`WEB_PAID`):
   - **By the link:** the applicant enters their mobile money number and approves the prompt (Lipila, reference `SELO-WAP-…`).
   - **Manually:** a **Super Admin** records a payment made another way (bank transfer, cash, cheque, company mobile money line), full amount only, with the receipt or bank reference.
4. **Setup and welcome** (`WEB_ACTIVATED`), automatic once paid:
   - **Account:** a new SeloNaChipa account with a **temporary PIN**, or their existing account if the number is already registered. An existing account's PIN is never changed or emailed.
   - **Partner records:** the partner organisation (owner = the applicant), the subscription with its first invoice paid, the application fee in the franchise ledger, the territories assigned, the approved business modules and referral code, and their own web address.
   - **Agreement:** the newest **approved** agreement template for the country is issued, for acceptance in the dashboard. With no approved template, issue one from Agreements; the partner can't operate until an agreement is accepted.
   - **Welcome email:** application successful, payment received (amount, reference, date), the dashboard address `selonachipa.com/business`, their phone number as login, and the temporary PIN (or "your existing PIN"). The Partnership Team gets a copy without the PIN.
   - If a step fails, the application stays `WEB_PAID` with the error shown; **Finish setting up** continues where it stopped (nothing is created twice).
   - **Onboarding pack** (PDF, SeloNaChipa branding and Partnership Team contacts) attached to the welcome email and downloadable from the partner dashboard Overview and from the back office. It is personalised with the partner's territories, modules, dashboard address and referral code. It covers: the first-days checklist, signing in, configuring support, configuring staff (roles), onboarding buyers, sellers, agents and drivers (and restaurants, dealers or property sellers for those modules) with the referral code, managing customers, and earnings, payouts and subscription.
5. **First sign-in**: the temporary PIN works only on the partner dashboard (`/business`), only to choose their own 5-digit PIN, and expires after 14 days. "Send the welcome email again" issues a new temporary PIN if they haven't set their own yet.

**Partners screen → Approved partners: payments** lists every approved partner as **Awaiting payment** or **Paid** (with "Paid · setting up" while the setup runs). From there:
- **Anyone who reviews applications:** email a new payment link.
- **A Super Admin:** send a mobile money payment request to the partner's phone, record a payment made another way, finish an interrupted setup, re-send the login details and pack, or download the pack.

Applications made in the app (the older full flow with checks, approval in principle and activation) are unchanged.

A second payment for an already-paid application is recorded as a duplicate and logged for a manual refund.

## Before it can send email

- **Provider:** back office → Payment, SMS & email providers → an email provider must be active.
- **Sender:** the provider must allow the sender `admin@selonachipa.com`, with the selonachipa.com domain verified at the provider (SPF/DKIM DNS records in Cloudflare).
- **Without a provider:** applications are still received and listed, but no email goes out. The back office shows "Confirmation email: not sent".

## Functions

`site_api` (europe-west1): `site_landing`, `site_apply`, `site_pay_info`, `site_pay_start`, `admin_webApplication_options`, `admin_webApplication_verifyDoc`, `admin_webApplication_quote`, `admin_webApplication_decide`, `admin_webApplication_resendPaymentLink`, `admin_webApplication_recordPayment`, `admin_webApplication_activate`, `admin_webApplication_resendWelcome`, `admin_webApplication_register`, `admin_webApplication_documents`. Lipila callbacks for `SELO-WAP-` are routed in `escrow.ts`.

## After approval: partners manage their own customers

An active partner's portal (`/business` or their own address), page **My customers**:

- **Who appears:** everyone who joined with the partner's referral code, link or QR code (app sign-up), filed as Buyers, Sellers, Riders & drivers, Restaurants or Agents.
- **What it shows:** each customer's live verification and account status. Names and masked numbers only; nothing can be exported.
- **Opening a customer** shows:
  - their verification;
  - their ID with the number masked, and their documents. Owner and manager only; links last 15 minutes and every view is audited.
  - the commission earned from them;
  - the actions allowed:

| Who | Can |
|---|---|
| Owner, manager | Approve verification, reject (with reason), ask for documents, suspend (with reason), reactivate an account they suspended |
| Support | Ask for documents |
| Field agent | See the customers they signed up |
| Finance | Counts only |

Limits:

- **Country switch:** off by default. Back office → Partner referral programme → "Partners manage their customers (KYC, suspend)", Super Admin only, needs attribution on.
- **Operating access:** an active subscription and agreement for at least one territory.
- **Business modules:**
  - Riders and drivers need **Logistics**.
  - Restaurants need **Restaurants**.
  - Buyers, sellers and agents come with the territory.
- **SeloNaChipa stays in charge:**
  - A partner never overrides a SeloNaChipa compliance decision, and never reactivates an account SeloNaChipa suspended.
  - Every partner decision is recorded in `kycQueue` (`decidedByPartnerOrgId`) and the audit log, and compliance can always change it.

**Earnings** shows, for the last 30 days and in each monthly statement:
- the platform revenue from the partner's territories and customers;
- the partner's share (territory and referral commission at the rates in the commission schedule);
- SeloNaChipa's share.

Functions (via `site_api`, europe-west1): `partner_manage_detail`, `partner_manage_kyc`, `partner_manage_account`. The list is the existing `partner_customers`.
