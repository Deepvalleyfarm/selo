/** selonachipa.com partner form (emulator): application → back office list → approval email with fees → linked at sign-in. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.OPEN_API_ENC_KEY = process.env.OPEN_API_ENC_KEY || "it-enc-key-0123456789";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore; let S: typeof import("../src/site/partnerSite"); let P: typeof import("../src/franchise/partners");
const sent: any[] = [];
const call = (fn: unknown, req: unknown): Promise<any> => (fn as any).run(req);
const T = Date.now().toString(36);
const pub = (data: any, ip = "10.1.1.1") => ({ data, auth: null, rawRequest: { ip, headers: {} } });
const admin = (role: string, data: any = {}) => ({ data, auth: { uid: `adm-${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]).toString("base64");
const PDF = Buffer.from("%PDF-1.4 test").toString("base64");

beforeAll(async () => {
  db = (await import("../src/config")).db;
  S = await import("../src/site/partnerSite");
  P = await import("../src/franchise/partners");
  (await import("../src/rails/email"))._setEmailTransport((async (_url: any, init: any) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: "m1" }), { status: 200 }); }) as typeof fetch);
  await db.doc("railProviders/test_email").set({ kind: "email", type: "generic_rest", name: "Test mail", status: "active",
    config: { baseUrl: "https://mail.test", from: "noreply@provider.test", fromName: "Provider", ops: { send: { path: "/send" } } }, secretsEnc: {} });
  await db.doc("railsConfig/email").set({ active: "test_email", backup: null, autoFailover: false });
  await db.doc("countries/MW").set({ name: "Malawi", operatingStatus: "pilot", callingCode: "265" }, { merge: true });
  await db.doc(`territories/t-lsk-${T}`).set({ name: "Lusaka", countryCode: "ZM", published: true, status: "active", type: "city" });
});

describe("Become a Territory Partner (website)", () => {
  it("landing lists configured countries (operating ones flagged) with their cities, and the modules", async () => {
    const l = await S.SITE_FNS.site_landing(pub({})) as any;
    expect(l.countries[0]).toMatchObject({ code: "ZM", operating: true });
    expect(l.countries[0].cities.map((c: any) => c.name)).toContain("Lusaka");
    expect(l.countries.find((c: any) => c.code === "MW")).toMatchObject({ name: "Malawi", operating: true });
    expect(l.modules.map((m: any) => m.id)).toContain("logistics");
  });

  it("an application is received, stored with its documents, listed for the back office and confirmed by email", async () => {
    await expect(S.SITE_FNS.site_apply(pub({ fullName: "Inonge Imasiku", email: "inonge@example.com", phone: "0978070734", modules: ["logistics"], countryCode: "ZM", cities: ["Lusaka"],
      businessName: "Copperbelt Ventures", idFile: JPG }))).rejects.toThrow(/company registration/);
    await expect(S.SITE_FNS.site_apply(pub({ fullName: "Inonge Imasiku", email: "inonge@example.com", phone: "0978070734", modules: ["logistics"], countryCode: "ZM", cities: ["Lusaka"],
      idFile: Buffer.from("<html>").toString("base64") }))).rejects.toThrow(/JPG or PNG\) or a PDF/);
    const before = sent.length;
    const r = await S.SITE_FNS.site_apply(pub({ fullName: "Inonge Imasiku", email: "inonge@example.com", phone: "0978070734", modules: ["logistics", "restaurants"], countryCode: "ZM",
      cities: ["Lusaka"], businessName: "Copperbelt Ventures", idFile: JPG, registrationFile: PDF, message: "We run 12 riders in Lusaka." })) as any;
    expect(r).toMatchObject({ ok: true, emailed: true, ref: expect.stringMatching(/^SNP-\d{4}-[A-Z0-9]{6}$/) });
    const mails = sent.slice(before);
    expect(mails[0]).toMatchObject({ to: "inonge@example.com", from: "SeloNaChipa Partnership Team <admin@selonachipa.com>" });
    expect(mails[0].subject).toContain(r.ref);
    expect(mails[0].html).toContain("SeloNaChipa Partnership Team");
    expect(mails[1].to).toBe("admin@selonachipa.com");
    const list = await call(P.admin_partnerApplications, admin("super_admin"));
    const row = list.applications.find((a: any) => a.webRef === r.ref);
    expect(row).toMatchObject({ channel: "website", status: "WEB_RECEIVED", applicant: "Inonge Imasiku", business: "Copperbelt Ventures", phone: "+260978070734", cities: ["Lusaka"] });
    expect(row.documents.sort()).toEqual(["businessCertificate", "idDocument"]);
    const docs = await S.SITE_FNS.admin_webApplication_documents(admin("compliance", { applicationId: row.id })) as any;
    expect(docs.documents).toBeTypeOf("object"); // signed links need real credentials (production); the emulator can't sign
    const stored = (await db.doc(`franchiseApplications/${row.id}`).get()).get("kyc");
    const { getStorage } = await import("firebase-admin/storage");
    expect((await getStorage().bucket().file(stored.idDocument).exists())[0]).toBe(true);
    expect(stored.businessCertificate).toMatch(/^partner-applications\/.+\/company-registration-.+\.pdf$/);
    // honeypot and rate limit
    expect(await S.SITE_FNS.site_apply(pub({ website: "spam" }))).toMatchObject({ ok: true });
  });

  it("approval emails success with how to pay; the applicant's account picks the application up at sign-in", async () => {
    const list = await call(P.admin_partnerApplications, admin("super_admin"));
    const row = list.applications.find((a: any) => a.channel === "website" && a.status === "WEB_RECEIVED" && a.applicant === "Inonge Imasiku");
    await expect(S.SITE_FNS.admin_webApplication_decide(admin("analyst", { applicationId: row.id, decision: "approve" }))).rejects.toThrow(/role/);
    const before = sent.length;
    expect(await S.SITE_FNS.admin_webApplication_decide(admin("country_director", { applicationId: row.id, decision: "approve" })).catch((e) => e.message)).toMatch(/outside your countries|role/);
    const ok = await S.SITE_FNS.admin_webApplication_decide(admin("super_admin", { applicationId: row.id, decision: "approve" })) as any;
    expect(ok).toMatchObject({ ok: true, emailed: true });
    const m = sent.slice(before)[0];
    expect(m.subject).toMatch(/was successful/);
    expect(m.text).toMatch(/application fee and the territory subscription fees/);
    expect(m.text).toContain("https://selonachipa.com/business");
    expect((await db.doc(`franchiseApplications/${row.id}`).get()).get("status")).toBe("WEB_APPROVED");
    // The applicant signs in with the same number → linked to their account
    const uid = `web-applicant-${T}`;
    await db.doc(`users/${uid}`).set({ fullName: "Inonge Imasiku", msisdn: "+260978070734", role: "BUYER" });
    const mine = await call(P.partner_applicationMine, { auth: { uid, token: {} }, data: {} });
    expect(mine.applications.find((a: any) => a.id === row.id)).toMatchObject({ status: "SUBMITTED" });
    expect((await db.doc(`franchiseApplications/${row.id}`).get()).get("applicantUid")).toBe(uid);
  });

  it("a rejection needs a reason and emails it", async () => {
    const r = await S.SITE_FNS.site_apply(pub({ fullName: "Bwalya Mumba", email: "bwalya@example.org", phone: "0977111222", modules: ["automotive"], countryCode: "MW", cities: [],
      idFile: JPG }, "10.2.2.2")).catch((e) => e.message);
    expect(r).toMatch(/at least one city|cities/);
    const ok = await S.SITE_FNS.site_apply(pub({ fullName: "Bwalya Mumba", email: "bwalya@example.org", phone: "0977111222", modules: ["automotive"], countryCode: "ZM", cities: ["Lusaka"], idFile: JPG }, "10.2.2.2")) as any;
    const id = (await db.collection("franchiseApplications").where("webRef", "==", ok.ref).get()).docs[0].id;
    await expect(S.SITE_FNS.admin_webApplication_decide(admin("super_admin", { applicationId: id, decision: "reject" }))).rejects.toThrow(/reason/);
    const before = sent.length;
    await S.SITE_FNS.admin_webApplication_decide(admin("super_admin", { applicationId: id, decision: "reject", note: "Lusaka already has a partner." }));
    expect(sent.slice(before)[0].text).toContain("Reason: Lusaka already has a partner.");
  });

  it("an activated partner gets its own web address, unique in the registry", async () => {
    const { claimPartnerSlug } = await import("../src/site/partnerSlug");
    await db.doc(`orgs/org1-${T}`).set({ kind: "territory_partner", name: `Copperbelt Ventures ${T} Ltd`, status: "active" });
    await db.doc(`orgs/org2-${T}`).set({ kind: "territory_partner", name: `Copperbelt Ventures ${T}`, status: "active" });
    const a = await claimPartnerSlug(`org1-${T}`), b = await claimPartnerSlug(`org2-${T}`);
    expect(a).toBe(`copperbelt-ventures-${T}`);
    expect(b).toBe(`copperbelt-ventures-${T}-2`);
    expect((await db.doc(`domains/${a}`).get()).data()).toMatchObject({ orgId: `org1-${T}`, kind: "business", status: "active" });
  });
});
