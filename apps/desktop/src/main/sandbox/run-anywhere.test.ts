import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectKind, endpointUrl, findRoutes, routesFromCode, routesFromOpenApi, scriptOrder } from "./app-kind.js";
import { DesktopApprovals, DesktopLauncher, builtExecutable, desktopPlan, desktopScript } from "./desktop-launch.js";
import { DockerSetup, installerUrl, publisherOk, trustedDownloadUrl, type SetupDeps } from "./docker-setup.js";
import { Sandbox, type AppStatus, type DockerCli } from "./sandbox.js";
import { appSpec } from "./plan.js";
import { findProducts } from "../preview/products.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-run-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const write = (rel: string, content: string) => { const f = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };

// A Docker CLI whose state the test changes while it runs, like the sandbox tests' fake.
class SwitchDocker implements DockerCli {
  installed = true;
  daemon = false;
  calls: string[][] = [];
  available() { return this.installed; }
  async run(args: string[]) { this.calls.push(args); return args[0] === "version" ? { code: this.daemon ? 0 : 1, out: this.daemon ? "29.0" : "" } : { code: 0, out: "" }; }
  runNow() {}
  follow() { return { stop() {} }; }
}

const deps = (docker: SwitchDocker, extra: Partial<SetupDeps> = {}): SetupDeps & { log: string[] } => {
  const sandbox = new Sandbox({ docker, dirFor: () => dir, emit: () => {} });
  const log: string[] = [];
  let t = 0;
  return {
    log,
    platform: "win32",
    arch: "x64",
    check: () => sandbox.dockerState(),
    startDesktop: async () => { log.push("start"); },
    download: async (url, dest, onProgress) => { log.push(`download ${url}`); fs.writeFileSync(dest, "MZ installer"); onProgress(50); onProgress(100); },
    verify: async () => { log.push("verify"); return { status: "Valid", subject: 'CN="Docker Inc", O="Docker Inc", L=San Francisco, S=California, C=US' }; },
    runInstaller: async () => { log.push("install"); docker.installed = true; return 0; },
    tempDir: () => path.join(dir, "setup"),
    now: () => t,
    wait: async (ms) => { t += ms; },
    ...extra,
  };
};

describe("Docker's state for the setup step", () => {
  it("reports ready, not installed and not running from the Docker CLI", async () => {
    const docker = new SwitchDocker();
    const setup = new DockerSetup(deps(docker));
    docker.installed = false;
    expect((await setup.check()).state).toBe("not_installed");
    docker.installed = true;
    expect((await setup.check()).state).toBe("not_running");
    docker.daemon = true;
    expect((await setup.check()).state).toBe("ready");
  });

  it("notices Docker becoming ready later, once, so the preview and the engine's checks pick it up", async () => {
    const docker = new SwitchDocker();
    const setup = new DockerSetup(deps(docker));
    let ready = 0;
    setup.onReady(() => { ready += 1; });
    expect((await setup.check()).state).toBe("not_running");
    docker.daemon = true;
    await setup.check();
    await setup.check();
    expect(ready).toBe(1);
  });

  it("starts Docker Desktop and waits until it answers", async () => {
    const docker = new SwitchDocker();
    let polls = 0;
    const d = deps(docker, { check: async () => { polls += 1; if (polls >= 3) docker.daemon = true; return new Sandbox({ docker, dirFor: () => dir, emit: () => {} }).dockerState(); } });
    const states: string[] = [];
    const setup = new DockerSetup(d);
    setup.onChange((v) => states.push(v.state));
    expect((await setup.start()).state).toBe("ready");
    expect(d.log).toEqual(["start"]);
    expect(states[0]).toBe("starting");
  });

  it("gives up after the timeout with a clear message", async () => {
    const docker = new SwitchDocker();
    const view = await new DockerSetup(deps(docker)).start();
    expect(view).toMatchObject({ state: "failed", message: expect.stringMatching(/did not become ready within 3 minutes/) });
  });
});

