# Growth Network — Territory Partner Acquisition (v7.24)

Buyers, sellers, agents and riders can refer new **Territory Partners**. They earn a cash commission on the platform fees
those partners actually pay. **The programme ships switched off.** A Super Admin can switch it on only after legal,
finance and compliance sign-off is recorded in the back office.

## 1. Audit of what already existed

| Area | Existing behaviour | How this extension uses it |
|---|---|---|
| Growth Network (`growth/*`) | Referral codes per member (`growthProfiles.code`), a wallet (`growthWallets`), an append-only ledger (`growthWalletTx`), a risk register (`growthRisk`) and an audit log (`growthAudit`). Rewards are **closed-loop credits** and are never cash. `configProblems` forbids commission on subscription fees. | Reuses the code, wallet document, ledger, risk register and audit log. Partner referral money goes in separate `tp.{CUR}.*` buckets with ledger rows marked `category: "tp_referral"`, so credit balances are never touched. |
| Partner applications (`franchise/partners.ts`) | Submit → three checks → approve (creates the org, owner membership, subscription and initial invoice) → agreement → activate. | Referral captured at submit. Each stage reports to the referrer. Admins who referred the applicant can't check, approve or activate them. |
| Partner fees (`franchise/admin.ts onFranchisePayment`) | The Lipila callback writes `franchiseLedger/{reference}` with gross, net (excl. VAT), tax and currency. It is idempotent per reference. | The only trigger for commission is a **cleared** payment, after the ledger row is written. Nothing is earned at registration, approval or activation. |
| Payouts (`lipila.disburse`, `escrow.ts` routing) | Prefix-routed disbursement callbacks (`SELO-FPO-`, …). | New prefix `SELO-TPR-` is routed to `onTpPayout`. |
| Refunds | None recorded for partner fees. | New finance callable `admin_franchisePayment_refund` writes a negative franchise-ledger row and reverses commission in proportion. |

**Conflict to resolve:** the Growth Network terms say rewards are credits, not cash, and that subscription fees never
earn. This extension is a **separate, single-level introducer commission**: it is cash, it is paid only on fees the
platform actually collected, and it never pays on a partner's own sales or network. It is kept apart in code, data and
UI, and it stays off until the owners and counsel approve it (§7).

## 2. Rules (defaults, all configurable and versioned)

| Setting | Default |
|---|---|
| Rate | 10% of the **net eligible fee**: excludes VAT, deposits, float, escrow, refunds, waived and uncollected amounts |
| Earning window | 12 months from the first eligible payment after activation |
| Cap | K10,000 per referred partner (per currency; a currency with no cap earns nothing) |
| Holding period | 30 days after the payment clears |
| Attribution | First valid referral, recorded at application; immutable except by an audited Super Admin correction |
| Stacking | None: one referrer per partner, one level only |
| Margin guard | The platform keeps ≥ 80% of each eligible fee after **all** incentives (`incentivesNgwee` on the ledger row) |
| Manual review | Single commissions above K5,000 |
| Minimum payout | K50 |
| Withholding tax | 0% until finance confirms |
| Extra territories | Earn nothing unless a Super Admin approves a genuinely separate acquisition |

The configuration is in `tpConfig/main`, with every version in `tpConfig/main/versions/{n}`. Each commission stores the
config version and the full calculation, so it can be reproduced.

## 3. Lifecycle

Referral stage (shown to the referrer): Registered → Application started → Under verification → Approved → Activated →
Paying, or Not approved, Not eligible, or Window ended.

Commission status: `AWAITING_ACTIVATION` (paid before activation) → `PENDING` or `HELD_REVIEW` → `APPROVED` →
`PAYABLE` → `REQUESTED` → `PAID`. Side states: `WITHHELD`, `DISPUTED`, `REVERSED` (with `partiallyReversed`),
`EXPIRED` and `NOT_ELIGIBLE` (with a reason).

Refund after payout: the amount becomes **debt** on the referrer and is offset against their next commissions when
those mature.

## 4. Data

| Collection | Key | Contents |
|---|---|---|
| `tpReferrals` | partner uid | referrer, category, source, stage, status, signals, window, earned and fees per currency, history |
| `tpCommissions` | payment reference (idempotent) | payment, calculation, status, reversals, debt offset, config version, history |
| `tpPayouts` | auto | uid, currency, amount, withholding, wallet, commission ids, Lipila reference, history |
| `tpReferralCorrections` | auto | audited attribution changes |
| `tpStats/visits` | — | link visit counter (no personal data) |
| `growthWallets.tp.{CUR}` | — | pending, withheld, payable, requested, paid, reversed, debt (minor units) |

All are server-only (deny-all in `firestore.rules`). New composite indexes are in `firestore.indexes.json`.

## 5. Fraud controls

