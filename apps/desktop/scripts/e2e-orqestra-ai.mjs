// A real end-to-end test of Orqestra AI working directly, as a new customer with no AI accounts of their own:
// sign in to a TEST Supabase project as a fresh test user, cap that user's month, and let the Tool Engine build a
// small app from scratch in an empty folder with several agents. Then check the result by running its tests here.
//
// This costs real money (the gateway's AI calls) and needs a gateway that is deployed with provider keys. It never
// runs in CI or in `npm test`. Run it by hand, after `npm run build -w @0rqestra/desktop`:
//
//   ORQESTRA_E2E_URL=https://<test-project>.supabase.co \
//   ORQESTRA_E2E_PUBLISHABLE_KEY=sb_publishable_... \
//   ORQESTRA_E2E_EMAIL=... ORQESTRA_E2E_PASSWORD=... \
//   ORQESTRA_E2E_MAX_USD=1 ORQESTRA_E2E_CONFIRM=yes \
//   node apps/desktop/scripts/e2e-orqestra-ai.mjs
//
// The values come from the environment only (never from the repository). The test user must have a confirmed email
// and no AI accounts of their own; the computer it runs on needs Node and npm, nothing else.
// What is approved without asking: installing packages inside the test folder. Everything else that would ask the
// person (push, network, paths outside, deleting files it did not create) is refused.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const dist = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "dist", "main");
const env = (name) => {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing ${name}. See the top of this file.`);
    process.exit(2);
  }
  return v;
};

if (process.env.ORQESTRA_E2E_CONFIRM !== "yes") {
  console.error("This test makes real, paid AI calls. Set ORQESTRA_E2E_CONFIRM=yes to run it.");
  process.exit(2);
}
const url = env("ORQESTRA_E2E_URL").replace(/\/+$/, "");
const publishableKey = env("ORQESTRA_E2E_PUBLISHABLE_KEY");
const maxUsd = Number(process.env.ORQESTRA_E2E_MAX_USD ?? "1");
if (!(maxUsd > 0 && maxUsd <= 5)) {
  console.error("ORQESTRA_E2E_MAX_USD must be above 0 and at most 5.");
  process.exit(2);
}
if (!fs.existsSync(path.join(dist, "orqestra-ai", "orqestra-ai.js"))) {
  console.error("Build the app first: npm run build -w @0rqestra/desktop");
  process.exit(2);
}

const { OrqestraAI, ORQESTRA_AI_ID } = require(path.join(dist, "orqestra-ai", "orqestra-ai.js"));
const { setApprover } = require(path.join(dist, "tool-engine", "approvals.js"));

// 1. Sign in as the test user (Supabase's password sign-in).
const signIn = await fetch(`${url}/auth/v1/token?grant_type=password`, {
  method: "POST",
  headers: { apikey: publishableKey, "content-type": "application/json" },
  body: JSON.stringify({ email: env("ORQESTRA_E2E_EMAIL"), password: env("ORQESTRA_E2E_PASSWORD") }),
}).catch((error) => ({ ok: false, status: error?.cause?.code ?? "no connection" }));
if (!signIn.ok) {
  console.error(`Sign-in failed (${signIn.status}). Nothing was run.`);
  process.exit(1);
}
const { access_token: token } = await signIn.json();

const ai = new OrqestraAI({ backend: () => ({ url, publishableKey }), token: async () => token });

// 2. A hard cap on the server: the test user's own monthly cap. The run's own limit (2 USD) applies too.
const capped = await ai.setBudget(Math.round(maxUsd * 1_000_000));
if (capped && capped.ok === false) {
  console.error(`Could not set the test user's monthly cap: ${capped.message ?? "refused"}. Nothing was run.`);
  process.exit(1);
}

// 3. Approvals: installing inside the folder, nothing else.
const asked = [];
setApprover(async (r) => {
  const yes = r.kind === "install";
  asked.push(`${yes ? "yes" : "no "} ${r.kind}: ${r.detail}`);
  return yes;
});

// 4. The work: an empty folder and one request, as a new customer would write it.
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "orqestra-e2e-"));
const text = [
  "Build a small to-do app from scratch in this folder: a Node.js project with an HTML page where I can add, tick off and",
  "delete to-dos (kept in localStorage), the logic in its own module, and tests for that module that run with `npm test`",
  "(use node:test, no other test packages). Split the work between agents: one for the page, one for the logic and tests.",
  "Run the tests, get it reviewed, and tell me what you checked.",
].join(" ");
console.log(`Folder: ${folder}\nCap: $${maxUsd.toFixed(2)}\n`);

const started = Date.now();
const handle = ai.chat({ provider: ORQESTRA_AI_ID, model: null, effort: null, history: [], text, cwd: folder, workFolder: folder, workCommands: true, workBrowser: false });
let last = null;
for await (const e of handle.events) {
  if (e.type === "delta") process.stdout.write(e.text);
  last = e;
}
const minutes = ((Date.now() - started) / 60000).toFixed(1);

// 5. Check the result here, independently of what the agents said.
console.log("\n\n--- Result ---");
console.log(`Ended: ${last?.type ?? "nothing"}${last?.type === "failed" ? ` (${last.reason}: ${last.message})` : ""} after ${minutes} min`);
if (last?.usage) console.log(`Usage: ${last.usage.inputTokens} in, ${last.usage.outputTokens} out, charged $${((last.usage.chargedMicros ?? 0) / 1_000_000).toFixed(4)}`);
console.log(`Approvals:\n${asked.length ? asked.map((a) => `  ${a}`).join("\n") : "  none asked"}`);

const checks = [];
const has = (f) => fs.existsSync(path.join(folder, f));
checks.push(["package.json exists", has("package.json")]);
checks.push(["an HTML page exists", fs.readdirSync(folder, { recursive: true }).some((f) => String(f).endsWith(".html") && !String(f).includes("node_modules"))]);
const tests = has("package.json") ? spawnSync("npm", ["test"], { cwd: folder, encoding: "utf8", timeout: 120_000, env: { PATH: process.env.PATH, HOME: process.env.HOME } }) : null;
checks.push(["npm test passes here", tests?.status === 0]);
checks.push(["more than one agent worked", /\*\*Who worked on it\*\*[\s\S]*\n- [\s\S]*\n- /.test(last?.text ?? "")]);
checks.push(["the run completed", last?.type === "completed"]);
for (const [name, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
if (tests && tests.status !== 0) console.log(`\nnpm test output:\n${(tests.stdout + tests.stderr).slice(-3000)}`);
console.log(`\nThe folder is kept for inspection: ${folder}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
