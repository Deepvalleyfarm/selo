#!/usr/bin/env node
/**
 * Prints the commands for deploying every function in small groups (docs/SMSALA.md, "Release plan"). It runs nothing.
 *   node scripts/deploy-batches.mjs [group size, default 40]
 * The names come from docs/SMSALA_DEPLOY_LIST.md. The first groups are the ones that matter most for SMS.
 */
import { readFileSync } from "node:fs";
const size = Math.max(1, Math.min(100, Number(process.argv[2]) || 40)), CODEBASE = "selonachipa", PROJECT = "mabala-f2d65";
const names = readFileSync(new URL("../docs/SMSALA_DEPLOY_LIST.md", import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim());
const NEW = ["admin_sms_api", "scheduled_sms"], TRIAL = ["admin_railsOverview", "admin_railsTest", "api"];
for (const n of [...NEW, ...TRIAL]) if (!names.includes(n)) throw new Error(`${n} is not in the list`);
const rest = names.filter((n) => !NEW.includes(n) && !TRIAL.includes(n)), groups = [["new functions", NEW], ["trial", TRIAL]];
for (let i = 0; i < rest.length; i += size) groups.push([`group ${i / size + 1}`, rest.slice(i, i + size)]);
console.log(`# ${names.length} functions in ${groups.length} steps. Check each step before the next.`);
for (const [label, g] of groups) console.log(`\n# ${label} (${g.length})\nnpx firebase-tools@15.37.0 deploy --project ${PROJECT} --non-interactive --only ${g.map((n) => `functions:${CODEBASE}:${n}`).join(",")}`);
