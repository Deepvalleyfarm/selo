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

## Application flow

1. **Form:** the form calls `site_api → site_apply`.
   - **No account needed.** Requests are rate-limited (5 a day per IP, 3 a day per email) and have a honeypot field.
   - **Files:** JPG, PNG or PDF, up to 5 MB, checked by their contents.
   - **Stored as:** `franchiseApplications/{id}` with `channel: "website"`, `status: "WEB_RECEIVED"` and `webRef` `SNP-YYYY-XXXXXX`.
   - **Documents:** saved under `partner-applications/{id}/` in Storage (server-written only).
2. **Confirmation email:** sent to the applicant from `admin@selonachipa.com` as "SeloNaChipa Partnership Team", branded, with the reference. A copy goes to `admin@selonachipa.com`.
3. **Review:** back office → Global Franchise Control Centre → Partner applications (filter "From the website").
   - **Approve and email the fees to pay:** sends the success email with the application fee and territory subscription from the fee rule in force, and how to pay (sign in at `/business` with the same phone number).
   - **Reject:** emails the reason.
4. **Sign-in:** when the applicant signs in to the partner portal (or the app's partner screens) with that number, the `WEB_APPROVED` application is linked to their account.
   - It becomes `SUBMITTED`, with a locked quote when the cities are territories.
   - It then follows the normal flow: pay in the portal, checks, approval in principle, agreement, activation.
5. **Activation:** claims `domains/<slug>` (kind business) for the partner. The edge resolver serves territory partners' addresses once business addresses are switched on (Logistics Control Centre → `config/logisticsSubdomains.enabled`) and the Cloudflare Worker is live (cloudflare/merchant-worker/README.md).

## Before it can send email

- **Provider:** back office → Payment, SMS & email providers → an email provider must be active.
- **Sender:** the provider must allow the sender `admin@selonachipa.com`, with the selonachipa.com domain verified at the provider (SPF/DKIM DNS records in Cloudflare).
- **Without a provider:** applications are still received and listed, but no email goes out. The back office shows "Confirmation email: not sent".

## Functions

`site_api` (europe-west1): `site_landing`, `site_apply`, `admin_webApplication_decide`, `admin_webApplication_documents`.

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
