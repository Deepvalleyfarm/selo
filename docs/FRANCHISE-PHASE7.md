# Franchise Network — Phase 7: Controlled Succession and Platform Takeover

Follows Phases 5–6 (docs/FRANCHISE-PHASE5-6.md).
- Server: `functions/src/franchise/succession.ts` and `successionModel.ts` (pure rules).
- Back office: **Global Franchise Control Centre → Succession & takeover** (`backoffice/src/pages/franchise/Succession.tsx`).

## The rule
A territory run by a partner or temporary operator changes hands **only through a succession case**. `admin_territory_assign` now refuses to reassign such a territory, or any territory with an open case; it can still hand a platform-managed territory to its first partner. Activating a new partner never takes a territory another operator runs; that territory waits for its case.

## The six stages (spec §6.2)
| Stage | Who | What happens |
|---|---|---|
| 1. Trigger | Super Admin, or automatic | Opens a case for one or more territories with the same current operator. Covers all 11 spec reasons, plus "appoint a partner to a platform-managed territory". The reason and document references are recorded. A snapshot is captured automatically: subscription status, 90-day performance, active orders and deliveries, deliveries not yet settled, open disputes, the outgoing partner's earnings and open payouts, subscription money owed, and support cover. **An expired or terminated subscription opens a case automatically** (daily job). |
| 2. Risk & continuity | Operations, compliance or Super Admin (global only) | Recounts from live records and records assessment notes; risk is low, medium or high, with reasons. |
| 3. Successor assessment | Operations, compliance or Super Admin | Assesses each candidate organisation on the 9 criteria (pass, fail or pending, with a note). A permanent successor must pass KYC, financial, operational, experience, staffing, compliance and history. A temporary operator must pass KYC, operational and compliance. Subscription and agreement are checked again at handover. The outgoing partner can't be its own successor. |
| 4. Central decision | Super Admin | One of five outcomes: new partner, existing partner, temporary operator, direct platform takeover, or central supervision while a successor is sought. A successor must have passed stage 3. **No successor gets authority before stage 5.** |
| 5. Handover approval | Super Admin | The server checks: successor active, agreement accepted for every territory, subscription paid or a recorded payment arrangement, effective date and time, handover plan, and confirmed obligations. The commission cut-off is the effective time. The new assignment is written with fromMs set to the effective time, and the old one ends at the same moment. |
| 6. Effective succession | Scheduled job (every 5 minutes), or immediately when the time has passed | Switches the territory's operator and operating mode, notifies both sides and records the financial position at the cut-off. Idempotent. |

A case can be **cancelled** until it takes effect. The scheduled assignment is marked cancelled (kept for the record), and the current operator continues as if nothing happened.

## Exact cut-off
Operating access, the commission engine's choice of operator and the partner's territory list all read the **assignment in force at that moment** (`assignmentInForce`), not the territory's pointer. A handover approved for 08:00 therefore cuts off at exactly 08:00, whenever the job next runs:
- revenue at 07:59 earns for the former partner;
- revenue at 08:00 or later earns for the successor under the schedule in force then;
- under platform takeover, revenue earns no partner commission.

## Assignment history (§6.4)
Each handover adds a new `territoryAssignments` record. Nothing is overwritten. The new record holds: territory, previous partner and operator type, new partner, operator type, effective from and to, succession case, reason, approving Super Admin, agreement, subscription and its status, payment arrangement, commission schedule version, handover notes, evidence and timestamps. The previous record only gains its end time and who ended it.

## Platform takeover and central supervision (§6.3)
- Both outcomes make the territory platform-managed (`operatingMode: platform`). The territory stays active and fully operational under central teams.
- Central supervision also sets `centralSupervision.seekingSuccessor` (counted on the tab).
- A partner can be appointed later through a new case using the "appoint a partner" trigger.

## Access separation (§6.5–6.7)
- Records carry who operated when they happened: `franchiseRevenueEvents.operatorOrgId` and `franchiseCommissions.orgId`. A partner sees only its own:
  - the successor never sees the predecessor's performance or statements, and the former partner never sees the successor's;
  - `partner_overview` performance now filters on this.
- Partner organisation status (`admin_partnerOrg_setStatus`, Super Admin): active, suspended or exited.
  - **Exited** keeps read-only access to its own earnings, statements, agreements and subscription, and can still request payout of commission it earned.
  - **Suspended** has no access.
  - **Reactivation** restores only the organisation's own history, never a territory another operator now runs.
  - Operating access now also requires the organisation to be active.
- Nothing is duplicated or rewritten: users, merchants, riders, couriers, orders, parcels, escrow, revenue and commission lines keep their ids, owners and amounts. Active orders and disputes are untouched (tested).

## Money (§6.8)
- Commission the outgoing partner earned before the cut-off stays theirs. It goes through holds, approvals and payout as usual.
- The case records earned, reversed, pending, held, approved and paid amounts up to the cut-off, and confirms that no lines were created after it.
- Subscription fees are **not refunded or forfeited automatically**. The case shows what is owed, with the note "apply the signed agreement".

## Tested
| Suite | Tests | Result |
|---|---|---|
| `test/successionModel.test.ts` (triggers, outcomes, suitability, risk, handover checks, assignment in force, visibility) | 12 | pass |
| `rules-test/succession.integration.test.ts` (acceptance tests 21–40, end to end on the emulator) | 21 | pass |
| Full unit suite | 543 | pass |
| Full emulator suite (33 files) | 357 | pass |

Acceptance tests covered:
- 21 triggers;
- 22 case record, evidence and snapshot;
- 23 suitability;
- 24–25 decisions (new or existing partner);
- 26 temporary operator;
- 27–28 direct takeover; the territory stays operational;
- 29–30 access starts and ends exactly at the cut-off;
- 31 attribution unchanged;
- 32 no duplicate accounts;
- 33–34 statements separated both ways;
- 35–36 reactivation restores only history, never the reassigned territory;
- 37 commission cut-off;
- 38 active orders and disputes survive;
- 39 platform-managed revenue;
- 40 history and audit log for every stage.

Plus: cancellation, central supervision, the automatic case on expiry, and refusal of direct reassignment.

Back office: the build passes. In demo mode, the case list and case drawer render with no console errors. While checking, I fixed a shared table warning (duplicate column keys).

## What is not automated (deliberately)
- The handover plan, obligations and any refund or set-off of subscription fees are Super Admin decisions recorded on the case, made under the signed agreement. The system never moves money because of a handover.
- Counting continuity scans up to 2,000 live orders and 2,000 live parcels. Above that, the counts are a lower bound.
