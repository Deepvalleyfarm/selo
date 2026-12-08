/** Payout wallet name lookup: retried, reported with a status, never a dead end for sign-up. */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const ENV = { LIPILA_BASE_URL: "https://blz.lipila.io", LIPILA_API_KEY: "test-key", LIPILA_CALLBACK_URL: "https://example.test/lipila_webhook",
  LIPILA_LOOKUP_PATH: "/api/v1/accounts/lookup" };
let calls = 0;
const seq = (...replies: ([number, unknown] | "network")[]) => (async () => {
  const r = replies[Math.min(calls++, replies.length - 1)];
  if (r === "network") throw new Error("ECONNRESET");
  return { ok: r[0] >= 200 && r[0] < 300, status: r[0], json: async () => r[1] } as any;
}) as any;
const noSleep = async () => undefined;

describe("wallet name lookup", () => {
  // Load the Lipila module once up front: on a cold CI runner its import alone can take longer than one test's limit.
  beforeAll(async () => { await import("../src/lipila"); }, 60_000);
  beforeEach(() => { calls = 0; Object.assign(process.env, ENV); });
  afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; });

  it("finds the holder's name in any reply shape", async () => {
    const { holderName } = await import("../src/lipila");
    expect(holderName({ data: { accountName: "mwila  banda" } })).toBe("MWILA BANDA");
    expect(holderName({ customerName: "Bupe Mwanza" })).toBe("BUPE MWANZA");
    expect(holderName({ data: { name: "N/A" } })).toBeNull();
    expect(holderName(undefined)).toBeNull();
  });

  it("retries network errors and 5xx, then returns the name", async () => {
    const { lipila, _setLipilaTransport } = await import("../src/lipila");
    _setLipilaTransport(seq("network", [503, {}], [200, { data: { accountName: "Mwila Banda" } }]), noSleep);
    expect(await lipila.lookupDetailed("+260971234567", [0, 0])).toEqual({ status: "found", name: "MWILA BANDA", attempts: 3 });
  });

  it("reports 'unavailable' after 3 failed tries, so the app lets the person carry on", async () => {
    const { lipila, _setLipilaTransport } = await import("../src/lipila");
    _setLipilaTransport(seq("network"), noSleep);
    const r = await lipila.lookupDetailed("+260971234567");
    expect(r.status).toBe("unavailable"); expect(r.attempts).toBe(3);
  });

  it("doesn't retry a clear 'no wallet' answer", async () => {
    const { lipila, _setLipilaTransport } = await import("../src/lipila");
    _setLipilaTransport(seq([404, { message: "Account not found" }]), noSleep);
    expect(await lipila.lookupDetailed("+260971234567")).toMatchObject({ status: "not_found", attempts: 1 });
  });

  it("is 'unavailable' (not an error) while the lookup path isn't configured", async () => {
    delete process.env.LIPILA_LOOKUP_PATH;
    const { lipila } = await import("../src/lipila");
    expect(await lipila.lookupDetailed("+260971234567")).toMatchObject({ status: "unavailable", reason: "not_configured" });
  });
});
