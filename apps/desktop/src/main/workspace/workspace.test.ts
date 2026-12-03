import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isInside, normalizeLocalPath, samePath } from "./paths";
import { parseLocation, WorkspaceRegistry } from "./registry";
import { WorkspaceResolver } from "./resolver";

describe("workspace paths", () => {
  it("normalizes Windows paths, UNC shares and home folders", () => {
    expect(normalizeLocalPath("C:/Users/Ana/repos/app/", "win32")).toBe("C:\\Users\\Ana\\repos\\app");
    expect(normalizeLocalPath("\\\\nas\\team\\project", "win32")).toBe("\\\\nas\\team\\project");
    expect(normalizeLocalPath("~\\code", "win32", "C:\\Users\\Ana")).toBe("C:\\Users\\Ana\\code");
    // Relative, drive-less and whole drives or shares are refused.
    expect(normalizeLocalPath("repos\\app", "win32")).toBeNull();
    expect(normalizeLocalPath("\\repos", "win32")).toBeNull();
    expect(normalizeLocalPath("D:\\", "win32")).toBeNull();
    expect(normalizeLocalPath("\\\\nas\\team", "win32")).toBeNull();
  });

  it("normalizes macOS paths and compares them without case", () => {
    expect(normalizeLocalPath("/Users/ana/Code/app/", "darwin")).toBe("/Users/ana/Code/app");
    expect(normalizeLocalPath("~/Code", "darwin", "/Users/ana")).toBe("/Users/ana/Code");
    expect(normalizeLocalPath("/", "darwin")).toBeNull();
    expect(normalizeLocalPath("Code/app", "darwin")).toBeNull();
    expect(samePath("/Users/ana/code", "/users/ana/Code/", "darwin")).toBe(true);
    expect(samePath("/home/ana/code", "/home/ana/Code", "linux")).toBe(false);
    expect(samePath("C:\\Repos\\App", "c:/repos/app", "win32")).toBe(true);
    expect(isInside("C:\\Repos", "c:\\repos\\app\\src", "win32")).toBe(true);
    expect(isInside("/Volumes/share", "/Volumes/shared", "darwin")).toBe(false);
  });

  it("checks every kind of location", () => {
    const base = { id: "l1", addedAt: "2026-12-03T00:00:00Z" };
    expect(parseLocation({ ...base, kind: "local", path: "C:\\code\\app", platform: "win32" })).toMatchObject({ kind: "local", label: "app" });
    expect(parseLocation({ ...base, kind: "github", owner: "ana", name: "app", path: null })).toMatchObject({ kind: "github", path: null, platform: null });
    expect(parseLocation({ ...base, kind: "github", owner: "-bad", name: "app" })).toBeNull();
    expect(parseLocation({ ...base, kind: "remote", host: "dev.example.com", user: "ana", port: 2222, path: "/srv/app" })).toMatchObject({ kind: "remote", label: "ana@dev.example.com", mountPath: null });
    expect(parseLocation({ ...base, kind: "remote", host: "bad host", path: "/srv/app" })).toBeNull();
    expect(parseLocation({ ...base, kind: "remote", host: "dev.example.com", path: "relative" })).toBeNull();
    expect(parseLocation({ ...base, kind: "cloud", workspaceId: "ws_1", region: "eu-north-1" })).toMatchObject({ kind: "cloud" });
    expect(parseLocation({ ...base, kind: "network", protocol: "smb", uri: "smb://nas/team", mountPath: "/Volumes/team", platform: "darwin" })).toMatchObject({ kind: "network", mountPath: "/Volumes/team" });
    expect(parseLocation({ ...base, kind: "network", protocol: "ftp", uri: "ftp://x" })).toBeNull();
  });
});

