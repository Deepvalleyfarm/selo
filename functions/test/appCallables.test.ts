import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every server function the Android app calls must really be deployed: written but not exported from index.ts, a function
 * doesn't exist for the app (re_listingPromo was, so "Use on my property" failed). Names are read from the app's source.
 */
const files = (dir: string, ext: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(join(dir, e.name), ext) : e.name.endsWith(ext) ? [join(dir, e.name)] : []);
const root = join(__dirname, "../..");
const kotlin = files(join(root, "android/app/src/main/java"), ".kt").map((f) => readFileSync(f, "utf8")).join("\n");
const server = files(join(root, "functions/src"), ".ts").map((f) => readFileSync(f, "utf8")).join("\n");

/** Names passed straight to a calling method, by method. */
const called = [...kotlin.matchAll(/\b(call|getHttpsCallable|property|market|motion|agency|growth|auto|ads)\(\s*"([a-z][A-Za-z0-9]*_[A-Za-z0-9_]+)"/g)].map((m) => ({ via: m[1], name: m[2] }));
/** Server functions the app names anywhere else, e.g. call(if (x) "a_b" else "c_d"). */
const written = new Set([...server.matchAll(/^export const (\w+) = onCall\b/gm)].map((m) => m[1]));
const mentioned = [...kotlin.matchAll(/"([a-z][A-Za-z0-9]*_[A-Za-z0-9_]+)"/g)].map((m) => m[1]).filter((n) => written.has(n));

describe("server functions used by the app", () => {
  it("are all exported, in the region the app calls", async () => {
    const idx = await import("../src/index") as Record<string, any>;
    const { USER_FNS } = await import("../src/autoApi");
    const { ADS_FNS } = await import("../src/fashion/previewApi");
    const EU = ["auto_api", "ads_api"];
    const deployed = (n: string) => idx[n]?.__endpoint?.callableTrigger && idx[n].__endpoint.region?.[0] === (EU.includes(n) ? "europe-west1" : "us-central1");
    const routed = (n: string) => !!USER_FNS[n] || !!(ADS_FNS as Record<string, unknown>)[n];
    const missing = [
      ...called.filter(({ via, name }) => via === "ads" ? !(ADS_FNS as Record<string, unknown>)[name] : via === "auto" && /^(hire|svc|ev)_/.test(name) ? !USER_FNS[name] : !deployed(name)).map((c) => c.name),
      ...mentioned.filter((n) => !deployed(n) && !routed(n)),
    ];
    expect([...new Set(missing)].sort()).toEqual([]);
    // The scan itself still works: it finds the app's calls, this one included.
    expect(new Set(called.map((c) => c.name)).size).toBeGreaterThan(100);
    expect(called.map((c) => c.name)).toContain("re_listingPromo");
  }, 60_000);
});
