import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { refreshRunFolder } from "./run-folder.js";

// A team run's agents work in the app's own folder. In a cloud project the files live in the shared copy, so a
// computer that did not write them (or has an old version) gets them there before the team plans or starts.

let root: string;
let shared: string;
let run: string;
let record: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-run-folder-"));
  shared = path.join(root, "shared");
  run = path.join(root, "run");
  record = path.join(root, "record", "p1.json");
  fs.mkdirSync(shared, { recursive: true });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (folder: string, rel: string, content: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
  fs.writeFileSync(path.join(folder, rel), content);
};
const read = (rel: string) => fs.readFileSync(path.join(run, rel), "utf8");
const has = (rel: string) => fs.existsSync(path.join(run, rel));
const refresh = (delivery?: (rel: string) => "pending" | "applied" | null) =>
  refreshRunFolder({ shared, run, record, ...(delivery ? { delivery } : {}) });

describe("bringing a shared project's files into the folder its team works in", () => {
  it("a computer that never worked on the project gets every file, without dependencies or secrets", () => {
    put(shared, "game/public/game.js", "draw();");
    put(shared, "game/public/plane.png", Buffer.from([0, 255, 1, 254]));
    put(shared, "node_modules/x/index.js", "x");
    put(shared, ".env", "KEY=1");
    refresh();
    expect(read("game/public/game.js")).toBe("draw();");
    expect([...fs.readFileSync(path.join(run, "game/public/plane.png"))]).toEqual([0, 255, 1, 254]);
    expect(has("node_modules")).toBe(false);
    expect(has(".env")).toBe(false);
  });

  it("later changes and deletions by others follow", () => {
    put(shared, "a.js", "one");
    put(shared, "b.js", "old");
    refresh();
    put(shared, "a.js", "two");
    fs.rmSync(path.join(shared, "b.js"));
    refresh();
    expect(read("a.js")).toBe("two");
    expect(has("b.js")).toBe(false);
  });

  it("what the folder changed itself stays, and a delivery waiting for review is never touched", () => {
    put(shared, "mine.js", "one");
    put(shared, "waiting.js", "one");
    refresh();
    put(run, "mine.js", "my change");
    put(run, "waiting.js", "delivered, not applied");
    put(shared, "mine.js", "their change");
    put(shared, "waiting.js", "their change");
    refresh((rel) => (rel === "waiting.js" ? "pending" : null));
    expect(read("mine.js")).toBe("my change");
    expect(read("waiting.js")).toBe("delivered, not applied");
  });

  it("a file that was applied to the shared copy follows what others do to it afterwards", () => {
    put(shared, "game.js", "their newer version");
    put(run, "game.js", "what was applied here before");
    refresh((rel) => (rel === "game.js" ? "applied" : null));
    expect(read("game.js")).toBe("their newer version");
  });

  it("writes nothing through a link that leaves the folder", () => {
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(run, { recursive: true });
    fs.symlinkSync(outside, path.join(run, "lib"), "junction");
    put(shared, "lib/a.js", "x");
    put(shared, "ok.js", "y");
    refresh();
    expect(fs.existsSync(path.join(outside, "a.js"))).toBe(false);
    expect(read("ok.js")).toBe("y");
  });
});
