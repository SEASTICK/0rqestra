import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OfferedModel } from "../../desktop/src/main/tool-engine/router";
import type { EngineMessage, ModelClient, ModelTurn, ToolCall, TurnRequest } from "../../desktop/src/main/tool-engine/standard";
import { dockerCli, type Docker } from "./docker";
import { fakeDocker } from "./fake-docker";
import { EgressProxy } from "./egress-proxy";
import { PreviewServer } from "./preview";
import { LocalProjectFiles } from "./project-files";
import { MemoryQueue } from "./queue";
import { CloudWorker } from "./worker";

// A whole cloud run with a scripted AI in place of a real model: no AI company is called and nothing costs money.
// Several agents work in one container, a test suite runs there, a question goes to the person, the result lands in
// the person's project with a preview, and a run whose worker disappears is resumed by another worker from its
// journal. With ORQ_CLOUD_DOCKER=1 the container is a real Docker container; otherwise a stand-in runs the commands
// on this machine (fake-docker.ts), so the worker's logic is tested everywhere and the isolation where Docker is.
const real = process.env.ORQ_CLOUD_DOCKER === "1";
const ABLE = { tools: true, vision: true, pdf: true, reasoning: true };
const MODELS: OfferedModel[] = [
  { id: "claude-opus-x", abilities: ABLE, outputPrice: 75 },
  { id: "gpt-x", abilities: { ...ABLE, reasoning: false }, outputPrice: 10 },
  { id: "claude-haiku-x", abilities: ABLE, outputPrice: 4 },
];

let n = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `call_${++n}`, name, arguments: JSON.stringify(args) });
const turn = (calls: ToolCall[], text = ""): ModelTurn => ({ text, toolCalls: calls, finish: calls.length ? "tool_calls" : "stop", usage: { inputTokens: 1000, outputTokens: 100, cachedInputTokens: 0, chargedMicros: 2000, estimated: false } });
const lastTool = (r: TurnRequest) => [...r.messages].reverse().find((m) => m.role === "tool") as Extract<EngineMessage, { role: "tool" }> | undefined;
const kindOf = (r: TurnRequest) => (r.system.includes("lead engineer") ? "lead" : r.system.includes("a reviewer") ? "reviewer" : "worker");

function scripted(script: Record<string, ((r: TurnRequest) => ModelTurn | Promise<ModelTurn>)[]>, seen: TurnRequest[] = []): ModelClient {
  const at: Record<string, number> = {};
  return {
    name: "fake",
    async turn(r) {
      seen.push({ ...r, messages: [...r.messages] });
      const key = kindOf(r) === "worker" ? r.metadata.agent ?? "worker" : kindOf(r);
      const steps = script[key] ?? script[kindOf(r)] ?? [];
      const i = at[key] ?? 0;
      at[key] = i + 1;
      const step = steps[i];
      if (!step) return turn([call("finish", { status: "done", summary: `${key} done` })]);
      return step(r);
    },
  };
}

