/**
 * SeloNaChipa standard Territorial Franchise and Platform Operating Agreement — DRAFT for counsel.
 *
 * A Super Admin can start a template from this text ("Start from the standard draft"). It is still only a draft:
 * it must go through "Send for legal review" and counsel's recorded approval like any other template, and nothing in
 * it is claimed to be legally enforceable. Text in [square brackets] is for counsel or the Super Admin to complete.
 *
 * Sections are numbered by renderAgreement (1., 2., …), so clause numbers inside each body match its position.
 * Schedules A (subscription) and B (commission) are rendered from live records when an agreement is issued.
 */
import type { TemplateSection } from "./partnerModel";

export const STANDARD_AGREEMENT_TITLE = "Territorial Franchise and Platform Operating Agreement";
export const STANDARD_AGREEMENT_NOTE = "DRAFT FOR REVIEW BY QUALIFIED COUNSEL. Not to be relied on as legally enforceable until counsel has reviewed and approved it.";

export const STANDARD_AGREEMENT_SECTIONS: TemplateSection[] = [
  { heading: "Parties, recitals and definitions", provisions: [], body: `This Agreement is made between [SeloNaChipa legal entity name], a company incorporated in [Zambia] under registration number [PACRA number], with its registered office at [address] ("SeloNaChipa"), and the partner named above ("the Partner"). SeloNaChipa and the Partner are each a "Party" and together the "Parties".

Recitals
(A) SeloNaChipa owns and operates the SeloNaChipa platform, a mobile and web marketplace for goods, restaurants, delivery, parcels, courier and advertising services ("the Platform").
(B) SeloNaChipa wishes to grow the Platform in defined geographic areas through local operators. Each operator recruits, onboards and supports users on SeloNaChipa's behalf.
(C) The Partner has applied to operate one or more such areas and has passed SeloNaChipa's identity, business and suitability checks.
(D) The Parties wish to record the limited, time-bound operating and commission rights SeloNaChipa grants to the Partner, and the obligations that come with them.

1.1 Definitions. In this Agreement:
"Activation Date" means the date SeloNaChipa activates the Partner under clause 4.6.
"Authorised Operating Period" means any period in which the Partner has Operating Access to a Territory.
"Business Day" means a day other than a Saturday, Sunday or public holiday in the country of operation.
"Commission Schedule" means the schedule of commission rates and payout terms in force for the country of operation, as set out in Schedule B and replaced from time to time under clause 6.9.
"Cut-off Time" means the exact date and time at which a Territory passes to another operator under clause 10.
"Grace Period" means the period after a subscription term ends in which the Partner may still pay the renewal invoice, as set out in clause 5.6.
"Hold Period" means the period a commission line stays pending so refunds and disputes can occur: 14 days unless the Commission Schedule says otherwise.
"Onboarded User" means any buyer, merchant, restaurant, rider, courier, corporate customer or other user who joins or is supported through the Partner's activity.
"Operating Access" means the Partner's permission, through the Partner Workspace, to operate a Territory. It exists only while the conditions in clause 4.7 are all met.
"Partner Staff" means the Partner's owner, managers, finance staff, support staff and field agents with access to the Partner Workspace.
"Partner Workspace" means the Territory Partner section of the SeloNaChipa Business portal.
"Platform Revenue" means the revenue SeloNaChipa itself earns from a transaction: its commissions, platform fees and service fees. It excludes amounts passed through to merchants, riders, couriers or insurers.
"Qualifying Revenue" means Platform Revenue from a Revenue Stream that arises in a Territory during the Partner's Authorised Operating Period, less any deductible costs set in the Commission Schedule.
"Revenue Stream" means each of marketplace, restaurant, delivery, parcel, courier and advertising.
"Succession Case" means the six-stage process in clause 10 by which a Territory passes from one operator to another.
"Territory" means each geographic area listed above and in Schedule A. It may be a province, city, zone or custom area, and may sit inside a larger "Parent Territory".

1.2 Interpretation. Headings are for convenience only. "Including" means "including without limitation". The Schedules form part of this Agreement. If a Schedule conflicts with the body of this Agreement, the body prevails, except for amounts and rates, where the Schedule prevails.

1.3 Currency and time. All amounts are in the currency set for the country of operation. All times are local time in the country of operation.` },

  { heading: "Nature of the arrangement", provisions: ["recruits_on_behalf", "platform_owns_relationships", "limited_rights", "no_equity", "no_binding_authority", "no_permanent_entitlement"], body: `2.1 Recruitment on SeloNaChipa's behalf. The Partner recruits, onboards and supports users in each Territory on behalf of SeloNaChipa. Every Onboarded User contracts with SeloNaChipa under the Platform's terms of use, not with the Partner.

2.2 SeloNaChipa owns the relationships. All user accounts, customer and merchant relationships, user data, listings, transaction records and goodwill created through the Partner's activity belong to SeloNaChipa. They remain SeloNaChipa's during and after this Agreement.

2.3 Limited rights only. This Agreement grants the Partner limited contractual rights to operate in the Territories and to earn commission. It grants no ownership of any Territory, user, account or part of the Platform.

2.4 No equity. The Partner acquires no shares, equity, partnership interest, dividends or permanent claim to Platform revenue. No payment under this Agreement buys any such interest.

2.5 No binding authority. The Partner may not bind SeloNaChipa to any contract, debt, guarantee, price, discount or promise, and must not hold itself out as able to do so. The Partner is an independent contractor and not SeloNaChipa's agent, employee or joint venturer.

2.6 No permanent entitlement. Assignment of a Territory is not permanent ownership. It lasts only for the Authorised Operating Period and ends as set out in clauses 9 and 10.` },

  { heading: "Grant of territorial rights", provisions: ["direct_operation_right", "service_after_termination"], body: `3.1 Grant. From the Activation Date and subject to this Agreement, SeloNaChipa appoints the Partner as Territory Partner for each Territory in Schedule A. The Partner may promote the Platform, recruit and onboard users, and provide first-line local support there.

3.2 Exclusivity. Where a Territory is marked exclusive, SeloNaChipa will not appoint another Territory Partner for an overlapping area during the Authorised Operating Period. Exclusivity does not limit clause 3.4.

3.3 Parent and subordinate Territories. Where a Territory sits inside a Parent Territory operated by another partner, the subordinate pricing policy in Schedule A applies. Any override paid to the Parent Territory's partner comes from SeloNaChipa's share, never from the Partner's commission.

3.4 Rights SeloNaChipa reserves. SeloNaChipa may at all times:
(a) serve, market to and support any user in any Territory directly, including users the Partner onboarded;
(b) run national or online campaigns that reach the Territories;
(c) set prices, fees, policies and product features for the whole Platform;
(d) operate a Territory directly, place it under central supervision, or appoint a successor under clause 10; and
(e) continue serving Onboarded Users after this Agreement ends or expires.

3.5 Changes to Territories. SeloNaChipa may adjust a Territory's boundaries to follow changes in official administrative boundaries. A material change to a Territory needs a variation accepted by the Partner under clause 4.5.` },

  { heading: "Application, acceptance and activation", provisions: [], body: `4.1 Application. The Partner applied through the Partner Workspace with identity and business details, its registration and tax numbers, an operating plan, its staffing plan and the KYC documents SeloNaChipa required. The Partner warrants that everything it provided was true, complete and not misleading.

4.2 Reservation. Submitting an application reserved the exclusive Territories applied for, for 14 days or such other period as SeloNaChipa set. A reservation gives no operating rights and lapses if the application is withdrawn or refused.

4.3 Approval in principle. SeloNaChipa approved the application in principle only after its compliance team verified identity and business details and its operations team assessed suitability.

4.4 Electronic acceptance. Only the Partner's owner may accept this Agreement. They accept electronically in the Partner Workspace by (a) signing in within the 30 minutes before acceptance, (b) ticking the confirmation and (c) typing their verified full name. SeloNaChipa records the name, time, IP address, browser, identity-check reference and a SHA-256 fingerprint of the exact text accepted, and the Parties agree that this record is evidence of acceptance of that text. [Counsel to confirm the electronic signature requirements of the governing law.]

4.5 No edits after issue; variations. An issued agreement is never edited. A material change is made by a written variation that the Partner's owner accepts in the same way. The original is then marked superseded and kept on record.

4.6 Activation. SeloNaChipa activates the Partner when (a) this Agreement has been accepted, (b) all identity, business and suitability checks are verified, and (c) the first subscription invoice is paid in full or SeloNaChipa has recorded a payment arrangement. On activation SeloNaChipa assigns the Territories, makes the Partner's organisation active and releases the reservation. A Territory currently run by another operator passes to the Partner only through a Succession Case under clause 10.

4.7 Conditions of Operating Access. The Partner has Operating Access to a Territory only while:
(a) its organisation is active and not suspended or exited;
(b) it is the operator in force for that Territory at that moment;
(c) an accepted or active agreement covers the Territory; and
(d) its subscription for the Territory allows access, including during the Grace Period under clause 5.6.

4.8 Pilot agreements. An agreement issued on a template still pending legal review is marked "PENDING LEGAL REVIEW — pilot". SeloNaChipa will issue a counsel-approved replacement as a variation, and the refund promise stated at the top of a pilot agreement applies if the Partner declines it.` },

  { heading: "Franchise fees, renewal, grace and suspension", provisions: ["fees_renewal_succession"], body: `5.1 Annual subscription fee. The Partner pays SeloNaChipa an annual subscription fee for each Territory, as set out in Schedule A. The fee is the price of the operating rights for one 12-month term. It buys no equity, user, account or goodwill.

5.2 How fees are set. The fee for a Territory is set in this order: a fee agreed for that specific Territory; otherwise the fee for its market size (S, M, L or XL); otherwise the fixed fee for its type. Bundle, renewal and promotional discounts then apply. A negotiated fee is recorded on the invoice with its reason.

5.3 Fee rules are not retrospective. A new fee rule applies only to invoices issued on or after its effective date. It never changes an invoice already issued.

5.4 Tax. Fees are stated exclusive of tax. Value added tax or any equivalent tax is added at the rate set for the country of operation and shown on each invoice. SeloNaChipa will not invoice in a country whose tax settings have not been configured.

5.5 Invoicing and payment. Each invoice is payable within 14 days of issue, or such other period as the invoice states. Payment is by mobile money through SeloNaChipa's payment provider, against the request SeloNaChipa sends, and each payment carries a unique reference. A term starts only when its invoice is paid in full.

5.6 Renewal and grace. Unless the country policy in force says otherwise:
(a) reminders are sent 60, 30, 14, 7 and 1 days before the term ends;
(b) the renewal invoice is issued 30 days before the term ends, with any renewal discount applied;
(c) if the renewal invoice is overdue, Operating Access continues until the term ends;
(d) a Grace Period of 14 days follows the end of the term, during which Operating Access continues and commission still accrues; and
(e) if the Grace Period ends unpaid, the subscription expires, Operating Access stops and a Succession Case opens under clause 10.

5.7 Suspension. SeloNaChipa may suspend the Partner's subscription or organisation, with a recorded reason, if (a) the Partner is in material breach and has not remedied it within 14 days of notice, (b) there is a serious security, fraud, consumer-protection or compliance concern, or (c) suspension is needed to protect users, merchants or the Platform. During suspension the Partner has no access to the Partner Workspace and earns no commission. Suspension does not extend the term.

5.8 No automatic refund. Subscription fees are not refunded or forfeited automatically when a term expires, this Agreement ends or a Territory passes to another operator. Any refund, credit or set-off is decided under clause 10.8.

5.9 Users never pay to access the Platform. The Partner must not charge buyers, merchants, riders or any other user any subscription, membership, access, franchise, joining or registration fee. Charging one is a material breach.` },

  { heading: "Commission", provisions: ["commission_operating_period"], body: `6.1 Entitlement. The Partner earns commission only on Qualifying Revenue, at the rate for each Revenue Stream in the Commission Schedule, and only during its Authorised Operating Period.

6.2 What never earns commission:
(a) subscription and franchise fees paid by any partner;
(b) buyer fees beyond Platform Revenue, and amounts passed through to merchants, riders, couriers or insurers;
(c) rider bonuses and other Platform costs;
(d) recruiting another partner;
(e) revenue during suspension, after expiry or termination, or after a Cut-off Time; and
(f) revenue in a Territory under SeloNaChipa's direct operation or central supervision.

6.3 Parent override. Where Schedule B provides for it, the partner of a Parent Territory earns an override on revenue in its subordinate Territories run by a different partner. The override is paid from SeloNaChipa's share and only from Platform Revenue. It never reduces the subordinate partner's commission.

6.4 Cap. A partner's share plus any override never exceeds 60% of the Qualifying Revenue from a Revenue Stream.

6.5 Hold Period. Each commission line stays pending for the Hold Period. A line linked to a dispute is held until the dispute closes. Lines past the Hold Period and not in dispute are approved and become withdrawable.

6.6 Reversals. If a transaction is refunded or cancelled, SeloNaChipa reverses the linked commission in proportion to the amount refunded, never more than was earned. Commission already paid out is recovered by deduction from the Partner's future commission. [Counsel to confirm the recovery mechanism if no future commission arises.]

6.7 Payouts. The Partner's owner or finance staff may request a payout of withdrawable commission above the minimum in Schedule B, one payout at a time. Payouts are made only by mobile money to the payout wallet registered with SeloNaChipa; only SeloNaChipa can change that wallet, and it notifies the Partner when it does. SeloNaChipa deducts withholding tax at the rate in the Commission Schedule and pays the net amount. Large payouts need Super Admin approval.

6.8 Statements and records. SeloNaChipa provides monthly commission statements in the Partner Workspace. SeloNaChipa's commission and payout records are the record of account unless they contain a manifest error. The Partner may query a statement in writing within 60 days of its issue.

6.9 Changes to the Commission Schedule. SeloNaChipa may publish a new Commission Schedule with at least 30 days' notice. It applies only to revenue from its effective date. Commission already earned is calculated under the schedule in force when the revenue arose.

6.10 Business modules. The Partner operates, and earns on, only the business modules listed in Schedule A (Restaurants, Restaurant Operations, Logistics, Automotive, Real Estate). Each module covers the Revenue Streams stated in Schedule A. SeloNaChipa may suspend or remove a module for breach, with notice; commission already earned on it stays payable.

6.11 Referral commission. A user who joins the Platform with the Partner's referral code, link or QR code is linked to the Partner when their account is created ("Referred Customer"). The first valid code counts and the link is permanent, except where SeloNaChipa corrects or transfers it with recorded reasons. For as long as this Agreement is in force, the Partner earns referral commission at the rates in Schedule B on Qualifying Revenue from fees its Referred Customers pay, for Revenue Streams in the modules it holds, wherever in the country the transaction happens.

6.12 One share per revenue line. Where a referral share and a territory share arise from the same Qualifying Revenue, the referral share takes precedence and the territory partner keeps only the share stated in Schedule B. Clauses 6.4 to 6.8 and withholding tax apply to referral commission in the same way as to territory commission.

6.13 Referred Customers' data. The Partner may see the names of its Referred Customers and a masked phone number to support them. It may not export, copy or use their data for any other purpose. [Counsel to confirm for each country.]` },

  { heading: "Operating obligations", provisions: ["policy_compliance", "no_diversion"], body: `7.1 Operating plan. The Partner will carry out the operating plan it submitted, updated each year with SeloNaChipa's agreement, and meet the standards in Schedule C.

7.2 Local support. The Partner will keep at least one local support contact approved by SeloNaChipa. Changes take effect only once SeloNaChipa approves them.

7.3 Partner Staff. The Partner may give Partner Staff the roles of owner, manager, finance, support or field agent. No one may grant a role at or above their own, more permissions than they hold, or Territories they do not hold. The Partner is responsible for its Partner Staff, must remove access promptly when someone leaves, and must ensure staff keep their sign-in details secret and never share accounts.

7.4 Policies. The Partner and its Partner Staff will comply with SeloNaChipa's published brand, privacy, data-security, KYC, consumer-protection, anti-fraud and support policies as updated from time to time.

7.5 No diversion. The Partner must not, during this Agreement or after it ends:
(a) delete, alter or hide any user, account, listing or record;
(b) divert, obstruct or transfer any user, merchant, rider or courier to a competing service; or
(c) interfere with SeloNaChipa serving any user directly.

7.6 Platform tools only. The Partner will onboard and support users only through the Platform and the Partner Workspace, and will not keep separate copies of user data except as SeloNaChipa permits in writing.

7.7 Legal compliance. The Partner will hold every licence, registration and authorisation its activities need, and tell SeloNaChipa within 5 Business Days if it loses one.` },

  { heading: "Data, security and intellectual property", provisions: ["policy_compliance"], body: `8.1 Data protection. SeloNaChipa is the controller of all personal data on the Platform. The Partner processes personal data only as needed to perform this Agreement, on SeloNaChipa's instructions and in line with the data-protection law of the country of operation, including in Zambia the Data Protection Act, 2021. [Counsel to add the statutory processor terms for each country.]

8.2 Confidentiality. Each Party keeps the other's confidential information confidential and uses it only for this Agreement, during the Agreement and for 3 years after it ends. Personal data stays confidential indefinitely.

8.3 Security incidents. The Partner reports any actual or suspected security incident, data breach or fraud to SeloNaChipa within 24 hours of becoming aware of it, and cooperates fully with SeloNaChipa's response.

8.4 Intellectual property. SeloNaChipa owns the Platform, its software, the SeloNaChipa name and brand, and all content and data on the Platform. SeloNaChipa grants the Partner a non-exclusive, non-transferable licence to use the SeloNaChipa brand in the Territories during the Authorised Operating Period, in line with the brand policy. The licence ends automatically when this Agreement ends.

8.5 Payments and messaging. All collections, payouts and user messages run through SeloNaChipa's own payment and messaging providers. The Partner must not collect user money on SeloNaChipa's behalf in cash or through any other channel.` },

  { heading: "Term, renewal and termination", provisions: ["non_solicitation_24m", "service_after_termination"], body: `9.1 Term. This Agreement starts on the Activation Date, runs for an initial term of 12 months, and renews for further 12-month terms each time the renewal invoice is paid under clause 5.6.

9.2 Expiry. If a renewal invoice is unpaid at the end of the Grace Period, the Partner's rights in the affected Territories expire.

9.3 Termination by the Partner. The Partner may end this Agreement for any reason on 90 days' written notice. The exit is handled as a voluntary exit under clause 10.

9.4 Termination by SeloNaChipa. SeloNaChipa may end this Agreement, or remove one or more Territories from it, by written notice if:
(a) the Partner commits a material breach that cannot be remedied, or does not remedy a breach within 14 days of notice;
(b) the Partner charges a user a prohibited fee under clause 5.9, or breaches clause 7.5;
(c) the Partner becomes insolvent or stops trading;
(d) the Partner repeatedly fails the standards in Schedule C;
(e) the Partner loses a licence or authorisation it needs, or can no longer service a Territory; or
(f) there is a serious security, fraud or compliance concern.

9.5 Effect of ending. When this Agreement or a Territory ends:
(a) Operating Access stops at the Cut-off Time;
(b) SeloNaChipa may keep serving all Onboarded Users directly or through a successor;
(c) commission earned before the Cut-off Time stays the Partner's, subject to holds, reversals and payout in the normal way;
(d) the Partner keeps read-only access to its own earnings, statements, agreements and subscription records, and may request payout of commission it earned; and
(e) the Partner stops using the SeloNaChipa brand and returns or destroys confidential information.

9.6 Non-solicitation. For 24 months after this Agreement ends, the Partner must not solicit or divert any Onboarded User, merchant, rider or courier in the former Territories to a competing service. [Counsel to review the scope and enforceability of this restraint in each country.]` },

  { heading: "Succession and platform takeover", provisions: ["direct_operation_right", "fees_renewal_succession"], body: `10.1 Succession only through a case. A Territory run by a partner passes to another operator only through a Succession Case.

10.2 Triggers. A Succession Case may open because:
(a) the Partner did not renew, or the subscription expired after the Grace Period (opened automatically);
(b) the Partner chose to exit;
(c) this Agreement was terminated for breach;
(d) the Partner became insolvent or ceased operations;
(e) the Partner failed performance or service standards;
(f) the Partner lost a required legal or regulatory authorisation;
(g) the Partner is unable to service the Territory;
(h) there is a serious security, fraud or compliance concern; or
(i) central intervention is needed to protect customers, merchants or operations.

10.3 Stages. Each case runs through six stages: trigger, risk and continuity assessment, successor assessment, central decision, handover approval and effective succession.

10.4 Outcomes. SeloNaChipa decides one of: a new partner, an existing partner, a temporary operator, direct platform takeover, or central supervision while a successor is sought. The outgoing partner cannot be its own successor.

10.5 Cut-off Time. The handover takes effect at the exact Cut-off Time SeloNaChipa approves. Revenue before it earns for the outgoing partner. Revenue at or after it earns for the successor, or for no partner under direct takeover or central supervision.

10.6 Continuity. Users, merchants, riders, orders, parcels, escrow, revenue and commission records keep their owners and amounts. Active orders and open disputes continue without interruption.

10.7 Cooperation. The outgoing Partner cooperates fully with the handover plan, including any transition support SeloNaChipa reasonably asks for.

10.8 Fees on succession. Subscription fees are not refunded or forfeited automatically. Any refund, credit or set-off is decided by SeloNaChipa on the case record, applying this Agreement.

10.9 Separation of records. The successor never sees the outgoing partner's performance or statements, and the outgoing partner never sees the successor's.` },

  { heading: "Liability and indemnity", provisions: [], body: `11.1 The Partner indemnifies SeloNaChipa against losses, claims and penalties caused by a breach of this Agreement, or by the negligence, fraud or wilful misconduct of the Partner or its Partner Staff.

11.2 Neither Party is liable for indirect or consequential loss, or for loss of profit, revenue or goodwill.

11.3 SeloNaChipa's total liability under this Agreement in any 12-month period is limited to the subscription fees the Partner paid in that period. [Counsel to confirm the cap and its statutory exceptions.]

11.4 Nothing in this Agreement limits liability for fraud, or any liability that cannot be limited by law.` },

  { heading: "Disputes and governing law", provisions: [], body: `12.1 The Parties will first try to resolve any dispute through senior representatives within 30 days of written notice.

12.2 A dispute not resolved under clause 12.1 is referred to arbitration under [the Arbitration Act of Zambia], seated in [Lusaka], before one arbitrator, in English.

12.3 This Agreement is governed by the laws of [the Republic of Zambia]. [Counsel to confirm for partners in other countries.]` },

  { heading: "General", provisions: [], body: `13.1 Notices. Notices are given in writing by email or through the Partner Workspace, and are received on the next Business Day after they are sent.

13.2 Assignment. The Partner may not assign, transfer or sub-license any right under this Agreement without SeloNaChipa's written consent. SeloNaChipa may assign this Agreement to an affiliate or a successor of its business.

13.3 Force majeure. Neither Party is liable for delay caused by events beyond its reasonable control, except for payment obligations.

13.4 Entire agreement. This Agreement and its Schedules are the whole agreement between the Parties about its subject matter.

13.5 Severance. If any provision is invalid, the rest of this Agreement continues in force.

13.6 Electronic execution and copies. This Agreement may be accepted electronically under clause 4.4, or signed in counterparts, including by electronic signature. An electronic copy, including one sent by email, has the same effect as the original.` },

  { heading: "Schedule C — Performance and service standards", provisions: [], body: `[To be agreed for each country: for example minimum active merchants and riders per Territory, support response times, complaint resolution times and KYC completion rates.]` },
];
