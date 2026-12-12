import { defineConfig } from "vitest/config";

/**
 * Suites share one emulator and run in parallel. tariffs.integration rewrites the global platformConfig/default
 * (prices), so it runs on its own after every other suite: otherwise price-dependent assertions elsewhere
 * (credit limits, approval limits) flake depending on timing.
 */
const GLOBAL_CONFIG = ["rules-test/tariffs.integration.test.ts"];
// mobility-ridemap takes every driver offline and resets the trips/mobility/Guardian config: it runs last, alone.
const EXCLUSIVE = ["rules-test/mobility-ridemap.integration.test.ts"];
export default defineConfig({
  test: {
    testTimeout: 20000,
    projects: [
      { extends: true, test: { name: "shared", include: ["rules-test/**/*.test.ts"], exclude: [...GLOBAL_CONFIG, ...EXCLUSIVE], sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: "global-config", include: GLOBAL_CONFIG, sequence: { groupOrder: 1 } } },
      { extends: true, test: { name: "exclusive", include: EXCLUSIVE, sequence: { groupOrder: 2 } } },
    ],
  },
});
