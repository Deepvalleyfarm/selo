/** Automotive services marketplace on the emulator: provider onboarding, workshop job end to end (quote → pay → job card → extra work → complete → confirm → settlement),
 *  roadside first-to-accept, EV qualification guard, dispute with partial refund, paid cancellation refund, expiry. */
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
process.env.LIPILA_BASE_URL = "https://lipila.test"; process.env.LIPILA_API_KEY = "test-key"; process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook"; process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let V: typeof import("../src/svc");
let E: typeof import("../src/escrow");
const run = Date.now().toString(36);
const prov = `sP_${run}`, prov2 = `sP2_${run}`, cust = `sC_${run}`;
const call = <T = any>(fn: any, uid: string, data: unknown, token: Record<string, unknown> = { role: "BUYER" }): Promise<T> => fn.run({ data, auth: { uid, token }, rawRequest: { ip: "1.1.1.1" } });
const COMP = { admin: "compliance", email: "c@test" }, OPS = { admin: "operations", email: "o@test" }, SUPER = { admin: "super_admin", email: "s@test" };
const kyc = (u: string, n: string) => `kyc/${u}/${n}-${run}.jpg`;
const balanced = (j: any) => j.lines.reduce((s: number, l: any) => s + l.debitMinor, 0) === j.lines.reduce((s: number, l: any) => s + l.creditMinor, 0);
let before: any = null;
const lusaka = { lat: -15.4167, lng: 28.2833 };

async function pay(id: string) {
  await call(V.svc_pay, cust, { id });
  const ref = (await db.doc(`svcJobs/${id}`).get()).get("payment.pendingRef");
  await E.processLipilaEvent(ref, "Successful", undefined, {});
  return ref;
}

beforeAll(async () => {
  db = (await import("../src/config")).db; V = await import("../src/svc"); E = await import("../src/escrow");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 })) as any, async () => undefined);
  before = (await db.doc("svcConfig/main").get()).data() ?? null;
  await db.doc("svcConfig/main").delete();
  for (const [u, m] of [[prov, "+260971700001"], [prov2, "+260971700002"], [cust, "+260971700003"]] as const) await db.doc(`users/${u}`).set({ fullName: u, msisdn: m, countryCode: "ZM", role: "BUYER" });
  await db.doc(`commercialPolicies/svccom_${run}`).set({ stream: "service_commission", countryCode: "ZM", currency: "ZMW", categoryId: null, period: null, fixedMinor: 0, pct: 10, minMinor: null, maxMinor: null,
    effectiveFromMs: 0, effectiveToMs: null, status: "ACTIVE", version: 1 });
  (await import("../src/hire/store")).clearHireCache();
});
afterAll(async () => { if (before) await db.doc("svcConfig/main").set(before); else await db.doc("svcConfig/main").delete(); await db.doc(`commercialPolicies/svccom_${run}`).update({ status: "RETIRED" }); });

