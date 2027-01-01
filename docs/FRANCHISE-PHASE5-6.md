# Franchise Network — Phases 5 and 6, and the recommendations

Follows Franchise Phases 3–4 (docs/FRANCHISE-PHASE3-4.md). Server: `functions/src/franchise/partners.ts`, `commissions.ts`, `partnerModel.ts`.

## Recommendations implemented
| # | Recommendation | What was built |
|---|---|---|
| 1 | Deploy | Functions, Firestore rules and indexes, and the back office (includes the Business portal) are deployed with this change. |
| 2 | Zambia VAT 16.5% from 1 January 2027 (16% before), added on top | A **"Use recommended Zambia VAT (16.5%, added on top)"** button under Countries & tax fills the form. A Super Admin must still press Save, after the tax adviser confirms. Nothing is set in production automatically. |
| 3 | Starting fee rule | A **"Use recommended starting rule"** button under Fee rules fills S K15,000 · M K30,000 · L K60,000 · XL K150,000, 10% off 3+ territories, 5% off renewals. A Super Admin reviews it and presses Save. A territory inside a larger territory held by the same partner is set to "Included in the parent's fee" on that territory. The pilot partner's price goes in as a negotiated fee, with a reason, at approval. |
| 4 | Lipila mobile money only | Subscriptions and commission payouts both use Lipila. Payout references are `SELO-FPO-…` and go through the existing webhook. |
| 5 | Name: "Territory Partner" | The organisation kind is `territory_partner`, and every label was renamed. |
| 6 | Agreement approved by counsel; pilot only on a draft | A template moves draft → pending legal review (text locked) → approved by counsel (name, firm and date recorded). While it is still pending review, it can be issued only to the number of pilot partners set (default **1**). The agreement is then marked "PENDING LEGAL REVIEW — pilot" and includes the refund promise. I wrote no legal text: new templates start as an outline with "[Counsel to draft …]" placeholders, and those block submission. |
| 7 | Partners log in through the Business portal | The Business portal (/business) has a Territory Partner section: apply, track the application, and open the partner workspace. |
| 8 | Application form, Super Admin approval and interim create | The full application flow is built. A Super Admin can also use **Create partner organisation (interim)**. Either way, the partner can't operate until its agreement is accepted and its subscription is paid. |
| 9 | Parent override, 10% | Paid from SeloNaChipa's share. It never comes out of the subordinate partner's share, and only from platform revenue, never from recruiting. |
| 10 | Partner share 20% | 20% per revenue stream, only while the partner has operating access. Set with **"Use recommended schedule"** (Super Admin click). |
| 13 | Flaky logistics tests | Root cause: `tariffs.integration` rewrites the global `platformConfig/default` (prices) while the other suites run in parallel, so price-dependent checks elsewhere could flip. It now runs on its own after all the other suites (Vitest projects with `groupOrder`). The postpaid over-credit check no longer depends on prices. |

**Still yours to decide:** 11, the next country (Malawi or Zimbabwe), and 12, whether Lipila and Beem cover that country.

## Phase 5 — partner onboarding and portal
- **Territory publishing:** a territory can be opened for applications, with or without showing the indicative fee.
- **Application:**
  - The applicant fills in identity, business, PACRA/TPIN and an operating plan of at least 50 characters, plus staffing.
  - KYC photos go to `kyc/{uid}/…`. The server refuses document paths from another account.
  - Submitting **reserves** exclusive territories for 14 days (adjustable). A second applicant can't take a held territory. The application gives no operating rights.
- **Review:**
  - Compliance verifies identity and business; operations assesses suitability.
  - Staff can ask the applicant for more information, and the applicant answers in the portal.
  - A Super Admin approves in principle only when all three checks are verified. Approval creates:
    - the organisation (onboarding);
    - the owner's membership;
    - the subscription invoice (VAT applied per country);
    - the agreement, rendered with Schedule A (subscription) and Schedule B (commission).
