import { sharedLimits } from "../providers/limits-store";
import { AccessStore } from "../access/access-store";
import { chooseCheckRunner } from "./project-checks";
import { splitSharedScope } from "../teams/shared-tasks";
import type { SharedOrchestration } from "../teams/multiplayer/shared-orchestration";
import fs from "node:fs";
import path from "node:path";
import { app, dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { readableFile } from "../pdf/pdf-text";
import { markdownToDocx } from "../docs/docx";
import type { AdapterSet } from "../providers/types";
import type { Plan } from "./plan";
import type { IntelligentRouter } from "../intelligent-routing";
import type { RunOptions, TeamEvent } from "./runner";
import { TeamService } from "./team-service";
import { createDockerCli } from "../sandbox/docker-cli";
import { extraInstallArgs } from "../sandbox/plan";

export type StartGate =
  | { kind: "solo" }
  | { kind: "granted"; guard: { authorize(paths: string[]): Promise<void>; release(): Promise<void> } }
  | { kind: "conflict" | "unavailable" | "no_scope"; message: string; conflicts?: { name: string; task: string; branch: string | null; overlaps: { yours: string; theirs: string }[] }[] };
import { inside } from "./workspace";
import { workspaceDir } from "../workspace";
import { refreshRunFolder } from "../workspace/run-folder";
import { accessService } from "../access/registry";
import { safeRelativePath } from "./plan";
import { choosePreviewSource, type Product } from "../preview/products";
import { rememberPreviewHost } from "../preview/preview-protocol";
import { CheckpointStore } from "./checkpoint";
import { ProjectDecisions } from "./communication";
import { AutonomyStore, GithubBroker, realGitRun } from "../github/broker";
import { GithubPublisher, linkedRepo } from "../github/publish";
import { GithubClient, realGhRun } from "../github/github";
import { setGithubShare } from "../teams/teams-ipc";
import { workspaces } from "../workspace";
import { commandSandbox } from "../tool-engine/command-sandbox";

// Electron wiring for team runs: start, stop, and open the project's folder. Requests are accepted
// only from the app's own window.

export function registerTeamIpc(
  isTrusted: (event: IpcMainInvokeEvent) => boolean,
  getWindow: () => BrowserWindow | null,
  adapters: AdapterSet,
  observe?: (info: { runId: string; localProjectId: string; plan: Plan }, event: TeamEvent) => void,
  // Teams phase 5: a coordinated start reserves the run's paths first (solo projects pass).
  // Live Sync phase 3: notify tells the run card that the start waits for coordination.
  gate?: (info: { runId: string; localProjectId: string; plan: Plan }, notify?: (notice: { state: "waiting" | "confirmed"; message: string }) => void) => Promise<StartGate>,
  // Teams: what teammates are doing in a project right now, for the Planner.
  teamNow?: (projectId: string) => string | null,
  // Stop pressed while a start still waits for coordination (Live Sync phase 3).
  cancelGate?: (runId: string) => void,
  router?: IntelligentRouter,
  projectDecisions?: ProjectDecisions,
  orchestration?: SharedOrchestration,
  // The shared app nodes of a project: this computer's products merged with the project's shared list (hosting/shared-products.ts).
  sharedProducts?: (localProjectId: string, local: Product[]) => Promise<Product[]>,
  // Web search for agents (web-research.ts teamWebSearch), only in projects where the person allowed it.
  webSearch?: (projectId: string) => RunOptions["webSearch"] | null,
  // This computer's copy of the files a project has in Orqestra Cloud (teams-service ownFolder); null for other projects.
  ownFolder?: (localProjectId: string) => string | null,
): void {
  const base = () => app.getPath("userData");
  const cwd = () => {
    const dir = path.join(base(), "chat-workspace");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  // Team runs and direct requests write to the project's staging folder (workspace/resolver.ts, "team-run").
  const service = new TeamService(adapters, (projectId) => workspaceDir(base(), projectId, "team-run"), cwd, observe, teamNow, new CheckpointStore(path.join(base(), "team-checkpoints")), projectDecisions ?? new ProjectDecisions(path.join(base(), "team-decisions")), router, orchestration);
  // The project's tests run in a locked container after a run's work passes its checks (test-check.ts).
  const testDocker = createDockerCli();
  service.useTests({ docker: testDocker, extraInstall: extraInstallArgs(process.env) });
  // Step 1: agents check their own work: in Docker, else on this computer only when the project turned it on.
  const accessStore = new AccessStore(base());
  if (webSearch) service.useWebSearch(webSearch);
  service.useChecks((projectId) => chooseCheckRunner({ docker: testDocker, localEnabled: () => accessStore.localChecks(projectId), sandbox: commandSandbox }));
  // GitHub (github/broker.ts): a finished run in a project linked to a repository is committed on a work branch and,
  // by the project's level (1 by default: ask first), pushed with a pull request. Nothing is merged.
  const autonomy = new AutonomyStore(path.join(base(), "github-autonomy.json"));
  const broker = new GithubBroker({ git: realGitRun(), gh: realGhRun(), autonomy, worktrees: path.join(base(), "github-worktrees") });
  const linkFor = (projectId: string) => {
    try {
      const config = workspaces()?.resolver.config(projectId);
      const link = config ? linkedRepo(config) : null;
      return link && fs.existsSync(link.path) ? link : null;
    } catch {
      return null;
    }
  };
  // Share through GitHub (share/github-transport.ts): a button a person presses, with their own git sign-in. Level 0 closes it; it needs neither level 1 nor 2.
  const githubClient = new GithubClient(realGhRun());
  // Not known yet counts as signed in: the real answer is fetched in the background and again whenever Share is opened, and a sign-in problem is said in words then.
  let signedIn = true;
  let checkedAt = 0;
  const check = async () => { if (Date.now() - checkedAt > 60_000) { checkedAt = Date.now(); signedIn = (await githubClient.status().catch(() => null))?.signedIn !== false; } };
  setGithubShare((projectId) => {
    const link = linkFor(projectId);
    if (link) void check();
    return {
      link,
      level: () => autonomy.effective(projectId, link ? `${link.owner}/${link.name}` : ""),
      signedIn: () => signedIn,
      refresh: check,
      git: realGitRun(),
      worktrees: path.join(base(), "github-share-trees"),
      stateDir: path.join(base(), "github-share", projectId.replace(/[^A-Za-z0-9_-]/g, "_")),
    };
  });
  const publisher = new GithubPublisher(broker, linkFor, (projectId) => workspaceDir(base(), projectId, "team-run"));
  // The window's events for a run; a finished run is then offered to GitHub.
  const forward = (sender: Electron.WebContents, projectId: string, goal: string) => (id: string, teamEvent: TeamEvent | import("../github/publish").GithubEvent) => {
    const window = getWindow();
    if (window && !window.isDestroyed() && window.webContents === sender && !sender.isDestroyed()) sender.send("team:event", { runId: id, event: teamEvent });
    if (teamEvent.type === "run-finished") void publisher.afterRun(projectId, id, goal, teamEvent, (e) => forward(sender, projectId, goal)(id, e)).catch(() => undefined);
  };
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  // Returns { ok: true, runId } or { ok: false, reason, message } when coordination refuses or is
  // unavailable; in that case nothing has started.
  // Starts a prepared run, after Teams coordination (if any) allowed it. Returns { ok: true, runId, plan },
  // or { ok: false, reason, message } when coordination refuses or is unavailable (nothing has started).
  const launch = async (sender: Electron.WebContents, prepared: ReturnType<TeamService["prepare"]>) => {
    // While coordination is unreachable the start waits; the run card shows why (a "coordination" event).
    const notify = (notice: { state: "waiting" | "confirmed"; message: string }) => {
      const window = getWindow();
      if (window && !window.isDestroyed() && window.webContents === sender && !sender.isDestroyed()) sender.send("team:event", { runId: prepared.runId, event: { type: "coordination", state: notice.state, message: notice.message } });
    };
    let decision = gate ? await gate({ runId: prepared.runId, localProjectId: prepared.projectId, plan: prepared.plan }, notify) : { kind: "solo" as const };
    if (gate && decision.kind === "conflict" && prepared.plan.tasks.length > 1) {
      const view = orchestration?.view(prepared.projectId)?.tasks ?? null;
      const { waiting, scope } = splitSharedScope(prepared.plan, decision.conflicts ?? [], view);
      if (waiting.size && scope.tasks.length) {
        const independent = await gate({ runId: prepared.runId, localProjectId: prepared.projectId, plan: scope }, notify);
        if (independent.kind === "granted") {
          const allowed = new Set(scope.tasks.map(({ id }) => id));
          prepared.plan.tasks = prepared.plan.tasks.map((task) => allowed.has(task.id) ? task : {
            ...task, coordinationDeferred: waiting.get(task.id) ?? "Waiting for work on a blocked dependency.",
          });
          decision = independent;
          notify({ state: "confirmed", message: "Independent tasks can start. Conflicting and dependent tasks remain blocked." });
        } else decision = independent.kind === "solo" ? decision : independent;
      }
    }
    if (decision.kind !== "solo" && decision.kind !== "granted") return { ok: false, reason: decision.kind, message: decision.message, ...(decision.kind === "conflict" && decision.conflicts ? { conflicts: decision.conflicts } : {}) };
    try {
      const runId = service.launch(prepared, forward(sender, prepared.projectId, prepared.plan.goal), decision.kind === "granted" ? decision.guard : undefined);
      return { ok: true, runId, plan: prepared.plan };
    } catch (error) {
      if (decision.kind === "granted") await decision.guard.release();
      throw error;
    }
  };
  // Before a team plans or starts in a cloud project, the shared files are brought into the folder it works in
  // (workspace/run-folder.ts). Not while a team is working there: its files are its own until it finishes.
  const fetchShared = (payload: unknown) => {
    const id = (payload as { projectId?: unknown } | null)?.projectId;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(id) || service.working(id)) return;
    const shared = ownFolder?.(id);
    if (!shared) return;
    refreshRunFolder({ shared, run: workspaceDir(base(), id, "team-run"), record: path.join(base(), "run-folders", `${id}.json`), delivery: (rel) => accessService()?.deliveryState(id, rel, shared) ?? null });
  };
  ipcMain.handle("team:metered", (event, value: unknown) => {
    guard(event);
    if (typeof value === "boolean") sharedLimits.setMetered(value);
    return sharedLimits.allowMetered;
  });
  ipcMain.handle("team:suggestions", (event, payload: unknown) => {
    guard(event);
    return service.suggestions(payload);
  });
  ipcMain.handle("team:preview", (event, payload: unknown) => {
    guard(event);
    fetchShared(payload);
    return service.preview(service.prepare(payload));
  });
  ipcMain.handle("team:start", async (event, payload: unknown) => {
    guard(event);
    const localId = (payload as { projectId?: unknown } | null)?.projectId;
    if (typeof localId === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(localId)) {
      const context = await orchestration?.load(localId);
      if (context?.status === "offline") throw new Error("Refresh the shared project before starting a new team run.");
    }
    fetchShared(payload);
    const prepared = service.prepare(payload);
    const blocker = service.preview(prepared).find(row => row.problem);
    if (blocker) throw new Error(blocker.problem);
    return launch(event.sender, prepared);
  });
  // A request the user gives one agent directly, from its panel in the tree (or a quick fix, below).
  ipcMain.handle("team:direct", async (event, payload: unknown) => {
    guard(event);
    fetchShared(payload);
    return launch(event.sender, service.prepareDirect(payload));
  });
  // Step 5 (Settings → AI → Quick fixes): which Builder would take this message straight away, or null. Starts nothing.
  ipcMain.handle("team:quick-fix", (event, payload: unknown) => {
    guard(event);
    fetchShared(payload);
    return service.quickFix(payload);
  });
  // Retry one failed or blocked task of a finished run (its run card). Checked first: the run and
  // task, the tools it needs, and Teams reservations. Returns { ok: true } once it started, or
  // { ok: false, reason } with a reason the card can act on; nothing has started then.
  ipcMain.handle("team:retry", async (event, payload: unknown) => {
    guard(event);
    fetchShared(payload);
    const prepared = service.prepareRetry(payload);
    const sender = event.sender;
    try {
      const notReady = await service.retryReadiness(prepared);
      if (notReady) {
        service.cancelRetry(prepared);
        return { ok: false, reason: notReady };
      }
      const decision = gate ? await gate({ runId: prepared.coordId, localProjectId: prepared.kept.projectId, plan: prepared.scope }) : { kind: "solo" as const };
      if (decision.kind !== "solo" && decision.kind !== "granted") {
        service.cancelRetry(prepared);
        const conflicts = decision.kind === "conflict" ? decision.conflicts ?? [] : [];
        return { ok: false, reason: { kind: decision.kind === "conflict" ? "reservation" : "unknown", title: decision.kind === "conflict" ? `${conflicts.map((c) => c.name).join(", ") || "A teammate"} still holds files this task writes.` : "The retry could not be coordinated with your team.", detail: decision.message, conflicts } };
      }
      service.launchRetry(prepared, forward(sender, prepared.kept.projectId, prepared.kept.plan.goal), decision.kind === "granted" ? decision.guard : undefined);
      return { ok: true };
    } catch (error) {
      service.cancelRetry(prepared);
      throw error;
    }
  });
  // Phase 6: the questions specialists asked the person that are still open, and the person's answer to one. An answer
  // reaches the tasks that asked it by code (no model call); a finished run is resumed like a Retry, after the same
  // checks (tools, Teams reservations).
  ipcMain.handle("team:questions", (event, projectId: unknown) => {
    guard(event);
    return service.questions(projectId);
  });
  ipcMain.handle("team:orchestration-snapshot", (event, projectId: unknown) => {
    guard(event);
    return service.projectOrchestration(projectId, false);
  });
  ipcMain.handle("team:project-orchestration", (event, projectId: unknown) => {
    guard(event);
    return service.projectOrchestration(projectId);
  });
  ipcMain.handle("team:change-orchestration", (event, payload: unknown) => {
    guard(event);
    return service.changeOrchestration(payload);
  });
  ipcMain.handle("team:decisions", (event, projectId: unknown) => {
    guard(event);
    return service.decisionsOf(projectId);
  });
  ipcMain.handle("team:decision-change", (event, payload: unknown) => {
    guard(event);
    return service.changeDecision(payload);
  });
  ipcMain.handle("team:answer", async (event, payload: unknown) => {
    guard(event);
    const r = service.answer(payload);
    if (r.status !== "retry") return r;
    const prepared = r.prepared;
    const sender = event.sender;
    try {
      const notReady = await service.retryReadiness(prepared);
      if (notReady) { service.cancelRetry(prepared); return { status: "waiting", reason: notReady }; }
      const decision = gate ? await gate({ runId: prepared.coordId, localProjectId: prepared.kept.projectId, plan: prepared.scope }) : { kind: "solo" as const };
      if (decision.kind !== "solo" && decision.kind !== "granted") { service.cancelRetry(prepared); return { status: "waiting", reason: { kind: "reservation", title: "The answer was saved; the tasks wait until your team's files are free.", detail: decision.message } }; }
      service.launchRetry(prepared, forward(sender, prepared.kept.projectId, prepared.kept.plan.goal), decision.kind === "granted" ? decision.guard : undefined);
      return { status: "resumed", ids: prepared.taskIds ?? [prepared.taskId] };
    } catch (error) {
      service.cancelRetry(prepared);
      throw error;
    }
  });
  // GitHub: the project's autonomy level, and the person's yes to publish a run at level 1.
  ipcMain.handle("github:autonomy", (event, projectId: unknown) => {
    guard(event);
    if (typeof projectId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(projectId)) throw new Error("Invalid project id.");
    const link = linkFor(projectId);
    const repo = link ? `${link.owner}/${link.name}` : null;
    return { ...autonomy.get(projectId), repo, effective: repo ? autonomy.effective(projectId, repo) : autonomy.get(projectId).level === 0 ? 0 : 1 };
  });
  ipcMain.handle("github:set-autonomy", (event, projectId: unknown, level: unknown, approved: unknown) => {
    guard(event);
    if (typeof projectId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(projectId)) throw new Error("Invalid project id.");
    const link = linkFor(projectId);
    if (level === 2 && !link) throw new Error("Link a GitHub repository to the project first.");
    return autonomy.set(projectId, level, link ? `${link.owner}/${link.name}` : null, approved === true);
  });
  ipcMain.handle("github:approve-run", async (event, payload: unknown) => {
    guard(event);
    const v = (payload ?? {}) as { runId?: unknown; projectId?: unknown };
    if (typeof v.runId !== "string" || typeof v.projectId !== "string") throw new Error("Invalid run.");
    const sender = event.sender;
    return publisher.approve(v.runId, (e) => forward(sender, v.projectId as string, "")(v.runId as string, e), v.projectId);
  });
  // The team as the window has it now, while a run works (phase 3): queued tasks are checked against it before they start.
  ipcMain.handle("team:agents", (event, payload: unknown) => {
    guard(event);
    return service.updateAgents(payload);
  });
  ipcMain.handle("team:undo", (event, payload: unknown) => {
    guard(event);
    return service.undo(payload);
  });
  ipcMain.handle("team:plan", (event, payload: unknown) => {
    guard(event);
    // The plan's phases go to the window on the run channel, under the plan's request id (the tree shows them).
    const sender = event.sender;
    fetchShared(payload);
    return service.plan(payload, (phase) => {
      const window = getWindow();
      if (window && !window.isDestroyed() && window.webContents === sender && !sender.isDestroyed()) sender.send("team:event", { runId: phase.requestId, event: { type: "plan-phase", ...phase } });
    });
  });
  ipcMain.handle("team:plan-stop", (event, requestId: unknown) => {
    guard(event);
    return service.stopPlan(requestId);
  });
  ipcMain.handle("team:pause", (event, runId: unknown, paused: unknown) => {
    guard(event);
    return service.pause(runId, paused);
  });
  ipcMain.handle("team:stop", (event, runId: unknown) => {
    guard(event);
    if (typeof runId === "string") cancelGate?.(runId);
    return service.stop(runId);
  });
  // The products in the project's folder, and the preview host that serves them.
  ipcMain.handle("team:stop-project", (event, projectId: unknown) => {
    guard(event);
    return service.stopProject(projectId);
  });
  // The staged folder in the app, or the project's own folder when Work directly changed a page there last.
  const previewSource = (projectId: string) => {
    let direct: string | null = null;
    try { direct = workspaceDir(base(), projectId, "direct"); } catch { /* the app's folder only */ }
    return choosePreviewSource(workspaceDir(base(), projectId, "preview"), direct);
  };
  ipcMain.handle("team:products", async (event, projectId: unknown) => {
    guard(event);
    if (typeof projectId !== "string") throw new Error("Invalid project id.");
    const source = previewSource(projectId);
    const local = source.products;
    return { host: rememberPreviewHost(projectId, source.root), from: source.from, products: sharedProducts ? await sharedProducts(projectId, local).catch(() => local) : local };
  });
  // A document product (a Markdown report): its text for the preview, and the same as a Word file.
  const documentFile = (projectId: unknown, rel: unknown) => {
    if (typeof projectId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(projectId)) throw new Error("Unknown project.");
    const file = safeRelativePath(rel);
    if (!file || !/\.(md|pdf|docx)$/i.test(file)) throw new Error("Not a document in the project.");
    const root = previewSource(projectId).root;
    const full = inside(root, file);
    const st = fs.statSync(full);
    if (st.size > (/\.md$/i.test(file) ? 3_000_000 : 20_000_000)) throw new Error("The document is too large to show.");
    return { file, full, text: /\.md$/i.test(file) ? fs.readFileSync(full, "utf8") : readableFile(fs.readFileSync(full), file), updatedAt: Math.round(st.mtimeMs) };
  };
  ipcMain.handle("team:open-document", async (event, projectId: unknown, rel: unknown) => {
    guard(event);
    const d = documentFile(projectId, rel);
    const error = await shell.openPath(d.full);
    if (error) throw new Error(error);
  });
  ipcMain.handle("team:read-document", (event, projectId: unknown, rel: unknown) => {
    guard(event);
    try {
      const d = documentFile(projectId, rel);
      return { text: d.text, updatedAt: d.updatedAt };
    } catch {
      return null;
    }
  });
  ipcMain.handle("team:export-docx", async (event, projectId: unknown, rel: unknown) => {
    guard(event);
    const d = documentFile(projectId, rel);
    const title = /^#\s+(.+)$/m.exec(d.text)?.[1]?.trim() || path.basename(d.file, ".md");
    const name = `${title.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Dokument"}.docx`;
    const window = getWindow();
    const options = { title: "Save as a Word document", defaultPath: path.join(app.getPath("documents"), name), filters: [{ name: "Word document", extensions: ["docx"] }] };
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    fs.writeFileSync(result.filePath, markdownToDocx(d.text, title));
    shell.showItemInFolder(result.filePath);
    return result.filePath;
  });
  ipcMain.handle("team:open-folder", async (event, projectId: unknown) => {
    guard(event);
    if (typeof projectId !== "string") return false;
    const error = await shell.openPath(workspaceDir(base(), projectId, "team-run"));
    return error === "";
  });
  app.on("before-quit", () => service.stopAll());
}
