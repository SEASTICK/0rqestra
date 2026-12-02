import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FolderChoices, repoOf } from "./local-folders";

let home: string;
const mk = (...p: string[]) => { const d = path.join(home, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
const gitWith = (dir: string, url: string) => { mk(path.relative(home, dir), ".git"); fs.writeFileSync(path.join(dir, ".git", "config"), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`); };
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), "orq-folders-")); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));

describe("local folder choices", () => {
  it("lists checkouts and folders in the usual places, known ones first, and resolves only its own ids", () => {
    const repo = mk("repos", "0rqestra"); gitWith(repo, "https://github.com/SEASTICK/0rqestra.git");
    const nested = mk("Documents", "Skola", "ku2"); gitWith(nested, "git@github.com:me/ku2.git");
    mk("Desktop", "Rapport");
    mk("Desktop", "node_modules");
    mk("Desktop", ".hidden");
    const known = mk("elsewhere", "app");
    const c = new FolderChoices({ home, known: () => [known] });
    const list = c.list();
    expect(list[0]).toMatchObject({ path: known, known: true });
    expect(list.find((f) => f.path === repo)).toMatchObject({ git: true, repo: "SEASTICK/0rqestra" });
    expect(list.find((f) => f.path === nested)).toMatchObject({ git: true, repo: "me/ku2" });
    expect(list.some((f) => f.name === "Rapport")).toBe(true);
    expect(list.some((f) => f.name === "node_modules" || f.name === ".hidden")).toBe(false);
    expect(c.resolve(list.find((f) => f.path === repo)!.id)).toBe(repo);
    expect(() => c.resolve("not-an-id")).toThrow("Choose it again");
    expect(() => c.resolve(path.join(home, "repos"))).toThrow();
    expect(c.roots().map((r) => r.name)).toEqual(expect.arrayContaining(["repos", "Documents", "Desktop"]));
  });
  it("reads the GitHub repository from origin, and null for other hosts", () => {
    const a = mk("a"); gitWith(a, "https://gitlab.com/x/y.git");
    expect(repoOf(a)).toBeNull();
    expect(repoOf(mk("plain"))).toBeNull();
  });
  it("remembers a folder picked in the system dialog", () => {
    const other = mk("far", "away");
    const c = new FolderChoices({ home, known: () => [] });
    const r = c.register(other);
    expect(c.resolve(r.id)).toBe(other);
    expect(c.list()[0]).toMatchObject({ path: other, known: true });
  });
  it("browses folder by folder inside the app", () => {
    mk("Documents", "Skola", "KU2");
    mk("Documents", ".secret");
    const c = new FolderChoices({ home, known: () => [] });
    const docs = c.places().find((p) => p.name === "Documents")!;
    const level = c.childrenOf(docs.id);
    expect(level.children.map((x) => x.name)).toEqual(["Skola"]);
    const deeper = c.childrenOf(level.children[0]!.id);
    expect(deeper.children.map((x) => x.name)).toEqual(["KU2"]);
    expect(deeper.parent?.path).toBe(path.join(home, "Documents"));
    expect(c.resolve(deeper.children[0]!.id)).toBe(path.join(home, "Documents", "Skola", "KU2"));
  });
});
