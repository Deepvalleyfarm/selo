import { defineConfig } from "vitest/config";

/**
 * Suites share one emulator and run in parallel. tariffs.integration rewrites the global platformConfig/default
 * (prices), so it runs on its own after every other suite: otherwise price-dependent assertions elsewhere
 * (credit limits, approval limits) flake depending on timing.
 */
const GLOBAL_CONFIG = ["rules-test/tariffs.integration.test.ts"];
// The passenger-trip suites each reset config/trips, config/mobility and config/guardian (and ridemap takes every
// driver offline): run them one at a time, after everything else, so they never race each other.
const EXCLUSIVE = ["rules-test/guardian.integration.test.ts", "rules-test/mobility.integration.test.ts",
  "rules-test/mobility-phasecd.integration.test.ts", "rules-test/mobility-ridemap.integration.test.ts",
  // makes SMSala the production SMS gateway (railsConfig/sms), which every SMS uses while it runs
  "rules-test/smsala.integration.test.ts",
  // turns the pickup-reach rule on (config/mobility) and places drivers near a pickup
  "rules-test/pickupReach.integration.test.ts",
  // opens the paid blue tick for ZM (config/sellerBadge) and clears legacy ticks on listings
  "rules-test/sellerBadge.integration.test.ts",
  // switches seller withdrawal fees on (withdrawalFeeSettings/main), which changes every seller credit while it runs
  "rules-test/withdrawalFees.integration.test.ts",
  // both switch Fashion on and off and set its size systems and AI limit (platformConfig/fashion)
  "rules-test/fashionVariants.integration.test.ts", "rules-test/fashionAi.integration.test.ts", "rules-test/fashionAdmin.integration.test.ts", "rules-test/fashionPrepare.integration.test.ts",
  // turns property payments on and off (reConfig/main) for the marketplace gate
  "rules-test/partPayments.integration.test.ts",
  // both rewrite the car hire settings (hireConfig/main) and the active commercial policies
  "rules-test/hire.integration.test.ts", "rules-test/hireOps.integration.test.ts",
  // both reset the property settings (reConfig/main), which the market suite also writes
  "rules-test/propertyPhotos.integration.test.ts", "rules-test/realestate.integration.test.ts",
  // switches automotive services on (svcConfig/main) and adds a commission policy
  "rules-test/svc.integration.test.ts",
  // switches Growth rewards on (growthConfig/main) for car services
  "rules-test/svcCommission.integration.test.ts",
  // sets the car sale, hire and service commissions (autoConfig/main, hireConfig/main, commercialPolicies)
  "rules-test/autoCommission.integration.test.ts",
  // both switch on a test email provider (railsConfig/email); partners.integration checks the answer without one
  "rules-test/partnerSite.integration.test.ts", "rules-test/partnerFlow.integration.test.ts"];
export default defineConfig({
  test: {
    testTimeout: 20000,
    projects: [
      { extends: true, test: { name: "shared", include: ["rules-test/**/*.test.ts"], exclude: [...GLOBAL_CONFIG, ...EXCLUSIVE], sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: "global-config", include: GLOBAL_CONFIG, sequence: { groupOrder: 1 } } },
      ...EXCLUSIVE.map((f, i) => ({ extends: true, test: { name: `trips-${i + 1}`, include: [f], sequence: { groupOrder: 2 + i } } })),
    ],
  },
});
