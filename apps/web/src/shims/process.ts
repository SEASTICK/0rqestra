// The `process` global for the browser. The web app reports Linux so that file paths follow POSIX rules
// in its virtual file system; it has no environment variables, arguments or child processes.
import { EventEmitter } from "./events";

class WebProcess extends EventEmitter {
  env: Record<string, string | undefined> = {};
  argv: string[] = ["orqestra-web"];
  platform = "linux";
  arch = "web";
  versions: Record<string, string> = { node: "web" };
  version = "web";
  pid = 1;
  type = "web";
  execPath = "/web/app/orqestra";
  sandboxed = true;
  contextIsolated = false;
  exitCode: number | undefined;
  stdout = { write: (text: string) => (console.log(String(text).replace(/\n$/, "")), true), isTTY: false };
  stderr = { write: (text: string) => (console.warn(String(text).replace(/\n$/, "")), true), isTTY: false };
  cwd(): string {
    return "/web/home";
  }
  chdir(): void {}
  nextTick(fn: (...args: unknown[]) => void, ...args: unknown[]): void {
    queueMicrotask(() => fn(...args));
  }
  hrtime = Object.assign((prev?: [number, number]): [number, number] => {
    const now = performance.now();
    const s = Math.floor(now / 1000);
    const ns = Math.floor((now % 1000) * 1e6);
    return prev ? [s - prev[0], ns - prev[1]] : [s, ns];
  }, { bigint: (): bigint => BigInt(Math.floor(performance.now() * 1e6)) });
  memoryUsage(): { rss: number; heapUsed: number; heapTotal: number } {
    return { rss: 0, heapUsed: 0, heapTotal: 0 };
  }
  uptime(): number {
    return performance.now() / 1000;
  }
  umask(): number {
    return 0o022;
  }
  getuid(): number {
    return 1000;
  }
  kill(): boolean {
    return false;
  }
  exit(): void {}
  emitWarning(message: unknown): void {
    console.warn(message);
  }
}

export const process = new WebProcess();
export default process;
