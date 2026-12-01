/** Restaurant Phases 6–7: integration rules, SSRF guard, mapping, order events, notifications, delivery stages, assistant, reports. */
import { describe, expect, it } from "vitest";
import { buildFacts, insights, type OrderFact } from "../src/restaurants/assistant-rules";
import { deliveryStage, dispatchAt, metres } from "../src/restaurants/delivery";
import { statement } from "../src/restaurants/finance-rules";
import { blockedIp, cleanConfig, health, inboundAction, mapOutbound, parseMenuCsv, setPath, standardOrder, urlProblem } from "../src/restaurants/integration-rules";
import { recipients, rulesFor } from "../src/restaurants/notifications";
import { orderChanges } from "../src/restaurants/order-events";
import { buildReport, network, reportCsv } from "../src/restaurants/report-rules";

const base = { connector: "custom_api", name: "Head office POS", baseUrl: "https://pos.example.com/api/", auth: "bearer", events: ["order.paid", "order.ready"],
  endpoints: { "order.paid": { method: "POST", path: "/orders" }, health: { path: "/ping" } } };

describe("integration configuration", () => {
  it("accepts a valid custom API and normalises it", () => {
    const { config } = cleanConfig(base);
    expect(config).toMatchObject({ baseUrl: "https://pos.example.com/api", env: "test", retry: { maxAttempts: 6 }, endpoints: { health: { method: "GET", path: "/ping" } } });
  });
  it("refuses unsafe addresses, headers and paths", () => {
    expect(cleanConfig({ ...base, baseUrl: "http://pos.example.com" }).problem).toMatch(/https/);
    expect(cleanConfig({ ...base, baseUrl: "https://10.0.0.5/api" }).problem).toMatch(/private/);
    expect(cleanConfig({ ...base, baseUrl: "https://localhost/api" }).problem).toMatch(/public/);
    expect(cleanConfig({ ...base, baseUrl: "https://metadata.google.internal" }).problem).toMatch(/public/);
    expect(cleanConfig({ ...base, baseUrl: "https://user:pw@pos.example.com" }).problem).toMatch(/passwords/);
    expect(cleanConfig({ ...base, baseUrl: "https://pos.example.com:22" }).problem).toMatch(/ports/);
    expect(cleanConfig({ ...base, headers: { Authorization: "x" } }).problem).toMatch(/isn't allowed/);
    expect(cleanConfig({ ...base, headers: { "X-Tenant": "a\r\nb" } }).problem).toMatch(/invalid/);
    expect(cleanConfig({ ...base, endpoints: { "order.paid": { path: "/../admin" } } }).problem).toMatch(/path/);
    expect(cleanConfig({ ...base, orderStatusMap: { done: "refund" } }).problem).toMatch(/accept, preparing, ready or reject/);
    expect(cleanConfig({ ...base, connector: "lightspeed" }).problem).toMatch(/supported connector/);
  });
  it("blocks private, loopback, link-local, CGNAT and metadata addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "::ffff:10.0.0.1", "224.0.0.1"]) expect(blockedIp(ip)).toBe(true);
    for (const ip of ["8.8.8.8", "41.72.100.1", "2c0f:fe38::1"]) expect(blockedIp(ip)).toBe(false);
    expect(urlProblem("https://api.pos-vendor.co.zm/v1")).toBeNull();
  });
});

