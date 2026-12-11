import { spawn, type ChildProcess } from "node:child_process";

// The docker command line, behind an interface so the worker's logic can be tested without Docker.

export interface DockerResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface Docker {
  // Runs docker with these arguments and waits for it.
  run(args: string[], opts?: { timeoutMs?: number }): Promise<DockerResult>;
  // Starts docker with these arguments (a command in a container) and hands back the process.
  start(args: string[]): ChildProcess;
}

export function dockerCli(file = "docker"): Docker {
  return {
    run(args, opts = {}) {
      return new Promise((resolve) => {
        const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (b: Buffer) => { if (stdout.length < 1_000_000) stdout += b.toString("utf8"); });
        child.stderr.on("data", (b: Buffer) => { if (stderr.length < 100_000) stderr += b.toString("utf8"); });
        const timer = opts.timeoutMs ? setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs) : null;
        child.on("error", (e) => { stderr += e.message; });
        child.on("close", (code) => {
          if (timer) clearTimeout(timer);
          resolve({ code, stdout, stderr });
        });
      });
    },
    start(args) {
      return spawn(file, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    },
  };
}