- **Blocked:** self-referral; the same phone number or national ID; a referrer who is a member or owner of the partner organisation (checked again at every payment); an applicant who is already a partner.
- **Held for review:** a shared payout wallet; a commission above the review threshold; a referrer under risk review.
- **Watched only:** a shared device or IP. This is a signal, not proof.
- Admins can't decide on commissions they would receive, or check, approve or activate partners they referred.
- Changing an existing referral needs a Super Admin and a reason. It is impossible after a commission has been paid.

## 6. Where it appears

- **App:** Growth Network → "Refer a Partner" tab, plus a button on Overview. It covers accepting the terms, the code and link, WhatsApp share, stats, each referral's stage and commissions, and withdrawing to mobile money.
- **Partner application (business portal):** a `?tpref=CODE` link pre-fills the code (kept through sign-in). There is also an optional "Referral code" field.
- **Back office:** Growth Network → "Partner referrals", with these tabs:
  - Programme: rules, sign-offs, ENABLE confirmation, version history.
  - Referrals: detail, suspend or reinstate, extra acquisition, record a referral.
  - Review queue: approve, withhold, dispute, reverse.
  - Payouts: finance approval; above K50,000 needs a Super Admin.
  - Refunds.
  - Reports: funnel, money, category, country, territory, CSV, reconcile.
- **Scheduled:** `scheduled_tpReferrals` runs daily at 07:20 Lusaka time. It matures commissions, offsets debt and reconciles every referrer wallet. The result goes in `tpStats/reconcile`, and a warning is logged if anything differs. The earning window is enforced when each payment clears.

## 7. Items needing human review before switching on

1. **Legal:** whether paying cash for introducing a franchisee/partner is permitted under Zambian competition, consumer-protection and any franchise or agency rules, and whether referrers become "agents" of the company.
2. **Pyramid/MLM risk:** it is designed single-level, with no pay for recruitment alone and fee-based only. Counsel should confirm this is enough.
3. **Tax:** withholding tax on commission paid to individuals (ZRA), and whether VAT applies to commission. The rate is 0% until finance confirms.
4. **Growth Network terms:** the published Growth rules say "credits only, never cash". Add a separate partner referral terms document, approved by counsel. The current text is in `TP_TERMS`, version `2026-12-tp-v1`.
5. **Data protection:** referrers see only the partner's first name and initial, their territory and their stage. Confirm this meets the Data Protection Act 2021.
6. **Mobile money payouts:** Lipila payout limits, and any Bank of Zambia rules on paying many individuals.
7. **Other countries:** a country must be switched on separately, with its own cap currency. Each needs local review.

## 8. Assumption register

| # | Assumption | Default taken | Owner |
|---|---|---|---|
| A1 | "Net eligible fee" means the invoice net (excl. VAT) actually received | `franchiseLedger.netNgwee` | Finance |
| A2 | Initial, renewal, territory-access and service fees are eligible; deposits and float never are | as stated | Finance |
| A3 | The window starts at the first eligible payment after activation; payments before activation wait | as stated | Product |
| A4 | Payments in a currency without a configured cap earn nothing (no FX conversion) | ZMW cap only | Finance |
| A5 | Referral codes are the existing Growth codes | reused | Product |
| A6 | Buyers don't need ID verification to earn (configurable) | `requireKyc: false` | Compliance |
| A7 | Payouts go to the member's registered payout wallet, or their login number | as stated | Finance |
| A8 | Partial refunds reverse commission in proportion to the net refunded | as stated | Finance |
| A9 | Other incentives on a fee are reported on the ledger row as `incentivesNgwee` | 0 if absent | Finance |
| A10 | Referrers see no partner KYC or financial detail beyond fees paid and their own commission | as stated | Compliance |

## 9. Tests and reconciliation

- Unit: `functions/test/tpReferral.test.ts` (17). Emulator: `functions/rules-test/tpReferral.integration.test.ts` (27, scenarios A–L).
- Regression: `growth.integration.test.ts` and `partners.integration.test.ts`. 80/80 emulator tests and 645/645 unit tests pass.
- Reconciliation: `admin_tpReferral_reconcile` rebuilds each referrer's buckets from commissions and payouts and compares them with the wallet. The emulator suite ends with zero differences across all scenarios, including refund-after-payout debt.

## 10. Deploy (programme stays off)

```bash
cd ~/selo && firebase deploy --only functions:selonachipa,firestore:rules,firestore:indexes,hosting:backoffice --project mabala-f2d65
```

To switch on later: Back office → Growth Network → Partner referrals → Programme. Tick the three sign-offs, add the
approval note, tick "Programme on", save, and type ENABLE. You must be signed in as a Super Admin.

## 11. Rollback

- **Stop new commissions without deploying:** untick "Programme on" and save. Payments then record `NOT_ELIGIBLE / programme_off`. Earned commissions keep maturing and can still be paid, or withheld one by one.
- **Stop payouts:** finance stops approving them. Requests stay in `REQUESTED` and nothing leaves Lipila.
- **Code rollback:** redeploy the previous commit. The franchise payment hook is wrapped in try/catch, so partner payments never depend on this feature. The `tp*` collections are additive and can be left in place.
