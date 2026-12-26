import fs from "node:fs";
import path from "node:path";
import { app, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { projectWorkspace } from "../team/workspace";
import { AccessService } from "./access-service";
import { AccessStore } from "./access-store";
import { gitRunner } from "./git";
import { suggestedChecks } from "./folder-info";
import { ghEnv, currentBranch, GithubClient, releaseWorkflows, isSyncedFolder, REPO_NAME, checkedRepo } from "../github/github";
import { realGitRun } from "../github/broker";
import { detectCheckout, firstCommitAndPush, initRepo } from "../github/repo-setup";
import { openTerminalWindow } from "../accounts/terminal";
import { useAccess } from "./registry";
import { reposFolder, reposFolderFile } from "../github/repos-folder";
import { addKnownFolders, folderChoices } from "../folders/folders-ipc";
import { repoOf } from "../folders/local-folders";
import { workspaceDir, workspaces } from "../workspace";
import { commandSandbox } from "../tool-engine/command-sandbox";

// Electron wiring for Project → Computer access. Requests come only from the app's window, and the
// window never sends a path: a folder is granted only after the user chose it in the app's folder
// menu (main lists the folders and the window sends back an id) (or, for a linked checkout, the path main already knows). Permissions live here in the
// main process and are enforced where files are read or written and commands run (access-service).

const PROJECT_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function registerAccessIpc(
  isTrusted: (event: IpcMainInvokeEvent) => boolean,
  getWindow: () => BrowserWindow | null,
  // Teams: the checkout linked to a local project, the folder of its own 0rqestra workspace (if it has one),
  // and teammates' reservations over paths.
  teams: { linkFor(localProjectId: string): { path: string } | null; ownFolder(localProjectId: string): string | null; reservedByOthers(localProjectId: string, paths: string[]): string | null },
): AccessService {
  const base = () => app.getPath("userData");
  const send = (channel: string, payload: unknown) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  };
  const service = new AccessService(new AccessStore(base(), (projectId) => teams.ownFolder(projectId)), (projectId) => workspaceDir(base(), projectId, "team-run"), (event) => send("access:event", event), (projectId, paths) => teams.reservedByOthers(projectId, paths), {
    ledgerDir: path.join(base(), "access", "changes"),
    checkoutFor: (projectId) => teams.linkFor(projectId)?.path ?? null,
    onChanges: (projectId) => send("access:event", { projectId, kind: "changes" }),
    git: gitRunner(path.join(base(), "git-no-hooks")),
    sandbox: commandSandbox,
  });
  addKnownFolders(() => service.store.allFolderPaths());
  useAccess(service);
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  const project = (raw: unknown) => {
    if (typeof raw !== "string" || !PROJECT_ID.test(raw)) throw new Error("Unknown project.");
    return raw;
  };
  const state = (projectId: string) => ({
    ...service.store.view(projectId),
    checkout: teams.linkFor(projectId)?.path ?? null,
    workspace: workspaceDir(base(), projectId, "team-run"),
    pending: service.pendingFiles(projectId).map((f) => ({ path: f.path, agent: f.agentName, taskId: f.taskId, runId: f.runId })),
    pendingByRun: service.pendingByRun(projectId),
    recent: service.recent(projectId).slice(0, 30),
  });

  // A folder the user chose (or just cloned): granted with changes allowed (each one is still reviewed before it is
  // applied), with the checks its own setup offers and its git state.
  const setupAt = async (id: string, chosen: string) => {
    const view = service.store.addFolder(id, chosen);
    // Everything that shows this project's folders (the Environment row) reads them again.
    send("access:event", { projectId: id, kind: "folders" });
    const real = fs.realpathSync.native(chosen);
    const folder = view.folders.find((f) => f.path.toLowerCase() === real.toLowerCase());
    if (!folder) throw new Error("The folder could not be added.");
    service.store.setFolderWrite(id, folder.id, true);
    workspaces()?.recordFolder(id, folder.path, true, repoOf);
    return { folderId: folder.id, folder: folder.path, checks: suggestedChecks(folder.path), git: await service.gitState(id, folder.id), view: state(id) };
  };

  ipcMain.handle("access:view", (event, projectId: unknown) => {
    guard(event);
    return state(project(projectId));
  });
  // "Add folder": the system's folder picker. Granted read-only.
  ipcMain.handle("access:add-folder", async (event, projectId: unknown, choiceId: unknown, write: unknown) => {
    guard(event);
    const id = project(projectId);
    // The folder chosen in the app's own folder menu (by id; the window never sends a path).
    const chosen = folderChoices.resolve(choiceId);
    const view = service.store.addFolder(id, chosen);
    // "Add repository": the project's working folder, so changes are allowed (each is still reviewed
    // before it is applied) and the Manager and Work directly work in it.
    if (write === true) {
      const real = fs.realpathSync.native(chosen);
      const folder = view.folders.find((f) => f.path.toLowerCase() === real.toLowerCase() || f.path.toLowerCase() === chosen.toLowerCase());
      if (folder) service.store.setFolderWrite(id, folder.id, true);
    }
    workspaces()?.recordFolder(id, chosen, write === true, repoOf);
    send("access:event", { projectId: id, kind: "folders" });
    return state(id);
  });
  // "Work in a folder": the folder picker, then the folder is granted with changes allowed (each change is
  // still reviewed before it is applied). Returns the checks the folder's own setup offers, for the user
  // to approve or not; nothing runs until they do.
  ipcMain.handle("access:setup-folder", async (event, projectId: unknown, choiceId: unknown) => {
    guard(event);
    const id = project(projectId);
    return setupAt(id, folderChoices.resolve(choiceId));
  });
  // GitHub: the user's repositories through the official `gh` (github/github.ts), and one cloned into a
  // folder chosen in the system's picker, then set up like any folder. Nothing here sees a password or token.
  const github = new GithubClient();
  // Publish release: the project's folder (the one that allows changes, else the first) and its release workflows.
  const releaseFolder = (id: string) => service.directFolder(id) ?? service.folderPaths(id)[0] ?? null;
  ipcMain.handle("access:update-project", async (event, projectId: unknown) => {
    guard(event);
    return service.updateFromGithub(project(projectId));
  });
  ipcMain.handle("access:release-workflows", (event, projectId: unknown) => {
    guard(event);
    const folder = releaseFolder(project(projectId));
    return folder ? { branch: currentBranch(folder), workflows: releaseWorkflows(folder) } : { branch: null, workflows: [] };
  });
  ipcMain.handle("access:publish-release", async (event, projectId: unknown, file: unknown) => {
    guard(event);
    const folder = releaseFolder(project(projectId));
    if (!folder) throw new Error("This project has no folder on this computer.");
    return github.runRelease(folder, file);
  });
  ipcMain.handle("github:status", async (event) => {
    guard(event);
    return github.status();
  });
  ipcMain.handle("github:repos", async (event, refresh: unknown) => {
    guard(event);
    return github.repos(refresh === true);
  });
  // Opens a terminal with a fixed official command: installing gh, or signing in to it. The window only names which.
  ipcMain.handle("github:open-terminal", (event, kind: unknown) => {
    guard(event);
    if (kind !== "install" && kind !== "signIn") throw new Error("Unknown command.");
    github.forget();
    if (process.platform !== "win32" && process.platform !== "darwin") return false;
    const command = kind === "install" ? (process.platform === "win32" ? "winget install --id GitHub.cli" : "brew install gh") : "gh auth login --web --git-protocol https";
    return openTerminalWindow(kind === "install"
      ? { title: "Orqestra: install GitHub CLI", intro: ["This window installs GitHub's official command line tool, gh:"], command, confirm: true }
      : { title: "Orqestra: sign in to GitHub", intro: ["This window runs gh's own sign-in. Orqestra never sees your password or token.", "Choose GitHub.com, HTTPS, and Login with a web browser. Say yes to authenticating git."], command, confirm: false }, ghEnv());
  });
  // Where cloned repositories go: ~/repos unless the user chose another folder (kept in the app's own data).
  const folderFile = () => reposFolderFile(app.getPath("userData"));
  const githubFolder = (): string => reposFolder(app.getPath("userData"));
  const folderInfo = () => ({ path: githubFolder(), synced: isSyncedFolder(githubFolder()) });
  ipcMain.handle("github:folder", (event) => {
    guard(event);
    return folderInfo();
  });
  ipcMain.handle("github:choose-folder", async (event, choiceId: unknown) => {
    guard(event);
    fs.writeFileSync(folderFile(), JSON.stringify({ parent: folderChoices.resolve(choiceId) }));
    return folderInfo();
  });
  ipcMain.handle("github:clone", async (event, projectId: unknown, fullName: unknown) => {
    guard(event);
    const id = project(projectId);
    if (typeof fullName !== "string" || !REPO_NAME.test(fullName)) throw new Error("Choose a repository from the list.");
    // No dialog: the repository goes into the folder for repositories (see githubFolder), made if it is missing.
    const parent = githubFolder();
    fs.mkdirSync(parent, { recursive: true });
    const cloned = await github.clone(fullName, parent);
    return { ...(await setupAt(id, cloned.path)), repo: fullName, reused: cloned.reused };
  });
  // A new private repository for the project, on the person's click in the chat's card: created on the signed-in
  // account, cloned into the folder for repositories, set up like any folder and linked as the project's repository,
  // so the team's finished runs are published there through the broker (github/broker.ts).
  ipcMain.handle("github:create-repo", async (event, projectId: unknown, name: unknown, description: unknown) => {
    guard(event);
    const id = project(projectId);
    const created = await github.createRepo(name, description);
    const parent = githubFolder();
    fs.mkdirSync(parent, { recursive: true });
    const cloned = await github.clone(created.fullName, parent);
    const setup = await setupAt(id, cloned.path);
    const [owner, repoName] = created.fullName.split("/") as [string, string];
    workspaces()?.recordCheckout(id, { path: setup.folder, owner, name: repoName });
    send("access:event", { projectId: id, kind: "github" });
    return { ...setup, repo: created.fullName, url: created.url };
  });
  // ---- New project wizard (ui/NewProject.jsx): the repository step. Every call is the person's Create. ----
  const git = realGitRun();
  // The project's working folder: its primary location (a chosen folder, a clone, the cloud copy), else its folder in the app.
  const projectFolder = (id: string) => {
    const dir = workspaces()?.dir(id, "open") ?? projectWorkspace(base(), id);
    fs.mkdirSync(dir, { recursive: true });
    return path.resolve(dir);
  };
  // Where a new project's files go when no folder is chosen (0rqestra's projects folder), to show the full path.
  // create: true makes it (the wizard's "Create folder" step); otherwise it is only shown.
  ipcMain.handle("access:default-folder", (event, projectId: unknown, create: unknown) => {
    guard(event);
    const dir = path.resolve(projectWorkspace(base(), project(projectId)));
    if (create === true) fs.mkdirSync(dir, { recursive: true });
    return { path: dir, synced: isSyncedFolder(dir) };
  });
  ipcMain.handle("github:owners", (event) => {
    guard(event);
    return github.owners();
  });
  ipcMain.handle("github:name-free", (event, owner: unknown, name: unknown) => {
    guard(event);
    return github.nameFree(owner, name);
  });
  ipcMain.handle("github:create-empty", (event, owner: unknown, name: unknown, visibility: unknown, description: unknown) => {
    guard(event);
    return github.createEmpty(owner, name, visibility, description);
  });
  // Connects the project's folder to the repository just created and pushes what is in it as the first commit.
  ipcMain.handle("github:first-push", async (event, projectId: unknown, fullName: unknown) => {
    guard(event);
    const id = project(projectId);
    const [owner, name] = typeof fullName === "string" ? fullName.split("/") : [];
    const full = checkedRepo(owner, name);
    const folder = projectFolder(id);
    const login = (await github.status().catch(() => null))?.account ?? null;
    const { branch } = await firstCommitAndPush(git, folder, `https://github.com/${full}.git`, login);
    workspaces()?.recordCheckout(id, { path: folder, owner: owner!, name: name! });
    send("access:event", { projectId: id, kind: "github" });
    return { folder, branch, url: `https://github.com/${full}` };
  });
  ipcMain.handle("github:git-init", async (event, projectId: unknown) => {
    guard(event);
    const folder = projectFolder(project(projectId));
    return { folder, ...(await initRepo(git, folder)) };
  });
  ipcMain.handle("github:detect-checkout", async (event, projectId: unknown) => {
    guard(event);
    return detectCheckout(git, projectFolder(project(projectId)));
  });
  // "Use its existing remote": the folder is already a checkout of a GitHub repository; it becomes the project's repository.
  ipcMain.handle("github:use-remote", async (event, projectId: unknown) => {
    guard(event);
    const id = project(projectId);
    const folder = projectFolder(id);
    const info = await detectCheckout(git, folder);
    if (!info.fullName) throw new Error(info.isRepo ? "This folder's git checkout has no GitHub remote (origin)." : "This folder is not a git checkout.");
    const [owner, name] = info.fullName.split("/") as [string, string];
    workspaces()?.recordCheckout(id, { path: folder, owner, name });
    send("access:event", { projectId: id, kind: "github" });
    return info;
  });
  // Grants this computer's linked checkout of a shared project (a path main already has).
  ipcMain.handle("access:add-checkout", (event, projectId: unknown) => {
    guard(event);
    const id = project(projectId);
    const link = teams.linkFor(id);
    if (!link) throw new Error("This project has no linked checkout on this computer.");
    service.store.addFolder(id, link.path);
    workspaces()?.recordFolder(id, link.path, false, repoOf);
    return state(id);
  });
  ipcMain.handle("access:open-project-folder", async (event, projectId: unknown) => {
    guard(event);
    const id = project(projectId);
    // The project's primary folder, else its Teams checkout, else its folder in the app (workspace/resolver.ts).
    const target = workspaces()?.dir(id, "open") ?? teams.linkFor(id)?.path ?? projectWorkspace(base(), id);
    return (await shell.openPath(path.resolve(target))) === "";
  });
  ipcMain.handle("access:set-folder-write", (event, projectId: unknown, folderId: unknown, write: unknown) => {
    guard(event);
    const id = project(projectId);
    service.store.setFolderWrite(id, folderId, write);
    const changed = service.store.project(id).folders.find((f) => f.id === folderId);
    if (changed) workspaces()?.recordFolder(id, changed.path, changed.write, repoOf);
    send("access:event", { projectId: id, kind: "folders" });
    return state(id);
  });
  ipcMain.handle("access:revoke-folder", (event, projectId: unknown, folderId: unknown) => {
    guard(event);
    const id = project(projectId);
    const revoked = service.store.project(id).folders.find((f) => f.id === folderId)?.path ?? null;
    service.store.revokeFolder(id, folderId);
    if (revoked) workspaces()?.dropFolder(id, revoked);
    send("access:event", { projectId: id, kind: "folders" });
    return state(id);
  });
  ipcMain.handle("access:set-agent", (event, projectId: unknown, agentKey: unknown, access: unknown) => {
    guard(event);
    const id = project(projectId);
    service.store.setAgent(id, agentKey, access);
    send("access:event", { projectId: id, kind: "folders" });
    return state(id);
  });
  ipcMain.handle("access:revoke-agents", (event, projectId: unknown) => {
    guard(event);
    const id = project(projectId);
    service.store.revokeAgents(id);
    send("access:event", { projectId: id, kind: "folders" });
    return state(id);
  });
  ipcMain.handle("access:add-command", (event, projectId: unknown, command: unknown) => {
    guard(event);
    const id = project(projectId);
    service.store.addCommand(id, command);
    send("access:event", { projectId: id, kind: "folders" });
    return state(id);
  });
  ipcMain.handle("access:set-local-checks", (event, projectId: unknown, on: unknown) => {
    guard(event);
    const id = project(projectId);
    service.store.setLocalChecks(id, on === true);
    send("access:event", { projectId: id, kind: "folders" });
    return state(id);
  });
  ipcMain.handle("access:remove-command", (event, projectId: unknown, commandId: unknown) => {
    guard(event);
    const id = project(projectId);
    service.store.removeCommand(id, commandId);
    send("access:event", { projectId: id, kind: "folders" });
    return state(id);
  });
  ipcMain.handle("access:preview-apply", (event, projectId: unknown, folderId: unknown) => {
    guard(event);
    return service.previewApply(project(projectId), folderId);
  });
  ipcMain.handle("access:apply", (event, projectId: unknown, previewId: unknown, paths: unknown) => {
    guard(event);
    const id = project(projectId);
    return { result: service.apply(id, previewId, paths), view: state(id) };
  });
  // One run's changes, from its card in Manager chat (scoped to that run in the main process).
  ipcMain.handle("access:pending-by-run", (event, projectId: unknown) => {
    guard(event);
    return service.pendingByRun(project(projectId));
  });
  // Phase 6: a run's detailed log and compact results (by task and mission), for following up a result.
  ipcMain.handle("access:run-details", (event, projectId: unknown, runId: unknown, taskId: unknown) => {
    guard(event);
    return service.runDetails(project(projectId), runId, taskId);
  });
  ipcMain.handle("access:review-run", (event, projectId: unknown, runId: unknown, folderId: unknown) => {
    guard(event);
    return service.reviewRun(project(projectId), runId, typeof folderId === "string" && folderId ? folderId : undefined);
  });
  ipcMain.handle("access:apply-run", async (event, projectId: unknown, runId: unknown, previewId: unknown, paths: unknown) => {
    guard(event);
    return service.applyRun(project(projectId), runId, previewId, paths);
  });
  // Commit and push what the user applied: only from these buttons, in a folder that accepts changes.
  ipcMain.handle("access:git-state", (event, projectId: unknown, folderId: unknown) => {
    guard(event);
    return service.gitState(project(projectId), folderId);
  });
  ipcMain.handle("access:commit", async (event, projectId: unknown, folderId: unknown, paths: unknown, message: unknown) => {
    guard(event);
    const id = project(projectId);
    const result = await service.commit(id, folderId, paths, message);
    return { result, git: await service.gitState(id, folderId), view: state(id) };
  });
  ipcMain.handle("access:push", async (event, projectId: unknown, folderId: unknown) => {
    guard(event);
    const id = project(projectId);
    const result = await service.push(id, folderId);
    return { result, git: await service.gitState(id, folderId), view: state(id) };
  });
  ipcMain.handle("access:forget-project", (event, projectId: unknown) => {
    guard(event);
    const id = project(projectId);
    service.forgetProject(id);
    workspaces()?.forget(id);
    return true;
  });
  return service;
}
