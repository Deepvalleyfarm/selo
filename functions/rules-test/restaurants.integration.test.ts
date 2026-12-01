/**
 * Restaurant enterprise Phase 2 against the Firestore emulator: scenario A up to approval (apply, contract,
 * approve → subdomain claimed), staff invitation and branch scoping, and scenario D refusals (another
 * restaurant's data, duplicate subdomains, forged edge headers, wrong-number invitations), plus the rules.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.MERCHANT_EDGE_SECRET = "edge-test-secret";
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { readFileSync } from "node:fs";
import { doc, getDoc } from "firebase/firestore";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let r: typeof import("../src/restaurants/orgs");
let model: typeof import("../src/restaurants/model");
let env: RulesTestEnvironment;
const run = Date.now().toString(36);
const seller = (uid: string, data: unknown) => ({ data, auth: { uid, token: { role: "SELLER" } }, rawRequest: {} }) as any;
const user = (uid: string, data: unknown, role = "BUYER") => ({ data, auth: { uid, token: { role } }, rawRequest: {} }) as any;
const admin = (data: unknown, role = "super_admin") => ({ data, auth: { uid: `adm_${run}`, token: { admin: role, email: "a@x" } }, rawRequest: {} }) as any;
const call = <T = any>(fn: any, req: any): Promise<T> => fn.run(req);
const app = (brand: string, extra: Record<string, unknown> = {}) => ({ ownership: "independent", brandName: brand, registeredName: `${brand} Ltd`,
  category: "Fast food", contactPhone: "0971234567", address: "Cairo Road 1", city: "Lusaka", serviceModes: ["delivery", "collection"],
  hours: { mon: { open: "08:00", close: "22:00" } }, ...extra });

const ownerA = `ownA_${run}`, ownerB = `ownB_${run}`, cashier = `cash_${run}`, stranger = `str_${run}`;
const slugA = `crunchy${run}`.slice(0, 30), slugB = `lion${run}`.slice(0, 30);
let orgA = "", orgB = "", branchA = "";

beforeAll(async () => {
  db = (await import("../src/config")).db;
  r = await import("../src/restaurants/orgs");
  model = await import("../src/restaurants/model");
  env = await initializeTestEnvironment({ projectId: "demo-selo", firestore: { rules: readFileSync("../firebase/firestore.rules", "utf8"), host: "127.0.0.1", port: 8080 } });
  await db.doc(`users/${cashier}`).set({ fullName: "Chanda Cashier", msisdn: "+260966000111" });
  await db.doc(`users/${stranger}`).set({ fullName: "Not Invited", msisdn: "+260955000222" });
});
afterAll(async () => { await env?.cleanup(); });

describe("scenario A: an independent restaurant registers and is approved", () => {
  it("an existing seller applies; buyers can't", async () => {
    await expect(call(r.restaurant_apply, user(stranger, app("Nope")))).rejects.toThrow(/isn't available/);
    const a = await call(r.restaurant_apply, seller(ownerA, { ...app("Crunchy King"), slug: slugA }));
    expect(a.status).toBe("pending_review"); orgA = a.orgId;
    const b = await call(r.restaurant_apply, seller(ownerB, { ...app("Hungry Lion"), slug: slugB })); orgB = b.orgId;
    const mine = await call(r.restaurant_mine, user(ownerA, {}, "SELLER"));
    expect(mine.orgs).toHaveLength(1); expect(mine.orgs[0]).toMatchObject({ role: "owner", status: "pending_review", proposedSlug: slugA, hqUrl: null });
  });
  it("approval needs contract rates first, then claims the subdomain", async () => {
    await expect(call(r.admin_reviewRestaurant, admin({ orgId: orgA, decision: "approve" }))).rejects.toThrow(/contract/);
    await expect(call(r.admin_setRestaurantContract, admin({ orgId: orgA, contract: { commissionPct: 90, processingFeePct: 2, effectiveFrom: "2026-12-01" } }))).rejects.toThrow(/commissionPct/);
    await call(r.admin_setRestaurantContract, admin({ orgId: orgA, contract: { commissionPct: 12, processingFeePct: 2.5, effectiveFrom: "2026-12-01" } }));
    const ok = await call(r.admin_reviewRestaurant, admin({ orgId: orgA, decision: "approve" }));
    expect(ok).toMatchObject({ status: "active", slug: slugA, hqUrl: `https://${slugA}.selonachipa.com` });
    expect((await db.doc(`domains/${slugA}`).get()).data()).toMatchObject({ orgId: orgA, status: "active" });
    await expect(call(r.admin_reviewRestaurant, admin({ orgId: orgA, decision: "approve" }))).rejects.toThrow(/can't be approved/);
  });
  it("a second restaurant can never take the same subdomain", async () => {
    await call(r.admin_setRestaurantContract, admin({ orgId: orgB, contract: { commissionPct: 10, processingFeePct: 2, effectiveFrom: "2026-12-01" } }));
    await expect(call(r.admin_reviewRestaurant, admin({ orgId: orgB, decision: "approve", slug: slugA }))).rejects.toThrow(/taken/);
    await expect(call(r.admin_reviewRestaurant, admin({ orgId: orgB, decision: "approve", slug: "admin" }))).rejects.toThrow(/reserved/);
    expect((await call(r.admin_reviewRestaurant, admin({ orgId: orgB, decision: "approve", slug: slugB }))).slug).toBe(slugB);
    const check = await call(r.domain_check, user(stranger, { slug: slugA }));
    expect(check.available).toBe(false); expect(check.suggestions.length).toBeGreaterThan(0);
  });
  it("only operations or compliance admins review; only finance sets rates", async () => {
    await expect(call(r.admin_reviewRestaurant, admin({ orgId: orgA, decision: "reject", note: "nope nope" }, "finance"))).rejects.toThrow(/role/);
    await expect(call(r.admin_setRestaurantContract, admin({ orgId: orgA, contract: {} }, "support"))).rejects.toThrow(/role/);
  });
});

describe("staff and branches", () => {
  it("the owner invites a cashier to one branch; only that phone number can accept", async () => {
    const got = await call(r.restaurant_get, user(ownerA, { orgId: orgA }, "SELLER"));
    branchA = got.branches[0].branchId;
    expect(got.contract).toMatchObject({ commissionPct: 12 });
    const inv = await call(r.staff_invite, user(ownerA, { orgId: orgA, msisdn: "0966000111", role: "cashier", branchIds: [branchA] }, "SELLER"));
    await expect(call(r.staff_accept, user(stranger, { inviteId: inv.inviteId }))).rejects.toThrow(/isn't for this account/);
    expect(await call(r.staff_accept, user(cashier, { inviteId: inv.inviteId }))).toMatchObject({ orgId: orgA, role: "cashier" });
    await expect(call(r.staff_accept, user(cashier, { inviteId: inv.inviteId }))).rejects.toThrow(/isn't for this account/);
  });
  it("a cashier sees only their branch, no contract, and can't manage staff or branches", async () => {
    const got = await call(r.restaurant_get, user(cashier, { orgId: orgA }));
    expect(got.branches.map((b: any) => b.branchId)).toEqual([branchA]);
    expect(got.contract).toBeUndefined(); expect(got.org.tpin).toBeUndefined();
    await expect(call(r.staff_invite, user(cashier, { orgId: orgA, msisdn: "0955000222", role: "kitchen", branchIds: [branchA] }))).rejects.toThrow(/role can't/);
    await expect(call(r.branch_upsert, user(cashier, { orgId: orgA, brandId: "x", name: "New" }))).rejects.toThrow(/role can't/);
  });
  it("independent restaurants keep one brand; head office opens branches", async () => {
    await expect(call(r.brand_upsert, user(ownerA, { orgId: orgA, name: "Second brand" }, "SELLER"))).rejects.toThrow(/one brand/);
    const brandId = (await call(r.restaurant_get, user(ownerA, { orgId: orgA }, "SELLER"))).brands[0].brandId;
    const b = await call(r.branch_upsert, user(ownerA, { orgId: orgA, brandId, name: "Woodlands", address: "Woodlands Mall", city: "Lusaka",
      serviceModes: ["delivery"], hours: { sat: { open: "10:00", close: "20:00" } } }, "SELLER"));
    expect(b.branchId).toMatch(/^bch_/);
  });
  it("the last owner can't be suspended or demoted", async () => {
    await expect(call(r.staff_update, user(ownerA, { orgId: orgA, uid: ownerA, role: "corporate_admin" }, "SELLER"))).rejects.toThrow(/at least one active owner/);
  });
});

describe("scenario D: tenant isolation", () => {
  it("another restaurant's owner, and strangers, are refused", async () => {
    await expect(call(r.restaurant_get, user(ownerB, { orgId: orgA }, "SELLER"))).rejects.toThrow(/don't have access/);
    await expect(call(r.restaurant_get, user(stranger, { orgId: orgA }))).rejects.toThrow(/don't have access/);
    await expect(call(r.staff_invite, user(ownerB, { orgId: orgA, msisdn: "0955000222", role: "owner" }, "SELLER"))).rejects.toThrow(/don't have access/);
    await expect(call(r.restaurant_get, user(ownerA, { orgId: "../orgs/x" }, "SELLER"))).rejects.toThrow(/don't have access/);
  });
  it("rules: members read their own org; others, branch-scoped staff and the public are refused", async () => {
    // The functions write to the project's named database; the rules client reads the emulator default one, so copy the docs across.
    const copy = [db.doc(`orgs/${orgA}`), db.doc(`domains/${slugA}`), ...(await db.collection("orgMembers").where("orgId", "==", orgA).get()).docs.map((d) => d.ref),
      ...(await db.collection(`orgs/${orgA}/branches`).get()).docs.map((d) => d.ref), ...(await db.collection(`orgs/${orgA}/contracts`).get()).docs.map((d) => d.ref)];
    await env.withSecurityRulesDisabled(async (ctx) => {
      const { setDoc: put } = await import("firebase/firestore");
      for (const ref of copy) { const snap = await ref.get(); if (snap.exists) await put(doc(ctx.firestore(), ref.path), JSON.parse(JSON.stringify(snap.data()))); }
    });
    const as = (uid: string, claims: Record<string, unknown> = { role: "BUYER" }) => env.authenticatedContext(uid, claims).firestore();
    await assertSucceeds(getDoc(doc(as(ownerA), "orgs", orgA)));
    await assertFails(getDoc(doc(as(ownerB), "orgs", orgA)));
    await assertFails(getDoc(doc(as(stranger), "orgs", orgA)));
    await assertSucceeds(getDoc(doc(as(cashier), `orgs/${orgA}/branches/${branchA}`)));
    const other = (await db.collection(`orgs/${orgA}/branches`).get()).docs.find((d) => d.id !== branchA)!.id;
    await assertFails(getDoc(doc(as(cashier), `orgs/${orgA}/branches/${other}`)));
    const contract = (await db.collection(`orgs/${orgA}/contracts`).get()).docs[0].id;
    await assertFails(getDoc(doc(as(cashier), `orgs/${orgA}/contracts/${contract}`)));
    await assertSucceeds(getDoc(doc(as(ownerA), `orgs/${orgA}/contracts/${contract}`)));
    await assertFails(getDoc(doc(as(ownerA), "domains", slugA)));
    await assertSucceeds(getDoc(doc(as("ops", { admin: "operations" }), "domains", slugA)));
  });
  it("the edge resolver answers only signed requests, and only for live headquarters", async () => {
    const hit = async (host: string, sign = true, ts = Date.now()) => {
      const headers: Record<string, string> = { "x-selo-host": host, "x-selo-ts": String(ts), "x-selo-sig": sign ? model.edgeSignature(host, ts, "edge-test-secret") : "0".repeat(64) };
      let status = 200, body: any = null;
      const res: any = { set: () => res, setHeader: () => res, getHeader: () => undefined, on: () => res, once: () => res, emit: () => true, end: () => res, status: (s: number) => { status = s; return res; }, json: (b: unknown) => { body = b; return res; } };
      await (r.merchant_edge as any)({ get: (k: string) => headers[k.toLowerCase()], method: "GET", headers }, res);
      return { status, body };
    };
    expect(await hit(`${slugA}.selonachipa.com`)).toMatchObject({ status: 200, body: { kind: "hq", orgId: orgA, slug: slugA } });
    expect((await hit(`${slugA}.selonachipa.com`, false)).status).toBe(401);
    expect((await hit(`${slugA}.selonachipa.com`, true, Date.now() - 10 * 60_000)).status).toBe(401);
    expect((await hit(`nobody${run}.selonachipa.com`)).status).toBe(404);
    expect((await hit("merchant.selonachipa.com")).body).toEqual({ kind: "portal" });
    // rename: the old name redirects; suspension takes the headquarters offline
    const renamed = `${slugA}x`.slice(0, 38);
    await call(r.admin_restaurantDomain, admin({ orgId: orgA, action: "rename", slug: renamed }, "operations"));
    expect((await hit(`${slugA}.selonachipa.com`)).body).toEqual({ kind: "redirect", location: `https://${renamed}.selonachipa.com` });
    await expect(call(r.admin_restaurantDomain, admin({ orgId: orgA, action: "suspend", reason: "" }, "operations"))).rejects.toThrow(/reason/);
    await call(r.admin_restaurantDomain, admin({ orgId: orgA, action: "suspend", reason: "Unpaid fees" }, "operations"));
    expect((await hit(`${renamed}.selonachipa.com`)).status).toBe(404);
    await expect(call(r.restaurant_get, user(ownerA, { orgId: orgA }, "SELLER"))).resolves.toBeTruthy(); // owner still reads; portal shows suspended
    await call(r.admin_restaurantDomain, admin({ orgId: orgA, action: "resume" }, "operations"));
    expect((await hit(`${renamed}.selonachipa.com`)).body.kind).toBe("hq");
  });
  it("every sensitive change is in the organisation's audit log", async () => {
    const actions = (await db.collection("orgAudit").where("orgId", "==", orgA).get()).docs.map((d) => d.get("action"));
    for (const a of ["application.submitted", "contract.added", "application.approved", "staff.invited", "staff.joined", "branch.created", "domain.renamed", "org.suspended", "org.resumed"])
      expect(actions).toContain(a);
  });
});

describe("rejection", () => {
  it("a rejected application carries the reason and can be resubmitted", async () => {
    const owner = `ownC_${run}`;
    const a = await call(r.restaurant_apply, seller(owner, app("Pizza Place")));
    await expect(call(r.admin_reviewRestaurant, admin({ orgId: a.orgId, decision: "reject", note: "" }))).rejects.toThrow(/reason/);
    await call(r.admin_reviewRestaurant, admin({ orgId: a.orgId, decision: "reject", note: "Add your PACRA certificate" }));
    const mine = await call(r.restaurant_mine, user(owner, {}, "SELLER"));
    expect(mine.orgs[0]).toMatchObject({ status: "rejected", reviewNote: "Add your PACRA certificate" });
    const again = await call(r.restaurant_apply, seller(owner, app("Pizza Place", { pacraNumber: "120190012345" })));
    expect(again).toMatchObject({ orgId: a.orgId, resubmitted: true, status: "pending_review" });
    const actions = (await db.collection("orgAudit").where("orgId", "==", a.orgId).get()).docs.map((d) => d.get("action"));
    expect(actions).toEqual(expect.arrayContaining(["application.submitted", "application.rejected", "application.resubmitted"]));
  });
});
