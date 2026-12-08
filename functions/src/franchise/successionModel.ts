/**
 * Franchise Phase 7 — controlled succession and platform takeover: the pure rules (no Firestore).
 *
 * A succession case moves a territory from its current operator (a Territory Partner, a temporary operator, or
 * SeloNaChipa itself) to a new one at an approved, future-dated effective time. The six stages (spec §6.2):
 *   OPEN (1 trigger) → ASSESSED (2 risk and continuity) → candidates (3 successor assessment) → DECIDED (4 central decision)
 *   → SCHEDULED (5 handover approved, effective time set) → COMPLETED (6 effective succession).
 * A case can be CANCELLED at any point before it takes effect.
 */

export const TRIGGERS = {
  non_renewal: { label: "Did not renew the annual subscription", voluntary: false },
  subscription_expired: { label: "Subscription expired after the grace period", voluntary: false },
  voluntary_exit: { label: "Partner chose to exit", voluntary: true },
  breach_termination: { label: "Terminated for breach", voluntary: false },
  insolvency: { label: "Insolvent or ceased operations", voluntary: false },
  performance: { label: "Failed performance requirements", voluntary: false },
  standards: { label: "Repeatedly failed operational or support standards", voluntary: false },
  authorisation_lost: { label: "Lost required legal or regulatory authorisation", voluntary: false },
  unable_to_service: { label: "Unable to service the territory", voluntary: false },
  security_fraud_compliance: { label: "Serious security, fraud or compliance concern", voluntary: false },
  central_intervention: { label: "Central intervention needed to protect customers, merchants or operations", voluntary: false },
  appoint_successor: { label: "Appoint a partner to a platform-managed territory", voluntary: true },
} as const;
export type Trigger = keyof typeof TRIGGERS;

export const OUTCOMES = {
  new_partner: { label: "Approve a new Territory Partner as successor", operatorType: "partner", needsSuccessor: true },
  existing_partner: { label: "Assign to an existing qualified Territory Partner", operatorType: "partner", needsSuccessor: true },
  temporary_operator: { label: "Appoint a temporary approved operator", operatorType: "temporary", needsSuccessor: true },
  platform_takeover: { label: "SeloNaChipa takes over directly (platform-managed)", operatorType: "platform", needsSuccessor: false },
  central_supervision: { label: "Central supervision while a successor is sought", operatorType: "platform", needsSuccessor: false },
} as const;
export type Outcome = keyof typeof OUTCOMES;

export type CaseStatus = "OPEN" | "ASSESSED" | "DECIDED" | "SCHEDULED" | "COMPLETED" | "CANCELLED";
export const OPEN_STATUSES: CaseStatus[] = ["OPEN", "ASSESSED", "DECIDED", "SCHEDULED"];

/** Stage 3 suitability criteria (spec §6.2). Subscription payment and agreement acceptance are verified again at handover. */
export const CRITERIA = {
  kyc: "KYC and business verification",
  financial: "Financial capacity",
  operational: "Local operational capability",
  experience: "Relevant experience",
  staffing: "Staffing and support capacity",
  compliance: "Compliance standing",
  history: "Historical performance",
  subscription: "Required subscription payment",
  agreement: "Acceptance of the territorial franchise agreement",
} as const;
export type Criterion = keyof typeof CRITERIA;
export type CriterionResult = { result: "pass" | "fail" | "pending"; note?: string };
/** A temporary operator needs fewer checks than a permanent successor, but never fewer than these. */
const TEMPORARY_CRITERIA: Criterion[] = ["kyc", "operational", "compliance"];
const PERMANENT_CRITERIA: Criterion[] = ["kyc", "financial", "operational", "experience", "staffing", "compliance", "history"];

export function candidateSuitable(checks: Partial<Record<Criterion, CriterionResult>>, outcome: Outcome): { suitable: boolean; missing: Criterion[] } {
  const need = outcome === "temporary_operator" ? TEMPORARY_CRITERIA : PERMANENT_CRITERIA;
  const missing = need.filter((c) => checks[c]?.result !== "pass");
  return { suitable: missing.length === 0, missing };
}

/** Stage 2: what is live in the territory right now. */
export type Continuity = {
  activeOrders: number; activeParcels: number; awaitingSettlement: number; openDisputes: number;
  outgoingEarnings?: { pendingNgwee: number; heldNgwee: number; withdrawableNgwee: number; requestedNgwee: number } | null;
  openPayouts?: number; subscriptionStatus?: string | null; subscriptionOutstandingNgwee?: number;
  supportContact?: boolean;
};