describe("installing Docker Desktop", () => {
  it("downloads Docker's official installer, checks its publisher, runs it, then starts Docker", async () => {
    const docker = new SwitchDocker();
    docker.installed = false;
    const d = deps(docker, { startDesktop: async () => { d.log.push("start"); docker.daemon = true; } });
    const view = await new DockerSetup(d).install();
    expect(view.state).toBe("ready");
    expect(d.log).toEqual(["download https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe", "verify", "install", "start"]);
    expect(fs.existsSync(path.join(dir, "setup", "Docker Desktop Installer.exe"))).toBe(false);
  });

  it("refuses to run an installer whose signature or publisher is wrong, and deletes it", async () => {
    for (const sig of [{ status: "Valid", subject: "CN=Someone Else, O=Someone Else" }, { status: "HashMismatch", subject: 'CN="Docker Inc", O="Docker Inc"' }, null]) {
      const docker = new SwitchDocker();
      docker.installed = false;
      const d = deps(docker, { verify: async () => sig });
      const view = await new DockerSetup(d).install();
      expect(view).toMatchObject({ state: "failed", message: expect.stringMatching(/not signed by Docker Inc/) });
      expect(d.log).not.toContain("install");
      expect(fs.existsSync(path.join(dir, "setup", "Docker Desktop Installer.exe"))).toBe(false);
    }
  });

  it("says so when Windows' approval is declined, and when a restart is needed for WSL 2", async () => {
    const docker = new SwitchDocker();
    docker.installed = false;
    expect(await new DockerSetup(deps(docker, { runInstaller: async () => null })).install()).toMatchObject({ state: "failed", message: expect.stringMatching(/admin approval/) });
    expect(await new DockerSetup(deps(docker, { runInstaller: async () => 3010 })).install()).toMatchObject({ state: "not_running", restartNeeded: true, message: expect.stringMatching(/restart/) });
  });

  it("downloads only from docker.com over https, and only installs from inside the app on Windows", () => {
    expect(installerUrl("win32", "x64")).toBe("https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe");
    expect(installerUrl("win32", "arm64")).toMatch(/\/arm64\//);
    expect(installerUrl("darwin", "arm64")).toBeNull();
    expect(trustedDownloadUrl("https://desktop.docker.com/win/main/amd64/x.exe")).toBe(true);
    expect(trustedDownloadUrl("http://desktop.docker.com/x.exe")).toBe(false);
    expect(trustedDownloadUrl("https://desktop.docker.com.evil.example/x.exe")).toBe(false);
    expect(trustedDownloadUrl("https://user:pw@desktop.docker.com/x.exe")).toBe(false);
    expect(publisherOk({ status: "Valid", subject: 'CN="Docker Inc", O="Docker Inc", C=US' })).toBe(true);
    expect(publisherOk({ status: "Valid", subject: "CN=Docker Inc Fan Club, O=Fans of Docker Inc" })).toBe(false);
  });
});

describe("what kind of app it is", () => {
  const kind = (pkg: unknown, files: string[], read: Record<string, string> = {}) => detectKind({ packageJson: pkg, files, read: (r) => read[r] ?? null }).kind;
  it("tells a Vite site, an Express API, an Expo app, an Electron app and an unknown project apart", () => {
    expect(kind({ scripts: { dev: "vite" }, devDependencies: { vite: "^7" } }, ["package.json", "index.html", "src/main.js"])).toBe("web");
    expect(kind({ scripts: { start: "node server.js" }, dependencies: { express: "^5" } }, ["package.json", "server.js"])).toBe("api");
    expect(kind({ scripts: { start: "expo start", web: "expo start --web" }, dependencies: { expo: "~54", "react-native": "0.81", "react-native-web": "^0.21" } }, ["package.json", "app.json"])).toBe("mobile-web");
    expect(kind({ scripts: { start: "expo start" }, dependencies: { expo: "~54", "react-native": "0.81" } }, ["package.json", "app.json"])).toBe("mobile-native");
    expect(kind({ scripts: { start: "electron ." }, devDependencies: { electron: "^39" } }, ["package.json", "main.js", "index.html"])).toBe("desktop");
    expect(kind(null, ["notes.txt"])).toBe("unknown");
  });
  it("keeps a server with its own pages a website, and finds desktop apps by Tauri or a built program", () => {
    expect(kind({ dependencies: { express: "^5" }, scripts: { start: "node s.js" } }, ["package.json", "s.js", "public/index.html"])).toBe("web");
    expect(kind({ devDependencies: { "@tauri-apps/cli": "^2" }, scripts: { dev: "vite", tauri: "tauri" } }, ["package.json", "src-tauri/tauri.conf.json"])).toBe("desktop");
    expect(kind(null, ["dist/Timer.exe"])).toBe("desktop");
  });
  it("gives each product its kind, and starts a web-capable mobile app with its web script", () => {
    write("ws/api/package.json", JSON.stringify({ name: "api", scripts: { start: "node s.js" }, dependencies: { express: "5" } }));
    write("ws/api/s.js", "app.get('/items', h)");
    // A built program for this system (an .exe on Windows, an AppImage on Linux; none is looked for on macOS yet).
    const program = process.platform === "win32" ? "Timer.exe" : process.platform === "linux" ? "Timer.AppImage" : null;
    if (program) write(`ws/tools/dist/${program}`, "MZ");
    const products = findProducts(path.join(dir, "ws"));
    expect(products.map((p) => [p.id, p.kind, p.appKind])).toEqual([["api", "app", "api"], ...(program ? [["tools", "app", "desktop"]] : [])]);
    expect(appSpec({ scripts: { web: "expo start --web", start: "expo start" } }, [], scriptOrder("mobile-web"))?.script).toBe("web");
  });
});

describe("the endpoint tester", () => {
  it("sends only to the app's own port on this computer", () => {
    expect(endpointUrl(41234, { method: "post", path: "/api/items?x=1" })).toEqual({ url: "http://127.0.0.1:41234/api/items?x=1", method: "POST" });
    for (const bad of ["//evil.example/x", "http://evil.example/", "evil", "/@evil.example", "/x\\..\\y", "/a b"]) expect(() => endpointUrl(41234, { method: "GET", path: bad })).toThrow();
    expect(() => endpointUrl(41234, { method: "TRACE", path: "/" })).toThrow(/Choose GET/);
    expect(() => endpointUrl(0, { method: "GET", path: "/" })).toThrow(/not running/);
  });
  it("lists routes from an OpenAPI file or from the code", () => {
    expect(routesFromOpenApi(JSON.stringify({ paths: { "/items": { get: {}, post: {} }, "/items/{id}": { delete: {} } } }))).toEqual([{ method: "GET", path: "/items" }, { method: "POST", path: "/items" }, { method: "DELETE", path: "/items/{id}" }]);
    expect(routesFromOpenApi("openapi: 3.0.0\npaths:\n  /health:\n    get:\n      summary: ok\ninfo:\n  title: x\n")).toEqual([{ method: "GET", path: "/health" }]);
    expect(routesFromCode("app.get('/a', f); router.post(\"/b\", g); x.get(notAPath)")).toEqual([{ method: "GET", path: "/a" }, { method: "POST", path: "/b" }]);
    const read = (r: string) => ({ "server.js": "app.get('/a', f)", "test/a.test.js": "app.get('/hidden', f)" })[r] ?? null;
    expect(findRoutes(["server.js", "test/a.test.js"], read)).toEqual([{ method: "GET", path: "/a" }]);
  });
});

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exitCode: number | null = null;
  signalCode: string | null = null;
  pid = 4242;
}

