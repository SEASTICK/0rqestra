import { detectSandbox, type Sandbox, type SandboxPolicy } from "./isolation";

// Which sandbox this computer runs agents' commands in, and whether one is required (main.ts sets it from the
// app's flavor: required in the customer app). Found the first time commands are used, then kept.

let policy: SandboxPolicy = "preferred";
let docker: () => string | null = () => null;
let found: { sandbox: Sandbox | null } | null = null;

export function setCommandSandbox(o: { policy: SandboxPolicy; docker?: () => string | null }): void {
  policy = o.policy;
  if (o.docker) docker = o.docker;
  found = null;
}

export function commandSandbox(): { sandbox: Sandbox | null; policy: SandboxPolicy } {
  if (!found) {
    let sandbox: Sandbox | null;
    try {
      sandbox = detectSandbox({ docker: docker() });
    } catch {
      sandbox = null;
    }
    found = { sandbox };
  }
  return { sandbox: found.sandbox, policy };
}

// Docker became ready while the app runs (sandbox/docker-setup.ts): find the sandbox again at the next command.
export function resetCommandSandbox(): void {
  found = null;
}