describe("mapping", () => {
  const o = { state: "ESCROW_LOCKED", kitchen: { status: "awaiting_acceptance" }, branchId: "b1", paidRef: "SELO-COL-1", buyerName: "Mwila Banda", createdMs: 0,
    items: [{ listingId: "L1", title: "Burger", qty: 2, unitNgwee: 5000, lineNgwee: 10000, mods: ["Large"] }], goodsNgwee: 10000, totalNgwee: 10000 };
  const maps = { productMap: { "POS-77": "L1" }, branchMap: { "STORE-3": "b1" }, paymentStatusMap: { PAID: "settled" } };
  it("standard order carries external ids and mapped payment status, first name only", () => {
    const s = standardOrder(o, "ord1", maps);
    expect(s).toMatchObject({ orderId: "ord1", paymentStatus: "settled", externalBranchId: "STORE-3", customer: { firstName: "Mwila" }, items: [{ externalProductId: "POS-77", qty: 2 }] });
    expect(JSON.stringify(s)).not.toContain("Banda");
  });
  it("field map reshapes the body; constants with =; no prototype pollution", () => {
    const body = mapOutbound({ id: "e1", type: "order.paid", data: standardOrder(o, "ord1", maps) as any }, { "ticket.ref": "data.orderId", "ticket.lines[0].sku": "data.items[0].externalProductId", "source": "=SELO" });
    expect(body).toEqual({ ticket: { ref: "ord1", lines: [{ sku: "POS-77" }] }, source: "SELO" });
    expect(mapOutbound({ id: "e1", type: "t", data: {} }, {})).toMatchObject({ id: "e1", version: "2026-12-01" });
    expect(() => setPath({}, "__proto__.polluted", 1)).toThrow();
    expect(({} as any).polluted).toBeUndefined();
  });
  it("inbound statuses map only to allowed kitchen actions", () => {
    expect(inboundAction("IN_KITCHEN", { IN_KITCHEN: "preparing" })).toBe("preparing");
    expect(inboundAction("unknown", { IN_KITCHEN: "preparing" })).toBeNull();
  });
  it("menu CSV: header aliases, quotes, prices in kwacha, problems reported", () => {
    const r = parseMenuCsv('sku,product,price,in_stock\nA1,"Chicken, 2pc",45.50,yes\nA2,Chips,,no\n,Nothing,10,yes\nA3,Bad,-4,yes');
    expect(r.rows).toEqual([{ externalId: "A1", name: "Chicken, 2pc", priceNgwee: 4550, available: true }, { externalId: "A2", name: "Chips", priceNgwee: null, available: false }]);
    expect(r.problems).toHaveLength(2);
    expect(parseMenuCsv("name,price\nx,1").problems[0]).toMatch(/external_id/);
  });
  it("health levels", () => {
    const now = Date.now();
    expect(health({ status: "active", failed24h: 0, pending: 0 }, now).level).toBe("healthy");
    expect(health({ status: "active", failed24h: 2, pending: 0 }, now).level).toBe("degraded");
    expect(health({ status: "active", failed24h: 0, pending: 0, credentialExpiresAt: now - 1 }, now).level).toBe("down");
    expect(health({ status: "paused", failed24h: 0, pending: 0 }, now).level).toBe("inactive");
  });
});

describe("order events and notifications", () => {
  it("each transition gives one event and the right notification", () => {
    const paid = orderChanges("abc123456", { kitchen: { status: "awaiting_payment" }, state: "INITIATED" }, { kitchen: { status: "awaiting_acceptance" }, state: "ESCROW_LOCKED", items: [{}], fulfilment: "collection" });
    expect(paid.map((c) => [c.event, c.notify?.type])).toEqual([["order.paid", "new_order"]]);
    expect(orderChanges("x", { kitchen: { status: "ready" }, state: "BROADCASTING" }, { kitchen: { status: "ready" }, state: "RIDER_ASSIGNED", riderUid: "r1", riderName: "Chanda" })[0].notify?.type).toBe("rider_assigned");
    expect(orderChanges("x", { state: "IN_TRANSIT" }, { state: "DISPUTED" })[0].notify?.type).toBe("refund_request");
    expect(orderChanges("x", { kitchen: { status: "ready" } }, { kitchen: { status: "ready" } })).toEqual([]);
  });
  it("recipients follow the roles and branches", () => {
    const rules = rulesFor({ new_order: { roles: ["cashier"], sms: true } });
    expect(rules.new_order).toEqual({ roles: ["cashier"], sms: true, email: false });
    expect(rules.settlement_failed.roles).toContain("finance_admin");
    const m = (uid: string, role: any, branchIds: string[] = [], extra = {}) => ({ orgId: "o", uid, role, status: "active", branchIds, ...extra }) as any;
    const who = recipients([m("a", "cashier", ["b1"]), m("b", "cashier", ["b2"]), m("c", "owner"), m("d", "cashier", ["b1"], { status: "suspended" }), m("e", "cashier", ["b1"], { system: true })], rules.new_order, "b1");
    expect(who.map((x) => x.uid)).toEqual(["a"]);
  });
});

describe("delivery", () => {
  it("stages from order state and rider distance", () => {
    expect(deliveryStage({ fulfilment: "collection", state: "ESCROW_LOCKED" }, null)).toBe("collection");
    expect(deliveryStage({ state: "ESCROW_LOCKED", kitchen: { status: "preparing" } }, null)).toBe("preparing");
    expect(deliveryStage({ state: "BROADCASTING", kitchen: { status: "ready" } }, null)).toBe("awaiting_rider");
    expect(deliveryStage({ state: "RIDER_ASSIGNED" }, 3000)).toBe("rider_assigned");
    expect(deliveryStage({ state: "RIDER_ASSIGNED" }, 900)).toBe("rider_approaching");
    expect(deliveryStage({ state: "RIDER_ASSIGNED" }, 80)).toBe("ready_for_rider");
    expect(deliveryStage({ state: "IN_TRANSIT" }, null)).toBe("collected");
    expect(deliveryStage({ state: "DELIVERED" }, null)).toBe("delivered");
    expect(deliveryStage({ state: "DELIVERY_FAILED" }, null)).toBe("failed");
    expect(deliveryStage({ state: "ESCROW_LOCKED", kitchen: { status: "rejected" } }, null)).toBe("cancelled");
  });
  it("riders are called so they arrive when the food is ready", () => {
    const now = 1_000_000;
    expect(dispatchAt(now + 30 * 60_000, now, 12)).toBe(now + 18 * 60_000);
    expect(dispatchAt(now + 8 * 60_000, now, 12)).toBe(now);
    expect(metres({ lat: -15.4167, lng: 28.2833 }, { lat: -15.4267, lng: 28.2833 })).toBeGreaterThan(1000);
  });
});

