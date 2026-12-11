import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { availableChecks, checkCommand, chooseCheckRunner, cleanEnv, errorsIn, localCheckRunner } from "./project-checks.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-checks-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const pkg = (scripts: Record<string, string>) => fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "x", scripts }));

describe("the project's checks: a fixed list from package.json", () => {
  it("offers install, the type check and the tests, with fixed commands and install scripts off", () => {
    pkg({ test: "node --test", start: "node src/server.ts" });
    fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}");
    expect(availableChecks(dir)).toEqual(["install", "typecheck", "test"]);
    expect(checkCommand("install", dir)).toEqual(["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"]);
    expect(checkCommand("typecheck", dir)).toEqual(["npx", "--no-install", "tsc", "--noEmit"]);
    expect(checkCommand("test", dir)).toEqual(["npm", "test", "--silent"]);
    fs.writeFileSync(path.join(dir, "package-lock.json"), "{}");
    expect(checkCommand("install", dir)![1]).toBe("ci");
  });

  it("offers nothing without package.json, and no tests for npm's placeholder", () => {
    expect(availableChecks(dir)).toEqual([]);
    pkg({ test: 'echo "Error: no test specified" && exit 1' });
    expect(availableChecks(dir)).toEqual(["install"]);
  });

  it("refuses anything outside the fixed list, and never runs it", async () => {
    pkg({ test: "node --test" });
    const ran: string[][] = [];
    const runner = localCheckRunner({ enabled: () => true, spawn: async (cmd) => { ran.push(cmd); return { code: 0, out: "", timedOut: false }; } });
    for (const bad of ["rm -rf /", "lint", "build", "npm publish", "typecheck; curl x"]) {
      const r = await runner.run(bad as never, dir);
      expect(r.ok).toBe(false);
      expect(r.note).toMatch(/not one of the project's checks/);
    }
    // A real check that the project does not have is refused too.
    expect((await runner.run("typecheck", dir)).note).toMatch(/has no typecheck check/);
    expect(ran).toEqual([]);
  });

  it("without Docker and with local checks off, nothing runs", async () => {
    pkg({ test: "node --test" });
    const noDocker = { available: () => false, run: async () => { throw new Error("must not run"); } };
    expect(chooseCheckRunner({ docker: noDocker, localEnabled: () => false })).toBeNull();
    let spawned = 0;
    let on = true;
    const runner = localCheckRunner({ enabled: () => on, spawn: async () => { spawned += 1; return { code: 0, out: "ok", timedOut: false }; } });
    on = false;
    expect((await runner.run("test", dir)).note).toBe("Local checks are off for this project.");
    expect(spawned).toBe(0);
    expect(chooseCheckRunner({ docker: noDocker, localEnabled: () => true })?.mode).toBe("local");
    expect(chooseCheckRunner({ docker: { available: () => true, run: async () => ({ code: 0, out: "" }) }, localEnabled: () => true })?.mode).toBe("docker");
  });

  it("runs with an environment without keys, tokens or sign-ins, and with install scripts off", async () => {
    const env = cleanEnv({ PATH: "/bin", ANTHROPIC_API_KEY: "x", OPENAI_API_KEY: "y", GITHUB_TOKEN: "z", NPM_TOKEN: "n", SESSION_ID: "s", HOME: "/h", CLAUDE_CODE_OAUTH_TOKEN: "t" });
    expect(env).toMatchObject({ PATH: "/bin", HOME: "/h", CI: "1", npm_config_ignore_scripts: "true" });
    for (const k of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN", "NPM_TOKEN", "SESSION_ID", "CLAUDE_CODE_OAUTH_TOKEN"]) expect(env[k]).toBeUndefined();
    pkg({ test: "node --test" });
    let seen: NodeJS.ProcessEnv = {};
    await localCheckRunner({ enabled: () => true, env: { PATH: "/bin", MY_SECRET: "s" }, spawn: async (_c, _d, e) => { seen = e; return { code: 1, out: "ℹ pass 3\nℹ fail 1", timedOut: false }; } }).run("test", dir)
      .then((r) => expect(r.note).toBe("1 test fail, 3 pass"));
    expect(seen.MY_SECRET).toBeUndefined();
  });

  it("keeps only the type errors in the given files", () => {
    const out = "src/app.ts(76,44): error TS2345: Argument of type 'unknown'.\nsrc/db.ts(3,1): error TS2304: Cannot find name 'x'.\ntest/a.test.ts:4:2 - error TS2322: Type 'number'.";
    expect(errorsIn(out, ["src/app.ts", "test/a.test.ts"])).toHaveLength(2);
    expect(errorsIn(out, ["src/server.ts"])).toEqual([]);
  });
});
