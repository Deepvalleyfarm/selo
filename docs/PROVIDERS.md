# Payment & SMS providers (switch without code)

Back office → System → **Payment & SMS providers** (Super Admin changes; operations and finance view and test).

## Model
- Each service — **Payments** (mobile money collections, payouts, status checks, wallet-name lookups) and **SMS**
  (all texts, including sign-up codes) — can have any number of providers saved.
- **Exactly one is active** per service; one other can be the **backup**. The provider configured in deployment
  settings (Lipila / Beem) is listed too and is the default.
- **Failover:** SMS and *collections* move to the backup automatically when the active provider is unreachable,
  returns 5xx / 429 or rejects the credentials (switch off per service). A duplicate approval from a retried
  collection is refunded automatically. **Payouts never fail over automatically** (no double payouts): they stay
  pending for reconciliation; switch the active provider here.
- Status checks always go to the provider that took the transaction (`railsTx/{reference}`), so a switch never
  loses track of money already moving. Webhooks keep working for disabled providers for the same reason.
- Health per provider (successes, failures, last error) is shown on the page.

## Adding a provider (e.g. Jabu Wallet)
1. **+ Payment API (e.g. Jabu Wallet)** — a template opens. Fill:
   - credentials: `apiKey`, `apiSecret`, `webhookSecret` (+ any other secret by name, used as `{{secret.NAME}}`);
     write-only, encrypted with the Secret Manager key, only a masked hint is ever shown;
   - `baseUrl`, `auth` (`bearer` · `basic` · `header` with `header` + `value`), `msisdnFormat` (`260` · `0` · `+260` · `local`),
     `amountUnit` (`kwacha` · `ngwee`), `variables` (merchant account / wallet IDs → `{{var.walletId}}`);
   - `ops.collect`, `ops.disburse`, `ops.status`, `ops.lookup`: method, path, JSON body template and where to read the
     answer (`statusPath`, `idPath`, `messagePath`, `namePath`);
   - `statusMap.success` / `statusMap.failed`: the provider's words for paid / failed (anything else = pending);
   - `webhook`: where the reference / status / id / amount are in their callback, and the signature check
     (`none` · `hmac_sha256_hex` · `hmac_sha256_base64` · `standard`) with its header.
2. **Copy** the webhook URL and register it in the provider's dashboard.
3. **Test**: *Preview request* (nothing sent), *Name lookup*, *K1 test collection* to your own phone.
4. In **Payments**, choose it as **Active** (and the old one as **Backup**), give a reason, **Save**. New requests use it
   immediately — no deploy.

SMS works the same way (**+ SMS API**: `ops.send` with `{{to}}`, `{{message}}`, `{{senderId}}`, and an optional
`okPath` / `okValues` success check), or **+ Beem account** for a second Beem account / sender ID.

Every change is in the audit log with who, when, before/after (never secrets) and the reason.

Code: `functions/src/rails/` (`rails-core.ts` rules, `store.ts`, `payments.ts`, `sms.ts`, `admin.ts`);
`lipila.ts` exports the rail as `lipila` / `payments`, so existing features needed no change.
