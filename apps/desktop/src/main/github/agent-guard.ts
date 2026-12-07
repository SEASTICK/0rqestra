import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Agents never publish to GitHub themselves: every push, pull request and repository goes through the broker
// (broker.ts), which checks the destination, the files and the person's level first. This file closes the other ways
// an agent could reach GitHub, in layers, because a pattern on a command line alone can be dodged:
//
// 1. Commands that write to GitHub or change where git pushes are refused outright (not offered for approval).
// 2. Agents' commands run without the person's GitHub sign-in: no git credential helper, no ssh key or agent, no gh
//    configuration, no prompts. A push that slips past (1) has nothing to sign in with.
// 3. In the sandbox (tool-engine/isolation.ts) commands also get an empty home folder and no network unless approved,
//    and Codex works without network. Claude Code's "work directly" mode has no operating-system sandbox, so there
//    (1) and (2) are what stands in the way; docs/github-autonomy.md says so.

// git, then its own options (-C dir, -c key=value, --no-pager), then the subcommand: so a commit message that says
// "push" is not a push.
const GIT = String.raw`\bgit(?:\.exe)?\s+(?:(?:-C|-c)\s+\S+\s+|--?[A-Za-z][\w-]*(?:=\S+)?\s+)*`;
const WRITES: RegExp[] = [
  new RegExp(`${GIT}(push|send-pack|send-email|request-pull)\\b`, "i"),
  new RegExp(`${GIT}remote\\s+(add|set-url|rename)\\b`, "i"),
  new RegExp(`${GIT}credential(-[a-z]+)?\\b`, "i"),
  new RegExp(`${GIT}config\\b[^\\n;&|]*(credential|insteadof|pushurl|remote\\.|url\\.|sshcommand|hookspath|askpass|alias\\.)`, "i"),
  /\bgit(?:\.exe)?\s[^\n;&|]*-c\s*\S*(alias|insteadof|pushurl|sshcommand|credential|askpass)/i,
  // gh: anything but reading pull requests, issues, runs and the repository.
  /\bgh\s+(?!(pr|issue|run)\s+(view|list|checks|status|diff|watch)\b|repo\s+view\b|status\b|--version\b|version\b)[a-z]/i,
  /\bhub\s+(push|pull-request|create|release|fork)\b/i,
  /\b(api|uploads)\.github\.com\b/i,
  /\bgithub\.com[/:][^\s]*\.git\b[^\n]*\bpush\b/i,
  // Putting the sign-in back into a command's environment.
  /\b(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GH_CONFIG_DIR|GIT_ASKPASS|SSH_ASKPASS|SSH_AUTH_SOCK|GIT_SSH|GIT_SSH_COMMAND|GIT_CONFIG_[A-Z_]*|GIT_CONFIG|GCM_[A-Z_]*)\s*=/,
  /\$env:(GH_|GITHUB_|GIT_|SSH_)/i,
  // The person's GitHub sign-in files.
  /(\.config[/\\]gh\b|\.git-credentials\b|hosts\.yml\b|\.ssh[/\\])/i,
];

export function writesToGithub(command: string): boolean {
  return WRITES.some((r) => r.test(command));
}

export const GITHUB_REFUSAL = "Agents do not push, open pull requests or create repositories themselves. Commit your work; when the run is done, Orqestra publishes it through its GitHub step (a work branch and a pull request, by the project's GitHub level).";

// An empty folder for GH_CONFIG_DIR: gh then has no sign-in.
let emptyGh: string | null = null;
function emptyGhDir(): string {
  if (emptyGh && fs.existsSync(emptyGh)) return emptyGh;
  emptyGh = fs.mkdtempSync(path.join(os.tmpdir(), "orq-no-gh-"));
  return emptyGh;
}

const NO_SSH = "ssh -F none -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityFile=none -o IdentityAgent=none";

// The environment for an agent's commands: the same, without any way to sign in to GitHub.
export function withoutGithubSignIn(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (/^(GH_|GITHUB_TOKEN$|GIT_ASKPASS$|SSH_ASKPASS$|SSH_AUTH_SOCK$|GIT_SSH$|GIT_SSH_COMMAND$|GIT_CONFIG_|GCM_)/i.test(k)) continue;
    out[k] = v;
  }
  // git's own config-by-environment: an empty credential.helper clears every helper set in the person's config,
  // and ssh gets no config file, no key and no agent.
  out.GIT_CONFIG_COUNT = "2";
  out.GIT_CONFIG_KEY_0 = "credential.helper";
  out.GIT_CONFIG_VALUE_0 = "";
  out.GIT_CONFIG_KEY_1 = "core.sshCommand";
  out.GIT_CONFIG_VALUE_1 = NO_SSH;
  out.GIT_TERMINAL_PROMPT = "0";
  out.GCM_INTERACTIVE = "never";
  out.GH_CONFIG_DIR = emptyGhDir();
  out.GH_PROMPT_DISABLED = "1";
  return out;
}

// Claude Code's deny rules for the same (work directly with commands). Deny rules win over the allow rule.
export const CLAUDE_GITHUB_DENIED = [
  "Bash(git push:*)", "Bash(git send-pack:*)", "Bash(git remote add:*)", "Bash(git remote set-url:*)", "Bash(git credential:*)", "Bash(git config:*)",
  "Bash(gh pr create:*)", "Bash(gh pr merge:*)", "Bash(gh pr edit:*)", "Bash(gh pr close:*)", "Bash(gh pr comment:*)", "Bash(gh pr review:*)", "Bash(gh pr ready:*)",
  "Bash(gh repo:*)", "Bash(gh issue create:*)", "Bash(gh issue edit:*)", "Bash(gh issue comment:*)", "Bash(gh issue close:*)", "Bash(gh gist:*)", "Bash(gh label:*)",
  "Bash(gh variable:*)", "Bash(gh ruleset:*)", "Bash(gh extension:*)", "Bash(gh alias:*)", "Bash(gh codespace:*)", "Bash(hub:*)",
  "Bash(cat ~/.config/gh:*)", "Bash(cat ~/.git-credentials:*)",
  "Read(~/.config/gh/**)", "Read(~/.git-credentials)", "Read(~/.ssh/**)",
];
