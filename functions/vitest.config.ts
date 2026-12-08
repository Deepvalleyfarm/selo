import { defineConfig } from "vitest/config";
// Unit tests only; security-rules tests need the emulator and run with `npm run test:rules`.
// SELO_RAILS_OFF: unit tests have no database, so provider routing uses the deployment defaults (Lipila / Beem).
export default defineConfig({ test: { include: ["test/**/*.test.ts"], testTimeout: 30_000, env: { SELO_RAILS_OFF: "1" } } });
