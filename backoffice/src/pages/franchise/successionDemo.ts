/** Demo-mode stand-ins for the Phase 7 succession callables (functions/src/franchise/succession.ts). Illustrative data only. */
const DAY = 86_400_000, HOUR = 3_600_000;
const now = Date.now();
const catalog = {
  triggers: {
    non_renewal: { label: "Did not renew the annual subscription", voluntary: false }, subscription_expired: { label: "Subscription expired after the grace period", voluntary: false },
    voluntary_exit: { label: "Partner chose to exit", voluntary: true }, breach_termination: { label: "Terminated for breach", voluntary: false },
    insolvency: { label: "Insolvent or ceased operations", voluntary: false }, performance: { label: "Failed performance requirements", voluntary: false },
    standards: { label: "Repeatedly failed operational or support standards", voluntary: false }, authorisation_lost: { label: "Lost required legal or regulatory authorisation", voluntary: false },
    unable_to_service: { label: "Unable to service the territory", voluntary: false }, security_fraud_compliance: { label: "Serious security, fraud or compliance concern", voluntary: false },
    central_intervention: { label: "Central intervention needed to protect customers, merchants or operations", voluntary: false },
    appoint_successor: { label: "Appoint a partner to a platform-managed territory", voluntary: true },
  },
  outcomes: {
    new_partner: { label: "Approve a new Territory Partner as successor", operatorType: "partner", needsSuccessor: true },
    existing_partner: { label: "Assign to an existing qualified Territory Partner", operatorType: "partner", needsSuccessor: true },
    temporary_operator: { label: "Appoint a temporary approved operator", operatorType: "temporary", needsSuccessor: true },
    platform_takeover: { label: "SeloNaChipa takes over directly (platform-managed)", operatorType: "platform", needsSuccessor: false },
    central_supervision: { label: "Central supervision while a successor is sought", operatorType: "platform", needsSuccessor: false },
  },
  criteria: { kyc: "KYC and business verification", financial: "Financial capacity", operational: "Local operational capability", experience: "Relevant experience",
    staffing: "Staffing and support capacity", compliance: "Compliance standing", history: "Historical performance", subscription: "Required subscription payment",
    agreement: "Acceptance of the territorial franchise agreement" },
};
const cont = { activeOrders: 14, activeParcels: 6, awaitingSettlement: 9, openDisputes: 1, outgoingEarnings: { pendingNgwee: 184_000, heldNgwee: 6_000, withdrawableNgwee: 92_000, requestedNgwee: 0 },
  openPayouts: 0, subscriptionStatus: "GRACE_PERIOD", subscriptionOutstandingNgwee: 3_480_000, supportContact: true };
