import { describe, expect, it } from "vitest";

describe("automotive router (Cloud Run quota)", () => {
  it("routes every automotive callable through two functions and exports none of them individually", async () => {
    const R = await import("../src/autoApi");
    expect(Object.keys(R.USER_FNS).length).toBeGreaterThan(60);
    expect(Object.keys(R.ADMIN_FNS).length).toBeGreaterThan(30);
    expect(Object.keys(R.USER_FNS).every((k) => /^(hire|svc|ev)_/.test(k))).toBe(true);
    expect(Object.keys(R.ADMIN_FNS).every((k) => k.startsWith("admin_"))).toBe(true);
    for (const k of ["hire_walkIn", "hire_document", "hire_request", "svc_request", "ev_stations", "hire_fleetAssistant"]) expect(R.USER_FNS[k]).toBeTruthy();
    for (const k of ["admin_hire_policyDecide", "admin_svc_disputeDecide", "admin_ev_stationDecide", "admin_auto_reconcileAll"]) expect(R.ADMIN_FNS[k]).toBeTruthy();
    const idx = await import("../src/index");
    const exported = Object.keys(idx).filter((k) => /^(admin_)?(hire|svc|ev)_|^scheduled_(hire|svc)/.test(k));
    expect(exported).toEqual([]);
    expect(Object.keys(idx)).toEqual(expect.arrayContaining(["auto_api", "admin_auto_api", "scheduled_automotive"]));
  }, 60_000);
  it("refuses unknown actions and passes the inner data and auth through", async () => {
    const R = await import("../src/autoApi");
    await expect((R.auto_api as any).run({ data: { fn: "admin_hire_configSave", data: {} }, auth: { uid: "u", token: {} } })).rejects.toThrow(/Unknown action/);
    await expect((R.admin_auto_api as any).run({ data: { fn: "hire_request", data: {} }, auth: { uid: "u", token: {} } })).rejects.toThrow(/Unknown action/);
    await expect((R.admin_auto_api as any).run({ data: { fn: "admin_hire_configSave", data: {} }, auth: { uid: "u", token: {} } })).rejects.toThrow(/Admin access required/);
  }, 60_000);
});

describe("automotive functions region (us-central1 is at its Cloud Run quota)", () => {
  it("auto_api, admin_auto_api and scheduled_automotive run in europe-west1 with a small instance cap", async () => {
    const R = await import("../src/autoApi");
    for (const f of [R.auto_api, R.admin_auto_api, R.scheduled_automotive] as any[]) {
      expect(f.__endpoint.region).toEqual(["europe-west1"]);
      expect(f.__endpoint.maxInstances).toBeLessThanOrEqual(5);
    }
  }, 60_000);
});
