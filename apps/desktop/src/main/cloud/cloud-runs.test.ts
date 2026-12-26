import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { CloudRuns, START_REFUSALS, WEB_START_REFUSALS, cloudFilePath, runView, type CloudBackend } from "./cloud-runs";

const RUN = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const TOKEN = "a".repeat(32);

function fakeBackend(rows: Record<string, unknown[]>, calls: { fn: string; args?: unknown; query?: string }[] = []): CloudBackend {
  return {
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      if (fn === "cloud_run_start") return RUN;
      if (fn === "cloud_run_stop") return "stopping";
      if (fn === "cloud_approval_answer") return true;
      return null;
    },
    select: async (table, query) => {
      calls.push({ fn: table, query });
      return rows[table] ?? [];
    },
    download: async (name) => {
      calls.push({ fn: "download", args: name });
      return Buffer.from("<h1>hello</h1>");
    },
    preview: async (run, token) => ({ url: `https://${token}.preview.example.com/__orq/enter?g=123.00000000-0000-4000-8000-00000000000a.${"f".repeat(64)}` }),
    userId: () => USER,
  };
}

const ROW = { id: RUN, project_id: "p1", goal: "Build a page", status: "done", attempt: 2, summary: "Built it.", created_at: "2026-12-14T10:00:00Z", finished_at: "2026-12-14T10:05:00Z", budget_micros: 500000, stop_requested: false,
  result: { files: [{ path: "index.html", kind: "write", agent: "Builder" }], published: { written: ["index.html", "app.js"], deleted: [], conflicts: [] }, previews: [{ name: "site", kind: "web", token: TOKEN, entry: "index.html" }] } };

