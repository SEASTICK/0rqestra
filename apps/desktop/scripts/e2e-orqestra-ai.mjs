// A real end-to-end test of Orqestra AI working directly, as a new customer with no AI accounts of their own:
// sign in to a TEST Supabase project as a fresh test user, cap that user's month, and let the Tool Engine build a
// small app from scratch in an empty folder with several agents. Then check the result here, independently of what
// the agents said: with the agents' own tests, and with Orqestra's acceptance tests (scripts/e2e), which the agents
// never see. Those are copied into a separate copy of the result only after the run, so the agents cannot change them.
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
// Only the checks, on a folder that already exists (no AI, no cost):
//
//   ORQESTRA_E2E_CHECK_ONLY=/path/to/folder node apps/desktop/scripts/e2e-orqestra-ai.mjs
//
// The values come from the environment only (never from the repository). The test user must have a confirmed email
// and no AI accounts of their own; the computer it runs on needs Node and npm, nothing else.
// Commands run as in the customer app: in a sandbox (tool-engine/isolation.ts), or not at all.
// What is approved without asking: installing packages inside the test folder. Everything else that would ask the
// person (push, network, paths outside, deleting files it did not create) is refused.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const here = path.dirname(new URL(import.meta.url).pathname);
const dist = path.resolve(here, "..", "dist", "main");
const env = (name) => {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing ${name}. See the top of this file.`);
    process.exit(2);
  }
  return v;
};

if (!fs.existsSync(path.join(dist, "orqestra-ai", "orqestra-ai.js"))) {
  console.error("Build the app first: npm run build -w @0rqestra/desktop");
  process.exit(2);
}
const { setCommandSandbox, commandSandbox } = require(path.join(dist, "tool-engine", "command-sandbox.js"));
const { runCommand, sandboxedRunner } = require(path.join(dist, "tool-engine", "permissions.js"));
setCommandSandbox({ policy: "required" });
const sandbox = commandSandbox().sandbox;

const checkOnly = process.env.ORQESTRA_E2E_CHECK_ONLY;
let folder;
let last = null;
const asked = [];

if (checkOnly) {
  folder = path.resolve(checkOnly);
  console.log(`Checking ${folder} only (no AI).`);
} else {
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
  setApprover(async (r) => {
    const yes = r.kind === "install";
    asked.push(`${yes ? "yes" : "no "} ${r.kind}: ${r.detail}`);
    return yes;
  });

  // 4. The work: an empty folder and one request, as a new customer would write it. The request names the logic
  // module's interface, so the acceptance tests can check it.
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "orqestra-e2e-"));
  const text = [
    "Build a small to-do app from scratch in this folder. It needs:",
    "- package.json with \"type\": \"module\" and a test script, so `npm test` runs the tests (use node:test, no other test packages);",
    "- src/todos.js, an ES module with the logic, exporting addTodo(list, text), toggleTodo(list, id), removeTodo(list, id) and",
    "remaining(list). A to-do is { id, text, done }. addTodo trims the text, ignores empty or blank text, and adds the to-do at",
    "the end with done false and a unique id. Every function returns a new list and never changes the list it is given;",
    "- index.html, a page where I can add, tick off and delete to-dos, using src/todos.js and keeping the list in localStorage;",
    "- tests for src/todos.js.",
    "Split the work between agents: one for the page, one for the logic and its tests. Run the tests, get it reviewed, and",
    "tell me what you checked.",
  ].join("\n");
  console.log(`Folder: ${folder}\nCap: $${maxUsd.toFixed(2)}\nCommands run in: ${sandbox?.label ?? "nothing (no sandbox on this computer, so agents cannot run commands)"}\n`);

  const started = Date.now();
  const handle = ai.chat({ provider: ORQESTRA_AI_ID, model: null, effort: null, history: [], text, cwd: folder, workFolder: folder, workCommands: true, workBrowser: false });
  for await (const e of handle.events) {
    if (e.type === "delta") process.stdout.write(e.text);
    last = e;
  }
  const minutes = ((Date.now() - started) / 60000).toFixed(1);
  console.log("\n\n--- Result ---");
  console.log(`Ended: ${last?.type ?? "nothing"}${last?.type === "failed" ? ` (${last.reason}: ${last.message})` : ""} after ${minutes} min`);
  if (last?.usage) console.log(`Usage: ${last.usage.inputTokens} in, ${last.usage.outputTokens} out, charged $${((last.usage.chargedMicros ?? 0) / 1_000_000).toFixed(4)}`);
  console.log(`Approvals:\n${asked.length ? asked.map((a) => `  ${a}`).join("\n") : "  none asked"}`);
}

// 5. Check the result here. Each check runs on a separate copy of it, in the sandbox when there is one (the agents'
// code is untrusted), without network.
const runner = sandbox ? sandboxedRunner(sandbox) : runCommand;
const inCopy = async (setup, command) => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "orqestra-e2e-check-"));
  try {
    fs.cpSync(folder, copy, { recursive: true, filter: (src) => !src.split(path.sep).includes(".git") });
    setup(copy);
    return await runner(command, { cwd: fs.realpathSync.native(copy), timeoutMs: 180_000, signal: new AbortController().signal, network: false });
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
};

const checks = [];
const has = (f) => fs.existsSync(path.join(folder, f));
checks.push(["package.json, src/todos.js and index.html exist", has("package.json") && has("src/todos.js") && has("index.html")]);
checks.push(["index.html uses src/todos.js", has("index.html") && /todos\.js/.test(fs.readFileSync(path.join(folder, "index.html"), "utf8"))]);
// The agents' own tests.
const own = has("package.json") ? await inCopy(() => {}, "npm test") : null;
checks.push(["the agents' own tests pass (npm test)", own?.code === 0]);
// Orqestra's acceptance tests, which the agents never saw.
const acceptance = path.join(here, "e2e", "todos.acceptance.test.mjs");
const hidden = has("src/todos.js")
  ? await inCopy((copy) => {
    fs.mkdirSync(path.join(copy, ".orqestra-acceptance"), { recursive: true });
    fs.copyFileSync(acceptance, path.join(copy, ".orqestra-acceptance", "todos.acceptance.test.mjs"));
  }, "node --test .orqestra-acceptance/todos.acceptance.test.mjs")
  : null;
const counts = /# pass (\d+)[\s\S]*# fail (\d+)/.exec(hidden?.output ?? "");
checks.push([`Orqestra's acceptance tests pass${counts ? ` (${counts[1]} passed, ${counts[2]} failed)` : ""}`, hidden?.code === 0]);
if (!checkOnly) {
  checks.push(["more than one agent worked", /\*\*Who worked on it\*\*[\s\S]*\n- [\s\S]*\n- /.test(last?.text ?? "")]);
  checks.push(["the run completed", last?.type === "completed"]);
}
for (const [name, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
console.log(sandbox ? `\nThe checks ran in ${sandbox.label}.` : "\nNote: no sandbox on this computer: the checks ran the agents' code without one.");
if (own && own.code !== 0) console.log(`\nnpm test output:\n${own.output.slice(-3000)}`);
if (hidden && hidden.code !== 0) console.log(`\nAcceptance test output:\n${hidden.output.slice(-3000)}`);
if (!checkOnly) console.log(`\nThe folder is kept for inspection: ${folder}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
