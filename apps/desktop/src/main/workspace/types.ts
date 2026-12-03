import type { PathPlatform } from "./paths";

// Universal Workspace: a project's identity (its persistent id, kept by the window with the project)
// is separate from where its files are. Each project has one workspace configuration, kept on this
// computer only (userData/workspaces/registry.json; never sent to Teams or anywhere else), listing the
// places its files can be and which one is primary. GitHub is one kind of place among others, never
// required.
//
// The app's own project folder (userData/projects/<id>/workspace) always exists: agents in a team run
// write there first, and the user reviews each change before it reaches the project's real folder
// (access-service). It is the workspace of a project that has no other place yet.

export type LocationKind = "app" | "local" | "github" | "remote" | "cloud" | "network";

interface LocationBase {
  // Stable within the project ("l" + hex), so a primary choice survives edits.
  id: string;
  label: string;
  addedAt: string;
}

// The project's folder inside 0rqestra's own data.
export interface AppLocation extends LocationBase {
  kind: "app";
}

// A folder on this computer.
export interface LocalLocation extends LocationBase {
  kind: "local";
  path: string;
  // The platform the path was recorded on; a path from another platform is never resolved here.
  platform: PathPlatform;
}

// A GitHub repository. `path` is this computer's checkout of it (null: not cloned here yet). A shared
// project's checkout linked through Teams is recorded here too (`linked`).
export interface GithubLocation extends LocationBase {
  kind: "github";
  host: "github.com";
  owner: string;
  name: string;
  path: string | null;
  platform: PathPlatform | null;
  linked: boolean;
}

// A folder on a server reached over SSH. Agents do not run there yet: when the server's folder is
// mounted on this computer (sshfs, a mapped drive, Finder's "Connect to Server"), `mountPath` is used
// like a local folder; otherwise the project works in the app's own folder and the location is shown
// as not reachable from here.
// protocol "https": a workspace server the project's owner runs (phase 3); mountPath is then this
// computer's copy of it (remote-workspace.ts).
export interface RemoteLocation extends LocationBase {
  kind: "remote";
  protocol: "ssh" | "https";
  host: string;
  port: number | null;
  user: string | null;
  path: string;
  mountPath: string | null;
  platform: PathPlatform | null;
}

// 0rqestra Cloud: a managed workspace (phase 3). workspaceId is the shared project's id; mountPath
// this computer's copy of it, once fetched.
export interface CloudLocation extends LocationBase {
  kind: "cloud";
  workspaceId: string;
  region: string | null;
  endpoint: string | null;
  mountPath: string | null;
  platform: PathPlatform | null;
}

// Prepared for network storage (SMB, NFS, WebDAV). Usable today when mounted (a UNC path such as
// \\server\share\dir on Windows, /Volumes/share/dir on macOS), as `mountPath`.
export interface NetworkLocation extends LocationBase {
  kind: "network";
  protocol: "smb" | "nfs" | "webdav";
  uri: string;
  mountPath: string | null;
  platform: PathPlatform | null;
}

export type WorkspaceLocation = AppLocation | LocalLocation | GithubLocation | RemoteLocation | CloudLocation | NetworkLocation;

export interface WorkspaceConfig {
  version: 1;
  projectId: string;
  // The location the project's Manager and agents work in; always one of `locations`.
  primary: string;
  locations: WorkspaceLocation[];
  createdAt: string;
  updatedAt: string;
  // Set when the configuration was made from what the project already had (folders granted in
  // Computer access, a Teams checkout), the first time the project was opened after the update.
  migratedAt: string | null;
}

// What a workspace is resolved for. Each caller names its purpose, so the rules live in one place.
//  - "direct":   Work directly and the canvas: a folder agents may change (granted with changes allowed).
//  - "team-run": a team run's agents write their files here first (always the app's folder).
//  - "preview":  products the agents made (always the app's folder).
//  - "open":     the folder "Open project folder" shows.
//  - "access":   the project's code folders, for Computer access and the Planner.
export type WorkspacePurpose = "direct" | "team-run" | "preview" | "open" | "access";

export interface ResolvedWorkspace {
  projectId: string;
  purpose: WorkspacePurpose;
  // The working directory for this purpose. Always an existing local folder.
  dir: string;
  // The app's own project folder (staging for team runs).
  appDir: string;
  // The location `dir` belongs to, and where the answer came from.
  location: { id: string; kind: LocationKind; label: string } | null;
  source: "primary" | "granted-folder" | "teams-checkout" | "app";
  // Set when the primary location could not be used and the app fell back; shown to the user.
  fallbackReason: string | null;
}

// Where a location stands on this computer, for the window.
export interface LocationStatus {
  id: string;
  kind: LocationKind;
  label: string;
  primary: boolean;
  // A local folder for it, when it has one (shown to the user on this computer only).
  path: string | null;
  available: boolean;
  problem: string | null;
}

export interface WorkspaceView {
  projectId: string;
  primary: string;
  locations: LocationStatus[];
  // Where Work directly and the Manager's direct work happen now.
  direct: { dir: string; kind: LocationKind; source: ResolvedWorkspace["source"]; fallbackReason: string | null };
  migratedAt: string | null;
}
