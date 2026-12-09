import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { COMMERCIAL_REF, DEV_REF, FLAGS, commercialMigrations, missingSecrets, secretNames } from "./deploy.mjs";

const root = path.resolve(import.meta.dirname, "../..");

describe("commercial gateway deploy", () => {
  it("targets only the commercial project", () => {
    expect(COMMERCIAL_REF).toBe("pcvfhmoedimxzpvsybkh");
    expect(COMMERCIAL_REF).not.toBe(DEV_REF);
  });

  it("sends no Dev-only migration and includes all eight provider migrations in order", () => {
    const map = JSON.parse(fs.readFileSync(path.join(root, "supabase/migration-environments.json"), "utf8"));
    const files = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql"));
    const chosen = commercialMigrations(map, files);
    for (const f of chosen) expect(map.migrations[f].environments).toContain("commercial");
    expect(chosen).not.toContain("20261206171811_shared_orchestration_resources.sql");
    const providers = chosen.filter((f) => /ai_gateway_(google|deepseek|openrouter|xai|groq|cloudflare|kimi|cohere)/.test(f));
    expect(providers).toHaveLength(8);
    expect([...chosen].sort()).toEqual(chosen);
  });

  it("refuses a migration that is not in the environment map", () => {
    expect(() => commercialMigrations({ migrations: {} }, ["x.sql"])).toThrow(/Not in migration-environments/);
  });

  it("reads secret names only and reports what is missing", () => {
    const names = secretNames(JSON.stringify([{ name: "OPENAI_API_KEY", value: "digest" }, { name: "GROK_API_KEY", value: "digest" }]));
    expect(names).toEqual(["GROK_API_KEY", "OPENAI_API_KEY"]);
    expect(missingSecrets(names)).toContain("ANTHROPIC_API_KEY");
    expect(missingSecrets(names)).not.toContain("GROK_API_KEY|XAI_API_KEY");
  });

  it("knows one flag per new provider", () => {
    expect(Object.keys(FLAGS)).toEqual(["gemini", "deepseek", "grok", "groq", "openrouter", "cloudflare", "kimi"]);
  });
});
