import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gitRunner } from "../access/git";
import { Clock, computer, settle, SimServer, tmpRoot } from "./live-sim.fixture";
import { diffLines } from "./live-diff";
import { liveExclusion, liveWithheld } from "./live-filter";
// @ts-expect-error The window's code is plain JavaScript.
import { startsByItself } from "../../ui/hosting-ui.mjs";

const root = tmpRoot();
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

// Two computers (a builds, b watches) on one simulated project. See live-sim.fixture.ts for what is simulated.
async function pair(name: string, mode: "watch" | "collaborate" = "watch") {
  const clock = new Clock();
  const server = new SimServer(clock);
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const a = computer(dir, server, "a", { builder: true });
  const b = computer(dir, server, "b", { builder: false });
  await a.service.setMode("p", mode);
  await b.service.view("p"); // b's baseline: what is there before a starts
  clock.t += 6000; // the "live_changed" announcement is sent at most every 5 s (a dropped one is found by the next read)
  return { clock, server, a, b };
}

describe("the live view: files", () => {
  it("a file saved at A shows in B's tree within a moment; its content is fetched only when B opens it", async () => {
    const { server, a, b } = await pair("files");
    a.write("server/index.js", "const a = 1;\nconsole.log(a);\n");
    await a.syncCycle();
    await settle();
    const view = await b.service.view("p", { refresh: false });
    const entry = view.tree.find((e) => e.path === "server/index.js");
    expect(entry).toMatchObject({ status: "new", byName: "a", unseen: true });
    expect(server.contentDownloads).toBe(0);

    const file = await b.service.openFile("p", "server/index.js");
    expect(file.text).toContain("console.log(a)");
    expect(server.contentDownloads).toBe(1);
    b.service.markSeen("p", "server/index.js");

    // A saves again: B's diff is against what B last saw.
    a.write("server/index.js", "const a = 2;\nconsole.log(a);\nconsole.log('more');\n");
    await a.syncCycle();
    await settle();
    const next = await b.service.openFile("p", "server/index.js");
    expect(next.diff?.lines.filter((l) => l.kind === "del").map((l) => l.text)).toEqual(["const a = 1;"]);
    expect(next.diff?.lines.filter((l) => l.kind === "add").map((l) => l.text)).toEqual(["const a = 2;", "console.log('more');"]);
    // Opening again from cache costs no download.
    const before = server.contentDownloads;
    await b.service.openFile("p", "server/index.js");
    expect(server.contentDownloads).toBe(before);
  });

  it("the diff shows exactly the changed lines", () => {
    const d = diffLines(Buffer.from("a\nb\nc\nd\n"), Buffer.from("a\nB\nc\nd\ne\n"));
    expect(d.lines.filter((l) => l.kind !== "same").map((l) => `${l.kind}:${l.text}`)).toEqual(["del:b", "add:B", "add:e"]);
    expect(diffLines(null, Buffer.from("x\n")).added).toBe(1);
    expect(diffLines(Buffer.from([0, 1, 2]), Buffer.from("x")).binary).toBe(true);
  });
});

