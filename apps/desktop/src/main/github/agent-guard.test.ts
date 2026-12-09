import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { withoutGithubSignIn, writesToGithub } from "./agent-guard.js";

describe("agents cannot reach GitHub around the broker", () => {
  it("refuses commands that publish or change where git pushes", () => {
    for (const c of [
      "git push", "git push origin main", "git -C app push", "git -c core.x=y push -u origin HEAD", "cd app && git push",
      "git remote set-url origin https://github.com/x/y", "git remote add up https://github.com/x/y", "git config remote.origin.pushurl x",
      "git config url.https://x/.insteadOf https://github.com/", "git config alias.p push", "git -c alias.p=push p", "git credential fill",
      "gh pr create --fill", "gh pr merge 3", "gh repo create x --private", "gh api repos/x/y", "gh auth token", "gh release create v1",
      "curl -X POST https://api.github.com/repos/x/y/pulls", "GH_TOKEN=abc gh pr list", "GIT_ASKPASS=./p.sh git fetch", "cat ~/.config/gh/hosts.yml",
      "cat ~/.git-credentials", "$env:GH_TOKEN='x'", "hub pull-request",
    ]) expect(writesToGithub(c), c).toBe(true);
  });
  it("lets ordinary work through", () => {
    for (const c of [
      'git commit -m "push the button handler"', "git status", "git log --oneline", "git diff", "git add src", "npm test", "gh pr view 3", "gh pr checks 3",
      "gh run list", "gh issue view 4", "echo push", "python -m pytest", "git config user.name P",
    ]) expect(writesToGithub(c), c).toBe(false);
  });
  it("runs commands without the person's GitHub sign-in", () => {
    const env = withoutGithubSignIn({ PATH: process.env.PATH, GH_TOKEN: "x", SSH_AUTH_SOCK: "/tmp/agent", GIT_SSH_COMMAND: "ssh -i key", HOME: os.homedir() });
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(fs.readdirSync(env.GH_CONFIG_DIR!)).toEqual([]);
    // git itself sees no credential helper, whatever the person's own config says.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-guard-"));
    try {
      execFileSync("git", ["init", "-q", dir]);
      execFileSync("git", ["config", "credential.helper", "store"], { cwd: dir });
      // The empty helper from the environment is read last, and an empty helper clears all earlier ones.
      const helpers = execFileSync("git", ["config", "--show-scope", "--get-all", "credential.helper"], { cwd: dir, env, encoding: "utf8" }).trimEnd().split("\n");
      expect(helpers.at(-1)?.trim()).toBe("command");
      expect(execFileSync("git", ["config", "core.sshCommand"], { cwd: dir, env, encoding: "utf8" })).toMatch(/IdentityAgent=none/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
