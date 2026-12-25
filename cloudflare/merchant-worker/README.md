# Restaurant headquarters subdomains (Cloudflare)

Every approved restaurant gets `https://<name>.selonachipa.com`, and so can an active business (corporate or courier) organisation once business addresses are switched on in the Logistics Control Centre. One wildcard DNS record and this Worker serve all of
them; approving a restaurant in the back office claims the name in the `domains` registry, with no DNS change.

## One-time setup (selonachipa.com is registered — see docs/DOMAIN.md for the full DNS move, main site and email records)

1. Register `selonachipa.com` and add it to Cloudflare (free plan). Point the registrar's nameservers to Cloudflare.
2. In Cloudflare DNS add a proxied (orange-cloud) record: `*` → `AAAA 100::` (a placeholder; the Worker answers every request).
   Universal SSL covers `selonachipa.com` and `*.selonachipa.com` automatically. Set SSL/TLS to **Full (strict)** and turn on **Always Use HTTPS**.
3. Create the shared secret (any long random string) in BOTH places, same value:
   - Google: `printf '%s' "<value>" | gcloud secrets create MERCHANT_EDGE_SECRET --project mabala-f2d65 --data-file=-`
   - Cloudflare: `cd cloudflare/merchant-worker && npx wrangler secret put MERCHANT_EDGE_SECRET`
4. Tell Claude the secret exists, so `merchant_edge` is redeployed with it bound.
5. Deploy the Worker: `npx wrangler deploy` (routes in `wrangler.toml`).

## Verify before turning on automatic provisioning

- `https://<approved-name>.selonachipa.com` opens the headquarters page.
- `https://nobody-here.selonachipa.com` shows "This restaurant address isn't active" (404).
- A renamed restaurant's old address returns 301 to the new one.
- `curl -H "x-selo-host: x.selonachipa.com" https://mabala-f2d65.web.app/edge/merchant` returns 401 (unsigned requests are refused).

There are no per-restaurant DNS records, so there is nothing to leave dangling when a restaurant leaves.
