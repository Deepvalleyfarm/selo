/**
 * Suites written before the pickup-reach rule seed drivers and riders without a GPS position. They test other things
 * (payments, escrow, approvals…), so they switch the rule off; pickupReach.integration.test.ts tests the rule itself.
 */
export async function reachOff(db: FirebaseFirestore.Firestore) {
  await db.doc("config/mobility").set({ pickupReach: { on: false } }, { merge: true });
  (await import("../src/mobility"))._clearMobilityCache();
}