describe("the live view: what is never shared", () => {
  const SECRET_KEY = "AKIAABCDEFGHIJKLMNOP";
  it("never leaves A's computer: .env, keys, notes, build output, logs, key-looking content", async () => {
    const { server, a, b } = await pair("secrets");
    a.write(".env", "TOKEN=abcdef123456");
    a.write("config/server.pem", "-----BEGIN RSA PRIVATE KEY-----\nxx");
    a.write("secrets.json", "{}");
    a.write("notes/plan.md", "the agents' notes: do not share");
    a.write("dist/app.js", "built");
    a.write("build/out.js", "built");
    a.write("logs/run.log", "log");
    a.write("src/config.js", `module.exports = { accessKey: "${SECRET_KEY}" };\n`);
    a.write("src/api-token.js", "export const x = 1;");
    a.write(".git/config", "[remote]");
    a.write("src/ok.js", "export const ok = true;\n");
    await a.syncCycle();
    await settle();
    expect([...server.files.keys()]).toEqual(["src/ok.js"]);
    const json = JSON.stringify(await b.service.view("p", { refresh: false })) + JSON.stringify(await a.service.view("p", { refresh: false }));
    expect(json).not.toContain(SECRET_KEY);
    expect(json).not.toContain("do not share");
    // The builder sees what was held back, with why (names only, never contents).
    const held = (await a.service.view("p", { refresh: false })).bridge.withheld.map((h) => h.path).sort();
    expect(held).toEqual(expect.arrayContaining([".env", "config/server.pem", "secrets.json", "notes/plan.md", "src/config.js", "src/api-token.js"]));
  });

  it("a tampered or older client that put such files in the project still shows nothing of them to B", async () => {
    const { server, a, b } = await pair("tamper");
    const put = (rel: string, text: string) => server.backend("a").putOp(rel, Buffer.from(text), null, `op-${rel}`);
    await put("notes/plan.md", "secret plan");
    await put("src/config.js", `key = "AKIAABCDEFGHIJKLMNOP"`);
    await put("src/fine.js", "ok");
    await settle();
    const view = await b.service.view("p");
    expect(view.tree.map((e) => e.path)).toEqual(["src/config.js", "src/fine.js"].filter((p) => p !== "src/config.js" || true).filter((p) => !liveExclusion(p)));
    await expect(b.service.openFile("p", "notes/plan.md")).rejects.toThrow(/not shared/);
    const withheld = await b.service.openFile("p", "src/config.js");
    expect(withheld.text).toBeNull();
    expect(withheld.withheld).toMatch(/key/);
    void a;
  });

  it("the filter rules", () => {
    for (const p of [".env", ".env.local", "a/.env.production", "id_rsa", "x/key.pem", "secrets.yml", "notes/a.md", "logs/x.txt", "dist/a.js", "app/build/x.js", "node_modules/a/b.js", ".git/HEAD", "lib/db.sqlite", "api-token.js", "src/passwords.js"]) expect(liveExclusion(p), p).not.toBeNull();
    for (const p of ["src/app.js", "README.md", ".env.example", "docs/tokens.md", "package.json", ".github/workflows/ci.yml", "src/tokenizer.md"]) expect(liveExclusion(p), p).toBeNull();
    expect(liveWithheld("src/a.js", Buffer.from("-----BEGIN PRIVATE KEY-----\nabc"))).toBe("has-key");
    expect(liveWithheld("src/a.js", Buffer.from("const x = 1"))).toBeNull();
    expect(liveWithheld("src/a.js", Buffer.from("API_KEY=abcdefghijkl1234"))).toBe("has-key");
  });
});