// Cloud workers run on Linux; the stand-in for Docker runs the commands on this machine, so only Linux matches.
describe.skipIf(process.platform !== "linux")(`the cloud worker (${real ? "real Docker" : "stand-in for Docker"}, scripted AI)`, () => {
  const proxy = new EgressProxy();
  const previews = new PreviewServer();
  let root: string;
  let port = 0;
  let previewPort = 0;
  const USER = "00000000-0000-4000-8000-0000000000aa";

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-cloud-worker-"));
    port = (await proxy.listen("0.0.0.0")).port;
    previewPort = await previews.listen();
  });
  afterAll(async () => {
    await proxy.close();
    await previews.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const setup = (queue: MemoryQueue, client: () => ModelClient, id: string) => {
    const files = new LocalProjectFiles(path.join(root, "store"));
    const workRoot = path.join(root, `work-${id}`);
    const docker: Docker = real ? dockerCli() : fakeDocker((c) => path.join(workRoot, c.replace(/^orq-run-/, ""), "work"));
    const worker = new CloudWorker({ id, queue, files, docker, egress: { proxy, port }, workRoot, client, models: async () => MODELS, previews, heartbeatMs: 200, approvalPollMs: 50, approvalWaitMs: 20_000 });
    return { worker, files };
  };
  const project = (p: string) => path.join(root, "store", "users", USER, "projects", p);

  it("builds an app with several agents in one container, asks the person, tests it, and saves the result with a preview", async () => {
    fs.mkdirSync(project("app"), { recursive: true });
    fs.writeFileSync(path.join(project("app"), "README.md"), "# App\n");
    const queue = new MemoryQueue();
    const runId = queue.add({ user_id: USER, project_id: "app", goal: "Build a sum module with tests and a page, using parallel agents", budget_micros: 500_000 });
    const seen: TurnRequest[] = [];
    const client = scripted({
      lead: [
        () => turn([call("write_file", { path: "package.json", content: JSON.stringify({ name: "app", scripts: { test: "node --test" } }) })]),
        () => turn([
          call("delegate", { title: "API", instructions: "Write src/api/sum.js and its test.", role: "Builder", areas: ["src/api"], need: "strong" }),
          call("delegate", { title: "Page", instructions: "Write web/index.html.", role: "Designer", areas: ["web"], need: "light" }),
        ]),
        () => turn([call("wait_for_agents", {})]),
        () => turn([call("run_command", { command: "node -e \"require('fs').writeFileSync('where.txt', process.getuid() + ' ' + require('os').hostname())\"" })]),
        () => turn([call("install_dependencies", { command: "npm install left-pad", reason: "padding" })]),
        () => turn([call("run_tests", {})]),
        (r) => turn([call("finish", { status: "done", summary: `Done. Tests: ${lastTool(r)!.content.split("\n")[0]}` })]),
      ],
      "Builder 1": [
        () => turn([call("write_file", { path: "src/api/sum.js", content: "module.exports = (a, b) => a + b;\n" })]),
        () => turn([call("write_file", { path: "src/api/sum.test.js", content: "const test = require('node:test');\nconst assert = require('node:assert');\nconst sum = require('./sum');\ntest('sum', () => assert.strictEqual(sum(2, 3), 5));\n" })]),
        () => turn([call("finish", { status: "done", summary: "Sum and test written." })]),
      ],
      "Designer 2": [
        () => turn([call("write_file", { path: "web/index.html", content: "<!doctype html><title>Sum</title><h1>Sum</h1>\n" })]),
        () => turn([call("finish", { status: "done", summary: "Page written." })]),
      ],
    }, seen);
    // The person says no to the install from the app.
    const person = setInterval(() => { for (const [id, a] of queue.approvals) if (a.answer === null) queue.personAnswers(id, false); }, 30);
    const { worker } = setup(queue, () => client, "w1");
    const out = (await worker.runOnce())!;
    clearInterval(person);

    expect(out.status).toBe("done");
    expect(out.summary).toMatch(/^Done\. Tests: .*passed/i);
    expect(out.published!.written).toEqual(["package.json", "src/api/sum.js", "src/api/sum.test.js", "web/index.html", "where.txt"]);
    expect(out.published!.deleted).toEqual([]);
    // The command ran in the container: an ordinary user, another machine.
    const [uid, host] = fs.readFileSync(path.join(project("app"), "where.txt"), "utf8").split(" ");
    if (real) {
      expect(uid).not.toBe("0");
      expect(host).not.toBe(os.hostname());
    }
    expect(fs.readFileSync(path.join(project("app"), "README.md"), "utf8")).toBe("# App\n");
    // The install was asked, refused by the person, and not done.
    const asked = [...queue.approvals.values()].filter((a) => a.run === runId);
    expect(asked.map((a) => [a.request.kind, a.request.detail, a.answer])).toEqual([["install", "npm install left-pad", false]]);
    expect(fs.existsSync(path.join(project("app"), "node_modules"))).toBe(false);
    // The person could follow the agents.
    const agents = queue.events.filter((e) => e.run === runId && e.kind === "agent").map((e) => (e.data as { name: string }).name);
    expect(new Set(agents)).toEqual(new Set(["Lead", "Builder 1", "Designer 2"]));
    expect(queue.runs.get(runId)).toMatchObject({ status: "done" });
    const result = queue.runs.get(runId)!.result as { usage: { totals: { chargedMicros: number } } };
    expect(result.usage.totals.chargedMicros).toBe(12 * 2000);
    // The preview shows the page, and nothing outside it.
    const page = out.previews.find((p) => p.kind === "web")!;
    const res = await fetch(`http://127.0.0.1:${previewPort}/p/${page.token}/${page.entry}`);
    expect(await res.text()).toContain("<h1>Sum</h1>");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect((await fetch(`http://127.0.0.1:${previewPort}/p/${page.token}/../../store/users`)).status).toBe(404);
    // Nothing of the run is left on the worker.
    if (!real) return;
    const docker = dockerCli();
    const left = await docker.run(["ps", "-a", "--filter", `label=dev.orqestra.run=${runId}`, "--format", "{{.Names}}"]);
    expect(left.stdout.trim()).toBe("");
    const nets = await docker.run(["network", "ls", "--filter", `label=dev.orqestra.run=${runId}`, "--format", "{{.Name}}"]);
    expect(nets.stdout.trim()).toBe("");
  }, 180_000);

  it("resumes a run on another worker when its worker disappears, from the journal and the checkpoint, without doing work twice", async () => {
    fs.mkdirSync(project("resume"), { recursive: true });
    const queue = new MemoryQueue();
    const runId = queue.add({ user_id: USER, project_id: "resume", goal: "Write a.txt then b.txt", budget_micros: 500_000 });
    let stolen: Awaited<ReturnType<MemoryQueue["claim"]>> = null;
    const first = scripted({ lead: [
      () => turn([call("write_file", { path: "a.txt", content: "a" })]),
      () => turn([call("run_command", { command: "echo once >> log.txt" })]),
      async () => {
        // The first worker's machine goes away: its lease runs out and another worker takes the run.
        queue.expireLease(runId);
        stolen = await queue.claim("w2", 120);
        return turn([call("write_file", { path: "late.txt", content: "from the lost worker" })]);
      },
    ] });
    const lost = await setup(queue, () => first, "w1").worker.runOnce();
    expect(lost!.summary).toBe("This worker lost the run.");
    expect(lost!.published).toBeNull();
    expect(stolen).toMatchObject({ id: runId, attempt: 2 });

    const seen: TurnRequest[] = [];
    const second = scripted({ lead: [
      () => turn([call("read_file", { path: "a.txt" })]),
      () => turn([call("write_file", { path: "b.txt", content: "b" })]),
      () => turn([call("finish", { status: "done", summary: "Both written." })]),
    ] }, seen);
    const done = await setup(queue, () => second, "w2").worker.runClaimed(stolen!);
    expect(done.resumed).toBe(true);
    expect(done.status).toBe("done");
    // The resumed lead saw its own earlier steps, and a.txt was there from the checkpoint.
    expect(seen[0]!.messages.filter((m) => m.role === "assistant").length).toBeGreaterThanOrEqual(2);
    expect(lastTool(seen[1]!)!.content).toContain("a");
    expect(fs.readFileSync(path.join(project("resume"), "a.txt"), "utf8")).toBe("a");
    expect(fs.readFileSync(path.join(project("resume"), "b.txt"), "utf8")).toBe("b");
    expect(fs.readFileSync(path.join(project("resume"), "log.txt"), "utf8")).toBe("once\n");
    // What the lost worker did after it lost the run is not in the project.
    expect(fs.existsSync(path.join(project("resume"), "late.txt"))).toBe(false);
    expect(queue.runs.get(runId)).toMatchObject({ status: "done" });
  }, 180_000);
});
