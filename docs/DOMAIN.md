# selonachipa.com — domain setup

SeloNaChipa's public address is **https://selonachipa.com**. The code now uses it for every link it creates: product share
links (`/l/…`), web checkout (`/buy/…`), parcel tracking (`/t/…`), trip and SOS pages (`/r/…`, `/s/…`), rider ID checks
(`/v/…`), receipts, Growth Network (`/g/…`) and partner referral links (`/p/…`), the Territory Partner business link, the
open API (`/api/v1`), the developer, business and merchant portals, and the legal pages (`/legal/…`).
Restaurants and business organisations get `https://<name>.selonachipa.com`.

The old address **mabala-f2d65.web.app keeps working forever** (it is Firebase's own), so links already sent by SMS,
WhatsApp or printed on QR codes never break. The Android app opens links on both hosts.

Email stays on Hostinger: the MX, SPF, DMARC, DKIM and autodiscover records below must be kept exactly.

## Order of steps

Do 1–4 before deploying, so new links never point at an address that doesn't answer yet.

### 1. Move the DNS to Cloudflare (free plan)
Restaurant and business subdomains need a wildcard served by a Cloudflare Worker, which needs the domain's DNS on Cloudflare.
1. Cloudflare → Add a site → `selonachipa.com` → Free. Cloudflare imports the current records.
2. Check these were imported (from Hostinger), and set every **CNAME** among them to **DNS only (grey cloud)** — a proxied
   DKIM or autodiscover record breaks email:

   | Type | Name | Content | Notes |
   |---|---|---|---|
   | MX | @ | mx1.hostinger.com | priority 5 |
   | MX | @ | mx2.hostinger.com | priority 10 |
   | TXT | @ | `v=spf1 include:_spf.mail.hostinger.com ~all` | |
   | TXT | _dmarc | `v=DMARC1; p=none` | |
   | CNAME | hostingermail-a._domainkey | hostingermail-a.dkim.mail.hostinger.com | DNS only |
   | CNAME | hostingermail-b._domainkey | hostingermail-b.dkim.mail.hostinger.com | DNS only |
   | CNAME | hostingermail-c._domainkey | hostingermail-c.dkim.mail.hostinger.com | DNS only |
   | CNAME | autodiscover | autodiscover.mail.hostinger.com | DNS only |
   | CNAME | autoconfig | autoconfig.mail.hostinger.com | DNS only |

3. **Delete** `A @ 2.57.91.91` (Hostinger's website) and `CNAME www → selonachipa.com`: step 2 replaces them.
   (Only keep them if you run a separate Hostinger website — then the platform can't use the bare domain.)
4. Hostinger → Domains → selonachipa.com → Nameservers → *Change* → enter the two nameservers Cloudflare shows. Wait until
   Cloudflare says the site is active (minutes to a few hours).

### 2. Connect the main site to Firebase Hosting
1. Firebase console → project mabala-f2d65 → Hosting → the site → **Add custom domain** → `selonachipa.com`.
2. Firebase shows a **TXT** record (ownership) and the **A** record(s) to add. Add them in Cloudflare exactly as shown,
   **DNS only (grey cloud)** — Firebase issues its own certificate.
3. Add custom domain `www.selonachipa.com` too, choosing **Redirect to selonachipa.com**, and add the record it shows
   (DNS only). Firebase's certificate can take up to 24 h; the old address works meanwhile.

### 3. Restaurant and business subdomains
Follow `cloudflare/merchant-worker/README.md`: wildcard `*` record (proxied), Full (strict) SSL, the shared
`MERCHANT_EDGE_SECRET` in Google Secret Manager and Cloudflare, then `npx wrangler deploy`. Then switch on automatic restaurant
addresses / business addresses in the back office. `www` is reserved and redirects to the main site.

### 4. Firebase and Google settings
- Firebase console → Authentication → Settings → **Authorized domains** → add `selonachipa.com`.
- Google Cloud console → APIs & Services → Credentials: if the web API key or the Maps JavaScript key has HTTP referrer
  restrictions, add `https://selonachipa.com/*` and `https://*.selonachipa.com/*`.

### 5. Deploy
`TRACKING_BASE_URL` (functions/.env.mabala-f2d65) is now `https://selonachipa.com/t/`; deploying makes every new link use
the domain. Install the new APK for App Links on selonachipa.com.

### Check
- https://selonachipa.com opens the platform; https://www.selonachipa.com redirects to it.
- https://selonachipa.com/.well-known/assetlinks.json returns the app's fingerprints (App Links).
- A shared product link opens https://selonachipa.com/l/… ; tapping it on a phone with the app opens the app.
- Email to and from @selonachipa.com still works.
