#!/usr/bin/env node
// Deploys Orqestra AI (the ai-gateway Edge Function and its migrations) to the COMMERCIAL Supabase project only.
// Runs on the operator's own computer with their own `supabase login`; it never reads, prints or stores a key.
//
//   node tools/commercial-gateway/deploy.mjs check            names of secrets, pending migrations, dry run (changes nothing)
//   node tools/commercial-gateway/deploy.mjs apply            applies the pending commercial migrations, then deploys ai-gateway
//   node tools/commercial-gateway/deploy.mjs enable gemini deepseek grok groq openrouter cloudflare kimi
//                                                              sets the chosen GATEWAY_*_ENABLED flags to "true"
//   node tools/commercial-gateway/deploy.mjs disable deepseek  sets a flag to "false" (switch a broken provider off)
//
// Safety: the project ref is fixed to orqestra-commercial, Dev is refused, only migrations marked "commercial" in
// supabase/migration-environments.json are sent (from a throwaway copy), and nothing is applied before a dry run.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const COMMERCIAL_REF = "pcvfhmoedimxzpvsybkh";
export const DEV_REF = "wlwspolislzdkdqukdfd";
export const FLAGS = {
  gemini: "GATEWAY_GEMINI_ENABLED",
  deepseek: "GATEWAY_DEEPSEEK_ENABLED",
  grok: "GATEWAY_GROK_ENABLED",
  groq: "GATEWAY_GROQ_FREE_ENABLED",
  openrouter: "GATEWAY_OPENROUTER_ENABLED",
  cloudflare: "GATEWAY_CLOUDFLARE_FREE_ENABLED",
  kimi: "GATEWAY_KIMI_ENABLED",
};
export const EXPECTED_SECRETS = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "GROK_API_KEY|XAI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "KIMI_API_KEY|MOONSHOT_API_KEY", "GATEWAY_ENABLED", "GATEWAY_RATES"];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// The migrations the commercial project may receive, in timestamp order.
export function commercialMigrations(map, files) {
  const listed = map.migrations || {};
  const missing = files.filter((f) => !listed[f]);
  if (missing.length) throw new Error(`Not in migration-environments.json: ${missing.join(", ")}`);
  return files.filter((f) => listed[f].environments.includes("commercial")).sort();
}

// Secret names from `supabase secrets list -o json` (values are digests; only names are kept).
export function secretNames(json) {
  const rows = JSON.parse(json);
  return (Array.isArray(rows) ? rows : []).map((r) => r?.name).filter((n) => typeof n === "string").sort();
}

export function missingSecrets(names) {
  const have = new Set(names);
  return EXPECTED_SECRETS.filter((want) => !want.split("|").some((n) => have.has(n)));
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: opts.capture ? ["ignore", "pipe", "inherit"] : "inherit", encoding: "utf8", cwd: opts.cwd ?? root, shell: process.platform === "win32" });
  if (r.status !== 0) throw new Error(`${cmd} ${args[0]} ${args[1] ?? ""} failed (exit ${r.status}).`);
  return r.stdout ?? "";
}

// A throwaway copy with only the commercial migrations, linked to the commercial project.
function workingCopy() {
  const map = JSON.parse(fs.readFileSync(path.join(root, "supabase/migration-environments.json"), "utf8"));
  const files = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql"));
  const chosen = commercialMigrations(map, files);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-commercial-"));
  fs.mkdirSync(path.join(dir, "supabase/migrations"), { recursive: true });
  for (const f of chosen) fs.copyFileSync(path.join(root, "supabase/migrations", f), path.join(dir, "supabase/migrations", f));
  const config = path.join(root, "supabase/config.toml");
  if (fs.existsSync(config)) fs.copyFileSync(config, path.join(dir, "supabase/config.toml"));
  console.log(`Commercial migrations (${chosen.length}): ${chosen[0]} … ${chosen.at(-1)}`);
  run("supabase", ["link", "--project-ref", COMMERCIAL_REF], { cwd: dir });
  const linked = fs.readFileSync(path.join(dir, "supabase/.temp/project-ref"), "utf8").trim();
  if (linked !== COMMERCIAL_REF || linked === DEV_REF) throw new Error(`Linked to ${linked}, not the commercial project. Stopped.`);
  return dir;
}

const remote = () => (run("supabase", ["db", "push", "--help"], { capture: true }).includes("--remote") ? ["--remote"] : ["--linked"]);

function check() {
  const names = secretNames(run("supabase", ["secrets", "list", "--project-ref", COMMERCIAL_REF, "-o", "json"], { capture: true }));
  console.log(`Secrets (names only): ${names.join(", ")}`);
  const missing = missingSecrets(names);
  console.log(missing.length ? `MISSING: ${missing.join(", ")}` : "All expected secrets are present.");
  console.log(`  Cohere trial: key ${names.includes("COHERE_API_KEY") ? "present" : "not set"}; flag ${names.includes("GATEWAY_COHERE_TRIAL_ENABLED") ? "set" : "not set"}; dedicated test users ${names.includes("GATEWAY_COHERE_TEST_USERS") ? "set" : "not set"}`);
  for (const [p, f] of Object.entries(FLAGS)) console.log(`  ${p.padEnd(10)} flag ${f}: ${names.includes(f) ? "set" : "not set"}`);
  const dir = workingCopy();
  run("supabase", ["migration", "list", ...remote()], { cwd: dir });
  run("supabase", ["db", "push", "--dry-run", ...remote()], { cwd: dir });
  console.log("\nDry run only. Nothing was changed.");
}

function apply() {
  const dir = workingCopy();
  run("supabase", ["db", "push", "--dry-run", ...remote()], { cwd: dir });
  run("supabase", ["db", "push", ...remote()], { cwd: dir });
  // JWT verification stays on (the default); no --no-verify-jwt.
  run("supabase", ["functions", "deploy", "ai-gateway", "--project-ref", COMMERCIAL_REF]);
  console.log("Migrations applied and ai-gateway deployed to orqestra-commercial.");
}

function setFlags(names, value) {
  const unknown = names.filter((n) => !FLAGS[n]);
  if (!names.length || unknown.length) throw new Error(`Name providers from: ${Object.keys(FLAGS).join(", ")}`);
  run("supabase", ["secrets", "set", "--project-ref", COMMERCIAL_REF, ...names.map((n) => `${FLAGS[n]}=${value}`)]);
  console.log(`${value === "true" ? "Enabled" : "Disabled"}: ${names.join(", ")}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === "check") check();
    else if (cmd === "apply") apply();
    else if (cmd === "enable") setFlags(rest, "true");
    else if (cmd === "disable") setFlags(rest, "false");
    else console.log("Usage: deploy.mjs check | apply | enable <providers…> | disable <providers…>");
  } catch (e) {
    console.error(String(e?.message ?? e));
    process.exit(1);
  }
}