describe("assistant facts and insights", () => {
  const f = (i: number, extra: Partial<OrderFact> = {}): OrderFact => ({ id: `o${i}`, branchId: "b1", branchName: "Cairo Rd", createdMs: Date.UTC(2026, 11, 1, 10), status: "completed",
    items: [{ title: i % 2 ? "Burger" : "Chips", qty: 1 }], foodNgwee: 5000, prepMin: 15, acceptSec: 40, hour: 12, ...extra });
  it("no money without finance access; branch cancellations rising are flagged", () => {
    const rows = [...Array.from({ length: 8 }, (_, i) => f(i)), f(9, { status: "cancelled", branchName: "Kabwe", branchId: "b2" }), ...Array.from({ length: 4 }, (_, i) => f(20 + i, { branchName: "Kabwe", branchId: "b2", status: i ? "completed" : "cancelled" }))];
    const facts = buildFacts(rows, { from: 0, to: 7 * 86_400_000, scope: "all", money: false, previous: [f(100, { branchName: "Kabwe" })] });
    expect(facts.money).toBeUndefined(); expect(facts.moneyVisible).toBe(false);
    expect(facts.topItems[0]).toEqual({ title: "Burger", qty: 6 }); // cancelled orders don't count
    const ins = insights(facts);
    expect(ins.find((x) => x.title.includes("Cancellations rising at Kabwe"))).toBeTruthy();
    expect(ins.some((x) => x.title.startsWith("Busiest hour: 12:00"))).toBe(true);
  });
  it("money facts and settlement awaiting", () => {
    const facts = buildFacts([f(1, { money: { commissionNgwee: 750, payableNgwee: 4250, settledNgwee: 0, refundNgwee: 0 } })], { from: 0, to: 86_400_000, scope: "all", money: true, openExceptions: 2 });
    expect(facts.money).toMatchObject({ commissionNgwee: 750, outstandingNgwee: 4250, awaitingSettlement: [{ orderId: "o1", payableNgwee: 4250 }] });
    expect(insights(facts).some((x) => x.title.includes("2 reconciliation exceptions"))).toBe(true);
  });
});

describe("reports", () => {
  const row = (id: string, extra: any = {}) => {
    const order = { id, state: "DELIVERED", kitchenStatus: "collected", branchId: "b1", branchName: "Cairo Rd", createdMs: Date.UTC(2026, 11, 1, 9), items: [{ title: "Burger", qty: 1, unitNgwee: 5000, lineNgwee: 5000 }, { title: "Chips", qty: 1, unitNgwee: 2000, lineNgwee: 2000 }],
      goodsNgwee: 7000, savingsNgwee: 0, deliveryNgwee: 0, serviceFeeNgwee: 0, processingFeeNgwee: 0, totalNgwee: 7000, paidRef: id, fulfilment: "collection", finance: { contractFrom: "x", commissionPct: 10, processingFeePct: 0, processingFeeParty: "customer", discountFunding: "restaurant", restaurantProcessingNgwee: 0, platformProcessingNgwee: 0 }, ...extra } as any;
    return { s: statement(order, [{ type: "HELD", leg: "goods", amountNgwee: 7000 }], [{ ref: `P-${id}`, leg: "seller", amountNgwee: 6300, status: "DISBURSED" }]),
      raw: { items: order.items, walletMsisdn: "0971234567", kitchen: { acceptedBy: "u1", acceptedAt: 1000, paidAt: 1, readyAt: 1000 + 12 * 60_000, readyBy: 1000 + 15 * 60_000 } } };
  };
  it("sales totals agree with statements; combos, payments, staff", () => {
    const rows = [row("a"), row("b")];
    const sales = buildReport("sales", rows);
    expect(sales.totals).toEqual(["Total", 2, 2, 0, 140, 0, 140, 14, 126, 0]);
    expect(buildReport("combos", rows).rows[0]).toEqual(["Burger + Chips", 2]);
    expect(buildReport("payments", rows).rows[0]).toEqual(["Airtel Money", 2, 140, 0]);
    expect(buildReport("staff", rows, { staffNames: { u1: "Mutale" } }).rows[0]).toEqual(["Mutale", 2, 1, 0, 0]);
    expect(buildReport("prep", rows).rows[0]).toEqual(["Cairo Rd", 2, 12, 12, 0]);
    expect(reportCsv(sales).split("\n")).toHaveLength(3); // header, one day, total
    expect(network("0961111111")).toBe("MTN MoMo"); expect(network("+260955555555")).toBe("Zamtel Kwacha");
  });
});