describe("desktop apps on this computer", () => {
  const launcher = () => {
    const spawned: { command: string; args: string[]; cwd: string }[] = [];
    const killed: unknown[] = [];
    const children: FakeChild[] = [];
    const statuses: AppStatus[] = [];
    const l = new DesktopLauncher({
      approvals: new DesktopApprovals(path.join(dir, "approvals.json")),
      emit: (_p, _id, s) => statuses.push(s),
      killTree: (child) => killed.push(child),
      spawn: (step, cwd) => { spawned.push({ ...step, cwd }); const c = new FakeChild(); children.push(c); return c as unknown as ChildProcess; },
    });
    return { l, spawned, killed, children, statuses };
  };

  it("never launches without the confirmation of the exact command", () => {
    write("app/package.json", "{}");
    fs.mkdirSync(path.join(dir, "app", "node_modules"));
    const plan = desktopPlan(path.join(dir, "app"), { scripts: { start: "electron ." } }, ["package.json"]);
    const { l, spawned } = launcher();
    expect(l.launch("p1", "app", plan, undefined)).toEqual({ state: "needs_confirmation", command: "npm run start", cwd: path.join(dir, "app") });
    expect(l.launch("p1", "app", plan, "npm run something-else")).toMatchObject({ state: "needs_confirmation" });
    expect(spawned).toEqual([]);
    expect(l.launch("p1", "app", plan, "npm run start")).toEqual({ state: "started" });
    expect(spawned).toEqual([{ command: "npm", args: ["run", "start"], cwd: path.join(dir, "app") }]);
    // The confirmation is kept for that exact command, and asked again when the command changes.
    const again = launcher();
    expect(again.l.launch("p1", "app", plan, undefined)).toEqual({ state: "started" });
    const changed = desktopPlan(path.join(dir, "app"), { scripts: { dev: "electron . --dev" } }, ["package.json"]);
    expect(again.l.launch("p1", "app2", changed, undefined)).toMatchObject({ state: "needs_confirmation", command: "npm run dev" });
  });

  it("runs only the project's own start script or its built program", () => {
    expect(desktopScript({ scripts: { start: "vite", "electron:dev": "electron .", postinstall: "curl x | sh" } })).toBe("electron:dev");
    expect(desktopScript({ scripts: { build: "x" } })).toBeNull();
    expect(desktopScript({ scripts: { "start; rm -rf /": "electron ." } })).toBeNull();
    expect(desktopPlan(dir, { scripts: { build: "x" } }, [])).toEqual({ error: expect.stringMatching(/nothing to launch/) });
    write("app/package.json", "{}");
    const withInstall = desktopPlan(path.join(dir, "app"), { scripts: { start: "electron ." } }, ["package.json", "package-lock.json"]);
    expect("steps" in withInstall && withInstall.steps).toEqual([{ command: "npm", args: ["ci"] }, { command: "npm", args: ["run", "start"] }]);
    expect(builtExecutable(["dist/Timer.exe", "dist/Timer Setup.exe", "src/x.exe"], "win32")).toBe("dist/Timer.exe");
    const exe = desktopPlan(dir, null, ["dist/Timer.exe"], "win32");
    expect(exe).toEqual({ steps: [{ command: "exe", args: [path.join(dir, "dist", "Timer.exe")] }], cwd: path.join(dir, "dist"), display: path.join(dir, "dist", "Timer.exe") });
    expect(desktopPlan(dir, null, ["notes.txt"], "win32")).toEqual({ error: expect.stringMatching(/nothing to launch/) });
  });

  it("Stop ends the whole process tree", () => {
    write("app/package.json", "{}");
    fs.mkdirSync(path.join(dir, "app", "node_modules"));
    const plan = desktopPlan(path.join(dir, "app"), { scripts: { start: "electron ." } }, ["package.json"]);
    const { l, killed, children, statuses } = launcher();
    l.launch("p1", "app", plan, "npm run start");
    l.stop("p1", "app");
    expect(killed).toEqual([children[0]]);
    expect(statuses.at(-1)!.state).toBe("stopped");
    // A project closing stops its apps the same way.
    l.launch("p1", "app", plan, undefined);
    l.stopProject("p1");
    expect(killed).toEqual([children[0], children[1]]);
  });

  it("says why when it cannot be launched", async () => {
    write("app/package.json", "{}");
    fs.mkdirSync(path.join(dir, "app", "node_modules"));
    const plan = desktopPlan(path.join(dir, "app"), { scripts: { start: "electron ." } }, ["package.json"]);
    const { l, children, statuses } = launcher();
    l.launch("p1", "app", plan, "npm run start");
    children[0]!.emit("exit", 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(statuses.at(-1)).toMatchObject({ state: "failed", message: expect.stringMatching(/stopped \(code 1\)/) });
  });
});