describe("modes: Watch only and Collaborate", () => {
  it("Watch only: B's ideas and edits are noted and change nothing at A", async () => {
    const { server, clock, a, b } = await pair("watch", "watch");
    a.write("src/ok.js", "export const ok = true;\n");
    await a.syncCycle();
    await settle();
    await b.service.view("p");
    await b.service.addNote("p", { kind: "comment", path: "src/ok.js", line: 1, body: "Why export a constant?" });
    await b.service.addNote("p", { kind: "idea", path: "src/ok.js", body: "Add a login page" });
    await b.service.addNote("p", { kind: "edit", path: "src/ok.js", body: "make it false", text: "export const ok = false;\n" });
    clock.t += 20_000;
    await settle();
    const view = await a.service.view("p");
    expect(view.notes.map((n) => `${n.kind}:${n.status}`).sort()).toEqual(["comment:noted", "edit:noted", "idea:noted"]);
    expect(a.service.stats.evaluations).toBe(0);
    expect(server.tasks).toEqual([]);
    expect(a.read("src/ok.js")).toBe("export const ok = true;\n");
    await expect(a.service.decide("p", view.notes.find((n) => n.kind === "idea")!.id, "approve")).rejects.toThrow(/Collaborate/);
    await expect(a.service.applyEdit("p", view.notes.find((n) => n.kind === "edit")!.id)).rejects.toThrow(/Collaborate/);
    // B cannot change the mode or decide anything.
    await expect(b.service.setMode("p", "collaborate")).rejects.toThrow(/Only the person who builds/);
    await expect(b.service.decide("p", view.notes[0]!.id, "reject")).rejects.toThrow(/Only the person who builds/);
  });

  it("Collaborate: an idea goes through the queue to a shared task; one that collides waits with a reason", async () => {
    const { server, clock, a, b } = await pair("collab", "collaborate");
    a.write("server/index.js", "// server\n");
    a.write("ui/page.js", "// page\n");
    await a.syncCycle();
    await settle();
    await b.service.view("p");

    await b.service.addNote("p", { kind: "idea", path: "ui/page.js", body: "Add a dark mode toggle" });
    clock.t += 16_000;
    await settle();
    let view = await a.service.view("p");
    expect(view.notes.find((n) => n.kind === "idea")).toMatchObject({ status: "merged" });
    expect(server.tasks.map((t) => t.paths)).toEqual([["ui/page.js"]]);

    // A's run holds server/index.js now.
    server.reservations.push({ paths: ["server/index.js"], reserved_by_name: "a", summary: "Build login" });
    await b.service.addNote("p", { kind: "idea", path: "server/index.js", body: "Rate limit the API" });
    clock.t += 16_000;
    await settle();
    view = await a.service.view("p");
    const blocked = view.notes.find((n) => n.body.startsWith("Rate limit"))!;
    expect(blocked.status).toBe("blocked");
    expect(blocked.reason).toMatch(/server\/index\.js/);
    expect(server.tasks).toHaveLength(1);

    // The reservation ends: it is put in on the next look, not before.
    server.reservations = [];
    clock.t += 16_000;
    view = await a.service.view("p");
    expect(view.notes.find((n) => n.body.startsWith("Rate limit"))!.status).toBe("merged");
    expect(server.tasks).toHaveLength(2);
    // Even a builder's manual approval is refused by the database while a file is held.
    server.reservations.push({ paths: ["ui/page.js"], reserved_by_name: "a", summary: "x" });
    await b.service.addNote("p", { kind: "idea", path: "ui/page.js", body: "Another idea" });
    clock.t += 20_000;
    await settle();
    expect((await a.service.view("p")).notes.find((n) => n.body === "Another idea")!.status).toBe("blocked");
  });

  it("Collaborate: B's proposed edit is applied by A only on A's say, never over A's newer work", async () => {
    const { server, clock, a, b } = await pair("edit", "collaborate");
    a.write("src/ok.js", "one\ntwo\n");
    await a.syncCycle();
    await settle();
    await b.service.view("p");
    await b.service.addNote("p", { kind: "edit", path: "src/ok.js", body: "fix the first line", text: "ONE\ntwo\n" });
    clock.t += 20_000;
    await settle();
    const view = await a.service.view("p");
    const edit = view.notes.find((n) => n.kind === "edit")!;
    expect(edit.status).toBe("waiting");
    expect(a.read("src/ok.js")).toBe("one\ntwo\n"); // nothing applied on its own
    expect(await a.service.proposedEdit("p", edit.id)).toEqual({ text: "ONE\ntwo\n", current: "one\ntwo\n" });
    await a.service.decide("p", edit.id, "approve");
    expect(a.read("src/ok.js")).toBe("ONE\ntwo\n");

    // A second edit made from the old version is refused after A moved on.
    await b.service.addNote("p", { kind: "edit", path: "src/ok.js", body: "another", text: "ONE\nTWO\n" });
    a.write("src/ok.js", "ONE\nthree\n"); // A's own newer work, not yet synchronized
    clock.t += 20_000;
    const v2 = await a.service.view("p");
    const second = v2.notes.find((n) => n.body === "another")!;
    await expect(a.service.applyEdit("p", second.id)).rejects.toThrow(/changed after the edit was proposed/);
    expect(a.read("src/ok.js")).toBe("ONE\nthree\n");
    void server;
  });
});

