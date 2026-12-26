import { contextBridge, ipcRenderer } from "electron";

// Sandboxed preloads cannot require local modules, so channel names and the flag are repeated here.
const liveListeners = new Set<(message: unknown) => void>();
// A report to open or download (main/docs/docs-ipc.ts): a document in the project, or a reply's text.
const docSource = (source: { projectId: string; document?: string; text?: string; title?: string }) => ({
  projectId: String(source?.projectId ?? ""),
  ...(typeof source?.document === "string" ? { document: source.document } : {}),
  ...(typeof source?.text === "string" ? { text: source.text } : {}),
  ...(typeof source?.title === "string" ? { title: source.title } : {}),
});
let liveHooked = false;

contextBridge.exposeInMainWorld("orqestra", {
  getAppInfo: () => ipcRenderer.invoke("app:get-info"),
  notifications: {
    settings: () => ipcRenderer.invoke("notifications:settings"),
    save: (replies: boolean) => ipcRenderer.invoke("notifications:save", replies),
  },
  // Voice input (main/speech/): whether the system lets the app use the microphone, whether speech can be turned
  // into text (Orqestra AI), and doing it.
  speech: {
    microphoneAccess: () => ipcRenderer.invoke("speech:microphone-access"),
    status: () => ipcRenderer.invoke("speech:status"),
    transcribe: (request: { audio: Uint8Array; mimeType: string; language?: string }) =>
      ipcRenderer.invoke("speech:transcribe", { audio: request?.audio, mimeType: String(request?.mimeType ?? ""), ...(typeof request?.language === "string" ? { language: request.language } : {}) }),
  },
  // Account sync (main/sync/sync-ipc.ts): the window reports its projects for the account its storage belongs to,
  // and receives what other devices of that account changed.
  sync: {
    attach: (userId: string | null) => ipcRenderer.invoke("sync:attach", typeof userId === "string" ? userId : null),
    local: (userId: string, gen: number, projects: unknown) => ipcRenderer.invoke("sync:local", { userId: String(userId), gen: Number(gen), projects }),
    now: () => ipcRenderer.invoke("sync:now"),
    onRemote: (listener: (message: unknown) => void) => {
      const relay = (_event: unknown, message: unknown) => listener(message);
      ipcRenderer.on("sync:remote", relay);
      return () => { ipcRenderer.removeListener("sync:remote", relay); };
    },
    onStatus: (listener: (message: unknown) => void) => {
      const relay = (_event: unknown, message: unknown) => listener(message);
      ipcRenderer.on("sync:status", relay);
      return () => { ipcRenderer.removeListener("sync:status", relay); };
    },
  },
  // App updates (main/update/index.ts). The page receives state messages and can only ask for a
  // check or answer the "Restart now / Later" question; the main process decides everything else.
  // Hosted projects (main/hosting/hosting-ipc.ts): asked for, shared and opened with the person's session. The window never gets a link
  // to anything but the project's own address.
  hosting: {
    available: () => ipcRenderer.invoke("hosting:available"),
    view: (projectId: string) => ipcRenderer.invoke("hosting:view", String(projectId)),
    request: (projectId: string, action: string, manual?: unknown, shared?: { sharedProjectId: string; key: string } | null) => ipcRenderer.invoke("hosting:request", String(projectId), String(action), manual, shared ? { sharedProjectId: String(shared.sharedProjectId), key: String(shared.key) } : null),
    // A shared app node or a shared project's hosting changed (told to every member as it happens).
    onChanged: (callback: (message: { sharedProjectId: string }) => void) => {
      const relay = (_event: unknown, message: { sharedProjectId: string }) => callback(message);
      ipcRenderer.on("hosting:changed", relay);
      return () => { ipcRenderer.removeListener("hosting:changed", relay); };
    },
    access: (projectId: string, access: string, shared?: string) => ipcRenderer.invoke("hosting:access", String(projectId), String(access), shared === undefined ? null : String(shared)),
    link: (projectId: string, minutes: number) => ipcRenderer.invoke("hosting:link", String(projectId), Number(minutes)),
    testers: (projectId: string) => ipcRenderer.invoke("hosting:testers", String(projectId)),
    setTester: (projectId: string, userId: string, tester: boolean, name: string) => ipcRenderer.invoke("hosting:tester-set", String(projectId), String(userId), tester === true, String(name)),
    testing: () => ipcRenderer.invoke("hosting:testing"),
    openTesting: (ownerId: string, projectId: string) => ipcRenderer.invoke("hosting:testing-open", String(ownerId), String(projectId)),
    open: (projectId: string, name: string, ...more: [another?: boolean]) => ipcRenderer.invoke("hosting:open", String(projectId), String(name), ...(more[0] === true ? [true] : [])),
    // The running app inside this window, over the preview panel; `at` is where, or null while something covers it.
    panelShow: (projectId: string, at: unknown) => ipcRenderer.invoke("hosting:panel-show", String(projectId), at),
    panelMove: (at: unknown) => ipcRenderer.invoke("hosting:panel-move", at),
    panelReload: () => ipcRenderer.invoke("hosting:panel-reload"),
    panelClose: () => ipcRenderer.invoke("hosting:panel-close"),
    // The last lines of a build, or of the running application (kind: "build" | "runtime").
    logs: (projectId: string, kind: string, shared?: { sharedProjectId: string; key: string } | null) => ipcRenderer.invoke("hosting:logs", String(projectId), String(kind), shared ?? null),
    // A project's secrets: the names only. A value is sent once and never comes back.
    secrets: (projectId: string, shared?: { sharedProjectId: string; key: string } | null) => ipcRenderer.invoke("hosting:secrets", String(projectId), shared ?? null),
    setSecret: (projectId: string, name: string, value: string, shared?: { sharedProjectId: string; key: string } | null) => ipcRenderer.invoke("hosting:secret-set", String(projectId), String(name), String(value), shared ?? null),
    deleteSecret: (projectId: string, name: string, shared?: { sharedProjectId: string; key: string } | null) => ipcRenderer.invoke("hosting:secret-delete", String(projectId), String(name), shared ?? null),
    revoke: (projectId: string) => ipcRenderer.invoke("hosting:revoke", String(projectId)),
  },
  // Cloud runs (main/cloud/cloud-ipc.ts): started, followed and stopped with the person's session.
  cloud: {
    defaults: () => ipcRenderer.invoke("cloud:defaults"),
    start: (input: unknown) => ipcRenderer.invoke("cloud:start", input),
    view: (runId: string, after?: number) => ipcRenderer.invoke("cloud:view", String(runId), Number(after) || 0),
    runs: (projectId: string) => ipcRenderer.invoke("cloud:runs", String(projectId)),
    answer: (questionId: string, allow: boolean) => ipcRenderer.invoke("cloud:answer", String(questionId), allow === true),
    stop: (runId: string) => ipcRenderer.invoke("cloud:stop", String(runId)),
    file: (runId: string, filePath: string) => ipcRenderer.invoke("cloud:file", String(runId), String(filePath)),
    preview: (runId: string, token: string) => ipcRenderer.invoke("cloud:preview", String(runId), String(token)),
  },
  updates: {
    subscribe: (listener: (message: unknown) => void) => {
      ipcRenderer.removeAllListeners("update:state");
      ipcRenderer.on("update:state", (_event, message: unknown) => listener(message));
      return ipcRenderer.invoke("update:subscribe");
    },
    check: () => ipcRenderer.invoke("update:check"),
    setAutomatic: (on: boolean) => ipcRenderer.invoke("update:set-automatic", on === true),
    respond: (choice: string) => ipcRenderer.invoke("update:respond", choice === "restart" ? "restart" : "later"),
    // Opens this app's own download page in the browser (when it cannot install the newest version by itself).
    openDownloadPage: () => ipcRenderer.invoke("update:open-download-page"),
  },
  // The chat (main/chat-ipc.ts). The page can ask which tools are ready, send one message with its
  // history, and stop a reply. It never chooses a program, a path, or an argument.
  chat: {
    providers: (refresh?: boolean) => ipcRenderer.invoke("chat:providers", refresh === true),
    send: (payload: unknown) => ipcRenderer.invoke("chat:send", payload),
    stop: (requestId: string) => ipcRenderer.invoke("chat:stop", String(requestId)),
    allowDirect: (projectId: string, needs: { commands?: boolean; browser?: boolean }, scope: "once" | "standing", requestId?: string) => ipcRenderer.invoke("chat:allow-direct", String(projectId), { commands: needs?.commands === true, browser: needs?.browser === true }, scope === "standing" ? "standing" : "once", requestId === undefined ? undefined : String(requestId)),
    // Without `what`: commands and Chrome (the Deny of the access card). Web search is revoked only by name.
    revokeDirect: (projectId: string, what?: { commands?: boolean; browser?: boolean; web?: boolean }) => ipcRenderer.invoke("chat:revoke-direct", String(projectId), { commands: what ? what.commands === true : true, browser: what ? what.browser === true : true, web: what?.web === true }),
    answerPermission: (projectId: string, requestId: string, answer: "once" | "standing" | "deny") => ipcRenderer.invoke("chat:answer-permission", String(projectId), String(requestId), String(answer)),
    standingAccess: () => ipcRenderer.invoke("chat:standing-access"),
    copy: (text: string) => ipcRenderer.invoke("chat:copy", String(text)),
    projectFiles: (projectId: string) => ipcRenderer.invoke("chat:project-files", String(projectId)),
    paste: () => ipcRenderer.invoke("chat:paste"),
    library: {
      open: () => ipcRenderer.invoke("chat:library-open"),
      read: (file: { name: string; data: Uint8Array }) => ipcRenderer.invoke("chat:library-read", { name: String(file?.name ?? ""), data: file?.data instanceof Uint8Array ? file.data : null }),
      search: (token: string, query: string) => ipcRenderer.invoke("chat:library-search", String(token), String(query ?? "")),
      pick: (token: string, ids: number[]) => ipcRenderer.invoke("chat:library-pick", String(token), Array.isArray(ids) ? ids.map(Number) : []),
      close: (token: string) => ipcRenderer.invoke("chat:library-close", String(token)),
    },
    exportChat: (name: string, text: string) => ipcRenderer.invoke("chat:export", { name: String(name ?? ""), text: String(text ?? "") }),
    attachmentImage: (id: string) => ipcRenderer.invoke("chat:attachment-image", String(id)),
    workImage: (projectId: string, path: string, big?: boolean) => ipcRenderer.invoke("chat:work-image", String(projectId), String(path), big === true),
    attachProjectFile: (projectId: string, path: string) => ipcRenderer.invoke("chat:attach-project-file", { projectId: String(projectId), path: String(path) }),
    attach: (file: { name: string; data: Uint8Array }) => ipcRenderer.invoke("chat:attach", { name: String(file?.name ?? ""), data: file?.data instanceof Uint8Array ? file.data : null }),
    openLink: (url: string) => ipcRenderer.invoke("chat:open-link", String(url)),
    subscribe: (listener: (message: unknown) => void) => {
      ipcRenderer.removeAllListeners("chat:event");
      ipcRenderer.on("chat:event", (_event, message: unknown) => listener(message));
    },
  },
  // Documents (main/docs/docs-ipc.ts): open a report in Word, as a PDF, in Google Docs, or save a copy.
  docs: {
    open: (source: { projectId: string; document?: string; text?: string; title?: string }, format: string) => ipcRenderer.invoke("docs:open", docSource(source), String(format)),
    // The file itself ({ name, data }), for the web app to download: "word" or "markdown".
    file: (source: { projectId: string; document?: string; text?: string; title?: string }, format: string) => ipcRenderer.invoke("docs:file", docSource(source), String(format)),
  },
  // Team runs (main/team/team-ipc.ts): start an approved plan, stop it, open the project's folder.
  team: {
    metered: (value?: boolean) => ipcRenderer.invoke("team:metered", value),
    suggestions: (payload: unknown) => ipcRenderer.invoke("team:suggestions", payload),
    preview: (payload: unknown) => ipcRenderer.invoke("team:preview", payload),
    start: (payload: unknown) => ipcRenderer.invoke("team:start", payload),
    direct: (payload: unknown) => ipcRenderer.invoke("team:direct", payload),
    quickFix: (payload: unknown) => ipcRenderer.invoke("team:quick-fix", payload),
    undo: (payload: unknown) => ipcRenderer.invoke("team:undo", payload),
    retry: (payload: unknown) => ipcRenderer.invoke("team:retry", payload),
    // The team as it is now, while a run works (phase 3).
    agents: (payload: unknown) => ipcRenderer.invoke("team:agents", payload),
    questions: (projectId: string) => ipcRenderer.invoke("team:questions", String(projectId)),
    answer: (payload: unknown) => ipcRenderer.invoke("team:answer", payload),
    subscribeOrchestration: (listener: () => void) => {
      const relay = () => listener();
      ipcRenderer.on("teams:orchestration", relay);
      return () => { ipcRenderer.removeListener("teams:orchestration", relay); };
    },
    projectOrchestration: (projectId: string) => ipcRenderer.invoke("team:project-orchestration", String(projectId)),
    orchestrationSnapshot: (projectId: string) => ipcRenderer.invoke("team:orchestration-snapshot", String(projectId)),
    changeOrchestration: (payload: unknown) => ipcRenderer.invoke("team:change-orchestration", payload),
    decisions: (projectId: string) => ipcRenderer.invoke("team:decisions", String(projectId)),
    changeDecision: (payload: unknown) => ipcRenderer.invoke("team:decision-change", payload),
    // Apps the team built, run in a locked container (main/sandbox).
    appDocker: () => ipcRenderer.invoke("team:app-docker"),
    appStatus: (projectId: string) => ipcRenderer.invoke("team:app-status", String(projectId)),
    appStart: (payload: unknown) => ipcRenderer.invoke("team:app-start", payload),
    appSync: (payload: unknown) => ipcRenderer.invoke("team:app-sync", payload),
    appStop: (payload: unknown) => ipcRenderer.invoke("team:app-stop", payload),
    appStopProject: (projectId: string) => ipcRenderer.invoke("team:app-stop-project", String(projectId)),
    appRoutes: (payload: unknown) => ipcRenderer.invoke("team:app-routes", payload),
    appRequest: (payload: unknown) => ipcRenderer.invoke("team:app-request", payload),
    appOpenBrowser: (payload: unknown) => ipcRenderer.invoke("team:app-open-browser", payload),
    onAppEvent: (listener: (message: unknown) => void) => {
      ipcRenderer.removeAllListeners("team:app-event");
      ipcRenderer.on("team:app-event", (_event, message: unknown) => listener(message));
    },
    plan: (payload: unknown) => ipcRenderer.invoke("team:plan", payload),
    stopPlan: (requestId: string) => ipcRenderer.invoke("team:plan-stop", String(requestId)),
    stop: (runId: string) => ipcRenderer.invoke("team:stop", String(runId)),
    pause: (runId: string, paused: boolean) => ipcRenderer.invoke("team:pause", String(runId), paused === true),
    stopProject: (projectId: string) => ipcRenderer.invoke("team:stop-project", String(projectId)),
    openFolder: (projectId: string) => ipcRenderer.invoke("team:open-folder", String(projectId)),
    openDocument: (projectId: string, path: string) => ipcRenderer.invoke("team:open-document", String(projectId), String(path)),
    readDocument: (projectId: string, rel: string) => ipcRenderer.invoke("team:read-document", String(projectId), String(rel)),
    exportDocx: (projectId: string, rel: string) => ipcRenderer.invoke("team:export-docx", String(projectId), String(rel)),
    products: (projectId: string) => ipcRenderer.invoke("team:products", String(projectId)),
    subscribe: (listener: (message: unknown) => void) => {
      ipcRenderer.removeAllListeners("team:event");
      ipcRenderer.on("team:event", (_event, message: unknown) => listener(message));
    },
    // Errors from a previewed page (main/preview/problems.ts).
    onPreviewProblem: (listener: (message: unknown) => void) => {
      ipcRenderer.removeAllListeners("team:preview-problem");
      ipcRenderer.on("team:preview-problem", (_event, message: unknown) => listener(message));
    },
  },
  // Getting Docker ready (main/sandbox/docker-setup.ts): on the user's click only.
  docker: {
    status: () => ipcRenderer.invoke("docker:status"),
    start: () => ipcRenderer.invoke("docker:start"),
    install: () => ipcRenderer.invoke("docker:install"),
    openPage: (which: string) => ipcRenderer.invoke("docker:open-page", String(which)),
    subscribe: (listener: (view: unknown) => void) => {
      const relay = (_event: unknown, view: unknown) => listener(view);
      ipcRenderer.on("docker:event", relay);
      return () => { ipcRenderer.removeListener("docker:event", relay); };
    },
  },
  // AI accounts (main/accounts/accounts-ipc.ts): check the tools, run the official installer or
  // sign-in, test a connection. The page names a provider ("claude" or "codex") and a command kind
  // ("install" or "signIn"); the main process decides the command.
  accounts: {
    status: (refresh?: boolean) => ipcRenderer.invoke("accounts:status", refresh !== false),
    install: (provider: string) => ipcRenderer.invoke("accounts:install", String(provider)),
    signIn: (provider: string) => ipcRenderer.invoke("accounts:sign-in", String(provider)),
    openTerminal: (provider: string, kind: string) => ipcRenderer.invoke("accounts:open-terminal", String(provider), String(kind)),
    cancel: (provider: string) => ipcRenderer.invoke("accounts:cancel", String(provider)),
    openSignInPage: (provider: string) => ipcRenderer.invoke("accounts:open-sign-in-page", String(provider)),
    sendSignInCode: (provider: string, code: string) => ipcRenderer.invoke("accounts:sign-in-code", String(provider), String(code)),
    test: (provider: string) => ipcRenderer.invoke("accounts:test", String(provider)),
    copy: (provider: string, kind: string) => ipcRenderer.invoke("accounts:copy", String(provider), String(kind)),
    subscribe: (listener: (message: unknown) => void) => {
      ipcRenderer.removeAllListeners("accounts:event");
      ipcRenderer.on("accounts:event", (_event, message: unknown) => listener(message));
    },
  },
  // Teams (main/teams/teams-ipc.ts): sign in with an email code, create and join teams, and link
  // this computer's checkout to a shared project. The page never sends a folder path or a token:
  // folders are chosen in the system dialog and referred to by the id that comes back.
  // This computer's folders for the in-app folder menus; the window chooses by id, never by path.
  folders: {
    list: (kind?: string) => ipcRenderer.invoke("folders:list", kind === "roots" || kind === "places" ? kind : "folders"),
    open: (id: string) => ipcRenderer.invoke("folders:open", String(id)),
  },
  teams: {
    status: (refresh?: boolean) => ipcRenderer.invoke("teams:status", refresh === true),
    // Passwords go straight to the main process (which sends them only to Supabase); nothing here keeps them.
    register: (email: string, username: string, password: string, confirm: string) =>
      ipcRenderer.invoke("teams:register", String(email), String(username ?? "").slice(0, 100), String(password ?? "").slice(0, 200), String(confirm ?? "").slice(0, 200)),
    signIn: (email: string, password: string, options?: { keep?: boolean }) => ipcRenderer.invoke("teams:sign-in", String(email), String(password ?? "").slice(0, 200), { keep: options?.keep !== false }),
    oauthStart: (provider: string) => ipcRenderer.invoke("teams:oauth-start", String(provider)),
    oauthCancel: () => ipcRenderer.invoke("teams:oauth-cancel"),
    resetPassword: (email: string) => ipcRenderer.invoke("teams:reset-password", String(email)),
    setPassword: (password: string, confirm: string) => ipcRenderer.invoke("teams:set-password", String(password ?? "").slice(0, 200), String(confirm ?? "").slice(0, 200)),
    resendCode: () => ipcRenderer.invoke("teams:resend-code"),
    verifyCode: (code: string, options?: { keep?: boolean }) => ipcRenderer.invoke("teams:verify-code", String(code), { keep: options?.keep !== false }),
    cancelCode: () => ipcRenderer.invoke("teams:cancel-code"),
    signOut: () => ipcRenderer.invoke("teams:sign-out"),
    sendMessage: (projectId: string, body: string, kind?: "message" | "summary") => ipcRenderer.invoke("teams:send-message", String(projectId), String(body ?? ""), kind === "summary" ? "summary" : "message"),
    refreshChat: (projectId?: string) => ipcRenderer.invoke("teams:refresh-chat", projectId === undefined ? undefined : String(projectId)),
    checklist: {
      add: (projectId: string, item: { title: string; notes?: string; assigneeId?: string | null }) => ipcRenderer.invoke("teams:checklist-add", String(projectId), { title: String(item?.title ?? ""), notes: String(item?.notes ?? ""), assigneeId: item?.assigneeId ? String(item.assigneeId) : null }),
      update: (itemId: string, item: { title: string; notes?: string; assigneeId?: string | null }) => ipcRenderer.invoke("teams:checklist-update", String(itemId), { title: String(item?.title ?? ""), notes: String(item?.notes ?? ""), assigneeId: item?.assigneeId ? String(item.assigneeId) : null }),
      setStatus: (itemId: string, status: string, reason?: string | null) => ipcRenderer.invoke("teams:checklist-status", String(itemId), String(status), reason ? String(reason) : null),
      claim: (itemId: string) => ipcRenderer.invoke("teams:checklist-claim", String(itemId)),
      archive: (itemId: string, archived = true) => ipcRenderer.invoke("teams:checklist-archive", String(itemId), archived !== false),
      linkRun: (itemId: string, runId: string | null) => ipcRenderer.invoke("teams:checklist-link-run", String(itemId), runId ? String(runId) : null),
      refresh: (projectId?: string) => ipcRenderer.invoke("teams:checklist-refresh", projectId === undefined ? undefined : String(projectId)),
    },
    createTeam: (name: string) => ipcRenderer.invoke("teams:create-team", String(name)),
    createInvite: (teamId: string, email: string) => ipcRenderer.invoke("teams:create-invite", String(teamId), String(email)),
    createInviteLink: (options: { localProjectId: string; name?: string; maxUses?: number }) => ipcRenderer.invoke("teams:create-invite-link", options),
    copyInvite: (inviteId: string) => ipcRenderer.invoke("teams:copy-invite", String(inviteId)),
    revokeInvite: (inviteId: string) => ipcRenderer.invoke("teams:revoke-invite", String(inviteId)),
    acceptInvite: (code: string) => ipcRenderer.invoke("teams:accept-invite", String(code)),
    setUsername: (name: string) => ipcRenderer.invoke("teams:set-username", String(name)),
    addFriend: (username: string) => ipcRenderer.invoke("teams:add-friend", String(username)),
    findFriend: (username: string) => ipcRenderer.invoke("teams:find-friend", String(username)),
    cancelFriend: (userId: string) => ipcRenderer.invoke("teams:cancel-friend", String(userId)),
    respondFriend: (requestId: string, accept: boolean) => ipcRenderer.invoke("teams:respond-friend", String(requestId), accept === true),
    removeFriend: (userId: string) => ipcRenderer.invoke("teams:remove-friend", String(userId)),
    inviteFriend: (teamId: string, userId: string) => ipcRenderer.invoke("teams:invite-friend", String(teamId), String(userId)),
    respondTeamInvite: (inviteId: string, accept: boolean) => ipcRenderer.invoke("teams:respond-team-invite", String(inviteId), accept === true),
    revokeTeamInvite: (inviteId: string) => ipcRenderer.invoke("teams:revoke-team-invite", String(inviteId)),
    // My status for friends: activity in this window, and Away set by hand ("Set me away" / "Back to automatic").
    activity: () => ipcRenderer.invoke("teams:activity"),
    setAway: (on: boolean) => ipcRenderer.invoke("teams:set-away", on === true),
    // Short notes between members of a shared project, and the opt-in "last active" time.
    sendNote: (projectId: string, recipientId: string, body: string) => ipcRenderer.invoke("teams:send-note", String(projectId), String(recipientId), String(body ?? "").slice(0, 400)),
    markNotesRead: (ids: string[]) => ipcRenderer.invoke("teams:mark-notes-read", Array.isArray(ids) ? ids.map(String).slice(0, 200) : []),
    shareLastActive: (on: boolean) => ipcRenderer.invoke("teams:share-last-active", on === true),
    startProjectTogether: (input: { friendUserId: string; sharedProjectId?: string; localProjectId?: string; selectionId?: string; name?: string; remote?: string | null }) =>
      ipcRenderer.invoke("teams:start-project-together", {
        friendUserId: String(input?.friendUserId ?? ""),
        ...(input?.sharedProjectId ? { sharedProjectId: String(input.sharedProjectId) } : {}),
        ...(input?.localProjectId ? { localProjectId: String(input.localProjectId), selectionId: String(input.selectionId ?? ""), name: String(input.name ?? ""), remote: input.remote ? String(input.remote) : null } : {}),
      }),
    respondProjectInvite: (inviteId: string, accept: boolean) => ipcRenderer.invoke("teams:respond-project-invite", String(inviteId), accept === true),
    // Accept & Join Project (automatic joining): the window sends the invitation id only.
    joinProject: (inviteId: string) => ipcRenderer.invoke("teams:join-project", String(inviteId)),
    retryJoin: (inviteId: string) => ipcRenderer.invoke("teams:retry-join", String(inviteId)),
    finishJoin: (inviteId: string) => ipcRenderer.invoke("teams:finish-join", String(inviteId)),
    // Remote and managed workspaces (phase 3).
    workspaceConfig: () => ipcRenderer.invoke("teams:workspace-config"),
    setupWorkspace: (input: { sharedProjectId: string; kind: "managed" | "remote"; endpoint?: string; quotaBytes?: number; retentionDays?: number; localProjectId?: string }) =>
      ipcRenderer.invoke("teams:workspace-setup", { sharedProjectId: String(input?.sharedProjectId ?? ""), kind: input?.kind === "remote" ? "remote" : "managed", endpoint: String(input?.endpoint ?? ""), ...(input?.quotaBytes ? { quotaBytes: Number(input.quotaBytes) } : {}), ...(input?.retentionDays ? { retentionDays: Number(input.retentionDays) } : {}), ...(input?.localProjectId ? { localProjectId: String(input.localProjectId) } : {}) }),
    pullWorkspace: (sharedProjectId: string) => ipcRenderer.invoke("teams:workspace-pull", String(sharedProjectId)),
    pushWorkspace: (sharedProjectId: string) => ipcRenderer.invoke("teams:workspace-push", String(sharedProjectId)),
    // Phase 4: automatic sync (its state comes with the Teams view), Sync now, conflicts, the work log.
    syncWorkspace: (sharedProjectId: string) => ipcRenderer.invoke("teams:workspace-sync", String(sharedProjectId)),
    resolveWorkspaceConflict: (sharedProjectId: string, conflictId: string, choice: "mine" | "theirs" | "both") => ipcRenderer.invoke("teams:workspace-resolve", String(sharedProjectId), String(conflictId), choice === "theirs" || choice === "both" ? choice : "mine"),
    createWorkspaceProject: (input: { localProjectId: string; name: string; kind: "managed" | "remote"; endpoint?: string; config?: object }) => ipcRenderer.invoke("teams:create-workspace-project", { localProjectId: String(input?.localProjectId ?? ""), name: String(input?.name ?? ""), kind: input?.kind === "remote" ? "remote" : "managed", endpoint: typeof input?.endpoint === "string" ? input.endpoint : undefined, config: input?.config }),
    areaNotes: (sharedProjectId: string, key: string, version: number, patch: Record<string, unknown>) => ipcRenderer.invoke("teams:area-notes", String(sharedProjectId), String(key), Number(version), patch ?? {}),
    areaPropose: (localProjectId: string, goal: string, better: boolean, provider: string | null, model: string | null) => ipcRenderer.invoke("teams:area-propose", String(localProjectId), String(goal ?? ""), better === true, provider ? String(provider) : null, model ? String(model) : null),
    areaApprove: (sharedProjectId: string, areas: unknown[]) => ipcRenderer.invoke("teams:area-approve", String(sharedProjectId), Array.isArray(areas) ? areas : []),
    applyPreview: (sharedProjectId: string, areaKey: string, shareId?: string) => ipcRenderer.invoke("teams:apply-preview", String(sharedProjectId), String(areaKey), shareId === undefined ? undefined : String(shareId)),
    applyRun: (previewId: string, choices: Record<string, string>) => ipcRenderer.invoke("teams:apply-run", String(previewId), choices ?? {}),
    sharePlan: (sharedProjectId: string, areaKey: string) => ipcRenderer.invoke("teams:share-plan", String(sharedProjectId), String(areaKey)),
    shareSend: (planId: string, note?: string) => ipcRenderer.invoke("teams:share-send", String(planId), String(note ?? "")),
    incomingPause: (sharedProjectId: string, paused: boolean) => ipcRenderer.invoke("teams:incoming-pause", String(sharedProjectId), paused === true),
    areaFocus: (localProjectId: string, key: string | null) => ipcRenderer.invoke("teams:area-focus", String(localProjectId), key ? String(key) : null),
    setWorkspaceAdmin: (sharedProjectId: string, userId: string, allowed: boolean) => ipcRenderer.invoke("teams:workspace-admin", String(sharedProjectId), String(userId), allowed === true),
    workspaceHistory: (sharedProjectId: string, rel?: string) => ipcRenderer.invoke("teams:workspace-history", String(sharedProjectId), typeof rel === "string" ? rel : null),
    restoreWorkspaceFile: (sharedProjectId: string, rel: string, version: string | null) => ipcRenderer.invoke("teams:workspace-restore-file", String(sharedProjectId), String(rel), typeof version === "string" ? version : null),
    restoreWorkspaceVersion: (sharedProjectId: string, version: number) => ipcRenderer.invoke("teams:workspace-restore-version", String(sharedProjectId), Number(version)),
    workspaceBackups: (sharedProjectId: string) => ipcRenderer.invoke("teams:workspace-backups", String(sharedProjectId)),
    backupWorkspace: (sharedProjectId: string) => ipcRenderer.invoke("teams:workspace-backup", String(sharedProjectId)),
    restoreWorkspaceBackup: (sharedProjectId: string, backupId: string) => ipcRenderer.invoke("teams:workspace-restore-backup", String(sharedProjectId), String(backupId)),
    workLog: (sharedProjectId: string) => ipcRenderer.invoke("teams:work-log", String(sharedProjectId)),
    // Live view of a shared project (main/live): read-only feed, notes and ideas, and the builder's controls.
    live: {
      view: (id: string, refresh?: boolean) => ipcRenderer.invoke("live:view", String(id), refresh !== false),
      openFile: (id: string, rel: string) => ipcRenderer.invoke("live:open-file", String(id), String(rel)),
      seen: (id: string, rel: string | null) => ipcRenderer.invoke("live:seen", String(id), rel === null ? null : String(rel)),
      setMode: (id: string, mode: "off" | "watch" | "collaborate") => ipcRenderer.invoke("live:mode", String(id), mode),
      addNote: (id: string, input: { kind: "comment" | "idea" | "edit"; path?: string | null; line?: number | null; body: string; text?: string }) =>
        ipcRenderer.invoke("live:add-note", String(id), { kind: input?.kind, path: input?.path ?? null, line: input?.line ?? null, body: String(input?.body ?? ""), ...(typeof input?.text === "string" ? { text: input.text } : {}) }),
      decide: (id: string, noteId: string, action: "approve" | "reject" | "lift" | "managers") => ipcRenderer.invoke("live:decide", String(id), String(noteId), action),
      proposedEdit: (id: string, noteId: string) => ipcRenderer.invoke("live:proposed-edit", String(id), String(noteId)),
      publishPreview: (id: string) => ipcRenderer.invoke("live:publish-preview", String(id)),
      publish: (id: string, approved: boolean, token: string, message: string) => ipcRenderer.invoke("live:publish", String(id), approved === true, String(token), String(message)),
      previewStart: (id: string) => ipcRenderer.invoke("live:preview-start", String(id)),
      previewStop: (id: string) => ipcRenderer.invoke("live:preview-stop", String(id)),
      onEvent: (handler: (e: { id: string }) => void) => {
        const listener = (_e: unknown, payload: { id: string }) => handler(payload);
        ipcRenderer.on("live:event", listener);
        return () => ipcRenderer.removeListener("live:event", listener);
      },
    },
    setWorkspaceAccess: (sharedProjectId: string, userId: string, allowed: boolean) => ipcRenderer.invoke("teams:workspace-access", String(sharedProjectId), String(userId), allowed === true),
    revokeProjectInvite: (inviteId: string) => ipcRenderer.invoke("teams:revoke-project-invite", String(inviteId)),
    // Opening a shared project: clones (or reuses) its repository, no folder picker; and the shared tree.
    openShared: (sharedProjectId: string) => ipcRenderer.invoke("teams:open-shared", String(sharedProjectId)),
    syncShared: (sharedProjectId: string) => ipcRenderer.invoke("teams:sync-shared", String(sharedProjectId)),
    saveTree: (sharedProjectId: string, graph: unknown, baseVersion: number) => ipcRenderer.invoke("teams:save-tree", String(sharedProjectId), graph, Number(baseVersion)),
    refreshTree: (sharedProjectId?: string) => ipcRenderer.invoke("teams:refresh-tree", sharedProjectId === undefined ? undefined : String(sharedProjectId)),
    chooseCheckout: (choiceId: string) => ipcRenderer.invoke("teams:choose-checkout", String(choiceId)),
    projectCheckout: (localProjectId: string) => ipcRenderer.invoke("teams:project-checkout", String(localProjectId)),
    chooseRemote: (selectionId: string, remote: string) => ipcRenderer.invoke("teams:choose-remote", String(selectionId), String(remote)),
    registerProject: (payload: unknown) => ipcRenderer.invoke("teams:register-project", payload),
    linkCheckout: (payload: unknown) => ipcRenderer.invoke("teams:link-checkout", payload),
    setAvatar: (avatar: string | null) => ipcRenderer.invoke("teams:set-avatar", avatar === null ? null : String(avatar)),
    linkWithoutCheckout: (sharedProjectId: string, localProjectId: string) => ipcRenderer.invoke("teams:link-without-checkout", String(sharedProjectId), String(localProjectId)),
    unlink: (sharedProjectId: string) => ipcRenderer.invoke("teams:unlink", String(sharedProjectId)),
    removeMember: (teamId: string, userId: string) => ipcRenderer.invoke("teams:remove-member", String(teamId), String(userId)),
    leaveTeam: (teamId: string) => ipcRenderer.invoke("teams:leave-team", String(teamId)),
    setMemberRole: (teamId: string, userId: string, role: string) => ipcRenderer.invoke("teams:set-member-role", String(teamId), String(userId), String(role)),
    offerOwnership: (teamId: string, userId: string) => ipcRenderer.invoke("teams:offer-ownership", String(teamId), String(userId)),
    cancelOwnershipOffer: (teamId: string) => ipcRenderer.invoke("teams:cancel-ownership-offer", String(teamId)),
    answerOwnership: (teamId: string, accept: boolean) => ipcRenderer.invoke("teams:answer-ownership", String(teamId), accept === true),
    deleteTeam: (teamId: string) => ipcRenderer.invoke("teams:delete-team", String(teamId)),
    // Deleting a project for good, step by step (main/teams/project-lifecycle.ts).
    deletionBegin: (kind: string, project: string, name?: string) => ipcRenderer.invoke("teams:deletion-begin", String(kind), String(project), name === undefined ? null : String(name)),
    deletionAcknowledge: (session: string) => ipcRenderer.invoke("teams:deletion-acknowledge", String(session)),
    deletionCancel: (session: string) => ipcRenderer.invoke("teams:deletion-cancel", String(session)),
    deletionConfirm: (session: string, typed: string) => ipcRenderer.invoke("teams:deletion-confirm", String(session), String(typed)),
    deletionRetry: (id: string) => ipcRenderer.invoke("teams:deletion-retry", String(id)),
    deletedProjects: (ids: string[]) => ipcRenderer.invoke("teams:deleted-projects", Array.isArray(ids) ? ids.map(String) : []),
    openCheckout: (sharedProjectId: string) => ipcRenderer.invoke("teams:open-checkout", String(sharedProjectId)),
    // Live Sync phase 3: registers a shown plan as planned work and checks it for overlaps before it is assigned.
    checkPlan: (payload: { runId: string; projectId: string; plan: unknown }) => ipcRenderer.invoke("teams:check-plan", { runId: String(payload?.runId ?? ""), projectId: String(payload?.projectId ?? ""), plan: payload?.plan ?? null }),
    catchUp: (sharedProjectId: string) => ipcRenderer.invoke("teams:catch-up", String(sharedProjectId)),
    markSeen: (sharedProjectId: string, items: unknown) => ipcRenderer.invoke("teams:mark-seen", String(sharedProjectId), items),
    keepCatchUp: (localProjectId: string, message: unknown) => ipcRenderer.invoke("teams:keep-catch-up", String(localProjectId), message),
    keptCatchUps: () => ipcRenderer.invoke("teams:kept-catch-ups"),
    teammateWork: (sharedProjectId: string, userId: string) => ipcRenderer.invoke("teams:teammate-work", String(sharedProjectId), String(userId)),
    logbook: (sharedProjectId: string, userId: string) => ipcRenderer.invoke("teams:logbook", String(sharedProjectId), String(userId)),
    subscribe: (listener: (message: unknown) => void) => {
      ipcRenderer.removeAllListeners("teams:event");
      ipcRenderer.on("teams:event", (_event, message: unknown) => listener(message));
    },
    // Live Sync phase 1 (main/teams/live-sync.ts): a test event to a shared project, the connection
    // state, and incoming events ({ type: "event" | "state" | "resync" }).
    liveTest: (sharedProjectId: string, message: string) => ipcRenderer.invoke("teams:live-test", String(sharedProjectId), String(message ?? "").slice(0, 500)),
    liveState: () => ipcRenderer.invoke("teams:live-state"),
    // Live Sync phase 2: teammates' agents and the activity feed of a shared project.
    liveWork: (sharedProjectId: string) => ipcRenderer.invoke("teams:live-work", String(sharedProjectId)),
    // Several parts of the window listen (the connection line and teammates' agents), so every
    // listener gets each message; one channel handler is registered for all of them.
    onLive: (listener: (message: unknown) => void) => {
      liveListeners.add(listener);
      if (!liveHooked) {
        liveHooked = true;
        ipcRenderer.removeAllListeners("teams:live");
        ipcRenderer.on("teams:live", (_event, message: unknown) => {
          for (const fn of liveListeners) fn(message);
        });
      }
      return () => void liveListeners.delete(listener);
    },
  },
  // An agent's Capabilities tab (main/capabilities): skills on this computer and which agent has them,
  // by the agent's permanent key. Files are chosen in the system dialog or dropped as text.
  canvas: {
    status: () => ipcRenderer.invoke("canvas:status"),
    connect: (base: string, token: string) => ipcRenderer.invoke("canvas:connect", String(base), String(token)),
    disconnect: () => ipcRenderer.invoke("canvas:disconnect"),
    courses: () => ipcRenderer.invoke("canvas:courses"),
    items: (courseId: number) => ipcRenderer.invoke("canvas:items", Number(courseId)),
    download: (projectId: string, courseId: number, courseName: string, keys: string[]) => ipcRenderer.invoke("canvas:download", String(projectId), Number(courseId), String(courseName), Array.isArray(keys) ? keys.map(String) : []),
    onProgress: (listener: (p: unknown) => void) => {
      const handler = (_e: unknown, p: unknown) => listener(p);
      ipcRenderer.on("canvas:progress", handler);
      return () => ipcRenderer.removeListener("canvas:progress", handler);
    },
  },
  // Universal Workspace: each project's places for its files and which one is primary. Folders are
  // named by their id from the app's folder menu, never by a path.
  workspace: {
    ensure: (projectIds: string[]) => ipcRenderer.invoke("workspace:ensure", Array.isArray(projectIds) ? projectIds.map(String).slice(0, 500) : []),
    view: (projectId: string) => ipcRenderer.invoke("workspace:view", String(projectId)),
    setPrimary: (projectId: string, locationId: string) => ipcRenderer.invoke("workspace:set-primary", String(projectId), String(locationId)),
    removeLocation: (projectId: string, locationId: string) => ipcRenderer.invoke("workspace:remove-location", String(projectId), String(locationId)),
    addLocation: (projectId: string, location: { kind: string; choiceId?: string; mountChoiceId?: string; host?: string; user?: string; port?: number | string; path?: string; protocol?: string; uri?: string; label?: string; primary?: boolean }) =>
      ipcRenderer.invoke("workspace:add-location", String(projectId), {
        kind: String(location?.kind ?? ""), choiceId: String(location?.choiceId ?? ""), mountChoiceId: String(location?.mountChoiceId ?? ""),
        host: String(location?.host ?? ""), user: String(location?.user ?? ""), port: location?.port == null ? "" : String(location.port), path: String(location?.path ?? ""),
        protocol: String(location?.protocol ?? ""), uri: String(location?.uri ?? ""), label: String(location?.label ?? ""), primary: location?.primary === true,
      }),
    forget: (projectId: string) => ipcRenderer.invoke("workspace:forget", String(projectId)),
  },
  // Workspace Library: files in the project's working folder, by paths relative to it.
  library: {
    list: (projectId: string, folder = "") => ipcRenderer.invoke("library:list", String(projectId), String(folder ?? "")),
    add: (projectId: string, folder: string, files: { name: string; bytes: ArrayBuffer | Uint8Array }[]) =>
      ipcRenderer.invoke("library:add", String(projectId), String(folder ?? ""), Array.isArray(files) ? files.slice(0, 50).map((f) => ({ name: String(f?.name ?? ""), bytes: f?.bytes })) : []),
    makeFolder: (projectId: string, folder: string, name: string) => ipcRenderer.invoke("library:make-folder", String(projectId), String(folder ?? ""), String(name ?? "")),
    rename: (projectId: string, file: string, name: string) => ipcRenderer.invoke("library:rename", String(projectId), String(file ?? ""), String(name ?? "")),
    remove: (projectId: string, file: string) => ipcRenderer.invoke("library:remove", String(projectId), String(file ?? "")),
    preview: (projectId: string, file: string) => ipcRenderer.invoke("library:preview", String(projectId), String(file ?? "")),
  },
  access: {
    view: (projectId: string) => ipcRenderer.invoke("access:view", String(projectId)),
    addFolder: (projectId: string, choiceId: string, write?: boolean) => ipcRenderer.invoke("access:add-folder", String(projectId), String(choiceId), write === true),
    releaseWorkflows: (projectId: string) => ipcRenderer.invoke("access:release-workflows", String(projectId)),
    publishRelease: (projectId: string, file: string) => ipcRenderer.invoke("access:publish-release", String(projectId), String(file)),
    addCheckout: (projectId: string) => ipcRenderer.invoke("access:add-checkout", String(projectId)),
    setupFolder: (projectId: string, choiceId: string) => ipcRenderer.invoke("access:setup-folder", String(projectId), String(choiceId)),
    github: {
      status: () => ipcRenderer.invoke("github:status"),
      repos: (refresh?: boolean) => ipcRenderer.invoke("github:repos", refresh === true),
      openTerminal: (kind: "install" | "signIn") => ipcRenderer.invoke("github:open-terminal", kind === "install" ? "install" : "signIn"),
      clone: (projectId: string, fullName: string) => ipcRenderer.invoke("github:clone", String(projectId), String(fullName)),
      createRepo: (projectId: string, name: string, description: string) => ipcRenderer.invoke("github:create-repo", String(projectId), String(name), String(description ?? "")),
      folder: () => ipcRenderer.invoke("github:folder"),
      chooseFolder: (choiceId: string) => ipcRenderer.invoke("github:choose-folder", String(choiceId)),
      // New project wizard: the repository step (main/github/repo-setup.ts).
      owners: () => ipcRenderer.invoke("github:owners"),
      nameFree: (owner: string, name: string) => ipcRenderer.invoke("github:name-free", String(owner), String(name)),
      createEmpty: (owner: string, name: string, visibility: string, description: string) => ipcRenderer.invoke("github:create-empty", String(owner), String(name), String(visibility), String(description ?? "")),
      firstPush: (projectId: string, fullName: string) => ipcRenderer.invoke("github:first-push", String(projectId), String(fullName)),
      gitInit: (projectId: string) => ipcRenderer.invoke("github:git-init", String(projectId)),
      detectCheckout: (projectId: string) => ipcRenderer.invoke("github:detect-checkout", String(projectId)),
      useRemote: (projectId: string) => ipcRenderer.invoke("github:use-remote", String(projectId)),
      // The broker (github/broker.ts): the project's autonomy level, and the person's yes to publish a run at level 1.
      autonomy: (projectId: string) => ipcRenderer.invoke("github:autonomy", String(projectId)),
      setAutonomy: (projectId: string, level: number, approved?: boolean) => ipcRenderer.invoke("github:set-autonomy", String(projectId), level === 0 || level === 2 ? level : 1, approved === true),
      approveRun: (projectId: string, runId: string) => ipcRenderer.invoke("github:approve-run", { projectId: String(projectId), runId: String(runId) }),
    },
    openProjectFolder: (projectId: string) => ipcRenderer.invoke("access:open-project-folder", String(projectId)),
    defaultFolder: (projectId: string, create?: boolean) => ipcRenderer.invoke("access:default-folder", String(projectId), create === true),
    setFolderWrite: (projectId: string, folderId: string, write: boolean) => ipcRenderer.invoke("access:set-folder-write", String(projectId), String(folderId), write === true),
    revokeFolder: (projectId: string, folderId: string) => ipcRenderer.invoke("access:revoke-folder", String(projectId), String(folderId)),
    setAgent: (projectId: string, agentKey: string, access: { read?: boolean; write?: boolean; commands?: boolean }) => ipcRenderer.invoke("access:set-agent", String(projectId), String(agentKey), { read: access?.read === true, write: access?.write === true, commands: access?.commands === true }),
    revokeAgents: (projectId: string) => ipcRenderer.invoke("access:revoke-agents", String(projectId)),
    addCommand: (projectId: string, command: { label: string; command: string; folderId: string; cwd: string }) => ipcRenderer.invoke("access:add-command", String(projectId), { label: String(command?.label ?? ""), command: String(command?.command ?? ""), folderId: String(command?.folderId ?? ""), cwd: String(command?.cwd ?? "") }),
    removeCommand: (projectId: string, commandId: string) => ipcRenderer.invoke("access:remove-command", String(projectId), String(commandId)),
    setLocalChecks: (projectId: string, on: boolean) => ipcRenderer.invoke("access:set-local-checks", String(projectId), on === true),
    previewApply: (projectId: string, folderId: string) => ipcRenderer.invoke("access:preview-apply", String(projectId), String(folderId)),
    apply: (projectId: string, previewId: string, paths: string[]) => ipcRenderer.invoke("access:apply", String(projectId), String(previewId), Array.isArray(paths) ? paths.map(String) : []),
    pendingByRun: (projectId: string) => ipcRenderer.invoke("access:pending-by-run", String(projectId)),
    runDetails: (projectId: string, runId: string, taskId?: string) => ipcRenderer.invoke("access:run-details", String(projectId), String(runId), taskId ? String(taskId) : undefined),
    reviewRun: (projectId: string, runId: string, folderId?: string) => ipcRenderer.invoke("access:review-run", String(projectId), String(runId), folderId ? String(folderId) : ""),
    applyRun: (projectId: string, runId: string, previewId: string, paths: string[]) => ipcRenderer.invoke("access:apply-run", String(projectId), String(runId), String(previewId), Array.isArray(paths) ? paths.map(String) : []),
    forgetProject: (projectId: string) => ipcRenderer.invoke("access:forget-project", String(projectId)),
    gitState: (projectId: string, folderId: string) => ipcRenderer.invoke("access:git-state", String(projectId), String(folderId)),
    updateProject: (projectId: string) => ipcRenderer.invoke("access:update-project", String(projectId)),
    commit: (projectId: string, folderId: string, paths: string[], message: string) => ipcRenderer.invoke("access:commit", String(projectId), String(folderId), Array.isArray(paths) ? paths.map(String) : [], String(message ?? "")),
    push: (projectId: string, folderId: string) => ipcRenderer.invoke("access:push", String(projectId), String(folderId)),
    subscribe: (listener: (event: unknown) => void) => {
      const handler = (_event: unknown, payload: unknown) => listener(payload);
      ipcRenderer.on("access:event", handler);
      return () => ipcRenderer.removeListener("access:event", handler);
    },
  },
  capabilities: {
    skills: (agentKey?: string) => ipcRenderer.invoke("capabilities:skills", agentKey ? String(agentKey) : null),
    chooseSkill: (kind: "file" | "folder") => ipcRenderer.invoke("capabilities:choose-skill", kind === "folder" ? "folder" : "file"),
    previewText: (fileName: string, text: string) => ipcRenderer.invoke("capabilities:preview-text", String(fileName), String(text).slice(0, 200_000)),
    install: (selectionId: string, agentKey: string, agentName: string) => ipcRenderer.invoke("capabilities:install", String(selectionId), String(agentKey), String(agentName)),
    assign: (skillId: string, agentKey: string, agentName: string) => ipcRenderer.invoke("capabilities:assign", String(skillId), String(agentKey), String(agentName)),
    unassign: (skillId: string, agentKey: string) => ipcRenderer.invoke("capabilities:unassign", String(skillId), String(agentKey)),
    setEnabled: (skillId: string, agentKey: string, on: boolean) => ipcRenderer.invoke("capabilities:set-enabled", String(skillId), String(agentKey), on === true),
    openTerminal: (projectId: string, label: string) => ipcRenderer.invoke("capabilities:open-terminal", String(projectId), String(label)),
    // Saved agents (the Agents page): profiles placed in any project's tree. The id is the agent's permanent key.
    profiles: {
      list: () => ipcRenderer.invoke("capabilities:profiles"),
      save: (profile: { id?: string | null; name: string; role: string; agent?: { tool: string; model?: string | null; effort?: string | null } | null; provider?: string; model?: string; instructions?: string }) => ipcRenderer.invoke("capabilities:save-profile", {
        id: profile?.id ? String(profile.id) : null, name: String(profile?.name ?? ""), role: String(profile?.role ?? ""),
        agent: profile?.agent && typeof profile.agent === "object" ? { tool: String(profile.agent.tool ?? ""), model: profile.agent.model == null ? null : String(profile.agent.model), effort: profile.agent.effort == null ? null : String(profile.agent.effort) } : null,
        provider: String(profile?.provider ?? ""), model: String(profile?.model ?? ""), instructions: String(profile?.instructions ?? "").slice(0, 8000),
      }),
      remove: (id: string) => ipcRenderer.invoke("capabilities:remove-profile", String(id)),
      duplicate: (id: string, name?: string) => ipcRenderer.invoke("capabilities:duplicate-profile", String(id), name ? String(name) : ""),
    },
    // Add AI (main/connections): API providers and the user's own LLMs. A key goes in once and never comes back.
    connections: {
      catalog: () => ipcRenderer.invoke("connections:catalog"),
      list: () => ipcRenderer.invoke("connections:list"),
      save: (input: { id?: string | null; method: string; name: string; baseUrl: string; model: string; models?: string[]; key?: string | null }) => ipcRenderer.invoke("connections:save", {
        id: input?.id ? String(input.id) : null, method: String(input?.method ?? ""), name: String(input?.name ?? ""), baseUrl: String(input?.baseUrl ?? ""), model: String(input?.model ?? ""),
        ...(Array.isArray(input?.models) ? { models: input.models.map(String).slice(0, 200) } : {}),
        ...(input?.key === undefined ? {} : { key: input.key === null ? null : String(input.key) }),
      }),
      remove: (id: string) => ipcRenderer.invoke("connections:remove", String(id)),
      test: (id: string, model?: string) => ipcRenderer.invoke("connections:test", String(id), model ? String(model) : null),
      discover: (input: { id?: string; method?: string; baseUrl?: string; key?: string }) => ipcRenderer.invoke("connections:discover", {
        ...(input?.id ? { id: String(input.id) } : {}), ...(input?.method ? { method: String(input.method) } : {}), ...(input?.baseUrl ? { baseUrl: String(input.baseUrl) } : {}), ...(input?.key ? { key: String(input.key) } : {}),
      }),
    },
    // Orqestra AI in the customer app (main/orqestra-ai): its state and the person's credits this month.
    orqestraAI: {
      billing: (refresh?: boolean) => ipcRenderer.invoke("orqestra-ai:billing", refresh === true),
      setBudget: (micros: number | null) => ipcRenderer.invoke("orqestra-ai:set-budget", micros === null ? null : Number(micros)),
      projectUsage: (project: string) => ipcRenderer.invoke("orqestra-ai:project-usage", String(project)),
      setProjectBudget: (project: string, micros: number | null) => ipcRenderer.invoke("orqestra-ai:set-project-budget", String(project), micros === null ? null : Number(micros)),
      setOffModels: (ids: string[]) => ipcRenderer.invoke("orqestra-ai:set-off-models", Array.isArray(ids) ? ids.map(String).slice(0, 200) : []),
      setDataPolicy: (policy: string | null) => ipcRenderer.invoke("orqestra-ai:set-data-policy", policy === "no_retention" ? "no_retention" : null),
      checkout: (plan: string, interval?: string) => ipcRenderer.invoke("orqestra-ai:checkout", String(plan), interval === "year" ? "year" : "month"),
      portal: () => ipcRenderer.invoke("orqestra-ai:portal"),
    },
  },
});

// Smoke-only diagnostic sent to the main process; nothing is exposed to the page.
if (process.argv.includes("--orqestra-smoke")) {
  ipcRenderer.send("smoke:diagnostics", {
    sandboxed: process.sandboxed,
    contextIsolated: process.contextIsolated,
  });
}
