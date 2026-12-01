import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { currentBranch, GithubClient, releaseWorkflows } from "./github";

let dir = "";
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
const repo = () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-release-"));
  fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".git"));
  fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(path.join(dir, ".github", "workflows", "desktop-release.yml"), "name: Publish 0rqestra release\non:\n  workflow_dispatch:\n    inputs:\n      approved_by_starter:\n        type: boolean\n");
  fs.writeFileSync(path.join(dir, ".github", "workflows", "ci.yml"), "name: CI\non:\n  push:\n  workflow_dispatch:\n");
  fs.writeFileSync(path.join(dir, ".github", "workflows", "auto-release.yml"), "name: Release on tag\non:\n  push:\n    tags: ['v*']\n");
  return dir;
};

describe("Publish release", () => {
  it("finds the release workflows a person can start, and the branch", () => {
    const folder = repo();
    expect(releaseWorkflows(folder)).toEqual([{ file: "desktop-release.yml", name: "Publish 0rqestra release", approves: true }]);
    expect(currentBranch(folder)).toBe("main");
    fs.writeFileSync(path.join(folder, ".git", "HEAD"), "0123456789abcdef\n");
    expect(currentBranch(folder)).toBeNull();
    expect(releaseWorkflows(path.join(folder, "nope"))).toEqual([]);
  });

  it("starts only a listed workflow, on the current branch, and returns the run's page", async () => {
    const folder = repo();
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      return args[0] === "run" ? { code: 0, stdout: "https://github.com/SEASTICK/0rqestra/actions/runs/1\n", stderr: "", error: null } : { code: 0, stdout: "", stderr: "", error: null };
    };
    const gh = new GithubClient(run as never);
    const r = await gh.runRelease(folder, "desktop-release.yml");
    expect(r).toEqual({ name: "Publish 0rqestra release", branch: "main", url: "https://github.com/SEASTICK/0rqestra/actions/runs/1" });
    expect(calls[0]).toEqual(["workflow", "run", "desktop-release.yml", "--ref", "main", "-f", "approved_by_starter=true"]);
    await expect(gh.runRelease(folder, "ci.yml")).rejects.toThrow(/not in this project/);
    // A workflow on GitHub that does not take the input yet: started again without it.
    const calls2: string[][] = [];
    const old = new GithubClient((async (args: string[]) => {
      calls2.push(args);
      if (args.includes("-f")) return { code: 1, stdout: "", stderr: "could not create workflow dispatch event: HTTP 422: Unexpected inputs provided: [\"approved_by_starter\"]", error: null };
      return { code: 0, stdout: args[0] === "run" ? "https://github.com/SEASTICK/0rqestra/actions/runs/2\n" : "", stderr: "", error: null };
    }) as never);
    expect((await old.runRelease(folder, "desktop-release.yml")).url).toBe("https://github.com/SEASTICK/0rqestra/actions/runs/2");
    expect(calls2.slice(0, 2)).toEqual([["workflow", "run", "desktop-release.yml", "--ref", "main", "-f", "approved_by_starter=true"], ["workflow", "run", "desktop-release.yml", "--ref", "main"]]);
    await expect(gh.runRelease(folder, "../x.yml")).rejects.toThrow(/not in this project/);
  }, 15_000);
});
