import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessService } from "../access/access-service";
import { AccessStore } from "../access/access-store";
import { resolveNeed } from "../team/context-request";
import { resolveHandoff } from "../team/handoff";
import { parsePlan } from "../team/plan";
import { Workspaces } from "./index";
import { VirtualResources } from "./virtual-resources";

let dir: string;
let workspaces: Workspaces;
let access: AccessService;

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-virtual-")));
  const checkout = fs.mkdirSync(path.join(dir, "checkout"), { recursive: true })!;
  fs.writeFileSync(path.join(checkout, "source.txt"), "checkout content");
  workspaces = new Workspaces(dir, {
    checkoutFor: () => ({ path: checkout, owner: "owner", name: "repo" }),
    grantedFolders: () => [{ path: checkout, write: true }],
    repoOf: () => "owner/repo",
  });
  access = new AccessService(new AccessStore(dir), (id) => workspaces.dir(id, "team-run"));
  for (const id of ["one", "two"]) {
    fs.writeFileSync(path.join(workspaces.dir(id, "team-run"), "source.txt"), "one\ntwo\nthree\n");
    fs.writeFileSync(path.join(workspaces.dir(id, "team-run"), "private.txt"), "private");
  }
  workspaces.recordCheckout("one", { path: checkout, owner: "owner", name: "repo" });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const scope = new Set(["source.txt"]);
const files = (project: string) => new VirtualResources(workspaces.resolver.resolve(project, "team-run"), access);

describe("app workspace virtual files", () => {
  it("lists only approved metadata, while reading the app copy instead of the checkout", () => {
    const body = vi.spyOn(fs, "openSync");
    const virtual = files("one");
    const [ref] = virtual.listResources(scope);
    expect(body).not.toHaveBeenCalled();
    expect(ref).toMatchObject({ projectId: "one", workspaceId: "app", path: "/workspace/files/source.txt" });
    expect(JSON.stringify(ref)).not.toContain(dir);
    expect(virtual.readResource(ref!, scope, 100, { lines: [2, 3] })).toMatchObject({ content: "2: two\n3: three" });
    expect(new VirtualResources(workspaces.resolver.resolve("one", "open"), access).listResources(scope)).toEqual([]);
  });

  it("rejects foreign, revoked, ambiguous and traversal references", () => {
    const virtual = files("one");
    const [ref] = virtual.listResources(scope);
    expect(files("two").readResource(ref!, scope, 100)).toBeNull();
    expect(virtual.readResource({ ...ref!, workspaceId: "checkout" }, scope, 100)).toBeNull();
    expect(virtual.readResource(ref!, new Set(), 100)).toBeNull();
    const unauthorized = new Set(["../source.txt", "source.txt.", "SOURCE.txt", "C:/source.txt", "source.txt:stream"]);
    expect(virtual.listResources(unauthorized)).toEqual([]);
    expect(virtual.readResource({ ...ref!, path: "/workspace/files/../source.txt" }, unauthorized, 100)).toBeNull();
  });

  it("rejects a stale metadata token, a stale content version and a rename", () => {
    const virtual = files("one");
    const [old] = virtual.listResources(scope);
    const version = virtual.readResource(old!, scope, 100)!.version;
    const target = path.join(workspaces.dir("one", "team-run"), "source.txt");
    fs.writeFileSync(target, "new content!");
    expect(virtual.readResource(old!, scope, 100)).toBeNull();
    const [fresh] = virtual.listResources(scope);
    expect(virtual.readResource(fresh!, scope, 100, { version })).toBeNull();
    fs.renameSync(target, path.join(path.dirname(target), "moved.txt"));
    expect(virtual.readResource(fresh!, scope, 100)).toBeNull();
    expect(virtual.listResources(scope)).toEqual([]);
  });

  it("rejects a file replaced between the metadata check and descriptor open", () => {
    const virtual = files("one");
    const [ref] = virtual.listResources(scope);
    const target = path.join(workspaces.dir("one", "team-run"), "source.txt");
    const replaced = path.join(path.dirname(target), "replacement.txt");
    fs.writeFileSync(replaced, "replacement");
    const realOpen = fs.openSync;
    const actualReads = vi.spyOn(fs, "readSync");
    const open = vi.spyOn(fs, "openSync").mockImplementationOnce((file, flags) => {
      open.mockRestore();
      fs.renameSync(replaced, target);
      return realOpen(file, flags);
    });
    expect(virtual.readResource(ref!, scope, 100)).toBeNull();
    expect(actualReads).not.toHaveBeenCalled();
  });

  it("rejects a junction or directory link and a hard-linked file", () => {
    const root = workspaces.dir("one", "team-run");
    const virtual = files("one");
    fs.symlinkSync(workspaces.dir("two", "team-run"), path.join(root, "redirect"), process.platform === "win32" ? "junction" : "dir");
    fs.linkSync(path.join(root, "source.txt"), path.join(root, "second.txt"));
    expect(virtual.listResources(new Set(["redirect/source.txt", "source.txt", "second.txt"]))).toEqual([]);
  });

  it("preserves handoff contents and uses task scope for numbered context requests", () => {
    const plan = parsePlan({ goal: "Use source", tasks: [
      { id: "build", title: "Build", goal: "Use the source", role: "Builder", dependsOn: [], deliverables: ["answer.txt"],
        handoff: { deliverable: "answer.txt", references: [{ file: "source.txt", why: "Input", full: true }] } },
    ] }, ["Builder"]);
    const root = workspaces.dir("one", "team-run");
    const task = plan.tasks[0]!;
    const virtual = files("one");
    const resolve = (ref: string) => resolveNeed(plan, task, { kind: "file", ref, why: "", task: null }, root, new Map(), 100, virtual);
    expect(resolveHandoff(plan, task, root, new Map(), 100, virtual).attachments).toEqual([
      expect.objectContaining({ path: "source.txt", content: "one\ntwo\nthree\n", version: expect.any(String) }),
    ]);
    expect(resolve("/workspace/files/source.txt#L2")).toMatchObject({ kind: "provided", content: "--- source.txt#L2 ---\n2: two" });
    expect(resolve("/workspace/files/private.txt")).toMatchObject({ kind: "refused" });
    expect(resolveHandoff(plan, task, root, new Map(), 100, virtual, false).attachments).toEqual([]);
    expect(resolveNeed(plan, task, { kind: "file", ref: "/workspace/files/source.txt", why: "", task: null },
      root, new Map(), 100, virtual, false)).toMatchObject({ kind: "refused" });
  });
});