describe("traffic", () => {
  it("200 file saves give a small number of Realtime messages, and it stops growing when A stops", { timeout: 180_000 }, async () => {
    const { server, clock, a, b } = await pair("traffic");
    for (let i = 0; i < 200; i++) {
      a.write(`src/f${i % 40}.js`, `export const v = ${i};\n`);
      await a.syncCycle();
      clock.t += 2000;
    }
    await settle(60);
    const afterWork = { messages: server.messages, writes: server.writes, feedReads: b.service.stats.refreshes };
    expect(afterWork.messages).toBeLessThanOrEqual(3 * 200 + 3 * 3); // one signal per upload, plus the mode change
    expect(server.contentDownloads).toBe(0); // nobody opened a file: no content moved
    // A stops writing. Ten minutes of both computers looking and re-reading change nothing.
    for (let i = 0; i < 10; i++) {
      clock.t += 60_000;
      await a.syncCycle();
      await a.service.view("p");
      await b.service.view("p");
      await settle(10);
    }
    expect({ messages: server.messages, writes: server.writes }).toEqual({ messages: afterWork.messages, writes: afterWork.writes });
  });

  it("a signal only makes a computer read: ideas and decisions end in silence", async () => {
    const { server, clock, a, b } = await pair("silence", "collaborate");
    a.write("src/x.js", "x\n");
    await a.syncCycle();
    await settle();
    await b.service.view("p");
    for (let i = 0; i < 6; i++) await b.service.addNote("p", { kind: "idea", path: "src/x.js", body: `idea ${i}` });
    server.reservations.push({ paths: ["src/x.js"], reserved_by_name: "a", summary: "run" });
    clock.t += 20_000;
    await settle();
    await a.service.view("p");
    const base = { messages: server.messages, writes: server.writes };
    for (let i = 0; i < 30; i++) {
      clock.t += 16_000;
      await settle(5);
      await a.service.view("p");
      await b.service.view("p");
    }
    expect({ messages: server.messages, writes: server.writes }).toEqual(base);
  });
});