describe("cloud runs in the app", () => {
  it("starts a run with checked input and only known preapprovals", async () => {
    const calls: { fn: string; args?: unknown }[] = [];
    const runs = new CloudRuns(fakeBackend({}, calls));
    expect(await runs.start({ projectId: "p1", goal: " Build a page ", budgetMicros: 500000, preapproved: ["install", "sudo"], repoUrl: "https://evil.example/x/y" })).toBe(RUN);
    expect(calls[0]).toEqual({ fn: "cloud_run_start", args: { p_project: "p1", p_goal: "Build a page", p_budget_micros: 500000, p_preapproved: ["install"], p_repo: null, p_limits: {} } });
    await expect(runs.start({ projectId: "../x", goal: "g", budgetMicros: 1 })).rejects.toThrow();
    await expect(runs.start({ projectId: "p1", goal: "g", budgetMicros: 6_000_000 })).rejects.toThrow();
  });

  it("says in words why the cloud refused to start, e.g. when it is switched off", async () => {
    const refusing = (message: string): CloudBackend => ({ ...fakeBackend({}), rpc: async () => { throw new Error(message); } });
    await expect(new CloudRuns(refusing("cloud_off")).start({ projectId: "p1", goal: "g", budgetMicros: 1 })).rejects.toThrow(/switched off right now.*cloud previews are not available/);
    await expect(new CloudRuns(refusing("cloud_testers_only")).start({ projectId: "p1", goal: "g", budgetMicros: 1 })).rejects.toThrow(/private beta's testers/);
    // Anything else keeps its own message.
    await expect(new CloudRuns(refusing("Could not reach the Teams server.")).start({ projectId: "p1", goal: "g", budgetMicros: 1 })).rejects.toThrow("Could not reach the Teams server.");
  });

  it("tells a web customer what still works, and the desktop app where Local is, instead of pointing to the desktop app", async () => {
    const refusing = (message: string): CloudBackend => ({ ...fakeBackend({}), rpc: async () => { throw new Error(message); } });
    const start = (code: string, web: boolean) => new CloudRuns(refusing(code), web).start({ projectId: "p1", goal: "g", budgetMicros: 1 });
    await expect(start("cloud_off", true)).rejects.toThrow(/building and previews are paused\. You can keep chatting and planning/);
    await expect(start("cloud_testers_only", true)).rejects.toThrow(/open only to the private beta's testers for now\. You can keep chatting and planning here/);
    // Refusals without a web wording keep the shared one, and unknown ones their own message.
    await expect(start("cloud_busy", true)).rejects.toThrow(/already have cloud work running/);
    await expect(start("toString", true)).rejects.toThrow("toString");
    await expect(start("cloud_off", false)).rejects.toThrow(/choose Local under Environment so the team works on this computer/);
    for (const text of [...Object.values(WEB_START_REFUSALS), ...Object.values(START_REFUSALS)]) expect(text).not.toMatch(/desktop app/);
    // The web app says it is the web app.
    const ipc = fs.readFileSync(path.join(__dirname, "cloud-ipc.ts"), "utf8");
    expect(ipc).toContain("new CloudRuns(backend, opts.web)");
    const web = fs.readFileSync(path.join(__dirname, "..", "..", "..", "..", "web", "src", "web-main.ts"), "utf8");
    expect(web).toMatch(/registerCloudIpc\(fromPage, \{[\s\S]*?\}, \{ web: true \}\);/);
  });

  it("reads the run, its events, open questions and costs", async () => {
    const runs = new CloudRuns(fakeBackend({
      cloud_runs: [ROW],
      cloud_run_events: [{ id: 5, kind: "agent", data: { id: "a1", name: "Builder" }, at: "t" }, { id: 6, kind: "bogus", data: {}, at: "t" }],
      cloud_approvals: [{ id: "33333333-3333-4333-8333-333333333333", kind: "install", agent: "Builder", title: "Install vite", detail: "npm i vite" }],
      cloud_run_costs: [{ ai_micros: 1000, cpu_micros: 20, memory_micros: 10, storage_micros: 1, network_micros: 2, total_micros: 1033 }],
    }));
    const view = await runs.view(RUN, 4);
    expect(view?.run.files).toEqual(["index.html", "app.js"]);
    expect(view?.run.previews[0]?.token).toBe(TOKEN);
    expect(view?.events.map((e) => e.id)).toEqual([5]);
    expect(view?.questions).toHaveLength(1);
    expect(view?.cost).toEqual({ ai: 1000, cpu: 20, memory: 10, storage: 1, network: 2, total: 1033 });
    await expect(runs.view("not-a-run")).rejects.toThrow();
  });

  it("reads only files the run published, under the person's own folder", async () => {
    const calls: { fn: string; args?: unknown }[] = [];
    const runs = new CloudRuns(fakeBackend({ cloud_runs: [ROW] }, calls));
    expect((await runs.file(RUN, "index.html")).text).toBe("<h1>hello</h1>");
    expect(calls.find((c) => c.fn === "download")?.args).toBe(`${USER}/p1/index.html`);
    await expect(runs.file(RUN, "secret.txt")).rejects.toThrow();
    for (const bad of ["../x", "/etc/passwd", "a/../../b", "a\\b", ""]) expect(() => cloudFilePath(bad)).toThrow();
  });

  it("opens only a preview the run made, on the preview's own origin", async () => {
    const runs = new CloudRuns(fakeBackend({}));
    expect(await runs.preview(RUN, TOKEN)).toMatch(new RegExp(`^https://${TOKEN}\\.preview\\.example\\.com/__orq/enter`));
    await expect(runs.preview(RUN, "nope")).rejects.toThrow();
    const evil = new CloudRuns({ ...fakeBackend({}), preview: async () => ({ url: "https://evil.example/" }) });
    await expect(evil.preview(RUN, TOKEN)).rejects.toThrow();
  });

  it("treats an unknown status as failed and ignores rows that are not runs", () => {
    expect(runView({ ...ROW, status: "weird" })?.status).toBe("failed");
    expect(runView({ id: "x" })).toBeNull();
  });
});