describe("workspace registry and resolver", () => {
  let dir: string;
  let granted: Record<string, { path: string; write: boolean }[]>;
  let checkouts: Record<string, { path: string; owner: string; name: string } | null>;
  let repos: Record<string, string>;
  let registry: WorkspaceRegistry;
  let resolver: WorkspaceResolver;
  const appDir = (id: string) => {
    const d = path.join(dir, "projects", id, "workspace");
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const folder = (name: string) => {
    const d = fs.realpathSync.native(fs.mkdtempSync(path.join(dir, `${name}-`)));
    return d;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-ws-"));
    granted = {};
    checkouts = {};
    repos = {};
    registry = new WorkspaceRegistry(dir);
    resolver = new WorkspaceResolver({
      registry,
      appDir,
      grantedFolders: (id) => granted[id] ?? [],
      checkoutFor: (id) => checkouts[id] ?? null,
      repoOf: (f) => repos[f] ?? null,
    });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("gives a project without folders the app's own folder for everything", () => {
    for (const purpose of ["direct", "team-run", "preview", "open", "access"] as const) {
      const r = resolver.resolve("p1", purpose);
      expect(r.dir).toBe(appDir("p1"));
      expect(r.source).toBe("app");
    }
    const config = registry.get("p1")!;
    expect(config.locations.map((l) => l.kind)).toEqual(["app"]);
    expect(config.migratedAt).toBeNull();
  });

  it("migrates an existing project: the first folder that allows changes becomes primary", () => {
    const readOnly = folder("docs");
    const code = folder("code");
    repos[code] = "ana/app";
    granted.p1 = [{ path: readOnly, write: false }, { path: code, write: true }];
    const r = resolver.resolve("p1", "direct");
    expect(r.dir).toBe(code);
    expect(r.source).toBe("primary");
    const config = registry.get("p1")!;
    expect(config.migratedAt).not.toBeNull();
    expect(config.locations.map((l) => l.kind)).toEqual(["app", "local", "github"]);
    expect(config.locations.find((l) => l.id === config.primary)).toMatchObject({ kind: "github", owner: "ana", name: "app", path: code });
    // Team runs still write to the app's folder first; the preview reads from it.
    expect(resolver.resolve("p1", "team-run").dir).toBe(appDir("p1"));
    expect(resolver.resolve("p1", "preview").dir).toBe(appDir("p1"));
  });

  it("migrates a shared project's Teams checkout and keeps opening it", () => {
    const checkout = folder("shared");
    checkouts.s1 = { path: checkout, owner: "team", name: "site" };
    expect(resolver.resolve("s1", "open")).toMatchObject({ dir: checkout, source: "primary" });
    // Not granted: Work directly stays in the app's folder, as before.
    expect(resolver.resolve("s1", "direct")).toMatchObject({ dir: appDir("s1"), source: "app" });
    granted.s1 = [{ path: checkout, write: true }];
    expect(resolver.resolve("s1", "direct")).toMatchObject({ dir: checkout, source: "primary" });
    expect(registry.get("s1")!.locations.find((l) => l.kind === "github")).toMatchObject({ linked: true, owner: "team" });
  });

  it("records a Teams checkout reached by a short path and its granted real path as one location", () => {
    // os.tmpdir() can be a short name on Windows (C:\Users\MINDAT~1\...); Computer access stores the real path.
    const short = fs.mkdtempSync(path.join(os.tmpdir(), "orq-ws-short-"));
    try {
      checkouts.s2 = { path: short, owner: "team", name: "site" };
      granted.s2 = [{ path: fs.realpathSync.native(short), write: true }];
      const config = resolver.config("s2");
      expect(config.locations.map((l) => l.kind)).toEqual(["app", "github"]);
      expect(config.locations.find((l) => l.id === config.primary)).toMatchObject({ kind: "github", linked: true });
      expect(resolver.resolve("s2", "direct").source).toBe("primary");
    } finally {
      fs.rmSync(short, { recursive: true, force: true });
    }
  });

  it("never hands out a folder for changes that Computer access does not allow", () => {
    const code = folder("code");
    registry.upsert("p1", { kind: "local", path: code }, { primary: true });
    expect(resolver.resolve("p1", "direct")).toMatchObject({ dir: appDir("p1"), source: "app" });
    expect(resolver.resolve("p1", "direct").fallbackReason).toMatch(/not granted/);
    granted.p1 = [{ path: code, write: false }];
    expect(resolver.resolve("p1", "direct").fallbackReason).toMatch(/not allowed/);
    expect(resolver.resolve("p1", "access")).toMatchObject({ dir: code, source: "primary" });
    granted.p1 = [{ path: code, write: true }];
    expect(resolver.resolve("p1", "direct")).toMatchObject({ dir: code, source: "primary" });
  });

  it("falls back when the primary folder is gone, and says why", () => {
    const code = folder("code");
    const other = folder("other");
    granted.p1 = [{ path: code, write: true }, { path: other, write: true }];
    resolver.resolve("p1", "direct");
    fs.rmSync(code, { recursive: true });
    const r = resolver.resolve("p1", "direct");
    expect(r).toMatchObject({ dir: other, source: "granted-folder" });
    expect(r.fallbackReason).toMatch(/not there/);
  });

  it("uses a mounted remote server or network share like a local folder, and explains when not mounted", () => {
    const mount = folder("mnt");
    registry.upsert("p1", { kind: "remote", host: "dev.example.com", user: "ana", path: "/srv/app" }, { primary: true });
    const remote = resolver.resolve("p1", "direct");
    expect(remote.dir).toBe(appDir("p1"));
    expect(remote.fallbackReason).toMatch(/cannot work on dev\.example\.com directly/);
    registry.upsert("p1", { kind: "remote", host: "dev.example.com", user: "ana", path: "/srv/app", mountPath: mount }, { primary: true });
    granted.p1 = [{ path: mount, write: true }];
    expect(resolver.resolve("p1", "direct")).toMatchObject({ dir: mount, source: "primary", location: { kind: "remote" } });
    registry.upsert("p1", { kind: "cloud", workspaceId: "ws1" }, { primary: true });
    expect(resolver.resolve("p1", "direct").fallbackReason).toMatch(/Cloud files are not fetched on this computer yet/);
    expect(resolver.view("p1").locations.map((l) => [l.kind, l.available])).toEqual([["app", true], ["remote", true], ["cloud", false]]);
  });

  it("keeps one location per place and turns a plain folder into its repository's checkout", () => {
    const code = folder("code");
    const { location } = registry.upsert("p1", { kind: "local", path: code }, { primary: "if-app" });
    expect(registry.get("p1")!.primary).toBe(location.id);
    registry.upsert("p1", { kind: "local", path: code }, { primary: "if-app" });
    const { location: repo } = registry.upsert("p1", { kind: "github", owner: "ana", name: "app", path: code });
    const config = registry.get("p1")!;
    expect(config.locations.map((l) => l.kind)).toEqual(["app", "github"]);
    expect(repo.id).toBe(location.id);
    expect(config.primary).toBe(location.id);
    // Unlinking or revoking forgets the checkout path but keeps the repository.
    expect(registry.dropFolder("p1", code)).toBe(true);
    expect(registry.get("p1")!.locations.find((l) => l.kind === "github")).toMatchObject({ path: null, linked: false });
  });

  it("does not resolve a path recorded on another platform", () => {
    const other = process.platform === "win32" ? { path: "/Users/ana/app", platform: "darwin" } : { path: "C:\\Users\\ana\\app", platform: "win32" };
    const file = path.join(dir, "workspaces", "registry.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, projects: { p1: { version: 1, projectId: "p1", primary: "l1", createdAt: "x", updatedAt: "x", migratedAt: null, locations: [{ id: "l1", kind: "local", label: "app", addedAt: "x", ...other }] } } }));
    const r = resolver.resolve("p1", "open");
    expect(r.dir).toBe(appDir("p1"));
    expect(r.fallbackReason).toMatch(/another kind of computer/);
  });

  it("keeps an unreadable registry aside and starts over", () => {
    const file = path.join(dir, "workspaces", "registry.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{not json");
    expect(registry.get("p1")).toBeNull();
    expect(fs.readdirSync(path.dirname(file)).some((f) => f.startsWith("registry.json.unreadable-"))).toBe(true);
  });

  it("forgets a removed project and refuses bad ids", () => {
    resolver.resolve("p1", "direct");
    registry.forget("p1");
    expect(registry.get("p1")).toBeNull();
    expect(() => registry.get("../x")).toThrow(/Unknown project/);
    expect(() => registry.remove("p1", "app")).toThrow(/cannot be removed/);
  });
});
