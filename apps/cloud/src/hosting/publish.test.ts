import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publishStatic } from "./publish";

let dir = "";
let outside = "";
const write = (files: Record<string, string>) => {
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
};
const list = (root: string, rel = ""): string[] => fs.readdirSync(path.join(root, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(root, `${rel}${e.name}/`) : [`${rel}${e.name}`])).sort();
const published = (staticDir = ".") => {
  const r = publishStatic(dir, staticDir);
  return r.ok ? list(r.root) : r.error;
};

// What a workspace holds that nobody who is shown the page may have.
const PRIVATE = {
  ".env": "KEY=1", ".git/config": "x", "package.json": "{}", "orqestra.json": "{}", "server.js": "secret()", "src/admin.ts": "x", "src/rules.js": "x",
  "notes.txt": "x", "README.md": "x", "data.json": "{}", "key.pem": "x", "credentials.json": "{}", "internal/plan.html": "x", "assets/prompt.txt": "x",
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-pub-"));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "orq-out-"));
  fs.writeFileSync(path.join(outside, "index.html"), "worker only");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe("what a page of files shows", () => {
  it("is, for a page at the root, what the page refers to and nothing else of the workspace", () => {
    write({
      ...PRIVATE,
      "index.html": `<link href=style.css rel=stylesheet><script type=module src="/js/main.js?v=2"></script><a href="about/">About</a><img srcset="assets/a.png 1x, assets/b.png 2x">`,
      "style.css": "body{background:url(bg/wall.png)}",
      "js/main.js": `import "./move.js"; fetch("levels/one.json"); fetch("https://example.com/server.js")`,
      "js/move.js": "export {}", "levels/one.json": "{}", "about/index.html": "a", "bg/wall.png": "x", "assets/a.png": "x", "assets/b.png": "x", "assets/unnamed.png": "x",
    });
    expect(published()).toEqual(["about/index.html", "assets/a.png", "assets/b.png", "assets/unnamed.png", "bg/wall.png", "index.html", "js/main.js", "js/move.js", "levels/one.json", "style.css"]);
  });

  it("never includes a private file, even one the page names", () => {
    write({ ...PRIVATE, "index.html": `<a href=".env">e</a><a href="package.json">p</a><a href="key.pem">k</a><a href=".git/config">g</a><a href="../x">u</a><a href="src/admin.ts">t</a>` });
    expect(published()).toEqual(["index.html"]);
  });

  it("is public/ where there is one, and a named folder where one is named, without their hidden and private files", () => {
    write({ ...PRIVATE, "public/index.html": "p", "public/extra.js": "x", "public/.env": "x", "public/app.js.map": "x", "public/package.json": "{}", "public/.well-known/security.txt": "x" });
    expect(published()).toEqual([".well-known/security.txt", "extra.js", "index.html"]);
    write({ "dist/index.html": "d" });
    expect(published("dist")).toEqual(["index.html"]);
  });

  it("follows no link: not as the folder, not inside it, and not through it", () => {
    fs.symlinkSync(outside, path.join(dir, "dist"));
    expect(published("dist")).toMatch(/inside the project/);
    fs.unlinkSync(path.join(dir, "dist"));
    write({ "dist/ok.html": "x" });
    fs.symlinkSync(outside, path.join(dir, "dist", "out"));
    fs.symlinkSync(path.join(outside, "index.html"), path.join(dir, "dist", "out.html"));
    expect(published("dist")).toEqual(["ok.html"]);
    write({ "index.html": `<a href="dist/out/index.html">x</a>` });
    expect(published()).toEqual(["index.html"]);
    expect(published("../..")).toMatch(/inside the project/);
    // A link left where the published folder goes is replaced, and what it points at is left alone.
    fs.rmSync(path.join(dir, ".orq-public"), { recursive: true, force: true });
    fs.symlinkSync(outside, path.join(dir, ".orq-public"));
    expect(published()).toEqual(["index.html"]);
    expect(list(outside)).toEqual(["index.html"]);
  });
});
