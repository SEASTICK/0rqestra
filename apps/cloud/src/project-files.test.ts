import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cloudApprover } from "./approvals";
import { LocalProjectFiles } from "./project-files";
import { MemoryQueue, parseClaim } from "./queue";
import { savedJournal } from "./worker";

let root: string;
const USER = "00000000-0000-4000-8000-0000000000aa";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-files-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const write = (dir: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const read = (dir: string, rel: string) => fs.readFileSync(path.join(dir, rel), "utf8");

describe.skipIf(process.platform === "win32")("saving a run's work to the project", () => {
  it("writes what the run changed, deletes what it deleted, and keeps what the person changed meanwhile", async () => {
    const files = new LocalProjectFiles(path.join(root, "store"));
    const project = path.join(root, "store", "users", USER, "projects", "p");
    write(project, "same.txt", "same");
    write(project, "edit.txt", "v1");
    write(project, "gone.txt", "bye");
    write(project, "both.txt", "base");
    write(project, "theirs-deleted.txt", "x");
    const work = path.join(root, "work");
    await files.pull(USER, "p", work, "r1");
    expect(read(work, "edit.txt")).toBe("v1");
    // The run works...
    write(work, "edit.txt", "v2");
    write(work, "new/file.txt", "new");
    fs.rmSync(path.join(work, "gone.txt"));
    write(work, "both.txt", "run's version");
    write(work, "theirs-deleted.txt", "run changed it");
    write(work, "node_modules/x/index.js", "dep");
    write(work, ".git/config", "[core]");
    fs.symlinkSync("/etc/passwd", path.join(work, "link.txt"));
    // ...while the person edits the same project on another computer.
    write(project, "both.txt", "person's version");
    fs.rmSync(path.join(project, "theirs-deleted.txt"));
    const out = await files.publish(USER, "p", work, "r1");
    expect(out).toEqual({ written: ["edit.txt", "new/file.txt"], deleted: ["gone.txt"], conflicts: ["both.txt", "theirs-deleted.txt"] });
    expect(read(project, "edit.txt")).toBe("v2");
    expect(read(project, "both.txt")).toBe("person's version");
    expect(read(project, "both.txt.from-cloud")).toBe("run's version");
    expect(fs.existsSync(path.join(project, "gone.txt"))).toBe(false);
    for (const never of ["node_modules", ".git", "link.txt"]) expect(fs.existsSync(path.join(project, never)), never).toBe(false);
  });

  it("checkpoints only what changed, per attempt, without links or dependencies, and restores it", async () => {
    const files = new LocalProjectFiles(path.join(root, "store"));
    const work = path.join(root, "work");
    write(work, "a.txt", "a");
    write(work, "node_modules/big.js", "x".repeat(1000));
    fs.symlinkSync("/etc", path.join(work, "etc"));
    await files.checkpoint("r1", 1, work);
    write(work, "b.txt", "b");
    fs.rmSync(path.join(work, "a.txt"));
    await files.checkpoint("r1", 1, work);
    const back = path.join(root, "back");
    expect(await files.restore("r1", 1, back)).toBe(true);
    expect(fs.readdirSync(back).sort()).toEqual(["b.txt"]);
    expect(await files.restore("r1", 2, path.join(root, "none"))).toBe(false);
    await files.dropCheckpoint("r1");
    expect(await files.restore("r1", 1, path.join(root, "after"))).toBe(false);
    await expect(files.checkpoint("../x", 1, work)).rejects.toThrow(/Invalid run/);
    await expect(files.pull(USER, "../p", work, "r2")).rejects.toThrow(/Invalid project/);
  });
});

describe("questions to the person in a cloud run", () => {
  const request = (kind: "install" | "delete" | "push" | "github") => ({ kind, agent: "Lead", title: "t", detail: "d" });

  it("says yes at once to what was allowed in advance, never to pushing, and asks about the rest", async () => {
    const queue = new MemoryQueue();
    const run = queue.add({ user_id: USER, project_id: "p", goal: "g", budget_micros: 1 });
    await queue.claim("w", 60);
    let clock = 0;
    // The person answers yes after the agent has waited a while, when `answerYes` is on.
    let answerYes = false;
    const sleep = async (ms: number) => {
      clock += ms;
      if (answerYes && clock >= 300) for (const [id, a] of queue.approvals) if (a.answer === null) queue.personAnswers(id, true);
    };
    const approve = cloudApprover({ queue, runId: run, worker: "w", preapproved: ["install", "push"], waitMs: 1000, pollMs: 100, now: () => clock, sleep });
    expect(await approve(request("install"))).toBe(true);
    expect(await approve(request("push"))).toBe(false);
    expect(await approve(request("github"))).toBe(false);
    expect(queue.approvals.size).toBe(0);
    // The person answers yes while the agent waits.
    answerYes = true;
    expect(await approve(request("delete"))).toBe(true);
    // Nobody answers: no, and the question is closed.
    answerYes = false;
    expect(await approve(request("delete"))).toBe(false);
    expect([...queue.approvals.values()].map((a) => a.answer)).toEqual([true, false]);
    expect(queue.runs.get(run)!.status).toBe("running");
  });

  it("checks what the queue hands over before the worker acts on it", () => {
    const ok = { id: "00000000-0000-4000-8000-000000000001", user_id: USER, project_id: "p", goal: "g", budget_micros: 5, preapproved: ["install", "sudo"], repo_url: "https://github.com/a/b" };
    expect(parseClaim(ok)).toMatchObject({ preapproved: ["install"], repoUrl: "https://github.com/a/b" });
    expect(parseClaim({ ...ok, repo_url: "https://github.com/a/b;rm -rf /" })!.repoUrl).toBeNull();
    expect(parseClaim({ ...ok, project_id: "../x" })).toBeNull();
    expect(parseClaim({ ...ok, budget_micros: 0 })).toBeNull();
    expect(parseClaim({ ...ok, id: "x" })).toBeNull();
    expect(savedJournal({ attempt: 0, journal: {} })).toBeNull();
    expect(savedJournal(null)).toBeNull();
  });
});