const pass = (ks: string[]) => Object.fromEntries(ks.map((k) => [k, { result: "pass", note: "Verified" }]));
const cases: Record<string, any> = {
  sc_1: { status: "SCHEDULED", stage: 5, territoryIds: ["ter_kabwe"], territoryNames: ["Kabwe"], outgoing: { operatorType: "partner", orgId: "org_cp", name: "Central Province Growth Ltd" },
    trigger: { type: "non_renewal", label: catalog.triggers.non_renewal.label, voluntary: false, reason: "Renewal invoice unpaid after the grace period; partner says it cannot renew.", triggerDateMs: now - 9 * DAY },
    snapshot: { atMs: now - 9 * DAY, subscriptionStatus: "GRACE_PERIOD", performance: { days: 90, transactions: 412, qualifyingRevenueNgwee: 2_140_000 }, continuity: cont, risk: { level: "medium", reasons: ["20 active orders or deliveries must continue through the handover", "1 open dispute"] } },
    assessment: { continuity: cont, risk: { level: "medium", reasons: ["20 active orders or deliveries must continue through the handover", "1 open dispute"] }, notes: { capacity: "Partner staff remain until handover", serviceContinuity: "Riders and merchants unaffected" }, by: "ops@selo", atMs: now - 7 * DAY },
    candidates: { org_cbgp: { orgId: "org_cbgp", name: "Copperbelt Territory Partners Ltd", kind: "existing_partner", orgStatus: "active", checks: pass(["kyc", "financial", "operational", "experience", "staffing", "compliance", "history"]), suitablePermanent: true, suitableTemporary: true } },
    decision: { outcome: "existing_partner", label: catalog.outcomes.existing_partner.label, successorOrgId: "org_cbgp", successorName: "Copperbelt Territory Partners Ltd", reason: "Strong record next door; has staff in Kabwe.", decidedBy: "super@selo", decidedAtMs: now - 3 * DAY },
    handover: { effectiveAtMs: now + 2 * DAY + 6 * HOUR, commissionCutoffMs: now + 2 * DAY + 6 * HOUR, plan: "Joint merchant visits on day one; rider briefing at the depot; support line forwarded.", obligationsNote: "K34,800 renewal unpaid (not netted against commission). One dispute stays with central support.", commissionAllocationNote: "Before the cut-off → outgoing; from it → successor.", approvedBy: "super@selo" },
    evidence: ["renewal-notice.pdf"], createdAtMs: now - 9 * DAY, updatedAtMs: now - DAY, initiatedBy: "system",
    history: [{ stage: 1, action: "opened", by: "system", atMs: now - 9 * DAY, note: "Opened by the daily subscription check" }, { stage: 2, action: "assessed", by: "ops@selo", atMs: now - 7 * DAY, note: "Risk medium" },
      { stage: 3, action: "candidate_assessed", by: "compliance@selo", atMs: now - 5 * DAY, note: "Copperbelt Territory Partners Ltd: suitable" }, { stage: 4, action: "decided", by: "super@selo", atMs: now - 3 * DAY, note: "Existing partner" },
      { stage: 5, action: "handover_approved", by: "super@selo", atMs: now - DAY, note: "Scheduled" }] },
  sc_2: { status: "OPEN", stage: 1, territoryIds: ["ter_mansa"], territoryNames: ["Mansa"], outgoing: { operatorType: "partner", orgId: "org_lp", name: "Luapula Partners" },
    trigger: { type: "security_fraud_compliance", label: catalog.triggers.security_fraud_compliance.label, voluntary: false, reason: "Agent accounts used to create fake merchants.", triggerDateMs: now - DAY },
    snapshot: { atMs: now - DAY, subscriptionStatus: "ACTIVE", performance: { days: 90, transactions: 96, qualifyingRevenueNgwee: 410_000 }, continuity: { ...cont, activeOrders: 3, activeParcels: 1, awaitingSettlement: 2, openDisputes: 4 }, risk: { level: "medium", reasons: ["4 open disputes"] } },
    candidates: {}, evidence: ["investigation-note.pdf"], createdAtMs: now - DAY, updatedAtMs: now - DAY, initiatedBy: "super@selo", history: [{ stage: 1, action: "opened", by: "super@selo", atMs: now - DAY, note: "Fraud concern" }] },
};
const summary = (id: string) => { const c = cases[id]; return { id, status: c.status, stage: c.stage, territoryIds: c.territoryIds, territoryNames: c.territoryNames, outgoing: c.outgoing, trigger: c.trigger,
  risk: c.assessment?.risk ?? c.snapshot.risk, decision: c.decision ? { outcome: c.decision.outcome, successorName: c.decision.successorName } : null, effectiveAtMs: c.handover?.effectiveAtMs ?? null, createdAtMs: c.createdAtMs, updatedAtMs: c.updatedAtMs }; };
const demoOnly = () => { throw new Error("Demo mode: changes are not saved. Connect the back office to Firebase to run succession."); };
export const successionDemoFns: Record<string, (d: any) => unknown> = {
  admin_successionCases: () => ({ cases: Object.keys(cases).map(summary), catalog }),
  admin_successionCase: (d) => ({ case: { id: d.caseId, ...cases[d.caseId] }, catalog, assignments: [
    { id: "a2", operatorName: "Copperbelt Territory Partners Ltd", operatorType: "partner", status: "scheduled", fromMs: cases[d.caseId]?.handover?.effectiveAtMs ?? now, toMs: null, successionCaseId: d.caseId, reason: "Succession: existing partner" },
    { id: "a1", operatorName: cases[d.caseId]?.outgoing?.name, operatorType: "partner", fromMs: now - 300 * DAY, toMs: cases[d.caseId]?.handover?.effectiveAtMs ?? null, reason: "Partner activated" },
    { id: "a0", operatorName: "SeloNaChipa (platform-managed)", operatorType: "platform", fromMs: now - 400 * DAY, toMs: now - 300 * DAY, reason: "Territory created" }].filter((a) => d.caseId === "sc_1" || a.id !== "a2") }),
  admin_succession_open: demoOnly, admin_succession_assess: demoOnly, admin_succession_candidate: demoOnly, admin_succession_decide: demoOnly,
  admin_succession_approveHandover: demoOnly, admin_succession_cancel: demoOnly, admin_partnerOrg_setStatus: demoOnly,
};