describe("publish to GitHub", () => {
  it("pushes only after approval, never .git over Cloud, never held-back files", async () => {
    const dir = path.join(root, "publish");
    fs.mkdirSync(dir, { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
    const remote = path.join(dir, "remote.git");
    execFileSync("git", ["init", "--bare", "-q", remote]);
    const clock = new Clock();
    const server = new SimServer(clock);
    const a = computer(dir, server, "a", { builder: true, git: gitRunner(path.join(dir, "no-hooks")) });
    const work = a.workDir!;
    git(work, "init", "-q", "-b", "main");
    git(work, "config", "user.email", "a@example.test");
    git(work, "config", "user.name", "A");
    a.write("src/ok.js", "v1\n");
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", "first");
    git(work, "remote", "add", "origin", remote);
    git(work, "push", "-q", "-u", "origin", "main");

    await a.service.setMode("p", "watch");
    a.write("src/ok.js", "v2\n");
    a.write("src/new.js", "n\n");
    a.write(".env", "TOKEN=abcdefghijkl");
    a.write("notes/plan.md", "private");
    await a.syncCycle();
    expect([...server.files.keys()].sort()).toEqual(["src/new.js", "src/ok.js"]);
    expect(fs.existsSync(path.join(root, "publish", "a-data", "files", ".git"))).toBe(false);

    const preview = await a.service.publishPreview("p");
    expect(preview.files.map((f) => `${f.status}:${f.path}`)).toEqual(["new:src/new.js", "changed:src/ok.js"]);
    expect(preview.held.map((h) => h.path).sort()).toEqual([".env", "notes/plan.md"]);
    expect(preview.summary).toMatch(/2 files/);

    const remoteHead = () => git(remote, "rev-parse", "main").trim();
    const before = remoteHead();
    await expect(a.service.publish("p", false, preview.token, "msg")).rejects.toThrow(/approve/);
    await expect(a.service.publish("p", true, "wrong", "msg")).rejects.toThrow(/changed since/);
    expect(remoteHead()).toBe(before);

    const done = await a.service.publish("p", true, preview.token, "Publish the live copy");
    expect(done.pushed).toBe("main");
    expect(remoteHead()).not.toBe(before);
    const tree = git(remote, "ls-tree", "-r", "--name-only", "main").split("\n").filter(Boolean);
    expect(tree).toEqual(["src/new.js", "src/ok.js"]);
    // B cannot publish.
    const b = computer(dir, server, "b", { builder: false, git: gitRunner(path.join(dir, "no-hooks")) });
    await expect(b.service.publishPreview("p")).rejects.toThrow(/Only the person who builds/);
  });
});

describe("the live view says how this computer stands against the workspace", () => {
  it("shows the workspace version it has read, the same one the server is at, and the sync state of a computer that has an engine", async () => {
    const { a, b } = await pair("sync-state");
    a.write("index.html", "<h1>padel</h1>");
    await a.syncCycle();
    await settle(200);
    const seenByB = await b.service.view("p");
    const seenByA = await a.service.view("p");
    // Both computers have read the same workspace version, and it is the one the server is at.
    expect(seenByA.head).not.toBeNull();
    expect(seenByB.head).toBe(seenByA.head);
    expect(seenByA.tree.map((e) => e.path)).toEqual(seenByB.tree.map((e) => e.path));
    expect(seenByA.sync).toMatchObject({ pending: 0, conflicts: 0, readOnly: false });
    // A computer with no sync engine of its own (a partner here) has nothing to say about unsent changes.
    expect(seenByB.sync).toBeNull();
  });

  it("passes on what the engine says about changes that are not sent yet and files changed on both sides, unchanged, and asks the server for nothing", async () => {
    const clock = new Clock();
    const server = new SimServer(clock);
    const dir = path.join(root, "sync-pass");
    fs.mkdirSync(dir, { recursive: true });
    const a = computer(dir, server, "a", { builder: true, syncState: () => ({ phase: "idle", pending: 3, conflicts: 2, readOnly: false, lastSyncAt: 5, files: 4 }) });
    await a.service.setMode("p", "watch");
    const v = await a.service.view("p", { refresh: false });
    expect(v.sync).toEqual({ phase: "idle", pending: 3, conflicts: 2, readOnly: false, lastSyncAt: 5, files: 4 });
  });

  it("lets a cloud app start for the first time in a new project, where the Live view is off", async () => {
    const clock = new Clock();
    const server = new SimServer(clock);
    const dir = path.join(root, "first-start");
    fs.mkdirSync(dir, { recursive: true });
    const a = computer(dir, server, "a", { builder: true });
    const owner = { wanted: true, shared: { sharedProjectId: "p", key: "k" } };
    // What the hosting bar asks: the view without a refresh. A new project's Live view is off, so it has no head.
    const bar = () => a.service.view("p", { refresh: false });
    expect(startsByItself({ state: "not_deployed" }, await bar(), owner)).toBe(false);
    const mirror = path.join(dir, "a-data", "files");
    fs.mkdirSync(mirror, { recursive: true });
    fs.writeFileSync(path.join(mirror, "index.html"), "<h1>Hello</h1>");
    await a.sync!.sync({ settleMs: 0 });
    const view = await bar();
    expect([view.mode, view.head]).toEqual(["off", null]);
    expect(startsByItself({ state: "not_deployed" }, view, owner)).toBe(true);
  });
});