describe("services: providers", () => {
  it("off by default; Super Admin opens; provider needs documents; compliance verifies (EV only with a high-voltage document)", async () => {
    await expect(call(V.svc_providerSave, prov, { businessName: "Mwila Auto", town: "Lusaka", categories: ["brakes"] })).rejects.toThrow(/aren't open/);
    await call(V.admin_svc_configSave, "s", { countries: { ZM: true } }, SUPER);
    await call(V.svc_providerSave, prov, { businessName: "Mwila Auto", town: "Lusaka", categories: ["brakes", "mechanical", "roadside"], mobile: true, roadside: true, gps: lusaka, radiusKm: 30 });
    await expect(call(V.svc_providerSubmit, prov, {})).rejects.toThrow(/Upload/);
    expect((await call(V.svc_aiDescribe, prov, { businessName: "Mwila Auto", town: "Lusaka", categories: ["brakes", "not-real"], mobile: true })).description).toBe("Mwila Auto offers brakes in Lusaka. We come to you. Send a request with your car's details for a quotation.");
    await expect(call(V.svc_aiDescribe, prov, { businessName: "Mwila Auto", categories: [] })).rejects.toThrow(/services first/);
    await call(V.svc_providerSave, prov, { docs: { idFront: kyc(prov, "f"), idBack: kyc(prov, "b") } });
    expect((await call(V.svc_providerSubmit, prov, {})).status).toBe("PENDING");
    await call(V.admin_svc_providerDecide, "c", { uid: prov, status: "VERIFIED", evQualified: true }, COMP);
    expect((await db.doc(`svcProviders/${prov}`).get()).get("evQualified")).toBe(false); // no high-voltage document
    await call(V.svc_providerSave, prov2, { businessName: "Tow Fast", town: "Lusaka", categories: ["roadside", "towing"], roadside: true, gps: { lat: -15.42, lng: 28.30 }, docs: { idFront: kyc(prov2, "f"), idBack: kyc(prov2, "b") } });
    await call(V.svc_providerSubmit, prov2, {}); await call(V.admin_svc_providerDecide, "c", { uid: prov2, status: "VERIFIED" }, COMP);
    await call(V.svc_catalogSave, prov, { category: "brakes", title: "Brake pads (front)", priceType: "FROM", priceMinor: 45_000 });
    const s = await call(V.svc_search, cust, { countryCode: "ZM", category: "brakes", lat: lusaka.lat, lng: lusaka.lng });
    expect(s.providers.map((p: any) => p.uid)).toContain(prov);
  });
});

describe("services: workshop job end to end", () => {
  let id = "";
  it("request → quote (server-priced) → accept current version → payment switch → pay (held)", async () => {
    id = (await call(V.svc_request, cust, { providerUid: prov, category: "brakes", mode: "WORKSHOP", description: "Squealing brakes", vehicle: { make: "Toyota", model: "Corolla" } })).id;
    await expect(call(V.svc_quote, cust, { id, quote: { lines: [{ kind: "labour", label: "x", amountMinor: 1 }] } })).rejects.toThrow(/Only the provider/);
    const { quote } = await call(V.svc_quote, prov, { id, quote: { lines: [{ kind: "labour", label: "Fit pads", amountMinor: 30_000 }, { kind: "parts", label: "Pads", amountMinor: 70_000 }], totalMinor: 1 } });
    expect(quote).toMatchObject({ totalMinor: 100_000, commissionPreviewMinor: 10_000 });
    const cv = (await call(V.svc_job, cust, { id })).job;
    expect(cv.quote.commissionPreviewMinor).toBeUndefined();
    await expect(call(V.svc_accept, cust, { id, version: 9 })).rejects.toThrow(/changed/);
    await call(V.svc_accept, cust, { id, version: 1 });
    await expect(call(V.svc_pay, cust, { id })).rejects.toThrow(/isn't open/);
    await call(V.admin_svc_configSave, "s", { payments: { ZM: true } }, SUPER);
    const ref = await pay(id);
    expect((await db.doc(`svcJobs/${id}`).get()).get("state")).toBe("PAID");
    expect(balanced((await db.doc(`ledger_journal/svp_${ref}`).get()).data())).toBe(true);
  });
  it("job card, extra work approved and paid, completion, customer confirms → provider credited, commission recorded", async () => {
    await call(V.svc_start, prov, { id });
    await call(V.svc_card, prov, { id, note: "Front pads worn to metal; discs scored.", parts: [{ name: "Brake pads", qty: 1 }] });
    await expect(call(V.svc_quote, prov, { id, quote: { lines: [{ kind: "parts", label: "Discs", amountMinor: 50_000 }] } })).rejects.toThrow(/Explain why/);
    await call(V.svc_quote, prov, { id, reason: "Discs too scored to reuse", quote: { lines: [{ kind: "parts", label: "Discs", amountMinor: 50_000 }] } });
    expect((await db.doc(`svcJobs/${id}`).get()).get("state")).toBe("AWAITING_APPROVAL");
    await call(V.svc_accept, cust, { id, version: 2 });
    await pay(id);
    const j = (await db.doc(`svcJobs/${id}`).get()).data()!;
    expect(j).toMatchObject({ state: "IN_PROGRESS", paid: expect.objectContaining({ totalMinor: 150_000, commissionMinor: 15_000 }) });
    await call(V.svc_complete, prov, { id, summary: "Pads and discs replaced." });
    const card = (await call(V.svc_job, cust, { id })).card;
    expect(card).toHaveLength(1);
    const before = Number((await db.doc(`sellerStats/${prov}`).get()).get("earningsNgwee") ?? 0);
    const r = await call(V.svc_confirm, cust, { id, rating: 5 });
    expect(r.settlement).toMatchObject({ providerMinor: 135_000, commissionMinor: 15_000, refundMinor: 0 });
    expect(Number((await db.doc(`sellerStats/${prov}`).get()).get("earningsNgwee"))).toBe(before + 135_000);
    expect(balanced((await db.doc(`ledger_journal/sst_${id}`).get()).data())).toBe(true);
    await expect(call(V.svc_confirm, cust, { id })).rejects.toThrow(/nothing to confirm/);
  });
});

describe("services: no commission without a rate, and agreed terms", () => {
  const H = () => import("../src/hire/store");
  it("no rate means no commission; a rate set by a Super Admin is before tax; extra work keeps the job's terms; older jobs stay as they were", async () => {
    const pol = db.doc(`commercialPolicies/svccom_${run}`);
    await pol.update({ status: "RETIRED" }); (await H()).clearHireCache();
    const start = async () => { const id = (await call(V.svc_request, cust, { providerUid: prov, category: "brakes", mode: "WORKSHOP", description: "Rate check" })).id;
      const { quote } = await call(V.svc_quote, prov, { id, quote: { lines: [{ kind: "labour", label: "Work", amountMinor: 100_000 }], taxPct: 16 } });
      await call(V.svc_accept, cust, { id, version: 1 }); await pay(id); await call(V.svc_start, prov, { id }); return { id, quote }; };
    const extra = async (id: string) => (await call(V.svc_quote, prov, { id, reason: "More work needed", quote: { lines: [{ kind: "labour", label: "More", amountMinor: 50_000 }] } })).quote.commissionPreviewMinor;
    const none = await start();
    expect(none.quote).toMatchObject({ totalMinor: 116_000, commissionPreviewMinor: 0, providerNetPreviewMinor: 116_000 });
    await pol.update({ status: "ACTIVE", pct: 10, beforeTax: true }); (await H()).clearHireCache();
    const a = await start(), b = await start();
    expect(a.quote).toMatchObject({ totalMinor: 116_000, commissionPreviewMinor: 10_000, providerNetPreviewMinor: 106_000 });
    expect((await call(V.svc_job, cust, { id: a.id })).job.quote.commissionTerms).toBeUndefined();
    const { FieldValue } = await import("firebase-admin/firestore");
    await db.doc(`svcJobs/${b.id}`).update({ "quote.commissionTerms": FieldValue.delete() }); // quoted before the rule
    await pol.update({ status: "RETIRED" }); (await H()).clearHireCache();
    expect(await extra(b.id)).toBe(0);
    await pol.update({ status: "ACTIVE", pct: 25 }); (await H()).clearHireCache();
    expect(await extra(a.id)).toBe(5_000);
    expect(await call(V.admin_svc_config, "o", {}, OPS)).not.toHaveProperty("commissionPolicies"); // the rate has one screen: Automotive commission
    expect(await extra(none.id)).toBe(0);
    await pol.update({ pct: 10, beforeTax: FieldValue.delete() }); (await H()).clearHireCache();
  });
});

describe("services: roadside, EV guard, disputes, cancellation, expiry", () => {
  it("roadside request goes to nearby providers; the first to accept gets it, the other can't", async () => {
    const { id, offered } = await call(V.svc_request, cust, { mode: "ROADSIDE", description: "Flat battery on Great East Road", location: { ...lusaka, address: "Great East Rd" } });
    expect(offered).toBe(2);
    const [a, b] = await Promise.allSettled([call(V.svc_claim, prov, { id }), call(V.svc_claim, prov2, { id })]);
    expect([a, b].filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((await db.doc(`svcJobs/${id}`).get()).get("state")).toBe("REQUESTED");
  });
  it("EV work only with a verified high-voltage provider", async () => {
    await expect(call(V.svc_request, cust, { providerUid: prov, category: "mechanical", mode: "WORKSHOP", description: "Motor fault", vehicle: { make: "Nissan", model: "Leaf", ev: true } })).rejects.toThrow(/high-voltage/);
  });
  it("dispute after completion: staff refund part; paid cancellation before work refunds in full; unanswered requests expire", async () => {
    const id = (await call(V.svc_request, cust, { providerUid: prov, category: "brakes", mode: "WORKSHOP", description: "Brake check please" })).id;
    await call(V.svc_quote, prov, { id, quote: { lines: [{ kind: "labour", label: "Check", amountMinor: 20_000 }] } });
    await call(V.svc_accept, cust, { id, version: 1 }); await pay(id);
    await call(V.svc_start, prov, { id }); await call(V.svc_complete, prov, { id });
    await call(V.svc_dispute, cust, { id, reason: "Brakes still squeal, work not done properly." });
    await expect(call(V.admin_svc_disputeDecide, "o", { id, refundMinor: 999_999, note: "Reviewed photos and call." }, OPS)).rejects.toThrow(/between zero/);
    const r = await call(V.admin_svc_disputeDecide, "o", { id, refundMinor: 10_000, note: "Half refunded; partial work done." }, OPS);
    expect(r.settlement).toMatchObject({ refundMinor: 10_000, commissionMinor: 1_000, providerMinor: 9_000 });
    expect((await db.doc(`payouts/SELO-REF-SVC-${id}`).get()).get("amountNgwee")).toBe(10_000);
    const c = (await call(V.svc_request, cust, { providerUid: prov, category: "brakes", mode: "WORKSHOP", description: "Another job" })).id;
    await call(V.svc_quote, prov, { id: c, quote: { lines: [{ kind: "labour", label: "Job", amountMinor: 40_000 }] } });
    await call(V.svc_accept, cust, { id: c, version: 1 }); await pay(c);
    expect((await call(V.svc_cancel, cust, { id: c })).refundMinor).toBe(40_000);
    const e = (await call(V.svc_request, cust, { providerUid: prov, category: "brakes", mode: "WORKSHOP", description: "Will expire" })).id;
    await db.doc(`svcJobs/${e}`).update({ deadlineMs: Date.now() - 1 });
    await V.svcTick();
    expect((await db.doc(`svcJobs/${e}`).get()).get("state")).toBe("CANCELLED");
  });
});

describe("electrification: charging stations and EV-only services", () => {
  let EV: typeof import("../src/ev");
  beforeAll(async () => { EV = await import("../src/ev"); });
  it("owner adds a station; hidden until verified; drivers find it by connector and distance and report status (rate-limited)", async () => {
    const { id } = await call(EV.ev_stationSave, prov, { name: "Arcades Charge", town: "Lusaka", lat: -15.40, lng: 28.32, connectors: [{ type: "CCS2", powerKw: 60, count: 2 }], access: "PUBLIC", pricing: "Set by the station" });
    expect((await call(EV.ev_stations, cust, { countryCode: "ZM" })).stations.map((s: any) => s.id)).not.toContain(id);
    await call(EV.admin_ev_stationDecide, "c", { id, verified: true }, COMP);
    const s = await call(EV.ev_stations, cust, { countryCode: "ZM", connector: "CCS2", lat: lusaka.lat, lng: lusaka.lng, km: 20 });
    const st = s.stations.find((x: any) => x.id === id);
    expect(st).toMatchObject({ speed: "Rapid DC", status: "OPERATIONAL", stale: false });
    expect((await call(EV.ev_stations, cust, { countryCode: "ZM", connector: "CHAdeMO" })).stations.map((x: any) => x.id)).not.toContain(id);
    await call(EV.ev_report, cust, { id, status: "OUT_OF_ORDER" });
    await expect(call(EV.ev_report, cust, { id, status: "OPERATIONAL" })).rejects.toThrow(/recently/);
    expect((await call(EV.ev_stations, cust, { countryCode: "ZM" })).stations.find((x: any) => x.id === id)).toMatchObject({ status: "OUT_OF_ORDER", reportedBy: "driver" });
  });
  it("EV charger installation and EV maintenance only with an EV-qualified provider", async () => {
    await call(V.svc_providerSave, prov, { categories: ["brakes", "mechanical", "roadside", "ev_charger_install"] });
    await expect(call(V.svc_request, cust, { providerUid: prov, category: "ev_charger_install", mode: "WORKSHOP", description: "Install a 7 kW wallbox" })).rejects.toThrow(/high-voltage/);
  });
});

describe("automotive router end to end", () => {
  it("app and back office calls reach the real handlers through auto_api / admin_auto_api", async () => {
    const R = await import("../src/autoApi");
    const cats = await (R.auto_api as any).run({ data: { fn: "svc_categories", data: {} }, auth: { uid: cust, token: { role: "BUYER" } }, rawRequest: { ip: "1.1.1.1" } });
    expect(cats.categories.length).toBeGreaterThan(20);
    const cfg = await (R.admin_auto_api as any).run({ data: { fn: "admin_svc_config", data: {} }, auth: { uid: "o", token: OPS }, rawRequest: { ip: "1.1.1.1" } });
    expect(cfg.config.countries.ZM).toBe(true);
    await expect((R.auto_api as any).run({ data: { fn: "svc_jobs", data: { as: "customer" } } })).rejects.toThrow(/log in/i);
  });
});
