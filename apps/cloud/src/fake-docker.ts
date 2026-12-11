import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Docker } from "./docker";

// A stand-in for Docker in tests that cannot use it (CI): containers and networks are only remembered, and a command
// "in" a container runs on this machine in the run's folder, with the same arguments the real container would get.
// It isolates nothing; the isolation itself is tested against a real Docker (run-box.docker.test.ts).
export function fakeDocker(folderOf: (container: string) => string): Docker & { calls: string[][] } {
  const calls: string[][] = [];
  const containers = new Set<string>();
  const ok = (stdout = "") => Promise.resolve({ code: 0, stdout, stderr: "" });
  return {
    calls,
    run(args) {
      calls.push(args);
      const [cmd, sub] = args;
      if (cmd === "network" && sub === "inspect") return ok("172.30.0.1\n");
      if (cmd === "run") {
        containers.add(args[args.indexOf("--name") + 1]!);
        return ok("id\n");
      }
      if (cmd === "inspect") return ok("172.30.0.2\n");
      if (cmd === "rm") {
        containers.delete(args.at(-1)!);
        return ok();
      }
      if (cmd === "exec") {
        // The worker's own commands (git clone, kill): run them here when they are plain programs.
        const name = args.find((a) => containers.has(a));
        if (!name) return Promise.resolve({ code: 1, stdout: "", stderr: "No such container" });
        const rest = args.slice(args.indexOf(name) + 1);
        return new Promise((resolve) => {
          const child = spawn(rest[0]!, rest.slice(1), { cwd: folderOf(name), shell: false });
          let stdout = "";
          let stderr = "";
          child.stdout.on("data", (b: Buffer) => { stdout += b.toString(); });
          child.stderr.on("data", (b: Buffer) => { stderr += b.toString(); });
          child.on("error", (e) => resolve({ code: 1, stdout, stderr: e.message }));
          child.on("close", (code) => resolve({ code, stdout, stderr }));
        });
      }
      return ok();
    },
    start(args) {
      calls.push(args);
      // exec -i -w /work[/sub] -e ... <name> setsid -w sh -c <script> orq <inner...>
      const name = args.find((a) => containers.has(a))!;
      const workdir = args[args.indexOf("-w") + 1]!;
      const cwd = folderOf(name) + workdir.slice("/work".length);
      const inner = args.slice(args.indexOf("orq") + 1);
      const env: NodeJS.ProcessEnv = { PATH: process.env.PATH };
      for (let i = 0; i < args.length; i++) if (args[i] === "-e") { const [k, ...v] = args[i + 1]!.split("="); env[k!] = v.join("="); }
      // The container's home is memory-backed and outside the project; here, a temporary folder.
      env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "orq-fake-home-"));
      return spawn(inner[0]!, inner.slice(1), { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    },
  };
}