export function riskLevel(c: Continuity): { level: "low" | "medium" | "high"; reasons: string[] } {
  const reasons: string[] = [];
  const live = c.activeOrders + c.activeParcels;
  if (live > 0) reasons.push(`${live} active order${live === 1 ? "" : "s"} or deliver${live === 1 ? "y" : "ies"} must continue through the handover`);
  if (c.openDisputes > 0) reasons.push(`${c.openDisputes} open dispute${c.openDisputes === 1 ? "" : "s"}`);
  if (c.awaitingSettlement > 0) reasons.push(`${c.awaitingSettlement} delivered but not yet settled`);
  if ((c.subscriptionOutstandingNgwee ?? 0) > 0) reasons.push("the outgoing operator owes subscription fees");
  if (c.supportContact === false) reasons.push("no approved local support contact");
  const level = c.openDisputes > 5 || live > 50 ? "high" : reasons.length ? "medium" : "low";
  return { level, reasons };
}

/** Stage 5 handover approval. Returns every unmet condition; an empty list means the handover can be scheduled. */
export type HandoverFacts = {
  outcome: Outcome; outgoingOrgId: string | null; successorOrgId: string | null; nowMs: number; effectiveAtMs: number;
  successorActive?: boolean; agreementTerritories?: string[]; paidOrArrangedTerritories?: string[]; territoryIds: string[];
  candidateSuitable?: boolean; plan: string; obligationsConfirmed: boolean; obligationsNote: string;
};
export function handoverProblems(f: HandoverFacts): string[] {
  const p: string[] = [];
  if (!Number.isFinite(f.effectiveAtMs) || f.effectiveAtMs < f.nowMs - 60_000) p.push("Set an effective date and time that is not in the past.");
  if (f.plan.trim().length < 20) p.push("Write the handover plan (at least 20 characters).");
  if (!f.obligationsConfirmed || f.obligationsNote.trim().length < 10) p.push("Confirm the outstanding financial obligations and describe them (at least 10 characters).");
  if (OUTCOMES[f.outcome].needsSuccessor) {
    if (!f.successorOrgId) p.push("Choose the successor organisation.");
    else {
      if (f.successorOrgId === f.outgoingOrgId) p.push("The successor can't be the outgoing operator.");
      if (!f.candidateSuitable) p.push("The successor hasn't passed the suitability assessment.");
      if (!f.successorActive) p.push("The successor organisation isn't approved and active yet.");
      const noAgr = f.territoryIds.filter((t) => !(f.agreementTerritories ?? []).includes(t));
      if (noAgr.length) p.push(`The successor hasn't accepted an agreement covering ${noAgr.join(", ")}.`);
      const unpaid = f.territoryIds.filter((t) => !(f.paidOrArrangedTerritories ?? []).includes(t));
      if (unpaid.length) p.push(`The successor's subscription for ${unpaid.join(", ")} isn't paid and has no approved payment arrangement.`);
    }
  }
  return p;
}

/** Assignments valid at a moment: fromMs ≤ at < toMs (open-ended when toMs is null). Cancelled scheduled assignments never count. */
export type AssignmentLike = { id: string; territoryId: string; orgId: string | null; operatorType: string; operatorName?: string; fromMs: number; toMs: number | null; status?: string; [k: string]: unknown };
export function assignmentAt<A extends AssignmentLike>(all: A[], atMs: number): A | null {
  return all.filter((a) => a.status !== "cancelled" && a.fromMs <= atMs && (a.toMs == null || atMs < a.toMs)).sort((a, b) => b.fromMs - a.fromMs)[0] ?? null;
}

/**
 * Spec §6.5–6.6: a partner sees operational and financial records of a territory only for the time it operated it.
 * Records are already stamped with the operator at the time (franchiseRevenueEvents.operatorOrgId, commission lines by
 * orgId), so the rule is simply "your own stamp": the successor never sees the predecessor's records and vice versa.
 */
export const visibleTo = (orgId: string, rec: { operatorOrgId?: string | null; orgId?: string | null }) => (rec.operatorOrgId ?? rec.orgId ?? null) === orgId;

/** Partner organisation statuses. "exited" keeps read-only access to its own history and earned commission. */
export const ORG_STATUSES = ["onboarding", "active", "suspended", "exited"] as const;
export type OrgStatus = (typeof ORG_STATUSES)[number];
export const HISTORY_STATUSES: OrgStatus[] = ["active", "exited"];
