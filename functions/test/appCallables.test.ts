import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/** A callable only reaches production when functions/src/index.ts exports it. re_listingPromo was written but not exported. */
it("every property and car function the app calls is exported for deploy", async () => {
  process.env.FIREBASE_CONFIG ??= JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
  const root = join(__dirname, "../../android/app/src/main/java");
  const called = new Set<string>();
  for (const f of readdirSync(root, { recursive: true }) as string[]) if (f.endsWith(".kt") && !f.includes("Demo"))
    for (const m of readFileSync(join(root, f), "utf8").matchAll(/\b(?:property|auto|run|remember\w+)\("((?:re|auto)_[a-zA-Z]+)"/g)) called.add(m[1]);
  expect(called.size).toBeGreaterThan(60);
  expect(called.has("re_listingPromo")).toBe(true);
  const index = (await import("../src/index")) as Record<string, any>;
  expect([...called].filter((n) => !index[n]?.__endpoint).sort()).toEqual([]);
}, 60_000);