- **Electronic acceptance (owner only):**
  - The owner must have signed in within the last 30 minutes.
  - They tick the confirmation and type their verified full name.
  - The server checks the agreement's fingerprint (sha-256) and stores create-only evidence: name, time, IP, browser, identity check reference and fingerprint.
  - Agreements are never edited. A material change is a **variation** that the partner accepts, and the original is marked superseded.
- **Activation (Super Admin):**
  - Needs the accepted agreement, all checks verified, and the first invoice paid, or a recorded payment arrangement.
  - Assigns the territories, makes the organisation active and the agreement ACTIVE, and releases the hold.
  - Operating access also needs an accepted or active agreement covering the territory (`partnerOperatingAccess`).
- **Partner workspace:** overview, agreement, subscription, earnings, team and support contacts.
  - Roles: owner, manager, finance, support, field agent.
  - Nobody can grant a role at or above their own, more permissions than they have, or territories they don't hold.
  - Support contact changes wait for SeloNaChipa approval.
  - The payout wallet can be changed only by a Super Admin, and the partner is notified when it changes.

## Phase 6 — commissions
- **Source:** every new `platformRevenue` record is stamped with its territory, located from the order's pickup or branch, the parcel's pickup, or the promoting seller's shop. The stamp is a separate record (`franchiseRevenueEvents`) and **the revenue record itself is never changed**.
- **Earnings:** the operating partner earns its stream rate of qualifying revenue. The parent territory's partner, when it is a different partner, earns the override.
- **What never earns:** buyer fees beyond platform revenue, subscriptions, rider bonuses (a platform cost) and pass-through insurance.
- **Hold period:** lines stay pending for 14 days. A dispute moves them to held; closing the dispute releases them.
- **Reversals:** a refund or cancellation reverses lines proportionately, never more than was earned. A line that was already paid is clawed back from future earnings.
- A daily job (06:55 Lusaka) approves pending lines that are past their hold period.
- **Payouts:**
  - Owner or finance requests a payout of withdrawable earnings, above the minimum.
  - The money goes only to the registered wallet, with withholding tax per the schedule. One payout can be open at a time.
  - Finance approves and Lipila disburses the net amount. Payouts above K50,000 need a Super Admin.
  - The callback is idempotent; a failed transfer can be resent.
- **Statements:** monthly statements (CSV for roles with export) for partners and for finance.
- **Reconciliation:** rebuilds every partner's balances from commission lines and payouts alone, independent of the subscription ledger.

## Tested
| Suite | Tests | Result |
|---|---|---|
| `test/partnerModel.test.ts` (roles, templates, schedules, streams, lines, override, reversal, territory resolution) | 17 | pass |
| `rules-test/partners.integration.test.ts` (acceptance tests 53–63, end to end on the emulator) | 24 | pass |
| `rules-test/franchise.integration.test.ts` (Phase 4, updated for the agreement requirement) | 15 | pass |
| Full unit suite | 531 | pass |
| Full emulator suite (32 files, tariffs isolated) | 336 | pass |

Back office: the build passes. The new tabs were exercised in demo mode with no console errors:
- Partner applications
- Partners
- Agreements
- Commissions & payouts
- the fee and VAT presets

The Business portal's partner screens type-check and build. They can't run in demo mode because the portal needs the live backend, so they were not clicked through.

The emulator run found and fixed one real bug: activation assigned territories before the organisation was active, and `assignTerritory` refused that.

## After deploy: Super Admin steps
1. Countries & tax → Zambia → after the tax adviser confirms, **Use recommended Zambia VAT** → Save.
2. Fee rules → **Use recommended starting rule** → review → Save.
3. Commissions & payouts → **Use recommended schedule**.
4. Agreements → New template → have counsel write each section → Send for legal review. That allows one pilot partner until you record counsel's approval.
5. Territories → open the territories for applications.

Nothing here makes a claim about legal enforceability. The 24-month non-solicitation provision is a required heading for counsel to draft; I wrote none of its text.
