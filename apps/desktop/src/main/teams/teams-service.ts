import { buildInviteLink } from "./invite-link";
import { authorizeUrl, challengeOf, isOAuthProvider, newVerifier, OAUTH_TTL_MS, type OAuthProvider, type OAuthReturn, type OAuthWiring } from "./oauth";
import { publicMemberTree } from "./multiplayer/public-member-tree";
import crypto from "node:crypto";
import type { BackupInfo, HistoryEntry } from "../workspace/workspace-sync";
import { CloudTransport } from "../share/cloud-transport";
import { GitHubTransport, type GithubShareContext } from "../share/github-transport";
import type { ShareTransport } from "../share/transport";
import { parseShare, type ShareEntry } from "../share/share-entries";
import { IncomingPauseStore, holdBack, incomingView, type IncomingView } from "../share/incoming-pause";
import { emptyGate, shareGate, type ShareGate } from "../share/share-gate";
import type { Announcement } from "../share/share-service";
import { areaBriefText, areaErrorText, AreasClient, type AreaInput, deriveDots, parseArea, type AreaDots, type AreaRecord, type NotesPatch } from "./areas";
import { parseView as parseSharedTaskView, sharedTasksText, type SharedTaskView } from "./shared-tasks";
import fs from "node:fs";
import path from "node:path";
import { readCheckout, type CheckoutFacts, type GitRunner } from "./git-checkout";
import type { CheckoutLink, LinkStore, SessionStore } from "./local-store";
import { remoteMatching, resolveIdentity, type RemoteChoice } from "./repo-identity";
import { SupabaseApi, SupabaseError, type AuthSession, type FetchLike } from "./supabase-api";
import type { ConfigResult } from "./teams-config";
import type { FriendsPresence, PresenceSnapshot, PresenceTarget } from "./presence";
import type { MyStatus } from "./friend-status";
import { teamNowText } from "./team-now";
import { pathsOverlap } from "./reservations";
import { checkEndpoint, RemoteMirror, RemoteWorkspaceClient, type SyncBackend, type SyncReport } from "../workspace/remote-workspace";
import type { LiveContext } from "../live/live-service";
import { WorkspaceSync, WorkspaceSyncController, type CycleReport, type SyncStatus } from "../workspace/workspace-sync";
import { WorkLogReader, WorkNotStored, type WorkKind, type WorkLogView } from "./work-log";
import { cleanupOrphans, ManagedWorkspaceClient, type ManagedCalls, type ManagedUsage } from "../workspace/managed-workspace";
import { LIFECYCLE_MESSAGES, ownershipOffers, ProjectLifecycle, type DeletionStart, type DeletionView, type OwnershipOffer } from "./project-lifecycle";
import { JoinStore, joinView, needsGithub, type JoinRecord, type JoinView } from "./project-join";
import { prepareCheckout, updateFromOrigin, type CloneProgress, type GitSpawner, type SyncResult } from "./shared-checkout";

// Teams between the window and Supabase, free of Electron so it is unit-tested. Everything from the
// window is checked here; the window never sends a path, a token or a user id. Teams sign-in is
// separate from the Claude Code and Codex sign-ins.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORKSPACE_CONFIG_REFUSED = "Only the project's owner, or an admin the owner authorized, can set up where its files live.";
const LOCAL_ID = /^[A-Za-z0-9_-]{1,100}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// Lower case letters, digits and _, 3 to 24 characters, not starting with _ (the database checks the same).
export const USERNAME = /^[a-z0-9][a-z0-9_]{2,23}$/;
const SERVER_DOWN = "Can't reach the Orqestra server. Check your internet connection and try again. Local projects keep working without it.";
const REFRESH_MARGIN_MS = 60_000;
const SELECTION_TTL_MS = 30 * 60_000;

export type TeamsStatus = "unconfigured" | "signed_out" | "code_sent" | "signed_in";
// The email code being waited for: confirming a new account ("register"), the second step of a
// sign-in ("sign_in", after the password, or alone), or a password reset ("recovery").
export type CodeMode = "register" | "sign_in" | "recovery";
export const RESEND_COOLDOWN_MS = 60_000;
// Supabase stores passwords with bcrypt, which reads at most 72 bytes.
export const MIN_PASSWORD = 8;
const MAX_PASSWORD_BYTES = 72;

// Why a new password cannot be used, or null. The window checks the same rule (account-ui.mjs);
// Supabase may ask for more (its own minimum length or character rules), and then says so.
export function passwordProblem(password: unknown, confirm: unknown): string | null {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) return `Use at most ${MAX_PASSWORD_BYTES} characters.`;
  if (!password.trim()) return "A password cannot be only spaces.";
  if (password !== confirm) return "The passwords do not match.";
  return null;
}

// A refused refresh: Supabase no longer knows the refresh token or its session. Other answers
// (rate limits, timeouts, server errors) leave the session as it is.
const ENDED_CODES = new Set(["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired", "user_not_found", "user_banned", "bad_jwt"]);
const sessionRefused = (error: unknown) =>
  error instanceof SupabaseError && (ENDED_CODES.has(error.code) || ((error.status === 400 || error.status === 401 || error.status === 403) && error.code !== "over_request_rate_limit"));

// Teammates are shown by username; their email addresses are never sent to other people.
export interface MemberView { userId: string; name: string; role: "owner" | "member" | "viewer"; isYou: boolean }
// A friend, or a friend request waiting for an answer (usernames only).
// lastActive: when an accepted friend was last active (rounded to 5 minutes), only if they share it.
export interface FriendView { requestId: string; userId: string; username: string; displayName: string | null; state: "friend" | "incoming" | "outgoing"; lastActive?: string | null }
// A short note between two members of a shared project (only they see it, while both are members).
export interface NoteView { id: string; projectId: string; senderId: string; recipientId: string; body: string; createdAt: string; readAt: string | null }
// A person found by their exact username, and how you two are related.
export type FriendRelation = "self" | "none" | "friend" | "incoming" | "outgoing";
export interface FriendCandidate { userId: string; username: string; displayName: string | null; relation: FriendRelation; requestId: string | null }
// What sending a request did: "sent", or why nothing new was needed.
export type FriendSendOutcome = "sent" | "already_pending" | "already_friends" | "incoming_pending" | "accepted";
// A pending invitation to a team: to me (incoming), or from a team I own (outgoing).
// An invitation to one shared project, sent to a friend (incoming: to me; outgoing: from me).
export interface ProjectInviteView { id: string; projectId: string; teamId: string; projectName: string; repo: { owner: string; name: string } | null; userId: string; username: string; displayName: string | null; direction: "incoming" | "outgoing" }
export interface TeamInviteView { id: string; teamId: string; teamName: string; userId: string; username: string; direction: "incoming" | "outgoing" }
// kind "link": an invite link for one project (no email); uses of maxUses are used up.
export interface InviteView { id: string; email: string | null; expiresAt: string; state: "pending" | "used" | "revoked" | "expired"; kind: "email" | "link"; projectId: string | null; uses: number; maxUses: number }
export interface LinkView {
  localProjectId: string;
  path: string;
  branch: string | null;
  // "linked": the folder is there and still points to the repository.
  state: "linked" | "missing" | "mismatch" | "unreadable";
  problem: string | null;
}
// A brief someone published about their work (written from phase 3 on; read here).
export interface BriefView { id: string; runId: string; title: string; status: string; authorId: string; authorName: string; branch: string | null; paths: string[]; updatedAt: string }
// A teammate's brief for the catch-up and the "What is … working on?" button (phase 4).
export interface CatchUpItem {
  id: string; runId: string; authorId: string; authorName: string; title: string; status: string; branch: string | null;
  paths: string[]; outcome: string | null; seq: number; seenSeq: number | null; updatedAt: string; finishedAt: string | null;
}
export type FetchResult<T> = { ok: true; items: T[]; at: number } | { ok: false; problem: string };
// This computer's own briefs and whether the server has them (phase 3).
export interface LocalBriefView { runId: string; title: string; status: string; outcome: string | null; updatedAt: number; sync: "pending" | "synced" | "failed"; error: string | null }
// An active path reservation (phase 5).
export interface ReservationView { id: string; runId: string; userId: string; name: string; task: string; branch: string | null; paths: string[]; expiresAt: string }
// Live Sync phase 3: one planned, waiting or active task in the shared task register.
export interface RegistryView { id: string; runId: string; taskId: string; userId: string; name: string; title: string; status: "planned" | "waiting" | "active"; paths: string[]; areas: string[]; updatedAt: string; expiresAt: string }
// Where a shared project's files live when it uses a remote or managed workspace (phase 3). No
// credentials: the server's public address, the quota and the state; revoked: members whose workspace
// access the owner ended.
// usage: how full it is (managed: also old versions, which are removed after retentionDays), with a
// warning level the window shows; null when it could not be read (for example, access revoked).
export interface WorkspaceUsageView {
  quotaBytes: number; usedBytes: number; currentBytes: number; historyBytes: number; files: number; percent: number;
  retentionDays: number | null; cleanupAtPercent: number | null; warning: "high" | "almost_full" | "full" | null; cloudWarning: "almost_full" | "full" | null;
}
export interface ProjectWorkspaceView { kind: "managed" | "remote"; endpoint: string | null; quotaBytes: number; retentionDays: number; status: "provisioning" | "ready" | "failed" | "disabled"; lastError: string | null; revoked: string[]; usage: WorkspaceUsageView | null }
export interface SharedProjectView { id: string; name: string; repo: { owner: string; name: string; key: string } | null; branch: string; repoUrl: string | null; createdBy: string | null; link: LinkView | null; briefs: BriefView[]; reservations: ReservationView[]; registry?: RegistryView[]; workspace?: ProjectWorkspaceView | null; config?: Record<string, unknown> | null; sharedTasks?: SharedTaskView | null;
  // Areas: the named parts of the project, and the dots derived from runs, claims and reservations (areas.ts).
  areas?: AreaRecord[]; areaDots?: AreaDots;
  // How Share works for this person in this project (Cloud, or GitHub when there is no Cloud copy), or why it is off. Computed on this computer.
  share?: { via: "cloud" | "github" | null; reason: string | null };
  // "Pause incoming" on this computer; absent when it is off. Only this person's own view.
  incoming?: IncomingView;
  // Share: the "what changed" list (the 50 newest Shares, newest first), read like the areas.
  shares?: ShareEntry[];
  // Phase 6: editors the owner authorized to configure the workspace, and whether you may configure it.
  workspaceAdmins?: string[]; canConfigureWorkspace?: boolean }
// One message in a shared project's team chat. "summary": a Manager summary a member chose to share.
export interface TeamMessageView { id: string; authorId: string; authorName: string; kind: "message" | "summary"; body: string; createdAt: string }
// A shared project's team chat: the latest messages, when they were read, and why they could not be.
// "needs_update": the Teams server does not have the team chat yet (its database migration is missing).
// One item of a shared project's checklist. The people are user ids; the window names them from the
// team's members. run: the linked team run as its work brief shows it (status and outcome), if known.
export type ChecklistStatus = "todo" | "in_progress" | "blocked" | "done";
export interface ChecklistItemView {
  id: string; projectId: string; title: string; notes: string; status: ChecklistStatus; assigneeId: string | null; blockedReason: string | null;
  archived: boolean; runId: string | null; run: { status: string; outcome: string | null; title: string } | null;
  createdBy: string | null; updatedBy: string | null; updatedAt: string; version: number;
}
// needsUpdate: the Teams server does not have the checklist yet (its database migration is missing).
export interface ChecklistView { items: ChecklistItemView[]; at: number | null; problem: string | null; needsUpdate: boolean }
export interface TeamChatView { messages: TeamMessageView[]; at: number | null; problem: string | null; needsUpdate: boolean }
// The project's agent tree as stored on the server (nodes and edges), with its version.
// Each member's agent tree in a shared project, by user id, and the one shared tree from before (read-only).
export interface MemberTree { graph: { nodes: unknown[]; edges: unknown[] } | null; version: number; updatedAt: string | null }
export interface TreeView { members: Record<string, MemberTree>; legacy: MemberTree | null; at: number | null; problem: string | null; needsUpdate: boolean }
// This computer's copy of a shared project's repository while it is being opened, and its last update.
export interface CheckoutStateView {
  state: "idle" | "working" | "ready" | "failed";
  progress: CloneProgress | null;
  problem: string | null;
  sync: (SyncResult & { at: number }) | null;
}
export interface TeamView { id: string; name: string; isOwner: boolean; members: MemberView[]; invites: InviteView[]; projects: SharedProjectView[] }

export interface TeamsView {
  // Only the acceptInvite response carries this target, never a later sync event.
  joinedProjectId?: string;
  // Areas: the area each local project's agents are focused on, on this computer only (lost when the app closes).
  areaFocus?: Record<string, string>;
  status: TeamsStatus;
  userId: string | null;
  configProblem: string | null;
  server: string | null;
  email: string | null;
  // The account's display name (from its profile), or null if it never set one.
  displayName: string | null;
  // The account's unique username, and whether it still has to choose one.
  username: string | null;
  needsUsername: boolean;
  friends: FriendView[];
  teamInvites: TeamInviteView[];
  projectInvites: ProjectInviteView[];
  // Offers to take over a project, to me and from me.
  ownershipOffers: OwnershipOffer[];
  // Projects I deleted: those still being cleaned up, and those finished in the last day.
  deletions: DeletionView[];
  // Notes with friends in shared projects, newest first.
  notes: NoteView[];
  // Whether I share when I was last active with my friends (opt-in).
  shareLastActive: boolean;
  // Set while the 0rqestra server cannot be reached.
  serverProblem: string | null;
  pendingEmail: string | null;
  pendingMode: CodeMode | null;
  // When another code may be requested (ms since the epoch); 0 when it may be now.
  resendAt: number;
  // Set when Supabase ended the session (expired or revoked): the user is asked to sign in again.
  sessionEnded: string | null;
  // False when this computer cannot encrypt the session: it then ends when the app quits (and
  // "Keep me logged in" is not offered).
  rememberSession: boolean;
  // Signed in with a password reset code: the account chooses its new password before going on.
  needsPassword: boolean;
  // Other accounts the person may sign in with (["google"] when set up), and why the last such sign-in did not finish.
  signInWith: OAuthProvider[];
  oauthProblem: string | null;
  teams: TeamView[];
  // Set when the last load failed (for example offline); the previous teams are kept.
  loadProblem: string | null;
  // Who is online, per shared project (phase 2). Empty until the presence connection reports.
  presence: PresenceSnapshot;
  // Friends' online status (accepted friends only), from the presence hub.
  friendsPresence: FriendsPresence;
  // My own status as friends see it (automatic from activity in 0rqestra, or Away set by hand).
  myStatus: MyStatus;
  // When the active briefs were last read from the server (ms), per shared project (phase 3).
  briefsAt: Record<string, number>;
  // Profile pictures of me, my friends and my teammates, as small JPEG data URLs, by user id.
  avatars: Record<string, string>;
  // This computer's own briefs per shared project, with their sync state (phase 3).
  localBriefs: Record<string, LocalBriefView[]>;
  // The team chat per shared project.
  chat: Record<string, TeamChatView>;
  // The shared checklist per shared project.
  checklist: Record<string, ChecklistView>;
  // The shared agent tree per shared project.
  trees: Record<string, TreeView>;
  // Automatic workspace sync (phase 4), per shared project: its state, version and open conflicts.
  sync: Record<string, SyncStatus>;
  // The team's work log per shared project (phase 4): recent activity, task progress, reviews, versions.
  workLog: Record<string, WorkLogView>;
  // Critical work log entries this computer had to give up (outbox memory guard), per shared project. Normally empty.
  workLogLost?: Record<string, number>;
  // Opening (cloning) and updating this computer's copy, per shared project.
  checkouts: Record<string, CheckoutStateView>;
  // Automatic project joins (Accept & Join Project) in progress, waiting for a sign-in, failed, or
  // ready for the window to open. Signed out: only the joins that wait for the 0rqestra sign-in.
  joins: JoinView[];
}

export interface CheckoutSelection {
  id: string;
  path: string;
  branch: string | null;
  remotes: RemoteChoice[];
  // The repository this folder belongs to, or why it cannot be decided yet.
  repo: { owner: string; name: string; key: string; remote: string } | null;
  problem: string | null;
  needsRemoteChoice: boolean;
}

export interface CreatedInvite { id: string; teamId: string; teamName: string; email: string; code: string; expiresAt: string; shareText: string; link?: string | null; maxUses?: number }

const validAvatar = (v: unknown): v is string => typeof v === "string" && v.length <= 60_000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v);

interface TeamRow { id: string; name: string; owner_id: string; team_members: { user_id: string; username: string | null; role: "owner" | "member" | "viewer" }[]; shared_projects: { id: string; name: string; repo_owner: string | null; repo_name: string | null; repo_key: string | null; default_branch?: string; created_by?: string }[] }
interface BriefRow { id: string; project_id: string; run_id: string; title: string; status: string; author_id: string; author_name: string | null; branch: string | null; paths: string[] | null; updated_at: string }
interface CatchUpRow { brief_id: string; run_id: string; author_id: string; author_name: string | null; title: string; status: string; branch: string | null; paths: string[] | null; outcome: string | null; seq: number; seen_seq: number | null; updated_at: string; finished_at: string | null }
const catchUpItem = (r: CatchUpRow): CatchUpItem => ({
  id: r.brief_id, runId: r.run_id, authorId: r.author_id, authorName: r.author_name ?? "", title: r.title, status: r.status, branch: r.branch,
  paths: r.paths ?? [], outcome: r.outcome, seq: r.seq, seenSeq: r.seen_seq, updatedAt: r.updated_at, finishedAt: r.finished_at,
});
interface ReservationRow { id: string; project_id: string; run_id: string; reserved_by: string; reserved_by_name: string | null; summary: string; branch: string | null; paths: string[] | null; expires_at: string }
interface RegistryRow { id: string; project_id: string; run_id: string; task_id: string; owner_id: string; owner_name: string | null; title: string; status: RegistryView["status"]; paths: string[] | null; areas: string[] | null; updated_at: string; expires_at: string }
const registryView = (r: RegistryRow): RegistryView => ({ id: r.id, runId: r.run_id, taskId: r.task_id, userId: r.owner_id, name: r.owner_name ?? "", title: r.title, status: r.status, paths: r.paths ?? [], areas: r.areas ?? [], updatedAt: r.updated_at, expiresAt: r.expires_at });
const reservationView = (r: ReservationRow): ReservationView => ({ id: r.id, runId: r.run_id, userId: r.reserved_by, name: r.reserved_by_name ?? "", task: r.summary, branch: r.branch, paths: r.paths ?? [], expiresAt: r.expires_at });
const BRIEF_COLUMNS = "id,project_id,run_id,title,status,author_id,author_name,branch,paths,updated_at";
const briefView = (b: BriefRow): BriefView => ({ id: b.id, runId: b.run_id, title: b.title, status: b.status, authorId: b.author_id, authorName: b.author_name ?? "", branch: b.branch, paths: b.paths ?? [], updatedAt: b.updated_at });
interface InviteRow { id: string; team_id: string; email: string | null; expires_at: string; redeemed_at: string | null; revoked_at: string | null; project_id?: string | null; max_uses?: number; uses?: number }
interface FriendRow { request_id: string; user_id: string; username: string; display_name?: string | null; state: string; last_active?: string | null }
interface NoteRow { id: string; project_id: string; sender_id: string; recipient_id: string; body: string; created_at: string; read_at: string | null }
interface CandidateRow { user_id: string; username: string; display_name: string | null; relation: string; request_id: string | null }
const cleanDisplayName = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, 60) : null);
// A database function this server does not have yet (its migration is not applied).
export const AVATARS_MISSING = "Your friends cannot see your picture yet: the Teams server does not have profile pictures. The owner of the server applies its database update (supabase/migrations/20261201130000_profile_avatars.sql). Until then the picture stays on this computer.";
const missingFunction = (error: unknown) => error instanceof SupabaseError && (error.code === "PGRST202" || error.code === "42883");
interface ProjectInviteRow { invite_id: string; project_id: string; team_id: string; project_name: string; repo_owner: string | null; repo_name: string | null; user_id: string; username: string; display_name: string | null; direction: string }
interface TeamInviteRow { invite_id: string; team_id: string; team_name: string; user_id: string; username: string; direction: string }

const MESSAGES: Record<string, string> = {
  otp_expired: "That code is wrong or has expired. Type it again from the newest email, or press \"Send a new code\".",
  over_email_send_rate_limit: "Many people are signing up right now, so email is slow. Wait a few minutes and try again.",
  over_request_rate_limit: "Many people are signing in right now. Wait a minute and try again.",
  email_address_invalid: "That email address is not accepted.",
  signup_disabled: "This server is not taking new accounts right now.",
  email_provider_disabled: "Email sign-in is turned off on this server.",
  not_signed_in: "Sign in to Orqestra first.",
  email_not_confirmed: "Your email address is not confirmed yet. Sign in again with a code.",
  invalid_credentials: "Wrong email or password. If you made your account with email codes only, choose \"Forgot password?\" to set a password.",
  weak_password: "That password is too easy to guess. Use a longer one with letters, digits and symbols.",
  same_password: "Choose a password you have not used for this account before.",
  user_already_exists: "There is already an account with that email. Sign in instead.",
  email_exists: "There is already an account with that email. Sign in instead.",
  reauthentication_needed: "For your safety, ask for a new reset code and set the password right after.",
  invalid_team_name: "Give the team a name of 1 to 80 characters.",
  too_many_teams: "You already own 20 teams.",
  not_team_owner: "Only the team owner can do that.",
  invalid_email: "That email address does not look right.",
  already_member: "That person is already in the team.",
  invite_not_found: "That invite code was not found. Check it, or ask the owner for a new one.",
  invite_revoked: "That invite was withdrawn by the team owner. Ask for a new one.",
  invite_used: "That invite has already been used. Ask the owner for a new one.",
  invite_expired: "That invite has expired. Ask the owner for a new one.",
  invite_wrong_email: "That invite is for a different email address. Sign in with the address it was sent to.",
  not_project_member: "You are not a member of this shared project's team.",
  invalid_username: "A username has 3 to 24 lower-case letters, digits or _, and does not start with _.",
  username_taken: "That username is taken. Choose another one.",
  username_required: "Choose a username first.",
  user_not_found: "No Orqestra account has that username. Check the spelling: it must match exactly.",
  cannot_friend_self: "That is your own username.",
  request_not_found: "That friend request is no longer there.",
  not_friends: "You can only invite people who accepted your friend request.",
  too_many_requests: "You have 100 friend requests waiting for an answer. Withdraw some first.",
  too_many_invites: "This team has 50 invitations waiting. Withdraw some first.",
  invalid_message: "Write a message of 1 to 4,000 characters.",
  too_many_messages: "That is many messages in a minute. Wait a moment and send it again.",
  try_again: "Something changed at the same moment. Try again.",
};

const NOTE_MESSAGES: Record<string, string> = {
  not_project_members: "You can only send a note to someone who is a member of this project with you.",
  invalid_note: "A note has 1 to 280 characters.",
  invalid_note_recipient: "Choose a friend in this project.",
  too_many_notes: "You have sent 30 notes in the last hour. Wait a little.",
};

// Remote and managed workspaces (phase 3).
const WORKSPACE_MESSAGES: Record<string, string> = {
  not_project_member: "You are not a member of this project (any more).",
  workspace_access_revoked: "The project's owner has ended your access to its workspace. Ask them to give it back.",
  no_workspace: "This project has no remote workspace.",
  not_workspace_writer: "You can read this workspace but not change it (or your access has ended).",
  workspace_path_clash: "A file and a folder cannot have the same name.",
  bad_workspace_path: "That file name cannot be used in a workspace.",
  not_team_owner: "Only the project's owner can change its workspace.",
  cannot_revoke_self: "You cannot end your own access.",
};

// Project invitations to friends.
const PROJECT_INVITE_MESSAGES: Record<string, string> = {
  invite_not_found: "That project invitation is no longer there.",
  invite_revoked: "Your friend cancelled that project invitation.",
  project_team_has_other_projects: "This project shares its team with other projects, so your friend would see those too. Start a new shared project for the two of you instead.",
  already_member: "Your friend is already in this project.",
  not_team_owner: "Only the project's team owner can invite people to it.",
  too_many_invites: "You have 50 project invitations waiting. Cancel some first.",
};

// Invite links (a code for a project, not for an email address).
const LINK_MESSAGES: Record<string, string> = {
  project_not_found: "Only the owner of a project can make an invite link for it.",
  project_team_has_other_projects: "This project shares its team with other projects, so a link would open them too. Share this project with a team of its own instead.",
  too_many_links: "This project has 20 invite links that still work. Withdraw some first.",
  invalid_validity: "An invite link works for 1 to 168 hours.",
  invalid_uses: "An invite link can be used by 1 to 10 people.",
};
export const LINKS_MISSING = "The Teams server cannot make invite links yet. The owner of the server applies its database update (supabase/migrations/20261219120000_invite_links.sql).";

// Invitations to friends have no code, so their errors are worded differently.
const FRIEND_INVITE_MESSAGES: Record<string, string> = {
  invite_not_found: "That invitation is no longer there. Ask the team owner to invite you again.",
  invite_revoked: "The team owner withdrew that invitation.",
};

// How long the account screens wait before they retry a request that was refused for volume (nothing was sent).
export const BUSY_RETRY_SECONDS = 30;
const BUSY_NEW_ACCOUNTS = "Too many accounts were made from this network in the last hour. Try again in an hour, or from another network.";

// A refusal for volume (Supabase's email and request limits, our web server's limit per visitor): a retry is safe,
// because nothing was sent or checked. The wording ends in "We will retry in N seconds." and the account screens count
// down and retry on their own (account-ui.mjs). The same words for every address, so they say nothing about accounts.
// A limit that lasts an hour (new accounts from one network) is not retried.
export function busyNotice(error: unknown): { seconds: number; message: string } | null {
  if (!(error instanceof SupabaseError) || error.status !== 429 || /new accounts/i.test(error.message)) return null;
  const wait = /after (\d{1,4}) seconds?/i.exec(error.message);
  if (wait) return { seconds: Number(wait[1]), message: `Email for one address is limited to one every minute. We will retry in ${wait[1]} seconds.` };
  const email = error.code === "over_email_send_rate_limit";
  return { seconds: BUSY_RETRY_SECONDS, message: `${email ? "Many people are signing up right now, so email is slow." : "Many people are signing in right now."} We will retry in ${BUSY_RETRY_SECONDS} seconds.` };
}

export const SERVER_TROUBLE = "Something went wrong on Orqestra's side. Try again in a minute.";

// Supabase names the rules a password broke (its length, the kinds of characters it needs, a leak elsewhere found by
// Have I Been Pwned) in one message, and lists the characters themselves. Said here in plain words instead.
export function weakPasswordText(message: string): string {
  const said: string[] = [];
  const length = /at least (\d+) characters/i.exec(message);
  if (length) said.push(`Use at least ${length[1]} characters.`);
  if (/at least one character of each/i.test(message)) {
    const letters = /abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ/.test(message);
    const needs = [
      letters ? "a letter" : null,
      !letters && /abcdefghijklmnopqrstuvwxyz/.test(message) ? "a lower-case letter" : null,
      !letters && /ABCDEFGHIJKLMNOPQRSTUVWXYZ/.test(message) ? "a capital letter" : null,
      /0123456789/.test(message) ? "a digit" : null,
      /[!@#$%^&*]/.test(message) ? "a symbol such as ! or #" : null,
    ].filter((n): n is string => n !== null);
    if (needs.length) said.push(`Your password needs ${needs.length > 1 ? `${needs.slice(0, -1).join(", ")} and ${needs[needs.length - 1]}` : needs[0]}.`);
  }
  if (/known to be weak|easy to guess/i.test(message)) said.push("That password has appeared in a data leak elsewhere. Choose another one.");
  return said.length ? said.join(" ") : (MESSAGES.weak_password as string);
}

export function friendlyError(error: unknown): string {
  if (error instanceof SupabaseError) {
    if (error.code === "weak_password") return weakPasswordText(error.message);
    // Before the lookups below: the web server's own 429 says "too_many_requests", which is also the code of the friend-request limit.
    if (error.status === 429) return /new accounts/i.test(error.message) ? BUSY_NEW_ACCOUNTS : (error.code.startsWith("over_") ? MESSAGES[error.code] : undefined) ?? MESSAGES.over_request_rate_limit!;
    const known = MESSAGES[error.message] ?? MESSAGES[error.code];
    if (known) return known;
    if (error.code === "42501") return "You do not have permission to do that in this team.";
    if (error.code === "network") return error.message;
    // The server failed (5xx), or the web app's server could not reach it (apps/web/server.mjs): nothing the person did,
    // and "Supabase answered 502." or "backend_unreachable" means nothing to them.
    if (error.status >= 500 || error.code === "backend_unreachable") return SERVER_TROUBLE;
    return `The server refused: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

interface MessageRow { id: string; project_id: string; author_id: string; author_name: string | null; kind: string; body: string; created_at: string }
export const CHAT_LIMIT = 100;
const messageView = (r: MessageRow): TeamMessageView => ({ id: r.id, authorId: r.author_id, authorName: r.author_name ?? "", kind: r.kind === "summary" ? "summary" : "message", body: r.body, createdAt: r.created_at });

// PostgREST says a table or function is not there (the server has not got that migration yet).
interface ChecklistRow { id: string; project_id: string; title: string; notes: string; status: string; assignee_id: string | null; blocked_reason: string | null; archived: boolean; run_id: string | null; created_by: string | null; updated_by: string | null; updated_at: string; version: number }
const CHECKLIST_COLUMNS = "id,project_id,title,notes,status,assignee_id,blocked_reason,archived,run_id,created_by,updated_by,updated_at,version";
const CHECKLIST_LIMIT = 600;
const RUN_ID = /^[A-Za-z0-9_-]{1,100}$/;
const CHECKLIST_MISSING = "The Teams server does not have the shared checklist yet. The owner of the server applies its database update (supabase/migrations/20261126212521_project_checklist.sql).";
const CHECKLIST_MESSAGES: Record<string, string> = {
  checklist_item_not_found: "That checklist item is no longer there.",
  invalid_assignee: "Only someone in this shared project can be assigned.",
  invalid_checklist_item: "A checklist item needs a title of 1 to 200 characters; notes have up to 4,000.",
  blocked_reason_required: "Say what you need to unblock it.",
  too_many_checklist_items: "This checklist has 500 open items. Archive some first.",
  not_project_member: "You are not a member of this shared project.",
  not_tree_owner: "You can only change your own agent tree.",
  project_tree_read_only: "The earlier shared tree is read-only now.",
  invalid_status: "Unknown status.",
  invalid_run: "Unknown run.",
};
function checklistView(r: ChecklistRow, run: ChecklistItemView["run"]): ChecklistItemView {
  const status = (["todo", "in_progress", "blocked", "done"] as const).find((x) => x === r.status) ?? "todo";
  return { id: r.id, projectId: r.project_id, title: r.title, notes: r.notes ?? "", status, assigneeId: r.assignee_id, blockedReason: r.blocked_reason, archived: r.archived === true, runId: r.run_id, run, createdBy: r.created_by, updatedBy: r.updated_by, updatedAt: r.updated_at, version: r.version };
}
export function isMissingChecklist(error: unknown): boolean {
  return error instanceof SupabaseError && (error.code === "42P01" || error.code === "PGRST205" || error.code === "PGRST202" || error.code === "42883" || (error.status === 404 && /checklist/.test(error.message)));
}

interface MemberTreeRow { project_id: string; user_id: string; tree: unknown; version: number; updated_at: string | null }
interface MemberTreeSaveRow { outcome: string; version: number; tree: unknown; updated_at: string | null }
interface LegacyTreeRow { project_id: string; tree: unknown; version: number; updated_at: string | null }
const legacyOf = (rows: LegacyTreeRow[], id: string): MemberTree | null => { const r = rows.find((x) => x.project_id === id); return r ? { graph: treeGraph(r.tree), version: r.version, updatedAt: r.updated_at } : null; };
const TREE_MISSING = "The Orqestra server does not store each member's tree yet. The owner of the server applies its database update (supabase/migrations/20261201202041_member_trees.sql).";
const TREE_MESSAGES: Record<string, string> = {
  not_project_member: "You are not a member of this shared project.",
  invalid_tree: "The tree could not be read.",
  tree_too_large: "The tree is too large to share (at most 500 agents).",
  invalid_version: "The tree could not be saved: unknown version.",
};
// Only nodes and edges are shared; anything else in a tree stays on each computer.
export function treeGraph(raw: unknown): { nodes: unknown[]; edges: unknown[] } | null {
  return publicMemberTree(raw);
}

export function isMissingTable(error: unknown): boolean {
  return error instanceof SupabaseError && (error.code === "42P01" || error.code === "PGRST205" || error.code === "PGRST202" || error.code === "42883" || (error.status === 404 && /team_messages|send_team_message/.test(error.message)));
}

function inviteState(row: InviteRow, now: number): InviteView["state"] {
  if (row.redeemed_at) return "used";
  if (row.revoked_at) return "revoked";
  return Date.parse(row.expires_at) <= now ? "expired" : "pending";
}

function sameFolder(a: string, b: string, caseInsensitive: boolean): boolean {
  const x = path.resolve(a);
  const y = path.resolve(b);
  return caseInsensitive ? x.toLowerCase() === y.toLowerCase() : x === y;
}

export interface TeamsDeps {
  config: () => ConfigResult;
  // "Pause incoming": the switch's local store, and what else must freeze or catch up when it changes (the Live view's change list).
  incomingPause?: IncomingPauseStore;
  onIncomingPause?: (sharedProjectId: string, paused: boolean) => void;
  // Sign-in with Google (oauth.ts), where it is set up; absent: only email and password.
  oauth?: OAuthWiring;
  fetch: FetchLike;
  sessions: SessionStore;
  links: LinkStore;
  git: GitRunner;
  emit: (view: TeamsView) => void;
  // Told which projects and people to watch for presence, whenever that changes.
  onPresenceTargets?: (targets: PresenceTarget[]) => void;
  // Told whose friend changes to listen for (the signed-in user), or null when signed out.
  onInbox?: (userId: string | null) => void;
  // Told whose presence to share and watch: the signed-in user and their accepted friends.
  onFriendTargets?: (selfId: string | null, friendIds: string[]) => void;
  // This computer's own briefs for a shared project (from the brief publisher).
  localBriefs?: (projectId: string) => LocalBriefView[];
  now?: () => number;
  // The web address invite links point to (invite-link.ts), or null when none is set: then the person gets the code itself.
  inviteBase?: () => string | null;
  caseInsensitivePaths?: boolean;
  // Where 0rqestra puts the repositories it clones (the folder for repositories), and git for cloning
  // and updating them. Without these, shared projects can only be linked by hand.
  reposFolder?: () => string;
  spawnGit?: GitSpawner;
  // Lets the project's agents work in its checkout (Computer access), once it is linked.
  grantCheckout?: (localProjectId: string, folder: string) => void;
  // Automatic project joining: joins in progress or waiting for a sign-in (project-join.ts). In
  // memory when absent.
  joins?: JoinStore;
  // Remote and managed workspaces (phase 3): where this computer keeps a project's copy, and the folder an
  // owner's project already works in (copied into a new workspace).
  workspaceDir?: (sharedProjectId: string) => string;
  seedFolder?: (localProjectId: string) => string | null;
  // Share through GitHub (no Cloud copy needed): the linked repository, level and sign-in of a local project, set up in team-ipc.ts.
  githubShare?: (localProjectId: string) => GithubShareContext | null;
  // Phase 4: keep linked workspace copies in step automatically (default true; tests sync by hand), where
  // the work log's last seen entries are kept, and told when this computer's copy reaches a version.
  autoSync?: boolean;
  workLogFile?: string;
  onWorkspaceVersion?: (sharedProjectId: string, userId: string, version: number, files: number) => void;
  workLogLost?: () => Record<string, number>;
  // The live view (main/live): its notes or mode changed, or the workspace did; it only READS on this.
  onLiveSignal?: (sharedProjectId: string, kind: "files" | "live") => void;
  // A shared app node or a shared project's hosting changed: the window reads its products again.
  onHostingChanged?: (sharedProjectId: string) => void;
}

// Whether to tell the team which workspace version this computer reached. Only the first time, and after a
// cycle that really moved files: the version also counts the team's work entries, and the announcement is
// itself such an entry. Announcing every new version made each announcement start the next one (an endless
// loop of database writes and Realtime broadcasts, millions a day).
export function announceVersion(last: number | null, status: { version: number | null }, report: { downloaded: unknown[]; uploaded: unknown[]; removed: unknown[]; renamed: unknown[] }): boolean {
  if (status.version === null || status.version === last) return false;
  if (last === null) return true;
  return report.downloaded.length + report.uploaded.length + report.removed.length + report.renamed.length > 0;
}

export class TeamsService {
  private session: AuthSession | null = null;
  private pendingEmail: string | null = null;
  private pendingMode: CodeMode | null = null;
  private pendingUsername: string | null = null;
  // "Keep me logged in": whether the session is written to this computer. A session read from the
  // computer was kept, so it stays kept.
  private keepSignedIn = true;
  private needsPassword = false;
  private oauthProblem: string | null = null;
  private username: string | null = null;
  private profileLoaded = false;
  private friends: FriendView[] = [];
  private teamInvites: TeamInviteView[] = [];
  private projectInvites: ProjectInviteView[] = [];
  private notes: NoteView[] = [];
  private offers: OwnershipOffer[] = [];
  private offersMissing = false;
  // Whose unfinished deletions have been looked for since they signed in.
  private deletionsFor: string | null = null;
  private readonly lifecycle: ProjectLifecycle;
  private shareLastActive = false;
  private touchedAt = 0;
  private serverProblem: string | null = null;
  private resendAt = 0;
  private sessionEnded: string | null = null;
  private teams: TeamView[] = [];
  private loadProblem: string | null = null;
  private refreshing: Promise<AuthSession> | null = null;
  private selections = new Map<string, { facts: CheckoutFacts; at: number }>();
  private createdInvites = new Map<string, CreatedInvite>();
  private apiFor: { server: string; api: SupabaseApi } | null = null;
  private restored = false;
  private presence: PresenceSnapshot = {};
  private briefsAt: Record<string, number> = {};
  private readonly focus = new Map<string, string>();
  private chat: Record<string, TeamChatView> = {};
  private checklist: Record<string, ChecklistView> = {};
  private trees: Record<string, TreeView> = {};
  private treeSaves = new Map<string, number>(); // how many times I saved my tree, per project
  private checkouts: Record<string, CheckoutStateView> = {};
  private readonly joinStore: JoinStore;
  private readonly joinRuns = new Map<string, Promise<JoinView>>();
  private opening = new Map<string, Promise<{ localProjectId: string; path: string; reused: boolean }>>();
  private syncing = new Map<string, Promise<TeamsView>>();
  // False once the server answered that shared_projects has no default_branch column (older schema).
  private branchColumns = true;
  private lastTargets = "";
  private lastInbox: string | null | undefined = undefined;
  private lastFriendTargets = "";
  private friendsPresence: FriendsPresence = { connection: "off", online: [], statuses: {}, problem: null };
  private avatars: Record<string, string> = {};
  private avatarKey = "";
  private avatarsAt = 0;
  private myStatus: MyStatus = { state: "online", manual: false };
  private readonly now: () => number;

  constructor(private readonly deps: TeamsDeps) {
    this.joinStore = deps.joins ?? new JoinStore(null);
    this.now = deps.now ?? Date.now;
    this.lifecycle = new ProjectLifecycle({
      rpc: (fn, args) => this.call((api, token) => api.rpc(token, fn, args)),
      removeObjects: (bucket, names) => this.call((api, token) => api.removeObjects(token, bucket, names)),
      friendly: friendlyError,
      changed: () => void this.changed(),
    });
  }

  private configured() {
    const c = this.deps.config();
    return c.ok ? c.config : null;
  }

  private api(): SupabaseApi {
    const config = this.configured();
    if (!config) throw new Error("Teams is not set up on this computer.");
    if (this.apiFor?.server !== config.url) this.apiFor = { server: config.url, api: new SupabaseApi(config, this.deps.fetch, this.now) };
    return this.apiFor.api;
  }

  // Reads the saved session once. Before Electron is ready the system's encryption reports itself
  // unavailable, so a read then would find nothing and the app would ask for a code again: it is
  // tried again on the next call instead (a computer that never offers encryption saves nothing).
  private restore(): void {
    if (this.restored) return;
    const config = this.configured();
    if (!config || !this.deps.sessions.canPersist()) return;
    this.restored = true;
    if (this.session) return;
    this.session = this.deps.sessions.load(config.url);
    if (this.session) this.keepSignedIn = true;
  }

  view(): TeamsView {
    this.restore();
    const c = this.deps.config();
    const config = c.ok ? c.config : null;
    const status: TeamsStatus = !config ? "unconfigured" : this.session ? "signed_in" : this.pendingEmail ? "code_sent" : "signed_out";
    return {
      status,
      userId: status === "signed_in" ? (this.session?.user.id ?? null) : null,
      configProblem: c.ok ? null : c.problem,
      server: config?.url ?? null,
      email: this.session?.user.email ?? null,
      displayName: this.session?.user.displayName ?? null,
      username: status === "signed_in" ? this.username : null,
      needsUsername: status === "signed_in" && this.profileLoaded && !this.username,
      friends: status === "signed_in" ? this.friends : [],
      teamInvites: status === "signed_in" ? this.teamInvites : [],
      projectInvites: status === "signed_in" ? this.projectInvites : [],
      ownershipOffers: status === "signed_in" ? this.offers : [],
      deletions: status === "signed_in" ? this.lifecycle.deletions : [],
      notes: status === "signed_in" ? this.notes : [],
      shareLastActive: status === "signed_in" ? this.shareLastActive : false,
      serverProblem: config ? this.serverProblem : null,
      pendingEmail: this.pendingEmail,
      pendingMode: this.pendingEmail ? this.pendingMode : null,
      resendAt: this.resendAt > this.now() ? this.resendAt : 0,
      sessionEnded: this.session ? null : this.sessionEnded,
      rememberSession: this.deps.sessions.canPersist(),
      needsPassword: status === "signed_in" && this.needsPassword,
      signInWith: config && this.deps.oauth ? [...this.deps.oauth.providers] : [],
      oauthProblem: status === "signed_in" ? null : this.oauthProblem,
      teams: status === "signed_in" ? this.teams.map((t) => ({ ...t, projects: t.projects.map((p) => this.withPause(p)).map((p) => ({ ...p, share: this.shareStatus(p.id) })).map((p) => (p.areas?.length ? { ...p, areaDots: deriveDots({ areas: p.areas, registry: p.registry ?? [], reservations: p.reservations, shared: p.sharedTasks ?? null, members: t.members, me: this.session?.user.id ?? "", nowMs: this.now() }) } : p)) })) : [],
      loadProblem: status === "signed_in" ? this.loadProblem : null,
      presence: status === "signed_in" ? this.presence : {},
      areaFocus: Object.fromEntries(this.focus),
      friendsPresence: status === "signed_in" ? this.friendsPresence : { connection: "off", online: [], statuses: {}, problem: null },
      myStatus: this.myStatus,
      briefsAt: status === "signed_in" ? this.briefsAt : {},
      avatars: status === "signed_in" ? this.avatars : {},
      localBriefs: status === "signed_in" && this.deps.localBriefs
        ? Object.fromEntries(this.teams.flatMap((t) => t.projects).map((p) => [p.id, this.deps.localBriefs!(p.id)]))
        : {},
      chat: status === "signed_in" ? this.chat : {},
      checklist: status === "signed_in" ? this.checklist : {},
      trees: status === "signed_in" ? this.trees : {},
      sync: status === "signed_in" ? Object.fromEntries([...this.syncs].map(([id, x]) => [id, x.status])) : {},
      workLog: status === "signed_in" && this.workLog ? Object.fromEntries(this.teams.flatMap((t) => t.projects).map((p) => [p.id, this.workLog!.view(p.id)])) : {},
      workLogLost: status === "signed_in" ? (this.deps.workLogLost?.() ?? {}) : {},
      checkouts: status === "signed_in" ? this.checkouts : {},
      joins: this.visibleJoins(status),
    };
  }

  private changed(): TeamsView {
    const v = this.view();
    const targets = this.presenceTargets(v);
    const key = JSON.stringify(targets);
    if (key !== this.lastTargets) {
      this.lastTargets = key;
      this.deps.onPresenceTargets?.(targets);
    }
    const inbox = v.status === "signed_in" ? v.userId : null;
    if (inbox !== this.lastInbox) {
      this.lastInbox = inbox;
      this.deps.onInbox?.(inbox);
    }
    // Presence is shared only with accepted friends (the database checks it again on every join).
    const friendIds = inbox ? v.friends.filter((f) => f.state === "friend").map((f) => f.userId).sort() : [];
    const fkey = JSON.stringify([inbox, friendIds]);
    if (fkey !== this.lastFriendTargets) {
      this.lastFriendTargets = fkey;
      this.deps.onFriendTargets?.(inbox, friendIds);
    }
    this.deps.emit(v);
    return v;
  }

  // Every shared project of every team I am in, with its members. Signed out: nothing.
  presenceTargets(v: TeamsView = this.view()): PresenceTarget[] {
    if (v.status !== "signed_in" || !v.userId) return [];
    const me = v.userId;
    return v.teams.flatMap((t) => t.projects.map((p) => ({ projectId: p.id, selfId: me, memberIds: t.members.map((m) => m.userId) })));
  }

  // Active work only: briefs of runs that are in progress or blocked. Reading never changes them.
  private async fetchBriefs(projectIds: string[]): Promise<BriefRow[]> {
    if (!projectIds.length) return [];
    const rows = await this.call((api, token) =>
      api.select<BriefRow>(token, "work_briefs", `select=${BRIEF_COLUMNS}&project_id=in.(${projectIds.join(",")})&status=in.(in_progress,blocked)&order=updated_at.desc&limit=200`),
    );
    const at = this.now();
    for (const id of projectIds) this.briefsAt[id] = at;
    return rows;
  }

  // Active, unexpired reservations (the lease token is never readable).
  private async fetchReservations(projectIds: string[]): Promise<ReservationRow[]> {
    if (!projectIds.length) return [];
    const rows = await this.call((api, token) =>
      api.select<ReservationRow>(token, "task_reservations", `select=id,project_id,run_id,reserved_by,reserved_by_name,summary,branch,paths,expires_at&project_id=in.(${projectIds.join(",")})&status=eq.active&order=created_at.asc&limit=200`),
    );
    return rows.filter((r) => Date.parse(r.expires_at) > this.now() - 60_000);
  }

  // Live Sync phase 3: the open entries of the shared task register (planned, waiting, active, not
  // expired). Only coordination metadata: ids, owner, title, status, repository paths and work areas.
  private async fetchRegistry(projectIds: string[]): Promise<RegistryRow[]> {
    if (!projectIds.length) return [];
    const since = new Date(this.now()).toISOString();
    try {
      return await this.call((api, token) =>
        api.select<RegistryRow>(token, "task_registry", `select=id,project_id,run_id,task_id,owner_id,owner_name,title,status,paths,areas,updated_at,expires_at&project_id=in.(${projectIds.join(",")})&status=in.(planned,waiting,active)&expires_at=gt.${encodeURIComponent(since)}&order=updated_at.desc&limit=200`),
      );
    } catch {
      // A server without the phase 3 migration: the bridge simply shows no register.
      return [];
    }
  }

  // Areas: the catalogue of named areas. A server without the Areas migration: none (no dots, nothing else changes).
  private async fetchAreas(projectIds: string[]): Promise<Map<string, AreaRecord[]>> {
    const out = new Map<string, AreaRecord[]>();
    if (!projectIds.length) return out;
    try {
      const rows = await this.call((api, token) => api.select<Record<string, unknown>>(token, "project_areas", `select=*&project_id=in.(${projectIds.join(",")})&order=position.asc,name.asc&limit=300`));
      for (const r of rows) {
        const a = parseArea(r);
        if (a) out.set(String(r.project_id), [...(out.get(String(r.project_id)) ?? []), a]);
      }
    } catch {
      /* not available: no areas shown */
    }
    return out;
  }

  // Share: the list of Shares. A server without the Share migration: none (nothing else changes).
  private async fetchShares(projectIds: string[]): Promise<Map<string, ShareEntry[]>> {
    const out = new Map<string, ShareEntry[]>();
    if (!projectIds.length) return out;
    try {
      const rows = await this.call((api, token) => api.select<Record<string, unknown>>(token, "area_shares", `select=*&project_id=in.(${projectIds.join(",")})&order=created_at.desc&limit=${Math.min(500, projectIds.length * 50)}`));
      for (const r of rows) {
        const s = parseShare(r);
        const id = String(r.project_id);
        if (s && (out.get(id)?.length ?? 0) < 50) out.set(id, [...(out.get(id) ?? []), s]);
      }
    } catch {
      /* not available: no list shown */
    }
    return out;
  }

  // Universal Workspace phase 5: each project's shared tasks (who holds what, what blocks it) and the files
  // reserved right now. A server without the phase 5 migration: none (the bridge and the Manager see no list).
  private async fetchSharedTasks(projectIds: string[]): Promise<Map<string, SharedTaskView>> {
    const out = new Map<string, SharedTaskView>();
    for (const id of projectIds) {
      try {
        out.set(id, parseSharedTaskView(await this.call((api, token) => api.rpc(token, "shared_task_view", { p_project_id: id }))));
      } catch {
        /* not available: nothing shown */
      }
    }
    return out;
  }

  // A reservation or task register call for the coordinator (Teams phase 5, Live Sync phase 3), with the session's token.
  async reservationRpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    if (!["acquire_reservation", "renew_reservation", "expand_reservation", "release_reservation", "resume_reservation", "register_planned_work", "set_registry_status",
      "publish_shared_tasks", "claim_shared_task", "renew_task_claim", "resume_task_claim", "finish_task_claim", "withdraw_shared_tasks", "shared_task_view", "update_shared_task_state"].includes(fn)) throw new Error("Unknown reservation call.");
    try {
      return await this.call((api, token) => api.rpc(token, fn, args));
    } catch (error) {
      throw new Error(friendlyError(error), { cause: error });
    }
  }

  // Account sync (main/sync): the caller's own projects, conversations and messages.
  syncRpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    if (fn !== "sync_push" && fn !== "sync_pull") throw new Error("Unknown sync call.");
    return this.call((api, token) => api.rpc(token, fn, args));
  }

  // Cloud runs (main/cloud): the person's own runs, under the tables' row-level security.
  cloudRpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    if (!["cloud_run_start", "cloud_run_stop", "cloud_approval_answer"].includes(fn)) throw new Error("Unknown cloud call.");
    return this.call((api, token) => api.rpc(token, fn, args));
  }

  cloudSelect(table: string, query: string): Promise<unknown[]> {
    if (!["cloud_runs", "cloud_run_events", "cloud_approvals", "cloud_run_costs"].includes(table)) throw new Error("Unknown cloud table.");
    return this.call((api, token) => api.select<unknown>(token, table, query));
  }

  // Hosted projects (main/hosting): requests, access and links through the person's own session, and their status under row-level security.
  hostingRpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    if (!["hosting_request", "hosting_request_shared", "hosting_set_access", "hosting_create_link", "hosting_revoke_all", "hosting_secret_set", "hosting_secret_delete", "hosting_secrets_list", "hosting_add_tester", "hosting_remove_tester", "hosting_testing"].includes(fn)) throw new Error("Unknown hosting call.");
    return this.call((api, token) => api.rpc(token, fn, args));
  }

  // Shared app nodes (main/hosting/artifacts.ts): read under row-level security, changed only through the database's own functions.
  artifactRpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    if (!["artifact_upsert", "artifact_remove", "artifact_set_hosting"].includes(fn)) throw new Error("Unknown call.");
    return this.call((api, token) => api.rpc(token, fn, args));
  }

  artifactSelect(table: string, query: string): Promise<unknown[]> {
    if (table !== "project_artifacts") throw new Error("Unknown table.");
    return this.call((api, token) => api.select<unknown>(token, table, query));
  }

  private artifactListeners = new Set<(sharedProjectId: string) => void>();

  // Told when a shared node, or the hosting of a shared project, changed (a broadcast, or the channel joined again).
  onArtifactsChanged(listener: (sharedProjectId: string) => void): () => void {
    this.artifactListeners.add(listener);
    return () => this.artifactListeners.delete(listener);
  }

  artifactsChanged(projectId: string): void {
    if (!UUID.test(projectId) || !this.session) return;
    for (const l of this.artifactListeners) l(projectId);
    this.deps.onHostingChanged?.(projectId);
  }

  hostingOpen(owner: string, project: string): Promise<unknown> {
    return this.call((api, token) => api.invoke(token, "hosting-open", { owner, project, next: "/" }));
  }

  hostingSelect(table: string, query: string): Promise<unknown[]> {
    if (!["hosting_status", "hosted_projects", "hosting_requests", "hosting_logs", "hosting_testers"].includes(table)) throw new Error("Unknown hosting table.");
    return this.call((api, token) => api.select<unknown>(token, table, query));
  }

  cloudPreview(run: string, token: string): Promise<unknown> {
    return this.call((api, t) => api.invoke(t, "cloud-preview", { run, token }));
  }

  cloudDownload(name: string): Promise<Buffer> {
    return this.call((api, token) => api.downloadObject(token, "cloud-projects", name));
  }

  orchestrationRpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    if (fn !== "shared_orchestration_view" && fn !== "write_shared_orchestration") throw new Error("Unknown orchestration call.");
    return this.call((api, token) => api.rpc(token, fn, args));
  }

  // Reads the active briefs again (a brief changed, or the connection came back) and updates the
  // view. A failure keeps the briefs shown and their time, so the bridge can say they may be old.
  async refreshBriefs(projectId?: string): Promise<void> {
    if (!this.session || !this.configured()) return;
    const ids = this.teams.flatMap((t) => t.projects.map((p) => p.id)).filter((id) => !projectId || id === projectId);
    try {
      const rows = await this.fetchBriefs(ids);
      const held = await this.fetchReservations(ids);
      const registry = await this.fetchRegistry(ids);
      const shared = await this.fetchSharedTasks(ids);
      const areas = await this.fetchAreas(ids);
      const shares = await this.fetchShares(ids);
      this.teams = this.teams.map((t) => ({
        ...t,
        projects: t.projects.map((p) => (ids.includes(p.id) ? { ...p, briefs: rows.filter((b) => b.project_id === p.id).map(briefView), reservations: held.filter((r) => r.project_id === p.id).map(reservationView), registry: registry.filter((r) => r.project_id === p.id).map(registryView), sharedTasks: shared.get(p.id) ?? null, areas: areas.get(p.id) ?? [], shares: shares.get(p.id) ?? [] } : p)),
      }));
    } catch {
      /* keep what is shown; briefsAt tells how old it is */
    }
    this.changed();
  }

  // ---- Shared checklist ---------------------------------------------------------------------

  // Reads the checklist again (it changed, the connection came back, or the teams were read). The
  // linked runs' status comes from their work briefs, which every project member can read. A failure
  // keeps what is shown; a server without the checklist says so once.
  async refreshChecklist(projectId?: string): Promise<void> {
    if (!this.session || !this.configured()) return;
    const ids = this.teams.flatMap((t) => t.projects.map((p) => p.id)).filter((id) => !projectId || id === projectId);
    if (!ids.length) return;
    try {
      const rows = await this.call((api, token) =>
        api.select<ChecklistRow>(token, "checklist_items", `select=${CHECKLIST_COLUMNS}&project_id=in.(${ids.join(",")})&order=created_at.asc&limit=${CHECKLIST_LIMIT * ids.length}`),
      );
      const runIds = [...new Set(rows.map((r) => r.run_id).filter((r): r is string => typeof r === "string" && RUN_ID.test(r)))];
      const briefs = runIds.length
        ? await this.call((api, token) => api.select<{ project_id: string; run_id: string; status: string; outcome: string | null; title: string }>(token, "work_briefs", `select=project_id,run_id,status,outcome,title&project_id=in.(${ids.join(",")})&run_id=in.(${runIds.join(",")})`)).catch(() => [])
        : [];
      const at = this.now();
      for (const id of ids) {
        const items = rows.filter((r) => r.project_id === id).map((r) => {
          const brief = r.run_id ? briefs.find((b) => b.project_id === id && b.run_id === r.run_id) : undefined;
          return checklistView(r, brief ? { status: brief.status, outcome: brief.outcome ?? null, title: brief.title } : null);
        });
        this.checklist = { ...this.checklist, [id]: { items, at, problem: null, needsUpdate: false } };
      }
    } catch (error) {
      const missing = isMissingChecklist(error);
      if (!missing) this.noteNetwork(error);
      for (const id of ids) {
        const old = this.checklist[id] ?? { items: [], at: null, problem: null, needsUpdate: false };
        this.checklist = { ...this.checklist, [id]: { ...old, needsUpdate: missing, problem: missing ? CHECKLIST_MISSING : friendlyError(error) } };
      }
    }
    this.changed();
  }

  private checklistProject(projectId: unknown): string {
    if (typeof projectId !== "string" || !this.teams.some((t) => t.projects.some((p) => p.id === projectId))) throw new Error("Unknown shared project.");
    return projectId;
  }

  private checklistItem(itemId: unknown): ChecklistItemView {
    if (typeof itemId !== "string" || !UUID.test(itemId)) throw new Error(CHECKLIST_MESSAGES.checklist_item_not_found!);
    const item = Object.values(this.checklist).flatMap((c) => c.items).find((i) => i.id === itemId);
    if (!item) throw new Error(CHECKLIST_MESSAGES.checklist_item_not_found!);
    return item;
  }

  private assigneeFor(projectId: string, raw: unknown): string | null {
    if (raw === null || raw === undefined || raw === "") return null;
    const team = this.teams.find((t) => t.projects.some((p) => p.id === projectId));
    if (typeof raw !== "string" || !team?.members.some((m) => m.userId === raw)) throw new Error(CHECKLIST_MESSAGES.invalid_assignee!);
    return raw;
  }

  private async checklistChange<T>(projectId: string, fn: (api: SupabaseApi, token: string) => Promise<T>): Promise<T> {
    let result: T;
    try {
      result = await this.call(fn);
    } catch (error) {
      if (isMissingChecklist(error)) {
        await this.refreshChecklist(projectId);
        throw new Error(CHECKLIST_MISSING, { cause: error });
      }
      this.noteNetwork(error);
      const own = error instanceof SupabaseError ? CHECKLIST_MESSAGES[error.message] : undefined;
      // The item may have changed or gone meanwhile: show what the server has now.
      if (own) await this.refreshChecklist(projectId);
      throw new Error(own ?? friendlyError(error), { cause: error });
    }
    await this.refreshChecklist(projectId);
    return result;
  }

  private checklistText(raw: unknown, max: number, what: string, required: boolean): string {
    const text = typeof raw === "string" ? raw.trim() : "";
    if ((required && !text) || text.length > max) throw new Error(`${what} has ${required ? "1" : "0"} to ${max} characters.`);
    return text;
  }

  async addChecklistItem(projectId: unknown, raw: unknown): Promise<TeamsView> {
    const id = this.checklistProject(projectId);
    const v = (raw ?? {}) as Record<string, unknown>;
    const title = this.checklistText(v.title, 200, "A title", true);
    const notes = this.checklistText(v.notes, 4000, "Notes", false);
    const assignee = this.assigneeFor(id, v.assigneeId);
    await this.checklistChange(id, (api, token) => api.rpc<string>(token, "add_checklist_item", { p_project_id: id, p_title: title, p_notes: notes, p_assignee: assignee }));
    return this.view();
  }

  async updateChecklistItem(itemId: unknown, raw: unknown): Promise<TeamsView> {
    const item = this.checklistItem(itemId);
    const v = (raw ?? {}) as Record<string, unknown>;
    const title = this.checklistText(v.title, 200, "A title", true);
    const notes = this.checklistText(v.notes, 4000, "Notes", false);
    const assignee = this.assigneeFor(item.projectId, v.assigneeId);
    await this.checklistChange(item.projectId, (api, token) => api.rpc<number>(token, "update_checklist_item", { p_item_id: item.id, p_title: title, p_notes: notes, p_assignee: assignee }));
    return this.view();
  }

  // To do, In progress, Blocked (with what is needed) or Done. Reopening is To do. Only people set
  // this: a finished run never marks an item done by itself.
  async setChecklistStatus(itemId: unknown, status: unknown, reason: unknown = null): Promise<TeamsView> {
    const item = this.checklistItem(itemId);
    if (status !== "todo" && status !== "in_progress" && status !== "blocked" && status !== "done") throw new Error("Unknown status.");
    const why = status === "blocked" ? this.checklistText(reason, 1000, "What you need", true) : null;
    await this.checklistChange(item.projectId, (api, token) => api.rpc<number>(token, "set_checklist_status", { p_item_id: item.id, p_status: status, p_blocked_reason: why }));
    return this.view();
  }

  // Claims an unassigned item. When someone else got it first, the result says who.
  async claimChecklistItem(itemId: unknown): Promise<{ outcome: "claimed" | "yours" | "taken" | "archived"; assigneeId: string | null; view: TeamsView }> {
    const item = this.checklistItem(itemId);
    const rows = await this.checklistChange(item.projectId, (api, token) => api.rpc<{ outcome: string; assignee_id: string | null }[]>(token, "claim_checklist_item", { p_item_id: item.id }));
    const row = Array.isArray(rows) ? rows[0] : undefined;
    const outcome = row?.outcome === "claimed" || row?.outcome === "yours" || row?.outcome === "taken" || row?.outcome === "archived" ? row.outcome : "taken";
    return { outcome, assigneeId: row?.assignee_id ?? null, view: this.view() };
  }

  async archiveChecklistItem(itemId: unknown, archived: unknown = true): Promise<TeamsView> {
    const item = this.checklistItem(itemId);
    await this.checklistChange(item.projectId, (api, token) => api.rpc<number>(token, "archive_checklist_item", { p_item_id: item.id, p_archived: archived !== false }));
    return this.view();
  }

  // Links one of this person's team runs (by its run id) to the item, or unlinks it (null).
  async linkChecklistRun(itemId: unknown, runId: unknown): Promise<TeamsView> {
    const item = this.checklistItem(itemId);
    if (runId !== null && (typeof runId !== "string" || !RUN_ID.test(runId))) throw new Error("Unknown run.");
    await this.checklistChange(item.projectId, (api, token) => api.rpc<number>(token, "link_checklist_run", { p_item_id: item.id, p_run_id: runId }));
    return this.view();
  }

  // ---- Team chat ----------------------------------------------------------------------------

  // Reads the latest messages again (a message was added, or the connection came back). A failure keeps
  // what is shown; a server without the team chat says so once, instead of an error on every read.
  async refreshChat(projectId?: string): Promise<void> {
    if (!this.session || !this.configured()) return;
    const ids = this.teams.flatMap((t) => t.projects.map((p) => p.id)).filter((id) => !projectId || id === projectId);
    if (!ids.length) return;
    try {
      const rows = await this.call((api, token) =>
        api.select<MessageRow>(token, "team_messages", `select=id,project_id,author_id,author_name,kind,body,created_at&project_id=in.(${ids.join(",")})&order=created_at.desc&limit=${CHAT_LIMIT * ids.length}`),
      );
      const at = this.now();
      for (const id of ids) {
        const messages = rows.filter((r) => r.project_id === id).slice(0, CHAT_LIMIT).reverse().map(messageView);
        this.chat = { ...this.chat, [id]: { messages, at, problem: null, needsUpdate: false } };
      }
    } catch (error) {
      const missing = isMissingTable(error);
      for (const id of ids) {
        const old = this.chat[id] ?? { messages: [], at: null, problem: null, needsUpdate: false };
        this.chat = { ...this.chat, [id]: { ...old, needsUpdate: missing, problem: missing ? "The Teams server does not have the team chat yet. The owner of the server applies its database update (supabase/migrations/20261126212421_team_chat.sql)." : friendlyError(error) } };
      }
    }
    this.changed();
  }

  // Sends one message (or a Manager summary) to a shared project's team chat. The server takes the
  // author from the session and the name from the username; the text is kept as written.
  async sendTeamMessage(projectId: unknown, body: unknown, kind: unknown = "message"): Promise<TeamsView> {
    if (typeof projectId !== "string" || !this.teams.some((t) => t.projects.some((p) => p.id === projectId))) throw new Error("Unknown shared project.");
    const text = typeof body === "string" ? body.trim() : "";
    if (!text || text.length > 4000) throw new Error(MESSAGES.invalid_message!);
    const k = kind === "summary" ? "summary" : "message";
    try {
      await this.call((api, token) => api.rpc(token, "send_team_message", { p_project_id: projectId, p_body: text, p_kind: k }));
    } catch (error) {
      if (isMissingTable(error)) {
        await this.refreshChat(projectId);
        throw new Error("The Teams server does not have the team chat yet. The owner of the server applies its database update first.", { cause: error });
      }
      throw new Error(friendlyError(error), { cause: error });
    }
    await this.refreshChat(projectId);
    return this.view();
  }

  // Shared project and folder for a local project linked on this computer (for briefs).
  linkFor(localProjectId: string): { sharedProjectId: string; userId: string; path: string } | null {
    // A project shared without a folder (no repository) has no checkout to coordinate.
    const link = this.myLinks().find((l) => l.localProjectId === localProjectId && l.path);
    return link ? { sharedProjectId: link.sharedProjectId, userId: link.userId, path: link.path } : null;
  }

  // Universal Workspace: this computer's checkout of a shared project and its GitHub repository
  // (from the link's repo key, "github.com/owner/name"). Null without a linked checkout.
  checkoutFor(localProjectId: string): { path: string; owner: string; name: string } | null {
    const link = this.myLinks().find((l) => l.localProjectId === localProjectId && l.path);
    const m = link ? /^github\.com\/([^/]+)\/([^/]+)$/i.exec(link.repoKey) : null;
    return link && m ? { path: link.path, owner: m[1]!, name: m[2]! } : null;
  }

  // The shared project a local project is linked to, with or without a folder: work briefs (the
  // loggbok) need only the project, not a checkout.
  sharedLinkFor(localProjectId: string): { sharedProjectId: string; userId: string; path: string } | null {
    const link = this.myLinks().find((l) => l.localProjectId === localProjectId);
    return link ? { sharedProjectId: link.sharedProjectId, userId: link.userId, path: link.path } : null;
  }

  // Computer access: before agent changes are applied to a checkout, a teammate's active reservation
  // over one of the paths stops it. Null when nothing overlaps (or the project is not shared).
  reservedByOthers(localProjectId: string, paths: string[]): string | null {
    const link = this.myLinks().find((l) => l.localProjectId === localProjectId);
    if (!link || !this.session) return null;
    const project = this.teams.flatMap((t) => t.projects).find((p) => p.id === link.sharedProjectId);
    const me = this.session.user.id;
    for (const r of project?.reservations ?? []) {
      if (r.userId === me) continue;
      const hit = paths.find((p) => r.paths.some((q) => pathsOverlap(p, q)));
      if (hit) return `${r.name || "A teammate"} has reserved ${hit} for “${r.task || "a team run"}”. Wait until that run ends.`;
    }
    return null;
  }

  // "Team right now" for the Manager and the Planner of a local project linked to a shared
  // project: teammates' active work and reserved files. Null for a solo project or when signed out.
  teamNow(localProjectId: string): string | null {
    const link = this.myLinks().find((l) => l.localProjectId === localProjectId);
    if (!link || !this.session) return null;
    const team = this.teams.find((t) => t.projects.some((p) => p.id === link.sharedProjectId));
    const project = team?.projects.find((p) => p.id === link.sharedProjectId);
    if (!team || !project) return null;
    const presence = this.presence[project.id];
    const at = this.briefsAt[project.id];
    const note = teamNowText({
      projectName: project.name,
      repoKey: project.repo?.key ?? "",
      me: this.session.user.id,
      members: team.members.map((m) => ({ userId: m.userId, name: m.name })),
      briefs: project.briefs,
      reservations: project.reservations,
      online: presence?.connection === "live" ? presence.online : null,
      ageMs: at ? this.now() - at : null,
      messages: (this.chat[project.id]?.messages ?? []).map((m) => ({ authorId: m.authorId, kind: m.kind, body: m.body, createdAt: m.createdAt })),
      nowMs: this.now(),
    });
    // Phase 5: the shared tasks a plan may take or wait for, and the files reserved right now.
    const tasks = project.sharedTasks ? sharedTasksText(project.sharedTasks) : null;
    const focused = project.areas?.find((a) => a.key === this.focus.get(localProjectId));
    return [note, tasks, focused ? areaBriefText(focused) : null].filter(Boolean).join("\n\n") || null;
  }

  // "Pause incoming" for this account and project: new Shares from teammates are held back from the "What changed" list, and the Live view's change
  // list and preview copy stop updating (see LiveService), until the person catches up. The sync engine is not paused: files keep arriving in the
  // live copy. Local only (per computer; the entry is keyed by server, account and project): nothing is sent and teammates cannot see it.
  private withPause(p: SharedProjectView): SharedProjectView {
    const key = this.incomingKey(p.id);
    const entry = key ? this.deps.incomingPause?.get(key) ?? null : null;
    if (!entry) return p;
    const { visible, waiting } = holdBack(p.shares ?? [], entry, this.session?.user.id ?? "");
    return { ...p, shares: visible, incoming: incomingView(entry, waiting) };
  }

  private incomingKey(projectId: string): string | null {
    const config = this.configured();
    return config && this.session ? JSON.stringify([config.url, this.session.user.id, projectId]) : null;
  }

  isIncomingPaused(projectId: string): boolean {
    const key = this.incomingKey(projectId);
    return key && this.teams.some(t => t.projects.some(p => p.id === projectId)) ? this.deps.incomingPause?.isPaused(key) ?? false : false;
  }

  setIncomingPaused(rawProjectId: unknown, rawPaused: unknown): TeamsView {
    const id = this.uuid(rawProjectId, "shared project");
    const store = this.deps.incomingPause;
    if (!store) throw new Error("Pause incoming is not available.");
    const key = this.incomingKey(id);
    const project = this.teams.flatMap((t) => t.projects).find((p) => p.id === id);
    if (!key || !project) throw new Error("Unknown project.");
    if (typeof rawPaused !== "boolean") throw new Error("Choose whether to pause incoming.");
    if (rawPaused === true) {
      store.pause(key, (project.shares ?? []).map((s) => s.id));
    } else store.resume(key);
    this.deps.onIncomingPause?.(id, rawPaused === true);
    return this.changed();
  }

  // Areas: focus this computer's agents on one area (null clears it). Only the Manager's note changes: the area's folders and a
  // short brief. Nothing is sent anywhere and nothing is blocked.
  setAreaFocus(rawLocalProject: unknown, rawKey: unknown): TeamsView {
    const local = typeof rawLocalProject === "string" ? rawLocalProject.slice(0, 200) : "";
    if (!local) throw new Error("Unknown project.");
    if (typeof rawKey === "string" && rawKey) this.focus.set(local, rawKey.slice(0, 40));
    else this.focus.delete(local);
    return this.changed();
  }

  // Areas: a note, hand-off, status or "needs help" change by an editor. "stale": someone changed the area first.
  async updateAreaNotes(rawProject: unknown, rawKey: unknown, rawVersion: unknown, rawPatch: unknown): Promise<{ status: "updated" | "stale" | "not_found"; view: TeamsView }> {
    const id = this.uuid(rawProject, "shared project");
    if (typeof rawKey !== "string" || typeof rawVersion !== "number") throw new Error("Unknown area.");
    let status: "updated" | "stale" | "not_found";
    try {
      status = (await new AreasClient((fn, args) => this.call((api, token) => api.rpc(token, fn, args))).notes(id, { key: rawKey, version: rawVersion }, (rawPatch ?? {}) as NotesPatch)).status;
    } catch (error) {
      throw new Error(areaErrorText(error), { cause: error });
    }
    await this.refreshBriefs(id);
    return { status, view: this.view() };
  }

  // Areas: the owner approves a proposal and the areas are saved, all or none (the database checks the right again).
  async saveAreas(rawProject: unknown, rawAreas: unknown): Promise<TeamsView> {
    const id = this.uuid(rawProject, "shared project");
    const found = this.sharedProject(id);
    if (!found) throw new Error("Unknown shared project.");
    if (!found.team.isOwner && !found.project.canConfigureWorkspace) throw new Error(areaErrorText(new Error("not_area_admin")));
    if (!Array.isArray(rawAreas) || !rawAreas.length) throw new Error("There are no areas to save.");
    const areas = rawAreas.slice(0, 30).map((a: Record<string, unknown>): AreaInput => ({ key: String(a.key ?? ""), name: String(a.name ?? ""), purpose: String(a.purpose ?? ""), folders: Array.isArray(a.folders) ? a.folders.map(String) : [], position: Number(a.position ?? 0) || 0 }));
    try {
      await new AreasClient((fn, args) => this.call((api, token) => api.rpc(token, fn, args))).save(id, areas);
    } catch (error) {
      throw new Error(areaErrorText(error), { cause: error });
    }
    await this.refreshBriefs(id);
    return this.view();
  }

  currentUserId(): string | null {
    this.restore();
    return this.session?.user.id ?? null;
  }

  async branchOf(folder: string): Promise<string | null> {
    const read = await readCheckout(folder, this.deps.git);
    return read.ok ? read.facts.branch : null;
  }

  // Publishes or updates one run's brief. The server takes the author from the session.
  async publishBrief(b: { projectId: string; runId: string; seq: number; status: string; title: string; branch: string | null; paths: string[]; outcome: string | null }): Promise<{ applied: boolean; status: string; seq: number }> {
    try {
      const rows = await this.call((api, token) =>
        api.rpc<{ brief_id: string; status: string; seq: number; applied: boolean }[]>(token, "publish_run_brief", {
          p_project_id: b.projectId, p_run_id: b.runId, p_seq: b.seq, p_status: b.status, p_title: b.title, p_branch: b.branch, p_paths: b.paths, p_outcome: b.outcome,
        }),
      );
      const row = Array.isArray(rows) ? rows[0] : undefined;
      if (!row) throw new Error("The server did not confirm the brief.");
      return { applied: row.applied, status: row.status, seq: row.seq };
    } catch (error) {
      throw new Error(friendlyError(error), { cause: error });
    }
  }

  // ---- Phase 4: catch-up and teammate status --------------------------------------------------

  private projectInMyTeams(projectId: unknown): { teamId: string; projectId: string } {
    if (typeof projectId !== "string" || !UUID.test(projectId)) throw new Error("Unknown shared project.");
    const team = this.teams.find((t) => t.projects.some((p) => p.id === projectId));
    if (!team) throw new Error("Unknown shared project.");
    return { teamId: team.id, projectId };
  }

  // Teammates' briefs this account has not seen at their current revision. Never throws: an
  // unreachable server is reported, so the app can try again on reconnect.
  async catchUp(projectId: unknown): Promise<FetchResult<CatchUpItem>> {
    try {
      const { projectId: id } = this.projectInMyTeams(projectId);
      const rows = await this.call((api, token) => api.rpc<CatchUpRow[]>(token, "team_catch_up", { p_project_id: id }));
      return { ok: true, items: (Array.isArray(rows) ? rows : []).map(catchUpItem), at: this.now() };
    } catch (error) {
      return { ok: false, problem: friendlyError(error) };
    }
  }

  // Records which revisions were shown. Called only after the catch-up is in the chat.
  async markSeen(projectId: unknown, rawItems: unknown): Promise<boolean> {
    const { projectId: id } = this.projectInMyTeams(projectId);
    if (!Array.isArray(rawItems) || rawItems.length > 100) throw new Error("Invalid items.");
    const items = rawItems.map((i: unknown) => {
      const v = (i ?? {}) as Record<string, unknown>;
      if (typeof v.id !== "string" || !UUID.test(v.id) || !Number.isInteger(v.seq) || (v.seq as number) < 1) throw new Error("Invalid items.");
      return { id: v.id, seq: v.seq as number };
    });
    if (!items.length) return true;
    try {
      await this.call((api, token) => api.rpc(token, "mark_briefs_seen", { p_project_id: id, p_items: items }));
      return true;
    } catch {
      return false;
    }
  }

  // One teammate's current briefs in a project: active ones, and runs finished in the last 7 days.
  async teammateWork(projectId: unknown, userId: unknown): Promise<FetchResult<CatchUpItem>> {
    const { teamId, projectId: id } = this.projectInMyTeams(projectId);
    const team = this.teams.find((t) => t.id === teamId)!;
    if (typeof userId !== "string" || !team.members.some((m) => m.userId === userId)) throw new Error("Unknown teammate.");
    const since = new Date(this.now() - 7 * 24 * 3600_000).toISOString();
    try {
      const rows = await this.call((api, token) =>
        api.select<BriefRow & { outcome: string | null; seq: number; finished_at: string | null }>(
          token,
          "work_briefs",
          `select=${BRIEF_COLUMNS},outcome,seq,finished_at&project_id=eq.${id}&author_id=eq.${userId}&or=(status.in.(in_progress,blocked),finished_at.gte.${encodeURIComponent(since)})&order=updated_at.desc&limit=10`,
        ),
      );
      return {
        ok: true,
        at: this.now(),
        items: rows.map((b) => ({ ...briefView(b), outcome: b.outcome, seq: b.seq, seenSeq: null, finishedAt: b.finished_at })),
      };
    } catch (error) {
      return { ok: false, problem: friendlyError(error) };
    }
  }

  // The loggbok: what one person in a shared project has done, newest first. Short summaries with
  // their outcome and when; the last 30 days, at most 40 runs. Never prompts, chat or file contents.
  async logbook(projectId: unknown, userId: unknown): Promise<FetchResult<CatchUpItem>> {
    const { teamId, projectId: id } = this.projectInMyTeams(projectId);
    const team = this.teams.find((t) => t.id === teamId)!;
    if (typeof userId !== "string" || !team.members.some((m) => m.userId === userId)) throw new Error("Unknown teammate.");
    const since = new Date(this.now() - 30 * 24 * 3600_000).toISOString();
    try {
      const rows = await this.call((api, token) =>
        api.select<BriefRow & { outcome: string | null; seq: number; finished_at: string | null }>(
          token,
          "work_briefs",
          `select=${BRIEF_COLUMNS},outcome,seq,finished_at&project_id=eq.${id}&author_id=eq.${userId}&updated_at=gte.${encodeURIComponent(since)}&order=updated_at.desc&limit=40`,
        ),
      );
      return { ok: true, at: this.now(), items: rows.map((b) => ({ ...briefView(b), outcome: b.outcome, seq: b.seq, seenSeq: null, finishedAt: b.finished_at })) };
    } catch (error) {
      return { ok: false, problem: friendlyError(error) };
    }
  }

  // Lets the view show this computer's brief sync state as it changes.
  notifyLocalBriefs(): void {
    if (this.session) this.changed();
  }

  setMyStatus(status: MyStatus): void {
    if (status.state === this.myStatus.state && status.manual === this.myStatus.manual) return;
    this.myStatus = { ...status };
    this.changed();
  }

  // Friends' online status from the presence hub.
  setFriendsPresence(presence: FriendsPresence): void {
    if (JSON.stringify(presence) === JSON.stringify(this.friendsPresence)) return;
    this.friendsPresence = presence;
    this.changed();
  }

  setPresence(snapshot: PresenceSnapshot): void {
    this.presence = snapshot;
    this.changed();
  }

  // A valid access token for the Realtime connection, refreshed when needed; null when signed out.
  async accessToken(): Promise<string | null> {
    this.restore();
    if (!this.session || !this.configured()) return null;
    try {
      return await this.token();
    } catch {
      return null;
    }
  }

  // ---- Sign-in ------------------------------------------------------------------------------

  // Sends a one-time code. "sign_in" (the default) never creates an account; "register" creates one
  // with the display name in its profile. The account screens use register / signInWithPassword /
  // requestPasswordReset; this code-only way stays for resending and for accounts made before passwords.
  async sendCode(raw: unknown, rawOptions?: unknown): Promise<TeamsView> {
    const email = this.cleanEmail(raw);
    const o = (rawOptions ?? {}) as Record<string, unknown>;
    const mode: CodeMode = o.mode === "register" ? "register" : "sign_in";
    // A resend for the same new account keeps the username given the first time.
    const given = typeof o.username === "string" ? o.username.trim().replace(/^@/, "").toLowerCase() : "";
    const username = given || (mode === "register" && email === this.pendingEmail ? (this.pendingUsername ?? "") : "");
    if (mode === "register" && !USERNAME.test(username)) throw new Error(MESSAGES.invalid_username);
    this.checkCooldown(email);
    if (mode === "register") await this.checkUsernameFree(username);
    try {
      await this.api().sendCode(email, { createUser: mode === "register", ...(mode === "register" ? { displayName: username, username } : {}) });
      this.serverProblem = null;
    } catch (error) {
      this.emailFailed(error, email);
    }
    return this.codeSent(email, mode, mode === "register" ? username : null);
  }

  // Creates an account with a password. Supabase emails a code that confirms the address; the
  // account is signed in when that code is entered (verifyCode). The password goes straight to
  // Supabase and is not kept.
  async register(rawEmail: unknown, rawUsername: unknown, password: unknown, confirm: unknown): Promise<TeamsView> {
    const email = this.cleanEmail(rawEmail);
    const username = typeof rawUsername === "string" ? rawUsername.trim().replace(/^@/, "").toLowerCase() : "";
    if (!USERNAME.test(username)) throw new Error(MESSAGES.invalid_username);
    const problem = passwordProblem(password, confirm);
    if (problem) throw new Error(problem);
    this.checkCooldown(email);
    await this.checkUsernameFree(username);
    let session: AuthSession | null;
    try {
      session = await this.api().signUp(email, password as string, { display_name: username, username });
      this.serverProblem = null;
    } catch (error) {
      if (error instanceof SupabaseError && error.code === "weak_password") throw new Error(weakPasswordText(error.message), { cause: error });
      this.emailFailed(error, email);
    }
    // "Confirm email" off on the server: the account is signed in at once (kept, as before).
    if (session) return this.signedIn(session, username, true);
    return this.codeSent(email, "register", username);
  }

  // Sign-in with Google, step 1: where to send the window. The verifier stays in this window (oauth.ts).
  async startOAuth(provider: unknown): Promise<{ url: string }> {
    const oauth = this.deps.oauth;
    const c = this.deps.config();
    if (!oauth || !c.ok || !isOAuthProvider(provider) || !oauth.providers.includes(provider)) throw new Error("Sign-in with Google is not available here. Sign in with your email instead.");
    const verifier = newVerifier();
    oauth.store.save({ verifier, at: this.now() });
    this.oauthProblem = null;
    return { url: authorizeUrl(c.config.url, provider, oauth.redirectTo(), await challengeOf(verifier)) };
  }

  // Step 2, when the window comes back: the code is exchanged only with the verifier this window kept, within
  // OAUTH_TTL_MS. Google confirmed the address itself, so no email code follows. A new account
  // then chooses its username, as after registering.
  async finishOAuth(back: OAuthReturn): Promise<TeamsView> {
    const pending = this.deps.oauth?.store.take() ?? null;
    if ("error" in back) {
      this.oauthProblem = /denied|cancel/i.test(back.error) ? "Sign-in with Google was cancelled. Nothing changed." : "Google sign-in did not finish. Try again, or sign in with your email.";
      return this.changed();
    }
    if (!pending || this.now() - pending.at > OAUTH_TTL_MS || pending.at > this.now() + 60_000) {
      this.oauthProblem = "That Google sign-in was not started in this window, or it took too long. Try again.";
      return this.changed();
    }
    let session: AuthSession;
    try {
      session = await this.api().exchangeCode(back.code, pending.verifier);
      this.serverProblem = null;
    } catch (error) {
      this.noteNetwork(error);
      this.oauthProblem = "Google sign-in did not finish. Try again, or sign in with your email.";
      return this.changed();
    }
    this.oauthProblem = null;
    return this.signedIn(session, null, true);
  }

  // Signs in with email and password. No email code follows (Philip, 18 December 2026): Supabase gives a valid session
  // for the password itself, so a code after it was a step in the app only, not a check on the server
  // (docs/auth-sakerhet.md). An address that was never confirmed still gets its confirmation code.
  async signInWithPassword(rawEmail: unknown, password: unknown, options: { keep?: boolean } = {}): Promise<TeamsView> {
    const email = this.cleanEmail(rawEmail);
    if (typeof password !== "string" || !password) throw new Error("Enter your password.");
    this.checkCooldown(email);
    let checked: AuthSession;
    try {
      checked = await this.api().signInWithPassword(email, password);
      this.serverProblem = null;
    } catch (error) {
      this.noteNetwork(error);
      // An account whose address was never confirmed gets the confirmation code again.
      if (error instanceof SupabaseError && error.code === "email_not_confirmed") {
        try {
          await this.api().resendSignupCode(email);
        } catch (again) {
          this.emailFailed(again, email);
        }
        return this.codeSent(email, "register", null);
      }
      this.authFailed(error);
    }
    return this.signedIn(checked, null, options.keep !== false);
  }

  // "Forgot password?" (and accounts made before passwords): emails a code; after it, the account
  // chooses a new password (setPassword). Supabase says nothing about whether the address has an account.
  async requestPasswordReset(rawEmail: unknown): Promise<TeamsView> {
    const email = this.cleanEmail(rawEmail);
    this.checkCooldown(email);
    try {
      await this.api().sendPasswordReset(email);
      this.serverProblem = null;
    } catch (error) {
      this.emailFailed(error, email);
    }
    return this.codeSent(email, "recovery", null);
  }

  // "Send a new code" for the code being waited for.
  async resendCode(): Promise<TeamsView> {
    const email = this.pendingEmail;
    if (!email || !this.pendingMode) throw new Error("Ask for a code first.");
    const mode = this.pendingMode;
    this.checkCooldown(email);
    try {
      if (mode === "register") await this.api().resendSignupCode(email);
      else if (mode === "recovery") await this.api().sendPasswordReset(email);
      else await this.api().sendCode(email, { createUser: false });
      this.serverProblem = null;
    } catch (error) {
      this.emailFailed(error, email);
    }
    return this.codeSent(email, mode, this.pendingUsername);
  }

  // Enters the emailed code. keep ("Keep me logged in", default on): the session is saved on this
  // computer and the next start signs in directly; off: it lasts until the app quits.
  async verifyCode(raw: unknown, rawOptions?: unknown): Promise<TeamsView> {
    const code = typeof raw === "string" ? raw.replace(/\s+/g, "") : "";
    if (!this.pendingEmail || !this.pendingMode) throw new Error("Ask for a code first.");
    if (!/^\d{6,10}$/.test(code)) throw new Error("Enter the code from the email (only digits).");
    const keep = (rawOptions as { keep?: unknown } | undefined)?.keep !== false;
    const mode = this.pendingMode;
    let session: AuthSession;
    try {
      session = await this.api().verifyCode(this.pendingEmail, code, mode === "recovery" ? "recovery" : "email");
    } catch (error) {
      this.authFailed(error);
    }
    const wanted = mode === "register" ? this.pendingUsername : null;
    const view = await this.signedIn(session, wanted, keep);
    if (mode === "recovery") {
      this.needsPassword = true;
      return this.changed();
    }
    return view;
  }

  // The new password after a reset code.
  async setPassword(password: unknown, confirm: unknown): Promise<TeamsView> {
    this.restore();
    if (!this.session) throw new Error(MESSAGES.not_signed_in);
    const problem = passwordProblem(password, confirm);
    if (problem) throw new Error(problem);
    try {
      await this.call((api, token) => api.setPassword(token, password as string));
    } catch (error) {
      this.noteNetwork(error);
      if (error instanceof SupabaseError && error.code === "weak_password") throw new Error(weakPasswordText(error.message), { cause: error });
      throw new Error(friendlyError(error), { cause: error });
    }
    this.needsPassword = false;
    return this.changed();
  }

  private cleanEmail(raw: unknown): string {
    const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (!EMAIL.test(email) || email.length > 254) throw new Error(MESSAGES.invalid_email);
    return email;
  }

  private checkCooldown(email: string): void {
    if (email === this.pendingEmail && this.resendAt > this.now()) {
      throw new Error(`You can ask for a new code in ${Math.ceil((this.resendAt - this.now()) / 1000)} seconds.`);
    }
  }

  private async checkUsernameFree(username: string): Promise<void> {
    let free: unknown;
    try {
      free = await this.api().rpc<boolean>(null, "username_available", { p_username: username });
    } catch (error) {
      this.authFailed(error);
    }
    if (free !== true) throw new Error(MESSAGES.username_taken);
  }

  // A failed email request: Supabase's own wait ("…only request this after 42 seconds") becomes the cooldown.
  private emailFailed(error: unknown, email: string): never {
    this.noteNetwork(error);
    const busy = busyNotice(error);
    if (busy) this.resendAt = this.now() + busy.seconds * 1000;
    if (error instanceof SupabaseError && (error.code === "otp_disabled" || /signups not allowed/i.test(error.message))) {
      throw new Error(`There is no Orqestra account for ${email}. Choose Register to make one.`, { cause: error });
    }
    throw new Error(busy ? busy.message : friendlyError(error), { cause: error });
  }

  // A refused sign-in or code check: a limit for volume says when the screen retries, anything else is plain.
  private authFailed(error: unknown): never {
    this.noteNetwork(error);
    throw new Error(busyNotice(error)?.message ?? friendlyError(error), { cause: error });
  }

  private codeSent(email: string, mode: CodeMode, username: string | null): TeamsView {
    this.pendingEmail = email;
    this.pendingMode = mode;
    this.pendingUsername = mode === "register" ? username : null;
    this.resendAt = this.now() + RESEND_COOLDOWN_MS;
    return this.changed();
  }

  // A new session from a code (or a sign-up without confirmation): another account's data leaves
  // the view, the session is kept or not, and a new account gets the username it registered with.
  private async signedIn(session: AuthSession, wanted: string | null, keep: boolean): Promise<TeamsView> {
    this.resetAccountData();
    this.teams = [];
    this.presence = {};
    this.friendsPresence = { connection: "off", online: [], statuses: {}, problem: null };
    this.briefsAt = {};
    this.chat = {};
    this.checklist = {};
    this.loadProblem = null;
    this.createdInvites.clear();
    this.needsPassword = false;
    this.keepSignedIn = keep && this.deps.sessions.canPersist();
    // A session from before (another account, or one not kept) must not be read back later.
    this.restored = true;
    if (!this.keepSignedIn) this.deps.sessions.clear();
    this.setSession(session);
    this.pendingEmail = null;
    this.pendingMode = null;
    this.pendingUsername = null;
    this.resendAt = 0;
    this.sessionEnded = null;
    // An account that already had a username keeps it; if the name was taken in the meantime, the
    // app asks for another.
    if (wanted) {
      try {
        const rows = await this.call((api, token) => api.select<{ username: string }>(token, "profiles", `select=username&user_id=eq.${session.user.id}`));
        if (!rows.length) await this.call((api, token) => api.rpc<string>(token, "set_username", { p_username: wanted }));
      } catch {
        /* needsUsername makes the app ask */
      }
    }
    await this.load();
    this.resumeJoins("sign_in");
    return this.changed();
  }

  cancelCode(): TeamsView {
    this.pendingEmail = null;
    this.pendingMode = null;
    this.pendingUsername = null;
    this.resendAt = 0;
    return this.changed();
  }

  // Signs out: the saved session leaves this computer at once, and the session is ended on the
  // server (with a fresh token, so an expired one does not leave it alive there).
  async signOut(): Promise<TeamsView> {
    this.restore();
    const s = this.session;
    this.clearSession();
    this.sessionEnded = null;
    this.needsPassword = false;
    if (s) {
      // Best effort: offline or already ended, the local session is gone either way.
      try {
        const access = s.expiresAt - REFRESH_MARGIN_MS > this.now() ? s.accessToken : (await this.api().refresh(s.refreshToken)).accessToken;
        await this.api().signOut(access);
      } catch {
        /* offline or already ended */
      }
    }
    return this.changed();
  }

  private setSession(session: AuthSession): void {
    this.session = session;
    const config = this.configured();
    if (!config || !this.keepSignedIn) return;
    try {
      this.deps.sessions.save(config.url, session);
    } catch {
      /* not written this time; the next refresh writes it again */
    }
  }

  private clearSession(): void {
    this.restored = true;
    this.stopSyncs();
    this.workLog?.forget();
    this.lifecycle.forget();
    this.deletionsFor = null;
    this.offers = [];
    this.session = null;
    this.teams = [];
    this.loadProblem = null;
    this.presence = {};
    this.friendsPresence = { connection: "off", online: [], statuses: {}, problem: null };
    this.briefsAt = {};
    this.avatars = {};
    this.avatarKey = "";
    this.avatarsAt = 0;
    this.chat = {};
    this.checklist = {};
    this.createdInvites.clear();
    this.resetAccountData();
    this.deps.sessions.clear();
  }

  // Profile pictures of me, my friends and my teammates. Read again when the group of people changes
  // and every five minutes; an older server without pictures just gives none.
  async refreshAvatars(force = false): Promise<void> {
    const me = this.session?.user.id;
    if (!me) return;
    const ids = [...new Set([me, ...this.friends.filter((f) => f.state === "friend").map((f) => f.userId), ...this.teams.flatMap((t) => t.members.map((m) => m.userId))])].sort();
    const key = ids.join(",");
    if (!force && key === this.avatarKey && this.now() - this.avatarsAt < 300_000) return;
    this.avatarKey = key;
    this.avatarsAt = this.now();
    try {
      const found: Record<string, string> = {};
      for (let i = 0; i < ids.length; i += 50) {
        const chunk = ids.slice(i, i + 50);
        const rows = await this.call((api, token) => api.rpc<{ user_id: string; avatar: string }[]>(token, "get_avatars", { p_user_ids: chunk }));
        for (const r of Array.isArray(rows) ? rows : []) if (typeof r.user_id === "string" && validAvatar(r.avatar)) found[r.user_id] = r.avatar;
      }
      if (this.session?.user.id !== me) return;
      if (JSON.stringify(found) !== JSON.stringify(this.avatars)) {
        this.avatars = found;
        this.changed();
      }
    } catch {
      /* no pictures from this server (yet): initials are shown */
    }
  }

  // My own picture, from the window: a small JPEG, or null to remove it.
  async setMyAvatar(raw: unknown): Promise<TeamsView> {
    const value = raw === null ? null : validAvatar(raw) ? raw : undefined;
    if (value === undefined) throw new Error("Choose a smaller picture.");
    try {
      await this.call((api, token) => api.rpc(token, "set_my_avatar", { p_avatar: value }));
    } catch (error) {
      if (missingFunction(error)) throw new Error(AVATARS_MISSING, { cause: error });
      throw new Error(friendlyError(error), { cause: error });
    }
    await this.refreshAvatars(true);
    return this.view();
  }

  private resetAccountData(): void {
    this.username = null;
    this.profileLoaded = false;
    this.friends = [];
    this.teamInvites = [];
    this.projectInvites = [];
    this.notes = [];
    this.shareLastActive = false;
    this.touchedAt = 0;
  }

  // Remembers that the server could not be reached (shown until a request succeeds again).
  private noteNetwork(error: unknown): void {
    if (error instanceof SupabaseError && (error.code === "network" || error.status >= 500)) this.serverProblem = SERVER_DOWN;
  }

  private async token(force = false): Promise<string> {
    this.restore();
    const s = this.session;
    if (!s) throw new Error(MESSAGES.not_signed_in);
    if (!force && s.expiresAt - REFRESH_MARGIN_MS > this.now()) return s.accessToken;
    if (!this.refreshing) {
      this.refreshing = this.api()
        .refresh(s.refreshToken)
        .then((next) => {
          // The web app's cookie can hold another account's session (signed in in another tab): never switch
          // accounts silently, end this one instead.
          if (next.user.id !== s.user.id) throw new SupabaseError("Signed in as another account.", 401, "session_not_found");
          const kept = next.user.displayName ? next : { ...next, user: { ...next.user, displayName: s.user.displayName } };
          this.setSession(kept);
          return kept;
        })
        .catch((error: unknown) => {
          // A refused refresh token means the session is over; a network problem, a rate limit or a
          // timeout does not.
          if (sessionRefused(error)) {
            this.clearSession();
            this.sessionEnded = "Your Orqestra session has ended. Sign in again to use your account and Teams.";
            this.changed();
            throw new Error("Your Orqestra session has ended. Sign in again.", { cause: error });
          }
          throw error;
        })
        .finally(() => {
          this.refreshing = null;
        });
    }
    return (await this.refreshing).accessToken;
  }

  // Runs a request with a valid token; an expired-token answer refreshes once and retries.
  private async call<T>(fn: (api: SupabaseApi, token: string) => Promise<T>): Promise<T> {
    const api = this.api();
    try {
      return await fn(api, await this.token());
    } catch (error) {
      if (error instanceof SupabaseError && error.status === 401) return fn(api, await this.token(true));
      throw error;
    }
  }

  private userId(): string {
    if (!this.session) throw new Error(MESSAGES.not_signed_in);
    return this.session.user.id;
  }

  // ---- Teams --------------------------------------------------------------------------------

  async refresh(): Promise<TeamsView> {
    this.restore();
    if (!this.configured()) return this.changed();
    if (this.session) {
      await this.load();
      this.resumeJoins("sign_in");
      // The safety net also reads each shared project's work log: the server caps announcements per minute, so an
      // entry whose announcement was not sent still reaches teammates here, at the latest.
      const log = this.workLog;
      if (log) for (const team of this.teams) for (const project of team.projects) void log.catchUp(project.id).catch(() => undefined);
    } else await this.checkServer();
    return this.changed();
  }

  // Asks the server whether it answers, so a signed-out window can say "offline" instead of
  // showing a sign-in form that cannot work.
  private async checkServer(): Promise<void> {
    try {
      await this.api().health();
      this.serverProblem = null;
    } catch (error) {
      if (error instanceof SupabaseError && (error.code === "network" || error.status >= 500)) this.serverProblem = SERVER_DOWN;
      else this.serverProblem = null;
    }
  }

  // The username, friends and team invitations. Called with every full load, and on its own more
  // often, so requests and invitations show up without a restart.
  private async loadSocial(): Promise<void> {
    const me = this.userId();
    const [profile, friends, invites, projectInvites, notes, share, offers] = await Promise.all([
      this.call((api, token) => api.select<{ username: string }>(token, "profiles", `select=username&user_id=eq.${me}`)),
      this.call((api, token) => api.rpc<FriendRow[]>(token, "list_friends", {})),
      this.call((api, token) => api.rpc<TeamInviteRow[]>(token, "list_team_invites", {})),
      this.call((api, token) => api.rpc<ProjectInviteRow[]>(token, "list_project_invites", {})).catch((error: unknown) => {
        if (missingFunction(error)) return [] as ProjectInviteRow[];
        throw error;
      }),
      // Notes and the last-active choice come from a newer server; an older one has neither.
      this.call((api, token) => api.select<NoteRow>(token, "project_notes", "select=id,project_id,sender_id,recipient_id,body,created_at,read_at&order=created_at.desc&limit=200")).catch(() => [] as NoteRow[]),
      this.call((api, token) => api.select<{ share_last_active?: boolean }>(token, "profiles", `select=share_last_active&user_id=eq.${me}`)).catch(() => [] as { share_last_active?: boolean }[]),
      // Asked for once more only of a server that has it.
      this.offersMissing ? [] : this.call((api, token) => api.rpc<unknown>(token, "list_ownership_offers", {})).catch((error: unknown) => {
        if (missingFunction(error)) this.offersMissing = true;
        return [];
      }),
    ]);
    if (this.session?.user.id !== me) return;
    this.username = profile[0]?.username ?? null;
    this.profileLoaded = true;
    this.friends = (Array.isArray(friends) ? friends : [])
      .filter((f) => ["friend", "incoming", "outgoing"].includes(f.state))
      .map((f) => ({ requestId: f.request_id, userId: f.user_id, username: f.username, displayName: cleanDisplayName(f.display_name), state: f.state as FriendView["state"], lastActive: f.state === "friend" && typeof f.last_active === "string" ? f.last_active : null }));
    this.notes = (Array.isArray(notes) ? notes : []).map((n) => ({ id: n.id, projectId: n.project_id, senderId: n.sender_id, recipientId: n.recipient_id, body: n.body, createdAt: n.created_at, readAt: n.read_at ?? null }));
    this.shareLastActive = Array.isArray(share) && share[0]?.share_last_active === true;
    this.offers = ownershipOffers(offers);
    void this.refreshAvatars();
    this.teamInvites = (Array.isArray(invites) ? invites : [])
      .filter((i) => i.direction === "incoming" || i.direction === "outgoing")
      .map((i) => ({ id: i.invite_id, teamId: i.team_id, teamName: i.team_name, userId: i.user_id, username: i.username, direction: i.direction as TeamInviteView["direction"] }));
    this.projectInvites = (Array.isArray(projectInvites) ? projectInvites : [])
      .filter((i) => i.direction === "incoming" || i.direction === "outgoing")
      .map((i) => ({
        id: i.invite_id, projectId: i.project_id, teamId: i.team_id, projectName: i.project_name,
        repo: i.repo_owner && i.repo_name ? { owner: i.repo_owner, name: i.repo_name } : null,
        userId: i.user_id, username: i.username, displayName: cleanDisplayName(i.display_name), direction: i.direction as ProjectInviteView["direction"],
      }));
  }

  // Re-reads friends and invitations only, and tells the window only when something changed.
  async refreshSocial(): Promise<void> {
    if (!this.session || !this.configured()) return;
    const before = JSON.stringify([this.username, this.friends, this.teamInvites, this.projectInvites, this.notes, this.shareLastActive, this.offers]);
    const invitesBefore = JSON.stringify(this.projectInvites.map((i) => i.id));
    const offersBefore = JSON.stringify(this.offers);
    try {
      await this.loadSocial();
      this.serverProblem = null;
    } catch (error) {
      this.noteNetwork(error);
    }
    // An invitation that was answered may have added someone to a project, and an answered offer moved one: read the teams again.
    if (JSON.stringify(this.projectInvites.map((i) => i.id)) !== invitesBefore || JSON.stringify(this.offers) !== offersBefore) await this.load();
    if (JSON.stringify([this.username, this.friends, this.teamInvites, this.projectInvites, this.notes, this.shareLastActive, this.offers]) !== before) this.changed();
  }

  private async load(): Promise<void> {
    try {
      const query = (extra: string) => `select=id,name,owner_id,team_members(user_id,username,role),shared_projects(id,name,repo_owner,repo_name,repo_key${extra})&order=created_at.asc`;
      let rows: TeamRow[];
      try {
        rows = await this.call((api, token) => api.select<TeamRow>(token, "teams", query(this.branchColumns ? ",default_branch,created_by" : ",created_by")));
      } catch (error) {
        // A server without the shared-tree update: no default_branch column yet ("main" is used).
        if (!(this.branchColumns && error instanceof SupabaseError && (error.code === "42703" || error.code === "PGRST100" || /default_branch/.test(error.message)))) throw error;
        this.branchColumns = false;
        rows = await this.call((api, token) => api.select<TeamRow>(token, "teams", query(",created_by")));
      }
      const me = this.userId();
      const owned = rows.filter((t) => t.owner_id === me).map((t) => t.id);
      const invites = owned.length ? await this.fetchInvites(owned) : [];
      const projectIds = rows.flatMap((t) => t.shared_projects.map((p) => p.id));
      const briefs = await this.fetchBriefs(projectIds);
      const reservations = await this.fetchReservations(projectIds);
      const registry = await this.fetchRegistry(projectIds);
      const workspaces = await this.fetchWorkspaces(projectIds);
      const configs = await this.fetchConfigs(projectIds);
      const sharedTasks = await this.fetchSharedTasks(projectIds);
      const areas = await this.fetchAreas(projectIds);
      const shares = await this.fetchShares(projectIds);
      const admins = await this.fetchWorkspaceAdmins(projectIds);
      const now = this.now();
      await this.loadSocial();
      this.teams = await Promise.all(
        rows.map(async (t) => ({
          id: t.id,
          name: t.name,
          isOwner: t.owner_id === me,
          members: t.team_members
            .map((m) => ({ userId: m.user_id, name: m.username ?? (m.user_id === me ? (this.username ?? "you") : "teammate"), role: m.role, isYou: m.user_id === me }))
            .sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === "owner" ? -1 : 1)),
          invites: invites.filter((i) => i.team_id === t.id).map((i) => ({ id: i.id, email: i.email, expiresAt: i.expires_at, state: inviteState(i, now), kind: i.project_id ? ("link" as const) : ("email" as const), projectId: i.project_id ?? null, uses: i.uses ?? (i.redeemed_at ? 1 : 0), maxUses: i.max_uses ?? 1 })),
          projects: await Promise.all(
            t.shared_projects.map(async (p) => ({ id: p.id, name: p.name, repo: p.repo_owner && p.repo_name && p.repo_key ? { owner: p.repo_owner, name: p.repo_name, key: p.repo_key } : null,
              branch: p.default_branch ?? "main", repoUrl: p.repo_owner && p.repo_name ? `https://github.com/${p.repo_owner}/${p.repo_name}.git` : null, createdBy: p.created_by ?? null, link: await this.linkView(p.id, p.repo_key),
              briefs: briefs.filter((b) => b.project_id === p.id).map(briefView),
              reservations: reservations.filter((r) => r.project_id === p.id).map(reservationView),
              registry: registry.filter((r) => r.project_id === p.id).map(registryView),
              workspace: workspaces.get(p.id) ?? null,
              config: configs.get(p.id) ?? null,
              sharedTasks: sharedTasks.get(p.id) ?? null,
              areas: areas.get(p.id) ?? [],
              shares: shares.get(p.id) ?? [],
              workspaceAdmins: admins.get(p.id) ?? [],
              canConfigureWorkspace: t.owner_id === me || ((admins.get(p.id) ?? []).includes(me) && t.team_members.some((m) => m.user_id === me && m.role === "member") && !(workspaces.get(p.id)?.revoked ?? []).includes(me)),
            })),
          ),
        })),
      );
      this.loadProblem = null;
      this.serverProblem = null;
      await this.refreshChat();
      await this.refreshChecklist();
      await this.refreshTrees();
      void this.refreshAvatars();
      this.ensureSyncs();
      // A deletion this app was closed in the middle of goes on: looked for once per sign-in, then followed until it is finished.
      if (this.deletionsFor !== me) {
        this.deletionsFor = me;
        this.lifecycle.schedule(3_000);
      }
    } catch (error) {
      if (!this.session) return;
      this.noteNetwork(error);
      this.loadProblem = friendlyError(error);
    }
  }

  private myLinks(): CheckoutLink[] {
    const config = this.configured();
    if (!config || !this.session) return [];
    const me = this.session.user.id;
    return this.deps.links.all().filter((l) => l.userId === me && l.server === config.url);
  }

  // Checks a saved link against the folder as it is now.
  private async linkView(sharedProjectId: string, repoKey: string | null): Promise<LinkView | null> {
    const link = this.myLinks().find((l) => l.sharedProjectId === sharedProjectId);
    if (!link) return null;
    // Shared without a folder, or a remote workspace's copy: there is no Git checkout to check.
    if (!link.path || !repoKey || this.isMirror(link.path)) return { localProjectId: link.localProjectId, path: "", branch: null, state: "linked", problem: null };
    const read = await readCheckout(link.path, this.deps.git);
    if (!read.ok) {
      const missing = /not a Git checkout/.test(read.problem);
      return { localProjectId: link.localProjectId, path: link.path, branch: null, state: missing ? "missing" : "unreadable", problem: missing ? "The linked folder is gone or is no longer a Git checkout. Link the checkout again." : read.problem };
    }
    const match = remoteMatching(read.facts.remotes, repoKey);
    return {
      localProjectId: link.localProjectId,
      path: link.path,
      branch: read.facts.branch,
      state: match ? "linked" : "mismatch",
      problem: match ? null : `The folder no longer has a remote for ${repoKey}. Fix the remote or link another checkout.`,
    };
  }

  async createTeam(raw: unknown): Promise<TeamsView> {
    const name = typeof raw === "string" ? raw.trim() : "";
    if (name.length < 1 || name.length > 80) throw new Error(MESSAGES.invalid_team_name);
    try {
      await this.call((api, token) => api.rpc<string>(token, "create_team", { p_name: name }));
    } catch (error) {
      throw new Error(friendlyError(error), { cause: error });
    }
    await this.load();
    return this.changed();
  }

  private team(teamId: unknown): TeamView {
    if (typeof teamId !== "string" || !UUID.test(teamId)) throw new Error("Unknown team.");
    const team = this.teams.find((t) => t.id === teamId);
    if (!team) throw new Error("Unknown team.");
    return team;
  }

  async createInvite(teamId: unknown, rawEmail: unknown): Promise<{ invite: CreatedInvite; view: TeamsView }> {
    const team = this.team(teamId);
    const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
    if (!EMAIL.test(email) || email.length > 254) throw new Error(MESSAGES.invalid_email);
    let rows: { invitation_id: string; code: string; email: string; expires_at: string }[];
    try {
      rows = await this.call((api, token) => api.rpc(token, "create_invitation", { p_team_id: team.id, p_email: email }));
    } catch (error) {
      throw new Error(friendlyError(error), { cause: error });
    }
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row || typeof row.code !== "string") throw new Error("The server did not return an invite code.");
    const expires = new Date(row.expires_at);
    const invite: CreatedInvite = {
      id: row.invitation_id,
      teamId: team.id,
      teamName: team.name,
      email: row.email,
      code: row.code,
      expiresAt: row.expires_at,
      shareText: `You are invited to the Orqestra team "${team.name}".\nSign in to Teams in Orqestra as ${row.email}, choose "Join a team" and enter this code:\n\n${row.code}\n\nThe code works once and expires ${expires.toUTCString()}.`,
    };
    this.createdInvites.set(invite.id, invite);
    await this.load();
    return { invite, view: this.changed() };
  }

  // The owner's invitations. A server that has not got the link columns yet (its migration is not applied) is asked again without them.
  private inviteColumns = true;
  private async fetchInvites(owned: string[]): Promise<InviteRow[]> {
    const query = (extra: string) => `select=id,team_id,email,expires_at,redeemed_at,revoked_at${extra}&team_id=in.(${owned.join(",")})&order=created_at.desc&limit=200`;
    if (this.inviteColumns) {
      try {
        return await this.call((api, token) => api.select<InviteRow>(token, "team_invitations", query(",project_id,max_uses,uses")));
      } catch (error) {
        if (!(error instanceof SupabaseError && error.status === 400 && (error.code === "42703" || /project_id|max_uses/.test(error.message)))) throw error;
        this.inviteColumns = false;
      }
    }
    return this.call((api, token) => api.select<InviteRow>(token, "team_invitations", query("")));
  }

  // Makes an invite link for one of my projects: shares it first if it is not shared yet (a team of its own, no repository,
  // as "Start a project together" does), then asks the server for a code. Returns the link once; only the server keeps its hash.
  async createInviteLink(raw: unknown): Promise<{ invite: CreatedInvite; view: TeamsView }> {
    const o = (raw ?? {}) as Record<string, unknown>;
    const maxUses = o.maxUses === undefined ? 1 : Number(o.maxUses);
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 10) throw new Error(LINK_MESSAGES.invalid_uses!);
    const localProjectId = this.localId(o.localProjectId);
    const shared = this.teams.flatMap((t) => t.projects.map((p) => ({ t, p }))).find((x) => x.p.link?.localProjectId === localProjectId);
    if (shared && !shared.t.isOwner) throw new Error(LINK_MESSAGES.project_not_found!);
    let projectId = shared?.p.id ?? "";
    let teamName = shared?.t.name ?? "";
    if (!shared) {
      const name = typeof o.name === "string" ? o.name.trim() : "";
      if (name.length < 1 || name.length > 80) throw new Error("Give the project a name of 1 to 80 characters.");
      // A server without the link migration cannot make the link, so the project is not shared for nothing.
      try {
        await this.call((api, token) => api.select<{ project_id: string | null }>(token, "team_invitations", "select=project_id&limit=1"));
      } catch (error) {
        if (error instanceof SupabaseError && error.status === 400 && (error.code === "42703" || /project_id/.test(error.message))) throw new Error(LINKS_MISSING, { cause: error });
        throw new Error(friendlyError(error), { cause: error });
      }
      try {
        const teamId = await this.call((api, token) => api.rpc<string>(token, "create_team", { p_name: name }));
        const row = await this.call((api, token) => api.insert<{ id: string }>(token, "shared_projects", { team_id: teamId, name, repo_owner: null, repo_name: null }, "id"));
        projectId = row.id;
        teamName = name;
        this.saveLink(localProjectId, projectId, teamId, "", "");
      } catch (error) {
        throw new Error(friendlyError(error), { cause: error });
      }
    }
    let rows: { invitation_id: string; code: string; project_id: string; expires_at: string; max_uses: number }[];
    try {
      rows = await this.call((api, token) => api.rpc(token, "create_invite_link", { p_project_id: projectId, p_valid_hours: 72, p_max_uses: maxUses }));
    } catch (error) {
      if (!shared) await this.load().catch(() => undefined);
      if (isMissingTable(error)) throw new Error(LINKS_MISSING, { cause: error });
      throw new Error(error instanceof SupabaseError && LINK_MESSAGES[error.message] ? LINK_MESSAGES[error.message]! : friendlyError(error), { cause: error });
    }
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row || typeof row.code !== "string") throw new Error("The server did not return an invite link.");
    const link = buildInviteLink(this.deps.inviteBase?.() ?? null, row.code);
    const invite: CreatedInvite = {
      id: row.invitation_id, teamId: this.teams.find((t) => t.projects.some((p) => p.id === projectId))?.id ?? "", teamName, email: "", code: row.code, expiresAt: row.expires_at, link, maxUses: row.max_uses,
      shareText: `${link ? `Join my project on Orqestra: ${link}\n\nOpen it in a browser, create an account or sign in, and you are in.` : `Join my project on Orqestra with this invite code: ${row.code}\n\nIn Orqestra choose "Join with an invite link" and enter it.`}\nIt works for ${row.max_uses === 1 ? "one person" : `${row.max_uses} people`} until ${new Date(row.expires_at).toUTCString()}.`,
    };
    this.createdInvites.set(invite.id, invite);
    await this.load();
    return { invite, view: this.changed() };
  }

  // The share text of an invite created in this session. Codes are not stored anywhere else.
  inviteText(inviteId: unknown): string {
    const invite = typeof inviteId === "string" ? this.createdInvites.get(inviteId) : undefined;
    if (!invite) throw new Error("That invite code is no longer available here. Create a new invite.");
    return invite.shareText;
  }

  async revokeInvite(inviteId: unknown): Promise<TeamsView> {
    if (typeof inviteId !== "string" || !UUID.test(inviteId)) throw new Error("Unknown invite.");
    try {
      await this.call((api, token) => api.rpc(token, "revoke_invitation", { p_invitation_id: inviteId }));
    } catch (error) {
      throw new Error(friendlyError(error), { cause: error });
    }
    this.createdInvites.delete(inviteId);
    await this.load();
    return this.changed();
  }

  async acceptInvite(raw: unknown): Promise<TeamsView> {
    const code = typeof raw === "string" ? raw.trim() : "";
    const hex = code.replace(/[^0-9A-Fa-f]/g, "");
    if (hex.length !== 24 || code.length > 60) throw new Error("An invite code has 24 letters and digits, like 1A2B3C-4D5E6F-7A8B9C-0D1E2F.");
    let teamId: string;
    try {
      teamId = await this.call((api, token) => api.rpc<string>(token, "redeem_invitation", { p_code: code }));
    } catch (error) {
      throw new Error(friendlyError(error), { cause: error });
    }
    await this.load();
    const view = this.changed();
    const projects = view.teams.find((team) => team.id === teamId)?.projects;
    // Link invitations are restricted to single-project teams. Do not guess from sync differences.
    return projects?.length === 1 ? { ...view, joinedProjectId: projects[0]!.id } : view;
  }

  // ---- Username and friends ------------------------------------------------------------------

  async setUsername(raw: unknown): Promise<TeamsView> {
    const name = typeof raw === "string" ? raw.trim().replace(/^@/, "").toLowerCase() : "";
    if (!USERNAME.test(name)) throw new Error(MESSAGES.invalid_username);
    try {
      const saved = await this.call((api, token) => api.rpc<string>(token, "set_username", { p_username: name }));
      this.username = typeof saved === "string" ? saved : name;
      this.profileLoaded = true;
    } catch (error) {
      throw new Error(friendlyError(error), { cause: error });
    }
    await this.load();
    return this.changed();
  }

  private async social<T>(fn: (api: SupabaseApi, token: string) => Promise<T>, own: Record<string, string> = {}): Promise<T> {
    let result: T;
    try {
      result = await this.call(fn);
    } catch (error) {
      this.noteNetwork(error);
      const message = error instanceof SupabaseError ? own[error.message] : undefined;
      throw new Error(message ?? friendlyError(error), { cause: error });
    }
    try {
      await this.loadSocial();
    } catch {
      /* shown on the next refresh */
    }
    return result;
  }

  private uuid(raw: unknown, what: string): string {
    if (typeof raw !== "string" || !UUID.test(raw)) throw new Error(`Unknown ${what}.`);
    return raw;
  }

  private friendName(raw: unknown): string {
    const name = typeof raw === "string" ? raw.trim().replace(/^@/, "").toLowerCase() : "";
    if (!USERNAME.test(name)) throw new Error("Enter the exact username: 3 to 24 lower-case letters, digits or _.");
    return name;
  }

  // Looks up the account with exactly this username (case does not matter). Shows its username and
  // display name, never an email address, and whether you are already friends or have a request
  // waiting. Nothing is sent.
  async findFriend(raw: unknown): Promise<FriendCandidate> {
    const name = this.friendName(raw);
    if (this.username && name === this.username) throw new Error(MESSAGES.cannot_friend_self);
    let rows: CandidateRow[];
    try {
      rows = await this.call((api, token) => api.rpc<CandidateRow[]>(token, "find_friend_candidate", { p_username: name }));
    } catch (error) {
      if (missingFunction(error)) {
        // An older server: what the app already knows, otherwise sending will tell.
        const known = this.friends.find((f) => f.username === name);
        return { userId: known?.userId ?? "", username: name, displayName: known?.displayName ?? null, relation: known ? (known.state === "friend" ? "friend" : known.state) : "none", requestId: known?.requestId ?? null };
      }
      this.noteNetwork(error);
      throw new Error(friendlyError(error), { cause: error });
    }
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) throw new Error(MESSAGES.user_not_found);
    const relation: FriendRelation = (["self", "none", "friend", "incoming", "outgoing"] as const).find((r) => r === row.relation) ?? "none";
    return { userId: row.user_id, username: row.username, displayName: cleanDisplayName(row.display_name), relation, requestId: row.request_id ?? null };
  }

  // Sends a friend request to the account with exactly this username. When a request between you
  // two already exists nothing new is made, and the outcome says why: you asked before, you are
  // friends, or they asked you first (then the app offers to accept their request).
  async sendFriendRequest(raw: unknown): Promise<{ status: "pending" | "accepted"; outcome: FriendSendOutcome; requestId: string | null; view: TeamsView }> {
    const name = this.friendName(raw);
    if (this.username && name === this.username) throw new Error(MESSAGES.cannot_friend_self);
    const rows = await this.social((api, token) => api.rpc<{ request_id: string; status: string; outcome?: string }[]>(token, "send_friend_request", { p_username: name }));
    const row = Array.isArray(rows) ? rows[0] : undefined;
    const status = row?.status === "accepted" ? "accepted" : "pending";
    const known: FriendSendOutcome[] = ["sent", "already_pending", "already_friends", "incoming_pending"];
    // An older server has no outcome and accepts a request back right away.
    const outcome = known.find((o) => o === row?.outcome) ?? (status === "accepted" ? "accepted" : "sent");
    return { status, outcome, requestId: row?.request_id ?? null, view: this.changed() };
  }

  async respondFriend(requestId: unknown, accept: unknown): Promise<TeamsView> {
    const id = this.uuid(requestId, "friend request");
    await this.social((api, token) => api.rpc<string>(token, "respond_friend_request", { p_request_id: id, p_accept: accept === true }));
    return this.changed();
  }

  // Withdraws a request you sent that is still waiting. If it was accepted a moment earlier, the
  // friendship stays and the result says so.
  async cancelFriendRequest(userId: unknown): Promise<{ result: "cancelled" | "accepted" | "gone"; view: TeamsView }> {
    const id = this.uuid(userId, "person");
    let result: "cancelled" | "accepted" | "gone" = "cancelled";
    await this.social(async (api, token) => {
      try {
        const r = await api.rpc<string>(token, "cancel_friend_request", { p_user_id: id });
        result = r === "accepted" || r === "gone" ? r : "cancelled";
      } catch (error) {
        if (!missingFunction(error)) throw error;
        await api.rpc(token, "remove_friend", { p_user_id: id });
      }
    });
    return { result, view: this.changed() };
  }

  // Ends a friendship (both people lose it).
  async removeFriend(userId: unknown): Promise<TeamsView> {
    const id = this.uuid(userId, "person");
    await this.social((api, token) => api.rpc(token, "remove_friend", { p_user_id: id }));
    return this.changed();
  }

  // Owner: invites an accepted friend to the team. The friend answers inside the app.
  async inviteFriend(teamId: unknown, userId: unknown): Promise<TeamsView> {
    const team = this.team(teamId);
    if (!team.isOwner) throw new Error(MESSAGES.not_team_owner);
    const id = this.uuid(userId, "person");
    if (!this.friends.some((f) => f.userId === id && f.state === "friend")) throw new Error(MESSAGES.not_friends);
    if (team.members.some((m) => m.userId === id)) throw new Error(MESSAGES.already_member);
    await this.social((api, token) => api.rpc<string>(token, "invite_friend_to_team", { p_team_id: team.id, p_user_id: id }));
    return this.changed();
  }

  // ---- Starting a project together -----------------------------------------------------------

  // Invites an accepted friend to one shared project. Either an existing shared project that is the
  // only one in a team I own (sharedProjectId), or a new shared project of its own: a local project
  // and its GitHub checkout (localProjectId, selectionId), which gets a team of its own so the friend
  // sees nothing else. The checkout link stays on this computer.
  async startProjectTogether(raw: unknown): Promise<TeamsView> {
    const v = (raw ?? {}) as Record<string, unknown>;
    const friendId = this.uuid(v.friendUserId, "friend");
    if (!this.friends.some((f) => f.userId === friendId && f.state === "friend")) throw new Error(MESSAGES.not_friends);
    if (typeof v.sharedProjectId === "string") {
      const id = this.uuid(v.sharedProjectId, "shared project");
      const team = this.teams.find((t) => t.projects.some((p) => p.id === id));
      if (!team) throw new Error("Unknown shared project.");
      if (!team.isOwner) throw new Error(PROJECT_INVITE_MESSAGES.not_team_owner);
      if (team.projects.length > 1) throw new Error(PROJECT_INVITE_MESSAGES.project_team_has_other_projects);
      if (team.members.some((m) => m.userId === friendId)) throw new Error(PROJECT_INVITE_MESSAGES.already_member);
      await this.social((api, token) => api.rpc<string>(token, "invite_friend_to_project", { p_project_id: id, p_user_id: friendId }), PROJECT_INVITE_MESSAGES);
      return this.changed();
    }
    const localProjectId = this.localId(v.localProjectId);
    const name = typeof v.name === "string" ? v.name.trim() : "";
    if (name.length < 1 || name.length > 80) throw new Error("Give the shared project a name of 1 to 80 characters.");
    if (typeof v.selectionId !== "string" || !v.selectionId) {
      // No folder: the project is shared as itself (chat, team tree, checklist), without a repository.
      const rows = await this.social((api, token) =>
        api.rpc<{ invite_id: string; project_id: string; team_id: string; repo_key: string | null }[]>(token, "start_project_together", { p_name: name, p_repo_owner: null, p_repo_name: null, p_user_id: friendId }),
        PROJECT_INVITE_MESSAGES,
      );
      const row = Array.isArray(rows) ? rows[0] : undefined;
      if (!row) throw new Error("The server did not create the shared project.");
      this.saveLink(localProjectId, row.project_id, row.team_id, "", "");
      await this.load();
      return this.changed();
    }
    const remote = typeof v.remote === "string" && v.remote ? v.remote : null;
    const facts = await this.freshSelection(v.selectionId);
    const r = resolveIdentity(facts.remotes, remote);
    if (r.status !== "ok") throw new Error(r.problem);
    const rows = await this.social((api, token) =>
      api.rpc<{ invite_id: string; project_id: string; team_id: string; repo_key: string }[]>(token, "start_project_together", { p_name: name, p_repo_owner: r.identity.owner, p_repo_name: r.identity.name, p_user_id: friendId }),
      PROJECT_INVITE_MESSAGES,
    );
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) throw new Error("The server did not create the shared project.");
    this.saveLink(localProjectId, row.project_id, row.team_id, row.repo_key, facts.root);
    await this.load();
    return this.changed();
  }

  // ---- Notes and last active ------------------------------------------------------------------

  // A short note to a friend about a project you both are members of (the server checks it again).
  async sendProjectNote(projectId: unknown, recipientId: unknown, raw: unknown): Promise<TeamsView> {
    const project = this.uuid(projectId, "shared project");
    const recipient = this.uuid(recipientId, "person");
    const body = typeof raw === "string" ? raw.trim() : "";
    if (!body || body.length > 280) throw new Error("A note has 1 to 280 characters.");
    const team = this.teams.find((t) => t.projects.some((p) => p.id === project));
    if (!team || !team.members.some((m) => m.userId === recipient)) throw new Error(NOTE_MESSAGES.not_project_members!);
    await this.social((api, token) => api.rpc<string>(token, "send_project_note", { p_project_id: project, p_recipient: recipient, p_body: body }), NOTE_MESSAGES);
    return this.changed();
  }

  async markNotesRead(ids: unknown): Promise<TeamsView> {
    const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string" && UUID.test(x)).slice(0, 200) : [];
    const mine = list.filter((id) => this.notes.some((n) => n.id === id && n.recipientId === this.session?.user.id && !n.readAt));
    if (!mine.length) return this.view();
    await this.social((api, token) => api.rpc<number>(token, "mark_project_notes_read", { p_ids: mine }), NOTE_MESSAGES);
    return this.changed();
  }

  // Opt in or out of sharing when I was last active (rounded to 5 minutes) with my friends.
  async setShareLastActive(on: unknown): Promise<TeamsView> {
    await this.social((api, token) => api.rpc<boolean>(token, "set_share_last_active", { p_on: on === true }), NOTE_MESSAGES);
    this.shareLastActive = on === true;
    this.touchedAt = 0;
    if (this.shareLastActive) await this.touchLastActive();
    return this.changed();
  }

  // Activity in the window: records "active now" for friends at most every 4 minutes, only when shared.
  async touchLastActive(): Promise<void> {
    if (!this.session || !this.shareLastActive || this.now() - this.touchedAt < 4 * 60_000) return;
    this.touchedAt = this.now();
    try {
      await this.call((api, token) => api.rpc(token, "touch_last_active", {}));
    } catch {
      /* the next activity tries again */
    }
  }

  // The invited person accepts (joins that one project) or declines.
  async respondProjectInvite(inviteId: unknown, accept: unknown): Promise<{ projectId: string | null; view: TeamsView }> {
    const id = this.uuid(inviteId, "invitation");
    const projectId = await this.social((api, token) => api.rpc<string | null>(token, "respond_project_invite", { p_invite_id: id, p_accept: accept === true }), PROJECT_INVITE_MESSAGES);
    if (accept === true) await this.load();
    return { projectId: typeof projectId === "string" ? projectId : null, view: this.changed() };
  }

  // ---- Remote and managed workspaces (phase 3) ----------------------------------------------------

  private workspacesMissing = false;
  private orphansChecked = false;
  private readonly usage = new Map<string, WorkspaceUsageView>();
  private readonly tickets = new Map<string, { ticket: string; endpoint: string; until: number }>();

  // Calls for a managed workspace, with this member's own session (ManagedWorkspaceClient).
  private managedCalls(): ManagedCalls {
    const wrap = async <T>(fn: (api: SupabaseApi, token: string) => Promise<T>): Promise<T> => {
      try {
        return await this.call(fn);
      } catch (error) {
        const code = error instanceof SupabaseError ? error.message : "";
        throw new Error(WORKSPACE_MESSAGES[code] ?? friendlyError(error), { cause: error });
      }
    };
    return {
      rpc: (fn, args) => wrap((api, token) => api.rpc(token, fn, args)),
      select: (table, query) => wrap((api, token) => api.select(token, table, query)),
      upload: (name, data) => wrap((api, token) => api.uploadObject(token, "workspaces", name, data)),
      download: (name) => wrap((api, token) => api.downloadObject(token, "workspaces", name)),
      removeObjects: (names) => wrap((api, token) => api.removeObjects(token, "workspaces", names)),
    };
  }

  private static usageView(u: ManagedUsage): WorkspaceUsageView {
    return {
      quotaBytes: Number(u.quota_bytes), usedBytes: Number(u.used_bytes), currentBytes: Number(u.current_bytes), historyBytes: Number(u.history_bytes), files: Number(u.files),
      percent: Number(u.percent), retentionDays: Number(u.retention_days), cleanupAtPercent: Number(u.cleanup_at_percent), warning: u.warning ?? null, cloudWarning: u.cloud_warning ?? null,
    };
  }

  private async managedUsage(sharedProjectId: string): Promise<WorkspaceUsageView | null> {
    try {
      const u = TeamsService.usageView(await new ManagedWorkspaceClient(sharedProjectId, this.managedCalls()).usage());
      this.usage.set(sharedProjectId, u);
      return u;
    } catch {
      return null;
    }
  }

  // Reads how full the project's workspace is now (after a pull, push or setup) into the view.
  private async refreshUsage(sharedProjectId: string): Promise<void> {
    const found = this.sharedProject(sharedProjectId);
    const ws = found?.project.workspace;
    if (!ws) return;
    if (ws.kind === "managed") ws.usage = await this.managedUsage(sharedProjectId);
    else {
      try {
        const i = await (this.backend(sharedProjectId) as unknown as RemoteWorkspaceClient).info();
        const percent = Math.round((1000 * i.usedBytes) / Math.max(i.quotaBytes, 1)) / 10;
        ws.usage = { quotaBytes: i.quotaBytes, usedBytes: i.usedBytes, currentBytes: i.usedBytes, historyBytes: 0, files: i.files, percent, retentionDays: null, cleanupAtPercent: null, warning: i.usedBytes >= i.quotaBytes ? "full" : percent >= 95 ? "almost_full" : percent >= 80 ? "high" : null, cloudWarning: null };
        this.usage.set(sharedProjectId, ws.usage);
      } catch {
        /* shown again after the next successful sync */
      }
    }
  }

  // Whether this server has remote and managed workspaces (its database update is applied).
  workspacesAvailable(): boolean {
    return !this.workspacesMissing;
  }

  // What each shared project is (project_configs); nothing from a server without that table.
  private async fetchConfigs(projectIds: string[]): Promise<Map<string, Record<string, unknown>>> {
    const out = new Map<string, Record<string, unknown>>();
    if (!projectIds.length) return out;
    try {
      const rows = await this.call((api, token) => api.select<{ project_id: string; config: unknown }>(token, "project_configs", `select=project_id,config&project_id=in.(${projectIds.join(",")})`));
      for (const r of rows) if (r.config && typeof r.config === "object" && !Array.isArray(r.config)) out.set(r.project_id, r.config as Record<string, unknown>);
    } catch (error) {
      if (!(error instanceof SupabaseError && (error.code === "PGRST205" || error.code === "42P01" || error.status === 404))) throw error;
    }
    return out;
  }

  private async fetchWorkspaces(projectIds: string[]): Promise<Map<string, ProjectWorkspaceView>> {
    const out = new Map<string, ProjectWorkspaceView>();
    if (!projectIds.length || this.workspacesMissing) return out;
    try {
      const ids = projectIds.join(",");
      const [rows, revoked] = await Promise.all([
        this.call((api, token) => api.select<{ project_id: string; kind: string; endpoint: string | null; quota_bytes: number; retention_days?: number; status: string; last_error: string | null }>(token, "project_workspaces", `select=project_id,kind,endpoint,quota_bytes,retention_days,status,last_error&project_id=in.(${ids})`)),
        this.call((api, token) => api.select<{ project_id: string; user_id: string }>(token, "project_workspace_revocations", `select=project_id,user_id&project_id=in.(${ids})`)),
      ]);
      for (const r of rows) {
        if (r.kind !== "managed" && r.kind !== "remote") continue;
        const revokedHere = revoked.filter((x) => x.project_id === r.project_id).map((x) => x.user_id);
        out.set(r.project_id, {
          kind: r.kind, endpoint: r.endpoint, quotaBytes: Number(r.quota_bytes), retentionDays: Number(r.retention_days ?? 30),
          status: (["provisioning", "ready", "failed", "disabled"].includes(r.status) ? r.status : "failed") as ProjectWorkspaceView["status"],
          lastError: r.last_error, revoked: revokedHere,
          usage: r.kind === "managed" && r.status === "ready" && !revokedHere.includes(this.userId()) ? await this.managedUsage(r.project_id) : this.usage.get(r.project_id) ?? null,
        });
      }
      if (!this.orphansChecked) {
        this.orphansChecked = true;
        void cleanupOrphans(this.managedCalls()).catch(() => undefined);
      }
    } catch (error) {
      // A server without the phase 3 migration: projects work as before, without remote workspaces.
      if (error instanceof SupabaseError && (error.code === "PGRST205" || error.code === "42P01" || error.status === 404)) this.workspacesMissing = true;
      else throw error;
    }
    return out;
  }

  // Phase 6: the editors each project's owner authorized as workspace admins (none on a server without
  // the phase 6 migration).
  private async fetchWorkspaceAdmins(projectIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!projectIds.length || this.workspacesMissing) return out;
    try {
      const rows = await this.call((api, token) => api.select<{ project_id: string; user_id: string }>(token, "project_workspace_admins", `select=project_id,user_id&project_id=in.(${projectIds.join(",")})`));
      for (const r of rows) out.set(r.project_id, [...(out.get(r.project_id) ?? []), r.user_id]);
    } catch {
      /* not available: only owners configure */
    }
    return out;
  }

  private isMirror(folder: string): boolean {
    if (!this.deps.workspaceDir) return false;
    const root = path.dirname(path.resolve(this.deps.workspaceDir("00000000-0000-4000-8000-000000000000")));
    return path.resolve(folder).toLowerCase().startsWith(root.toLowerCase() + path.sep);
  }

  // This member's own ticket for the project's workspace server (kept until shortly before it expires).
  private async workspaceTicket(sharedProjectId: string, refresh: boolean): Promise<{ ticket: string; endpoint: string }> {
    const kept = this.tickets.get(sharedProjectId);
    if (kept && !refresh && kept.until > this.now()) return kept;
    let r: { ticket?: unknown; endpoint?: unknown; expires_at?: unknown };
    try {
      r = await this.call((api, token) => api.rpc<{ ticket?: unknown; endpoint?: unknown; expires_at?: unknown }>(token, "issue_workspace_ticket", { p_project_id: sharedProjectId }));
    } catch (error) {
      const code = error instanceof SupabaseError ? error.message : "";
      throw new Error(WORKSPACE_MESSAGES[code] ?? friendlyError(error), { cause: error });
    }
    if (typeof r.ticket !== "string" || typeof r.endpoint !== "string") throw new Error("The server did not give a workspace ticket.");
    const until = (typeof r.expires_at === "string" ? Date.parse(r.expires_at) : this.now() + 10 * 60_000) - 60_000;
    const t = { ticket: r.ticket, endpoint: checkEndpoint(r.endpoint), until };
    this.tickets.set(sharedProjectId, t);
    return t;
  }

  private workspaceClient(sharedProjectId: string): RemoteWorkspaceClient {
    return new RemoteWorkspaceClient(sharedProjectId, (refresh) => this.workspaceTicket(sharedProjectId, refresh));
  }

  private backend(sharedProjectId: string): SyncBackend {
    const ws = this.sharedProject(sharedProjectId)?.project.workspace;
    return ws?.kind === "managed" ? new ManagedWorkspaceClient(sharedProjectId, this.managedCalls()) : this.workspaceClient(sharedProjectId);
  }

  private mirror(sharedProjectId: string): RemoteMirror {
    if (!this.deps.workspaceDir) throw new Error("This copy of Orqestra cannot keep remote workspaces.");
    return new RemoteMirror(this.deps.workspaceDir(sharedProjectId), this.backend(sharedProjectId));
  }

  // The remote workspace a local project is linked to (for the Workspace Registry), or null.
  workspaceFor(localProjectId: string): { sharedProjectId: string; kind: "managed" | "remote"; endpoint: string | null; path: string } | null {
    const link = this.myLinks().find((l) => l.localProjectId === localProjectId && l.path && this.isMirror(l.path));
    const ws = link ? this.sharedProject(link.sharedProjectId)?.project.workspace : null;
    return link && ws ? { sharedProjectId: link.sharedProjectId, kind: ws.kind, endpoint: ws.endpoint, path: link.path } : null;
  }

  // The folder that holds this computer's copy of the project's own 0rqestra workspace, or null. A folder of
  // the user's own (a linked checkout) is not one. Computer access gives agents this folder by default.
  ownFolder(localProjectId: string): string | null {
    return this.myLinks().find((l) => l.localProjectId === localProjectId && l.path && this.isMirror(l.path))?.path ?? null;
  }

  // Owner: the project's files live in a managed workspace (0rqestra Cloud) or on the owner's own
  // workspace server. Provisioning is idempotent and retried; on success this computer's project is
  // linked to its copy (filled from the folder the project already works in, then uploaded).
  async setupProjectWorkspace(raw: unknown): Promise<{ view: TeamsView; report: SyncReport | null }> {
    const v = (raw ?? {}) as Record<string, unknown>;
    const id = this.uuid(v.sharedProjectId, "shared project");
    const found = this.sharedProject(id);
    if (!found) throw new Error("Unknown shared project.");
    // Owners and the admins they authorized (the server checks it again on every call).
    if (!found.team.isOwner && !found.project.canConfigureWorkspace) throw new Error(WORKSPACE_CONFIG_REFUSED);
    const kind = v.kind === "remote" ? "remote" : "managed";
    const endpoint = kind === "remote" ? (typeof v.endpoint === "string" ? v.endpoint.trim() : "") : null;
    if (kind === "remote" && !endpoint) throw new Error("Enter your workspace server's https:// address.");
    const checked = endpoint ? checkEndpoint(endpoint) : null;
    const quota = Number.isFinite(Number(v.quotaBytes)) && Number(v.quotaBytes) > 0 ? Math.floor(Number(v.quotaBytes)) : null;
    const retention = Number.isInteger(Number(v.retentionDays)) && Number(v.retentionDays) >= 1 && Number(v.retentionDays) <= 365 ? Number(v.retentionDays) : null;
    try {
      await this.call((api, token) => api.rpc(token, "set_project_workspace", { p_project_id: id, p_kind: kind, p_endpoint: checked, p_quota_bytes: quota, p_retention_days: retention }));
    } catch (error) {
      if (error instanceof SupabaseError && (error.code === "PGRST202" || error.status === 404)) throw new Error("The Orqestra server does not have remote workspaces yet (its database update is missing).", { cause: error });
      throw new Error(WORKSPACE_MESSAGES[error instanceof SupabaseError ? error.message : ""] ?? friendlyError(error), { cause: error });
    }
    this.tickets.delete(id);
    // A managed workspace is ready at once (the storage bucket exists); an owner-run server provisions it.
    if (kind === "remote") try {
      await this.workspaceClient(id).provision(quota ?? 1024 * 1024 * 1024);
      await this.call((api, token) => api.rpc(token, "set_project_workspace_status", { p_project_id: id, p_status: "ready", p_error: null }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.call((api, token) => api.rpc(token, "set_project_workspace_status", { p_project_id: id, p_status: "failed", p_error: message.slice(0, 500) })).catch(() => undefined);
      await this.load();
      this.changed();
      throw new Error(`The workspace could not be set up: ${message} Press Set up again to retry.`, { cause: error });
    }
    await this.load();
    const localProjectId = this.myLinks().find((l) => l.sharedProjectId === id)?.localProjectId ?? (typeof v.localProjectId === "string" && LOCAL_ID.test(v.localProjectId) ? v.localProjectId : `shared-${id}`);
    const mirror = this.mirror(id);
    const engine = this.engine(id);
    await engine.sync({ push: false });
    const seed = this.deps.seedFolder?.(localProjectId) ?? null;
    if (seed && !this.isMirror(seed)) mirror.seedFrom(seed);
    const report = toReport(await engine.sync({ settleMs: 0 }));
    this.saveLink(localProjectId, id, found.team.id, found.project.repo?.key ?? "", mirror.filesDir);
    this.deps.grantCheckout?.(localProjectId, mirror.filesDir);
    await this.load();
    return { view: this.changed(), report };
  }

  // Get latest: brings in what changed (phase 4: the incremental engine; nothing is sent).
  async pullWorkspace(raw: unknown): Promise<{ report: SyncReport; view: TeamsView }> {
    const id = this.uuid(raw, "shared project");
    if (!this.sharedProject(id)) await this.load();
    const report = toReport(await this.runSync(id, { push: false }));
    await this.refreshUsage(id);
    return { report, view: this.changed() };
  }

  // Upload my changes / Sync now: one full cycle (bring in, then send).
  async pushWorkspace(raw: unknown): Promise<{ report: SyncReport; view: TeamsView }> {
    const id = this.uuid(raw, "shared project");
    if (!this.sharedProject(id)) await this.load();
    const report = toReport(await this.runSync(id, {}));
    await this.refreshUsage(id);
    return { report, view: this.changed() };
  }

  syncWorkspace(raw: unknown): Promise<{ report: SyncReport; view: TeamsView }> {
    return this.pushWorkspace(raw);
  }

  // ---- Automatic sync (phase 4) -------------------------------------------------------------------

  private syncs = new Map<string, { key: string; sync: WorkspaceSync; controller: WorkspaceSyncController | null; status: SyncStatus; lastVersion: number | null }>();
  private workLogReader: WorkLogReader | null | undefined;

  private get workLog(): WorkLogReader | null {
    if (this.workLogReader === undefined) {
      this.workLogReader = this.deps.workLogFile
        ? new WorkLogReader({ file: this.deps.workLogFile, read: (projectId, since) => this.readWorkspaceLog(projectId, since), onChange: () => this.changed(), now: this.now })
        : null;
    }
    return this.workLogReader;
  }

  private myRole(found: { team: TeamView }): "owner" | "member" | "viewer" {
    const role = found.team.members.find((m) => m.isYou)?.role;
    return role === "owner" || role === "viewer" ? role : "member";
  }

  private engine(sharedProjectId: string): WorkspaceSync {
    if (!this.deps.workspaceDir) throw new Error("This copy of Orqestra cannot keep remote workspaces.");
    const found = this.sharedProject(sharedProjectId);
    return new WorkspaceSync({ dir: this.deps.workspaceDir(sharedProjectId), backend: this.backend(sharedProjectId), canWrite: found ? this.myRole(found) !== "viewer" && !this.liveReadOnly(sharedProjectId) : true, now: this.now });
  }

  // ---- Live view (main/live) ------------------------------------------------------------------------

  private liveModes = new Map<string, "off" | "watch" | "collaborate">();

  // While a project's live view is on, a member who is not a builder only receives: whatever they want to add
  // goes through a comment, an idea or a proposed edit, never straight into the shared files.
  private liveReadOnly(sharedProjectId: string): boolean {
    const mode = this.liveModes.get(sharedProjectId);
    if (!mode || mode === "off") return false;
    const found = this.sharedProject(sharedProjectId);
    return !found || !(found.team.isOwner || found.project.canConfigureWorkspace);
  }

  // Share: tells the team what arrived (the announcement). Only for files the transport has confirmed; the database checks it all again.
  async announceShare(rawProject: unknown, a: Announcement): Promise<void> {
    const id = this.uuid(rawProject, "shared project");
    await this.call((api, token) => api.rpc(token, "record_area_share", {
      p_project_id: id, p_area_key: a.areaKey, p_note: a.note, p_files: a.files, p_removed: a.removed, p_held: a.held, p_unnamed: a.unnamed, p_transport: a.transport,
      p_ref: a.ref ?? null, p_commit: a.commit ?? null, p_verified: a.verified, p_task_keys: a.taskKeys,
    }));
    await this.refreshBriefs(id);
  }

  // Share: my tasks in this area that are not verified yet, from the team's shared task list (read only; nothing is blocked). A run that started
  // without coordination is not in that list and does not show.
  shareGateFor(rawProject: unknown, rawKey: unknown): ShareGate {
    const found = this.sharedProject(this.uuid(rawProject, "shared project"));
    const area = found?.project.areas?.find((a) => a.key === rawKey);
    return found && area ? shareGate(area, found.project.sharedTasks?.tasks) : emptyGate;
  }

  // The announcement of a Share, with what the shared task list says at the moment of sending: the keys of my tasks in the area and whether all of them are verified.
  async announceShareChecked(rawProject: unknown, a: Announcement): Promise<void> {
    const g = this.shareGateFor(rawProject, a.areaKey);
    await this.announceShare(rawProject, { ...a, verified: g.verified, taskKeys: g.keys });
  }

  // Share: the transport for one area, with what this computer knows: who may share, where the files are, and how they travel. Cloud when the project has
  // its files in Orqestra Cloud; otherwise GitHub, when the project is linked to a repository on this computer. It reads only; nothing is copied or pushed
  // until the person presses Share and the plan is sent.
  shareTransportFor(rawProject: unknown, rawKey: unknown): { transport: ShareTransport; via: "cloud" | "github"; paths: string[]; project: string; workDir: string | null; dir: string; refresh: () => Promise<void> } {
    const id = this.uuid(rawProject, "shared project");
    const found = this.sharedProject(id);
    if (!found || !this.session) throw new Error("Unknown shared project.");
    const area = found.project.areas?.find((a) => a.key === rawKey);
    if (!area) throw new Error("Unknown area.");
    const ws = found.project.workspace;
    const mine = found.team.members.find((m) => m.isYou);
    const cloud = Boolean(ws && ws.kind === "managed" && ws.status === "ready" && this.deps.workspaceDir);
    const link = this.myLinks().find((l) => l.sharedProjectId === id);
    const gh = !cloud && link ? this.deps.githubShare?.(link.localProjectId) ?? null : null;
    if (gh?.link) {
      // GitHub: no Cloud copy and no live view involved. "GitHub off" (level 0) closes it; the transport says so.
      const transport = new GitHubTransport({ git: gh.git, link: gh.link, areaKey: area.key, sharer: mine?.name ?? "me", sharerId: this.session.user.id, worktrees: gh.worktrees, level: gh.level, signedIn: gh.signedIn,
        unavailable: mine?.role === "viewer" ? "You can view this project but not share changes." : null });
      return { transport, via: "github", paths: area.folders, project: id, workDir: gh.link.path, dir: gh.stateDir, refresh: gh.refresh };
    }
    const unavailable = !cloud ? "Share needs the project's files in Orqestra Cloud, or a GitHub repository linked to this project on this computer."
      : mine?.role === "viewer" ? "You can view this project but not share changes."
      : (this.liveModes.get(id) ?? "off") !== "off" ? "The live view is on, so the builder's changes are already shared."
      : null;
    const dir = this.deps.workspaceDir ? this.deps.workspaceDir(id) : "";
    const seed = link ? this.deps.seedFolder?.(link.localProjectId) ?? null : null;
    const workDir = seed && !this.isMirror(seed) ? seed : null;
    const transport = new CloudTransport({
      workDir, receiveBlocked: !cloud ? "Bringing files into your folder needs the project's files in Orqestra Cloud." : null, mirrorFiles: path.join(dir, "files"), stateFile: path.join(dir, "share", "outbox.json"), unavailable,
      freeBytes: ws?.usage ? Math.max(0, ws.usage.quotaBytes - ws.usage.usedBytes) : null,
      upload: async () => {
        const { report } = await this.pushWorkspace(id);
        return { uploaded: report.uploaded, conflicts: report.conflicts, full: report.full ?? null };
      },
    });
    return { transport, via: "cloud", paths: area.folders, project: id, workDir, dir, refresh: async () => undefined };
  }

  // How Share works for this person in one project, in one line for the window: "cloud", "github", or null with why not.
  shareStatus(sharedProjectId: string): { via: "cloud" | "github" | null; reason: string | null } {
    try {
      const found = this.sharedProject(sharedProjectId);
      const area = found?.project.areas?.[0];
      if (!found || !area) return { via: null, reason: null };
      const t = this.shareTransportFor(sharedProjectId, area.key);
      const a = t.transport.available();
      return { via: a.ok ? t.via : null, reason: a.ok ? null : a.reason };
    } catch {
      return { via: null, reason: null };
    }
  }

  // The share a person brings in: the newest one in the area made by someone else (or the one named), with the branch and commit it announced.
  shareToBringIn(rawProject: unknown, rawKey: unknown, rawShareId?: unknown): { ref?: string; commit?: string } {
    const found = this.sharedProject(this.uuid(rawProject, "shared project"));
    const me = this.session?.user.id;
    const list = [...(found?.project.shares ?? [])].filter((s) => s.areaKey === rawKey && s.transport === "github" && s.ref && (typeof rawShareId === "string" ? s.id === rawShareId : s.userId !== me))
      .sort((x, y) => y.at.localeCompare(x.at));
    const pick = list[0];
    return pick?.ref ? { ref: pick.ref, ...(pick.commit ? { commit: pick.commit } : {}) } : {};
  }

  // The live view learned a project's mode: partners' copies become read-only (or writable again).
  setLiveMode(sharedProjectId: string, mode: "off" | "watch" | "collaborate"): void {
    const before = this.liveReadOnly(sharedProjectId);
    this.liveModes.set(sharedProjectId, mode);
    if (before !== this.liveReadOnly(sharedProjectId)) this.ensureSyncs();
  }

  liveChanged(projectId: string): void {
    if (UUID.test(projectId) && this.session) this.deps.onLiveSignal?.(projectId, "live");
  }

  // What the live view needs of one shared project: this member's own session, the workspace backend and the
  // folders involved. Refuses when the project has no ready 0rqestra Cloud workspace.
  liveContext(raw: unknown): LiveContext {
    const id = this.uuid(raw, "shared project");
    const found = this.sharedProject(id);
    const ws = found?.project.workspace;
    if (!found || !ws || ws.kind !== "managed" || ws.status !== "ready" || !this.deps.workspaceDir || !this.session) throw new Error("The live view needs the project's files in Orqestra Cloud.");
    const me = this.session.user.id;
    const link = this.myLinks().find((l) => l.sharedProjectId === id);
    const dir = this.deps.workspaceDir(id);
    const seed = link ? this.deps.seedFolder?.(link.localProjectId) ?? null : null;
    const owner = found.team.members.find((m) => m.role === "owner");
    const names = new Map(found.team.members.map((m) => [m.userId, m.name]));
    return {
      sharedProjectId: id, userId: me, userName: names.get(me) ?? this.username ?? "you", builderName: owner?.name ?? "The owner",
      isBuilder: found.team.isOwner || found.project.canConfigureWorkspace === true,
      backend: this.backend(id), calls: this.managedCalls(), dir, mirrorFiles: path.join(dir, "files"),
      workDir: seed && !this.isMirror(seed) ? seed : null,
      nameOf: (u) => (u ? names.get(u) ?? null : null),
      syncState: () => {
        const st = this.syncs.get(id)?.status;
        return st ? { phase: st.phase, pending: st.pending, conflicts: st.conflicts.length, readOnly: st.readOnly, lastSyncAt: st.lastSyncAt, files: st.files } : null;
      },
      workLines: () => (this.workLog?.view(id).entries ?? []).filter((e) => e.kind === "agent.activity").slice(-5).map((e) => ({
        text: `${names.get(e.actor ?? "") ?? "A teammate"}: ${String(e.info.action ?? "").replace(/_/g, " ")} ${String(e.info.title ?? "")}`.trim().slice(0, 140),
        at: Date.parse(e.at) || 0,
      })),
    };
  }

  // One cycle for a project, on the same engine as its automatic sync: WorkspaceSync runs one cycle at a
  // time, so this waits for an automatic cycle already under way (never two at once).
  private async runSync(id: string, opts: { push?: boolean }): Promise<CycleReport> {
    const kept = this.syncs.get(id);
    const engine = kept?.sync ?? this.engine(id);
    try {
      const report = await engine.sync({ ...opts, settleMs: 0 });
      this.onSyncStatus(id, engine.current(), report);
      return report;
    } catch (error) {
      this.onSyncStatus(id, engine.current(), null);
      throw error;
    }
  }

  private onSyncStatus(id: string, status: SyncStatus, report: CycleReport | null): void {
    const kept = this.syncs.get(id);
    const before = JSON.stringify(kept?.status ?? null);
    if (kept) kept.status = status;
    else if (this.deps.workspaceDir) this.syncs.set(id, { key: "", sync: this.engine(id), controller: null, status, lastVersion: null });
    const entry = this.syncs.get(id);
    if (entry && report && this.session && status.version !== null && announceVersion(entry.lastVersion, status, report)) {
      entry.lastVersion = status.version;
      this.deps.onWorkspaceVersion?.(id, this.session.user.id, status.version, status.files);
    }
    const busy = report && (report.downloaded.length || report.uploaded.length || report.removed.length || report.renamed.length || report.conflicts.length);
    if (busy || JSON.stringify(status) !== before) {
      if (busy) void this.refreshUsage(id);
      this.changed();
    }
  }

  // Starts automatic sync for every linked workspace copy this account may use, and stops it where
  // access ended (the copy on this computer is kept).
  private ensureSyncs(): void {
    if (!this.deps.workspaceDir || !this.session) return this.stopSyncs();
    const me = this.session.user.id;
    const wanted = new Set<string>();
    for (const stored of this.myLinks()) {
      const link = stored.path ? stored : this.linkMirror(stored);
      if (!link.path || !this.isMirror(link.path)) continue;
      const found = this.sharedProject(link.sharedProjectId);
      const ws = found?.project.workspace;
      if (!found || !ws) continue;
      const id = link.sharedProjectId;
      const kept = this.syncs.get(id);
      if (ws.revoked.includes(me) || ws.status === "disabled") {
        kept?.controller?.stop();
        const status: SyncStatus = { ...(kept?.status ?? { version: null, pending: 0, conflicts: [], lastSyncAt: null, readOnly: false, files: 0 }), phase: "denied", message: "Your access to this workspace has ended. Your copy on this computer is kept." };
        this.syncs.set(id, { key: "denied", sync: kept?.sync ?? this.engine(id), controller: null, status, lastVersion: kept?.lastVersion ?? null });
        wanted.add(id);
        continue;
      }
      if (ws.status !== "ready") continue;
      wanted.add(id);
      const key = `${ws.kind}|${ws.endpoint ?? ""}|${this.myRole(found)}|${this.liveReadOnly(id) ? "live" : ""}`;
      if (kept && kept.key === key) continue;
      kept?.controller?.stop();
      const sync = this.engine(id);
      const controller = this.deps.autoSync === false ? null : new WorkspaceSyncController(sync, { onStatus: (status, report) => this.onSyncStatus(id, status, report) });
      this.syncs.set(id, { key, sync, controller, status: sync.current(), lastVersion: kept?.lastVersion ?? null });
      controller?.start();
    }
    for (const [id, x] of this.syncs) if (!wanted.has(id)) {
      x.controller?.stop();
      this.syncs.delete(id);
    }
  }

  // A link saved without a folder (the owner's workspace setup was cut off before it finished, or this
  // member joined before the owner added a workspace) gets this computer's copy once the project's
  // workspace is ready, so automatic sync starts. The copy is filled from the workspace, not seeded.
  private linkMirror(link: CheckoutLink): CheckoutLink {
    const ws = this.sharedProject(link.sharedProjectId)?.project.workspace;
    if (!ws || ws.status !== "ready" || ws.revoked.includes(this.session?.user.id ?? "")) return link;
    try {
      const folder = this.mirror(link.sharedProjectId).filesDir;
      // The grant resolves the folder on disk, and a new member has none until the first sync.
      fs.mkdirSync(folder, { recursive: true });
      this.saveLink(link.localProjectId, link.sharedProjectId, link.teamId, link.repoKey, folder);
      this.deps.grantCheckout?.(link.localProjectId, folder);
      return { ...link, path: folder };
    } catch {
      return link;
    }
  }

  private stopSyncs(): void {
    for (const x of this.syncs.values()) x.controller?.stop();
    this.syncs.clear();
  }

  // A "workspace_changed" announcement arrived for a shared project, or its channel was joined again
  // after a connection loss: bring in what changed (files and the work log).
  workspaceChanged(projectId: string): void {
    if (!UUID.test(projectId) || !this.session) return;
    // The live view reads the change feed on a file signal (it has its own debounce and only reads).
    this.deps.onLiveSignal?.(projectId, "files");
    this.syncs.get(projectId)?.controller?.trigger(0);
    if (this.workLog && this.sharedProject(projectId)) void this.workLog.catchUp(projectId).catch(() => undefined);
  }

  async catchUpWorkLog(raw: unknown): Promise<TeamsView> {
    const id = this.uuid(raw, "shared project");
    if (this.workLog) await this.workLog.catchUp(id);
    return this.changed();
  }

  async resolveWorkspaceConflict(rawProject: unknown, rawConflict: unknown, choice: unknown): Promise<{ report: SyncReport; view: TeamsView }> {
    const id = this.uuid(rawProject, "shared project");
    const conflictId = this.uuid(rawConflict, "conflict");
    if (choice !== "mine" && choice !== "theirs" && choice !== "both") throw new Error("Choose mine, theirs or both.");
    const engine = this.syncs.get(id)?.sync ?? this.engine(id);
    engine.resolve(conflictId, choice);
    return this.pushWorkspace(id);
  }

  private readWorkspaceLog(projectId: string, since: number): Promise<Record<string, unknown>> {
    return this.managedCalls().rpc<Record<string, unknown>>("workspace_changes", { p_project_id: projectId, p_since: since, p_limit: 500 });
  }

  // Records one entry of this computer's work in the shared project's log (work-log.ts).
  async appendWorkEvent(projectId: string, opId: string, kind: WorkKind, info: Record<string, unknown>): Promise<void> {
    let answer: { stored?: boolean; throttled?: boolean; retry_after_ms?: number } | null;
    try {
      answer = await this.call((api, token) => api.rpc<{ stored?: boolean; throttled?: boolean; retry_after_ms?: number } | null>(token, "append_work_event", { p_project_id: projectId, p_op_id: opId, p_kind: kind, p_info: info }));
    } catch (error) {
      // A critical entry over the server's cap: kept and sent again when the minute turns.
      if (/rate_limited/.test(error instanceof Error ? error.message : "")) throw new WorkNotStored(60_000 - (this.now() % 60_000) + 1_000);
      throw error;
    }
    // The server answered but did not store it (traffic guard): the entry stays in the outbox and is sent again.
    if (answer && answer.stored === false) throw new WorkNotStored(Math.max(1_000, Math.min(120_000, Number(answer.retry_after_ms) || 15_000)));
  }

  // Owner: ends (or gives back) one member's access to the workspace; they stay in the project.
  async setWorkspaceAccess(rawProject: unknown, rawUser: unknown, allowed: unknown): Promise<TeamsView> {
    const id = this.uuid(rawProject, "shared project");
    const user = this.uuid(rawUser, "member");
    try {
      await this.call((api, token) => api.rpc(token, allowed === true ? "restore_workspace_access" : "revoke_workspace_access", { p_project_id: id, p_user_id: user }));
    } catch (error) {
      throw new Error(WORKSPACE_MESSAGES[error instanceof SupabaseError ? error.message : ""] ?? friendlyError(error), { cause: error });
    }
    await this.load();
    return this.changed();
  }

  // Phase 6: the owner authorizes (or stops authorizing) an editor to configure the project's workspace.
  async setWorkspaceAdmin(rawProject: unknown, rawUser: unknown, allowed: unknown): Promise<TeamsView> {
    const id = this.uuid(rawProject, "shared project");
    const user = this.uuid(rawUser, "member");
    const found = this.sharedProject(id);
    if (!found) throw new Error("Unknown shared project.");
    if (!found.team.isOwner) throw new Error(MESSAGES.not_team_owner);
    try {
      await this.call((api, token) => api.rpc(token, "set_workspace_admin", { p_project_id: id, p_user_id: user, p_allowed: allowed === true }));
    } catch (error) {
      if (error instanceof SupabaseError && error.message === "not_an_editor") throw new Error("Only editors can be workspace admins. Make them an editor first.", { cause: error });
      throw new Error(friendlyError(error), { cause: error });
    }
    await this.load();
    return this.changed();
  }

  // Phase 6, project creation: a project whose files live in 0rqestra Cloud or on a workspace server from
  // the start. It gets its own team (you are the owner) and a shared project without a repository; the
  // workspace is then set up as usual, and friends invited later inherit it.
  async createWorkspaceProject(raw: unknown): Promise<{ view: TeamsView; sharedProjectId: string; report: SyncReport | null }> {
    const v = (raw ?? {}) as Record<string, unknown>;
    const localProjectId = this.localId(v.localProjectId);
    const name = typeof v.name === "string" ? v.name.trim() : "";
    if (name.length < 1 || name.length > 80) throw new Error("Give the project a name of 1 to 80 characters.");
    const kind = v.kind === "remote" ? "remote" : v.kind === "managed" ? "managed" : null;
    if (!kind) throw new Error("Choose Orqestra Cloud or a workspace server.");
    if (kind === "remote") checkEndpoint(typeof v.endpoint === "string" ? v.endpoint.trim() : "");
    let teamId: string;
    let projectId: string;
    try {
      teamId = await this.call((api, token) => api.rpc<string>(token, "create_team", { p_name: name }));
      const row = await this.call((api, token) => api.insert<{ id: string }>(token, "shared_projects", { team_id: teamId, name, repo_owner: null, repo_name: null }, "id"));
      projectId = row.id;
    } catch (error) {
      throw new Error(friendlyError(error), { cause: error });
    }
    // Before the invitations: whoever joins gets it. A server that cannot keep it does not stop the project.
    if (v.config && typeof v.config === "object" && !Array.isArray(v.config)) {
      await this.call((api, token) => api.insert(token, "project_configs", { project_id: projectId, config: v.config }, "project_id")).catch(() => undefined);
    }
    this.saveLink(localProjectId, projectId, teamId, "", "");
    await this.load();
    const set = await this.setupProjectWorkspace({ sharedProjectId: projectId, kind, endpoint: v.endpoint, localProjectId });
    return { view: set.view, sharedProjectId: projectId, report: set.report };
  }

  // ---- Shared version history, restore and backups (phase 6) ---------------------------------------

  async workspaceHistory(rawProject: unknown, rawPath: unknown): Promise<{ entries: HistoryEntry[]; oldest: number; head: number }> {
    const id = this.uuid(rawProject, "shared project");
    return this.engine(id).history(typeof rawPath === "string" && rawPath ? rawPath : undefined);
  }

  // A file back as it was at a version (null: as removed), then sent like any change (conflict-checked).
  async restoreWorkspaceFile(rawProject: unknown, rawPath: unknown, rawVersion: unknown): Promise<{ report: SyncReport; view: TeamsView }> {
    const id = this.uuid(rawProject, "shared project");
    if (typeof rawPath !== "string") throw new Error("Choose a file.");
    const version = typeof rawVersion === "string" && /^[0-9a-f]{64}$/.test(rawVersion) ? rawVersion : null;
    if (rawVersion !== null && version === null) throw new Error("Unknown version.");
    this.denyViewer(id);
    await this.engine(id).restoreFile(rawPath, version);
    return this.pushWorkspace(id);
  }

  async restoreWorkspaceVersion(rawProject: unknown, rawVersion: unknown): Promise<{ restored: { changed: string[]; missing: string[] }; report: SyncReport; view: TeamsView }> {
    const id = this.uuid(rawProject, "shared project");
    const version = Number(rawVersion);
    if (!Number.isSafeInteger(version) || version < 0) throw new Error("Unknown version.");
    this.denyViewer(id);
    const restored = await this.engine(id).restoreVersion(version);
    return { restored, ...(await this.pushWorkspace(id)) };
  }

  workspaceBackups(rawProject: unknown): BackupInfo[] {
    return this.engine(this.uuid(rawProject, "shared project")).backups();
  }

  backupWorkspace(rawProject: unknown): BackupInfo {
    return this.engine(this.uuid(rawProject, "shared project")).backup("Made by you");
  }

  async restoreWorkspaceBackup(rawProject: unknown, rawBackup: unknown): Promise<{ restored: { restored: number; removed: number }; report: SyncReport | null; view: TeamsView }> {
    const id = this.uuid(rawProject, "shared project");
    if (typeof rawBackup !== "string") throw new Error("Choose a backup.");
    const restored = this.engine(id).restoreBackup(rawBackup);
    // Viewers keep the restored copy on this computer only; others send it (conflict-checked).
    const found = this.sharedProject(id);
    if (found && this.myRole(found) === "viewer") return { restored, report: null, view: this.changed() };
    return { restored, ...(await this.pushWorkspace(id)) };
  }

  private denyViewer(id: string): void {
    const found = this.sharedProject(id);
    if (found && this.myRole(found) === "viewer") throw new Error("You can view this project but not change it. Ask the owner for editor access.");
  }

  // Joining a project whose files live in a remote or managed workspace: this computer's copy is
  // fetched (no address or folder to choose) and linked like a checkout.
  private async connectWorkspace(found: { team: TeamView; project: SharedProjectView }): Promise<{ localProjectId: string; folder: string; reused: boolean }> {
    const ws = found.project.workspace!;
    if (ws.status !== "ready") throw new Error(ws.status === "failed" ? `The project's workspace is not available: ${ws.lastError ?? "the owner's setup failed"}. Ask the owner to set it up again, then press Retry.` : "The owner is still setting up the project's workspace. Press Retry in a moment.");
    const existing = this.myLinks().find((l) => l.sharedProjectId === found.project.id);
    const mirror = this.mirror(found.project.id);
    const reused = Boolean(existing?.path && this.isMirror(existing.path) && fs.existsSync(mirror.filesDir));
    await this.engine(found.project.id).sync({ push: false });
    const localProjectId = existing?.localProjectId ?? `shared-${found.project.id}`;
    this.saveLink(localProjectId, found.project.id, found.team.id, found.project.repo?.key ?? "", mirror.filesDir);
    this.deps.grantCheckout?.(localProjectId, mirror.filesDir);
    await this.load();
    return { localProjectId, folder: mirror.filesDir, reused };
  }

  // ---- Automatic project joining (project-join.ts) -----------------------------------------------

  private visibleJoins(status: TeamsStatus): JoinView[] {
    const me = status === "signed_in" ? this.session?.user.id ?? null : null;
    return this.joinStore.all()
      .filter((r) => (me ? !r.userId || r.userId === me : r.state === "needs_sign_in"))
      .map(joinView);
  }

  // Accept & Join Project: accepts the invitation and connects this computer to the project's
  // workspace, then reports "joined" with the local project id for the window to open. Waits (and
  // resumes later by itself) when a 0rqestra or GitHub sign-in is needed.
  async joinProject(rawInvite: unknown): Promise<{ join: JoinView; view: TeamsView }> {
    const inviteId = this.uuid(rawInvite, "invitation");
    const invite = this.projectInvites.find((i) => i.id === inviteId && i.direction === "incoming");
    const existing = this.joinStore.get(inviteId);
    if (!existing) {
      if (!invite) throw new Error(PROJECT_INVITE_MESSAGES.invite_not_found);
      const at = new Date(this.now()).toISOString();
      this.joinStore.put({
        inviteId, sharedProjectId: null, projectName: invite.projectName, state: "working", step: "membership", message: "Joining…", retryable: true,
        role: null, localProjectId: null, workspace: null, userId: this.session?.user.id ?? null, startedAt: at, updatedAt: at,
      });
    }
    const join = await this.runJoinOnce(inviteId);
    return { join, view: this.changed() };
  }

  async retryJoin(rawInvite: unknown): Promise<{ join: JoinView; view: TeamsView }> {
    const inviteId = this.uuid(rawInvite, "invitation");
    if (!this.joinStore.get(inviteId)) throw new Error("That join is no longer there.");
    const join = await this.runJoinOnce(inviteId);
    return { join, view: this.changed() };
  }

  // The window opened the joined project (or the person dismissed a join that cannot go on).
  finishJoin(rawInvite: unknown): TeamsView {
    const inviteId = this.uuid(rawInvite, "invitation");
    const r = this.joinStore.get(inviteId);
    if (r && r.state !== "working") this.joinStore.remove(inviteId);
    return this.changed();
  }

  // Resumes joins that waited for what just became available: the 0rqestra sign-in (or a restart that
  // interrupted a join), or a GitHub sign-in. Runs in the background; progress shows in the view.
  resumeJoins(reason: "sign_in" | "github"): void {
    if (!this.session) return;
    const me = this.session.user.id;
    const states = reason === "github" ? ["needs_github"] : ["needs_sign_in", "working"];
    for (const r of this.joinStore.all()) {
      if ((r.userId && r.userId !== me) || !states.includes(r.state) || this.joinRuns.has(r.inviteId)) continue;
      void this.runJoinOnce(r.inviteId).then(() => this.changed(), () => this.changed());
    }
  }

  // Whether any join waits for a GitHub sign-in (teams-ipc then watches for one).
  waitingForGithub(): boolean {
    const me = this.session?.user.id;
    return Boolean(me) && this.joinStore.all().some((r) => r.state === "needs_github" && (!r.userId || r.userId === me));
  }

  private runJoinOnce(inviteId: string): Promise<JoinView> {
    let run = this.joinRuns.get(inviteId);
    if (!run) {
      run = this.runJoin(inviteId);
      this.joinRuns.set(inviteId, run);
      const forget = () => this.joinRuns.delete(inviteId);
      run.then(forget, forget);
    }
    return run;
  }

  private async runJoin(inviteId: string): Promise<JoinView> {
    let r = this.joinStore.get(inviteId)!;
    const set = (patch: Partial<JoinRecord>): JoinRecord => {
      r = this.joinStore.put({ ...r, ...patch });
      this.changed();
      return r;
    };
    const name = r.projectName;
    if (!this.session) return joinView(set({ state: "needs_sign_in", message: `Sign in to Orqestra to finish joining ${name}. It continues by itself afterwards.` }));
    const me = this.session.user.id;
    if (r.userId && r.userId !== me) return joinView(set({ state: "failed", retryable: false, message: `This invitation to ${name} is for another Orqestra account. Sign in with that account to join.` }));
    let kind: "github" | "files" | "managed" | "remote" | null = null;
    try {
      // 1. Membership: accept (accepting again returns the same project), then confirm it on the server.
      set({ state: "working", step: "membership", userId: me, retryable: true, message: `Accepting the invitation to ${name}…` });
      let projectId = r.sharedProjectId;
      if (!projectId) {
        const accepted = await this.social((api, token) => api.rpc<string | null>(token, "respond_project_invite", { p_invite_id: inviteId, p_accept: true }), PROJECT_INVITE_MESSAGES);
        if (typeof accepted !== "string" || !UUID.test(accepted)) throw new Error(PROJECT_INVITE_MESSAGES.invite_not_found);
        projectId = accepted;
        set({ sharedProjectId: projectId });
      }
      await this.load();
      if (this.loadProblem) throw new Error(this.loadProblem);
      const found = this.sharedProject(projectId);
      const role = found?.team.members.find((m) => m.isYou)?.role ?? null;
      if (!found || !role) return joinView(set({ state: "failed", retryable: true, message: `Orqestra could not confirm your membership of ${name} yet. Press Retry in a moment; if it stays, ask the owner to invite you again.` }));
      // 2. The project's workspace configuration: a GitHub repository, or files in 0rqestra only.
      const ws = found.project.workspace ?? null;
      kind = ws ? ws.kind : found.project.repo ? "github" : "files";
      const repo = found.project.repo;
      set({ role, step: "workspace", projectName: found.project.name, workspace: { kind, path: null, reused: false }, message: ws ? `${found.project.name} keeps its files in ${ws.kind === "managed" ? "Orqestra Cloud" : "its owner's workspace server"}.` : kind === "github" ? `${found.project.name} uses ${repo!.owner}/${repo!.name} (${found.project.branch}).` : `${found.project.name} keeps its files in Orqestra.` });
      // 3. Connect: reuse this computer's valid copy, else clone it (never into a folder holding anything else).
      set({ step: "provision", message: kind === "github" ? `Connecting to ${repo!.owner}/${repo!.name}…` : kind === "managed" || kind === "remote" ? "Fetching the project's files…" : `Connecting ${found.project.name}…` });
      let localProjectId: string;
      let folder: string | null = null;
      let reused = false;
      if (kind === "managed" || kind === "remote") {
        const c = await this.connectWorkspace(found);
        localProjectId = c.localProjectId;
        folder = c.folder;
        reused = c.reused;
      } else if (kind === "github") {
        const opened = await this.openSharedProject(projectId);
        localProjectId = opened.localProjectId;
        folder = opened.path;
        reused = opened.reused;
      } else {
        const existing = this.myLinks().find((l) => l.sharedProjectId === projectId);
        localProjectId = existing?.localProjectId ?? `shared-${projectId}`;
        reused = Boolean(existing);
        if (!existing) {
          this.saveLink(localProjectId, projectId, found.team.id, "", "");
          await this.load();
        }
      }
      // 4. Ready: the window adds the project with this person's own Manager and agent tree, and opens it.
      const where = kind === "github" ? (reused ? `your copy in ${folder}` : `a new copy in ${folder}`) : kind === "managed" ? "its Orqestra Cloud workspace" : kind === "remote" ? "its owner's workspace server" : "Orqestra";
      return joinView(set({ state: "joined", step: "open", localProjectId, workspace: { kind, path: folder, reused }, message: `You joined ${found.project.name}${role === "viewer" ? " as a viewer (read only)" : ""}. It works in ${where}.` }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!this.session) return joinView(set({ state: "needs_sign_in", message: `Your Orqestra sign-in ended. Sign in again to finish joining ${name}; it continues by itself afterwards.` }));
      if (kind === "github" && needsGithub(message)) return joinView(set({ state: "needs_github", message }));
      const final = message === PROJECT_INVITE_MESSAGES.invite_revoked || message === PROJECT_INVITE_MESSAGES.invite_not_found || message === WORKSPACE_MESSAGES.workspace_access_revoked;
      return joinView(set({ state: "failed", retryable: !final, message }));
    }
  }

  // The inviter (or the team owner) cancels a pending project invitation.
  async revokeProjectInvite(inviteId: unknown): Promise<TeamsView> {
    const id = this.uuid(inviteId, "invitation");
    await this.social((api, token) => api.rpc<string>(token, "revoke_project_invite", { p_invite_id: id }), PROJECT_INVITE_MESSAGES);
    return this.changed();
  }

  // The invited person accepts (and joins the team) or declines.
  async respondTeamInvite(inviteId: unknown, accept: unknown): Promise<TeamsView> {
    const id = this.uuid(inviteId, "invitation");
    await this.social((api, token) => api.rpc(token, "respond_team_invite", { p_invite_id: id, p_accept: accept === true }), FRIEND_INVITE_MESSAGES);
    if (accept === true) await this.load();
    return this.changed();
  }

  async revokeTeamInvite(inviteId: unknown): Promise<TeamsView> {
    const id = this.uuid(inviteId, "invitation");
    await this.social((api, token) => api.rpc(token, "revoke_team_invite", { p_invite_id: id }), FRIEND_INVITE_MESSAGES);
    return this.changed();
  }

  // ---- Each member's agent tree ------------------------------------------------------------------
  // Every member has their own Manager and agents in the shared project, stored on the server per
  // member. Everyone reads all of them (teammates' trees show read-only); each person saves only their
  // own, with the version they started from (save_member_tree). The one shared tree from before is
  // read as a read-only reference ("legacy"): it is never assigned to anyone here.

  async refreshTrees(projectId?: string): Promise<void> {
    if (!this.session || !this.configured()) return;
    const ids = this.teams.flatMap((t) => t.projects.map((p) => p.id)).filter((id) => !projectId || id === projectId);
    if (!ids.length) return;
    const at = this.now();
    const saves = new Map(ids.map((id) => [id, this.treeSaves.get(id) ?? 0]));
    let legacy: LegacyTreeRow[] = [];
    try {
      legacy = await this.call((api, token) => api.select<LegacyTreeRow>(token, "project_trees", `select=project_id,tree,version,updated_at&project_id=in.(${ids.join(",")})`));
    } catch {
      /* an older server without project_trees: no earlier shared tree */
    }
    try {
      const rows = await this.call((api, token) =>
        api.select<MemberTreeRow>(token, "member_trees", `select=project_id,user_id,tree,version,updated_at&project_id=in.(${ids.join(",")})`),
      );
      for (const id of ids) {
        const members: Record<string, MemberTree> = {};
        for (const r of rows.filter((x) => x.project_id === id)) members[r.user_id] = { graph: treeGraph(r.tree), version: r.version, updatedAt: r.updated_at };
        // My tree was saved while this was being fetched: the rows are older than what I hold. The window applies what
        // is here, so putting the old one back would remove the agents just added.
        const me = this.userId();
        const mine = this.trees[id]?.members[me];
        if (mine && (this.treeSaves.get(id) ?? 0) !== saves.get(id)) members[me] = mine;
        this.trees = { ...this.trees, [id]: { members, legacy: legacyOf(legacy, id), at, problem: null, needsUpdate: false } };
      }
    } catch (error) {
      const missing = isMissingTable(error) || (error instanceof SupabaseError && /member_trees/.test(error.message));
      if (!missing) this.noteNetwork(error);
      for (const id of ids) {
        const old = this.trees[id] ?? { members: {}, legacy: null, at: null, problem: null, needsUpdate: false };
        this.trees = { ...this.trees, [id]: { ...old, legacy: legacyOf(legacy, id) ?? old.legacy, needsUpdate: missing, problem: missing ? TREE_MISSING : friendlyError(error) } };
      }
    }
    this.changed();
  }

  // Saves my own tree. The server checks again that it is mine, that I am a member and not a viewer.
  async saveTree(projectId: unknown, rawGraph: unknown, baseVersion: unknown): Promise<{ outcome: "saved" | "conflict"; version: number; graph: MemberTree["graph"]; view: TeamsView }> {
    const id = this.checklistProject(projectId);
    const me = this.userId();
    const graph = treeGraph(rawGraph);
    if (!graph) throw new Error("The tree could not be read.");
    if (JSON.stringify(graph).length > 500_000) throw new Error(TREE_MESSAGES.tree_too_large!);
    if (typeof baseVersion !== "number" || !Number.isInteger(baseVersion) || baseVersion < 0) throw new Error("The tree could not be saved: unknown version.");
    let rows: MemberTreeSaveRow[];
    try {
      rows = await this.call((api, token) => api.rpc<MemberTreeSaveRow[]>(token, "save_member_tree", { p_project_id: id, p_tree: graph, p_base_version: baseVersion }));
    } catch (error) {
      if (isMissingTable(error) || (error instanceof SupabaseError && /save_member_tree/.test(error.message))) {
        await this.refreshTrees(id);
        throw new Error(TREE_MISSING, { cause: error });
      }
      this.noteNetwork(error);
      const own = error instanceof SupabaseError ? (TREE_MESSAGES[error.message] ?? (error.code === "42501" && /view this project/.test(error.message) ? error.message : undefined)) : undefined;
      throw new Error(own ?? friendlyError(error), { cause: error });
    }
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) throw new Error("The server did not answer the save.");
    const stored = row.outcome === "saved" ? graph : treeGraph(row.tree);
    const old = this.trees[id] ?? { members: {}, legacy: null, at: null, problem: null, needsUpdate: false };
    this.trees = { ...this.trees, [id]: { ...old, members: { ...old.members, [me]: { graph: stored, version: row.version, updatedAt: row.updated_at } }, at: this.now(), problem: null, needsUpdate: false } };
    this.treeSaves.set(id, (this.treeSaves.get(id) ?? 0) + 1);
    return { outcome: row.outcome === "saved" ? "saved" : "conflict", version: row.version, graph: stored, view: this.changed() };
  }

  // ---- Opening a shared project on this computer -------------------------------------------------
  // The project decides the repository: 0rqestra clones it into the folder for repositories (no
  // picker), or reuses a copy already there after checking it is a clone of the same repository. The
  // local project id is the link's (or "shared-<id>" the first time), so opening again, retrying or
  // restarting never makes a second project, link or clone.

  private sharedProject(id: string): { team: TeamView; project: SharedProjectView } | null {
    for (const team of this.teams) {
      const project = team.projects.find((p) => p.id === id);
      if (project) return { team, project };
    }
    return null;
  }

  private setCheckout(id: string, patch: Partial<CheckoutStateView>): void {
    const old = this.checkouts[id] ?? { state: "idle", progress: null, problem: null, sync: null };
    this.checkouts = { ...this.checkouts, [id]: { ...old, ...patch } };
    this.changed();
  }

  async openSharedProject(raw: unknown): Promise<{ localProjectId: string; path: string; reused: boolean; view: TeamsView }> {
    const id = this.uuid(raw, "shared project");
    let found = this.sharedProject(id);
    if (!found) {
      await this.load();
      found = this.sharedProject(id);
    }
    if (!found) throw new Error("You are not a member of that shared project. Ask its owner to invite you again.");
    let job = this.opening.get(id);
    if (!job) {
      job = this.openJob(found.team, found.project);
      this.opening.set(id, job);
      const forget = () => this.opening.delete(id);
      job.then(forget, forget);
    }
    const r = await job;
    return { ...r, view: this.changed() };
  }

  private async openJob(team: TeamView, project: SharedProjectView): Promise<{ localProjectId: string; path: string; reused: boolean }> {
    // A project without a repository has nothing to clone: it is added without a folder (linkWithoutCheckout).
    const repo = project.repo;
    const repoUrl = project.repoUrl;
    if (!repo || !repoUrl) throw new Error("This shared project has no repository to open. Add it to your projects instead.");
    this.setCheckout(project.id, { state: "working", problem: null, progress: { phase: "checking", percent: null, message: "Opening the project…" } });
    try {
      const existing = this.myLinks().find((l) => l.sharedProjectId === project.id);
      let folder: string | null = null;
      let reused = true;
      if (existing && (await this.linkView(project.id, repo.key))?.state === "linked") folder = existing.path;
      if (!folder) {
        if (!this.deps.reposFolder || !this.deps.spawnGit) throw new Error("This copy of Orqestra cannot clone repositories. Link your checkout instead.");
        const r = await prepareCheckout({
          parent: this.deps.reposFolder(),
          repo: { owner: repo.owner, name: repo.name, key: repo.key, url: repoUrl, branch: project.branch },
          sharedProjectId: project.id,
          read: this.deps.git,
          git: this.deps.spawnGit,
          skip: this.myLinks().filter((l) => l.sharedProjectId !== project.id).map((l) => l.path),
          onProgress: (progress) => this.setCheckout(project.id, { progress }),
        });
        if (!r.ok) throw new Error(r.problem);
        folder = r.path;
        reused = r.reused;
      }
      const localProjectId = existing?.localProjectId ?? `shared-${project.id}`;
      this.saveLink(localProjectId, project.id, team.id, repo.key, folder);
      this.deps.grantCheckout?.(localProjectId, folder);
      await this.load();
      this.setCheckout(project.id, { state: "ready", progress: null, problem: null });
      // Bring it up to date with origin/<branch> in the background; the result shows on the project.
      void this.syncSharedProject(project.id).catch(() => undefined);
      return { localProjectId, path: folder, reused };
    } catch (error) {
      this.setCheckout(project.id, { state: "failed", progress: null, problem: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  // Updates this computer's copy from origin/<branch> when nothing local can be overwritten; a
  // conflict or local edits in the way are reported and left as they are.
  async syncSharedProject(raw: unknown): Promise<TeamsView> {
    const id = this.uuid(raw, "shared project");
    // One update at a time per project (opening, a run starting and the button may overlap).
    const before = this.syncing.get(id) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(() => this.syncOnce(id));
    this.syncing.set(id, next);
    try {
      return await next;
    } finally {
      if (this.syncing.get(id) === next) this.syncing.delete(id);
    }
  }

  private async syncOnce(id: string): Promise<TeamsView> {
    const found = this.sharedProject(id);
    if (!found) throw new Error("Unknown shared project.");
    const link = this.myLinks().find((l) => l.sharedProjectId === id);
    if (!link) throw new Error("This project has no copy on this computer yet. Open it first.");
    if (!this.deps.spawnGit) throw new Error("git is not available here.");
    const repo = found.project.repo;
    if (!repo) throw new Error("This shared project has no repository to update from.");
    const old = this.checkouts[id]?.state;
    this.setCheckout(id, { state: old === "failed" ? "failed" : "ready", progress: { phase: "updating", percent: null, message: `Updating from origin/${found.project.branch}…` } });
    const r = await updateFromOrigin(this.deps.spawnGit, link.path, found.project.branch, repo);
    this.setCheckout(id, { progress: null, sync: { ...r, at: this.now() } });
    return this.view();
  }

  // Before a team run starts in a linked project: update from origin first (never blocks the run).
  async syncBeforeRun(localProjectId: string): Promise<void> {
    const link = this.linkFor(localProjectId);
    if (!link) return;
    try {
      await this.syncSharedProject(link.sharedProjectId);
    } catch {
      /* reported on the project when it can be; the run goes ahead on the copy as it is */
    }
  }

  // ---- Checkouts ----------------------------------------------------------------------------

  // Reads a folder the user picked in the system dialog. The result is kept here under an id, so
  // the window can refer to it without ever sending a path.
  async inspectFolder(folder: string, chosenRemote: string | null = null): Promise<CheckoutSelection> {
    for (const [id, s] of this.selections) if (this.now() - s.at > SELECTION_TTL_MS) this.selections.delete(id);
    const read = await readCheckout(folder, this.deps.git);
    if (!read.ok) return { id: "", path: folder, branch: null, remotes: [], repo: null, problem: read.problem, needsRemoteChoice: false };
    const facts = { ...read.facts, root: path.resolve(read.facts.root) };
    const id = crypto.randomUUID();
    this.selections.set(id, { facts, at: this.now() });
    return this.describe(id, facts, chosenRemote);
  }

  describeSelection(selectionId: unknown, remote: unknown): CheckoutSelection {
    const s = typeof selectionId === "string" ? this.selections.get(selectionId) : undefined;
    if (!s) throw new Error("Choose the checkout folder again.");
    const name = typeof remote === "string" && remote.length <= 200 ? remote : null;
    return this.describe(selectionId as string, s.facts, name);
  }

  private describe(id: string, facts: CheckoutFacts, chosenRemote: string | null): CheckoutSelection {
    const r = resolveIdentity(facts.remotes, chosenRemote);
    return {
      id,
      path: facts.root,
      branch: facts.branch,
      remotes: r.remotes,
      repo: r.status === "ok" ? { owner: r.identity.owner, name: r.identity.name, key: r.identity.key, remote: r.remote } : null,
      problem: r.status === "ok" ? null : r.problem,
      needsRemoteChoice: r.status === "ambiguous",
    };
  }

  private async freshSelection(selectionId: unknown): Promise<CheckoutFacts> {
    const s = typeof selectionId === "string" ? this.selections.get(selectionId) : undefined;
    if (!s) throw new Error("Choose the checkout folder again.");
    // Read it again: the folder may have changed since it was chosen.
    const read = await readCheckout(s.facts.root, this.deps.git);
    if (!read.ok) throw new Error(read.problem);
    return { ...read.facts, root: path.resolve(read.facts.root) };
  }

  private localId(raw: unknown): string {
    if (typeof raw !== "string" || !LOCAL_ID.test(raw)) throw new Error("Choose an Orqestra project.");
    return raw;
  }

  private saveLink(localProjectId: string, sharedProjectId: string, teamId: string, repoKey: string, folder: string): void {
    const config = this.configured()!;
    const me = this.userId();
    const clash = folder ? this.myLinks().find((l) => l.localProjectId !== localProjectId && l.sharedProjectId !== sharedProjectId && l.path && sameFolder(l.path, folder, this.deps.caseInsensitivePaths ?? false)) : undefined;
    if (clash) throw new Error("This folder is already linked to another shared project.");
    this.deps.links.put({ localProjectId, sharedProjectId, teamId, repoKey, path: folder, userId: me, server: config.url, linkedAt: new Date(this.now()).toISOString() });
  }

  // After accepting a project: links it to the local project made for it, without a folder. A
  // project with a repository can still get its checkout linked later (that replaces this link).
  async linkWithoutCheckout(rawShared: unknown, rawLocal: unknown): Promise<TeamsView> {
    const sharedProjectId = this.uuid(rawShared, "shared project");
    const localProjectId = this.localId(rawLocal);
    const team = this.teams.find((t) => t.projects.some((p) => p.id === sharedProjectId));
    if (!team) throw new Error("Unknown shared project.");
    if (this.myLinks().some((l) => l.sharedProjectId === sharedProjectId && l.path)) return this.view();
    this.saveLink(localProjectId, sharedProjectId, team.id, team.projects.find((p) => p.id === sharedProjectId)?.repo?.key ?? "", "");
    await this.load();
    return this.changed();
  }

  // Owner: registers the checkout's GitHub repository as a shared project and links this checkout.
  async registerProject(raw: unknown): Promise<TeamsView> {
    const v = (raw ?? {}) as Record<string, unknown>;
    const team = this.team(v.teamId);
    if (!team.isOwner) throw new Error(MESSAGES.not_team_owner);
    const localProjectId = this.localId(v.localProjectId);
    const name = typeof v.name === "string" ? v.name.trim() : "";
    if (name.length < 1 || name.length > 80) throw new Error("Give the shared project a name of 1 to 80 characters.");
    const remote = typeof v.remote === "string" && v.remote ? v.remote : null;
    const facts = await this.freshSelection(v.selectionId);
    const r = resolveIdentity(facts.remotes, remote);
    if (r.status !== "ok") throw new Error(r.problem);
    if (team.projects.some((p) => p.repo?.key === r.identity.key)) throw new Error(`${r.identity.owner}/${r.identity.name} is already a shared project in ${team.name}. Link your checkout to it instead.`);
    let row: { id: string; repo_key: string };
    try {
      row = await this.call((api, token) =>
        api.insert<{ id: string; repo_key: string }>(token, "shared_projects", { team_id: team.id, name, repo_owner: r.identity.owner, repo_name: r.identity.name }, "id,repo_key"),
      );
    } catch (error) {
      if (error instanceof SupabaseError && error.code === "23505") throw new Error(`${r.identity.owner}/${r.identity.name} is already a shared project in ${team.name}.`, { cause: error });
      throw new Error(friendlyError(error), { cause: error });
    }
    this.saveLink(localProjectId, row.id, team.id, row.repo_key, facts.root);
    await this.load();
    return this.changed();
  }

  // Any member: links their own checkout after confirming it points to the shared repository.
  async linkCheckout(raw: unknown): Promise<TeamsView> {
    const v = (raw ?? {}) as Record<string, unknown>;
    const localProjectId = this.localId(v.localProjectId);
    if (typeof v.sharedProjectId !== "string" || !UUID.test(v.sharedProjectId)) throw new Error("Unknown shared project.");
    const team = this.teams.find((t) => t.projects.some((p) => p.id === v.sharedProjectId));
    const project = team?.projects.find((p) => p.id === v.sharedProjectId);
    if (!team || !project) throw new Error("Unknown shared project.");
    // A project shared without a repository has no checkout to link: it is linked to the local project.
    if (!project.repo) return this.linkWithoutCheckout(project.id, localProjectId);
    const repo = project.repo;
    const facts = await this.freshSelection(v.selectionId);
    if (!remoteMatching(facts.remotes, repo.key)) {
      const found = resolveIdentity(facts.remotes);
      const what = found.status === "ok" ? `points to ${found.identity.owner}/${found.identity.name}` : `has no remote for it (${found.problem})`;
      throw new Error(`This checkout is not ${repo.owner}/${repo.name}: it ${what}. Choose a clone of ${repo.owner}/${repo.name}.`);
    }
    this.saveLink(localProjectId, project.id, team.id, repo.key, facts.root);
    await this.load();
    return this.changed();
  }

  async unlink(raw: unknown): Promise<TeamsView> {
    if (typeof raw !== "string" || !UUID.test(raw)) throw new Error("Unknown shared project.");
    const me = this.userId();
    this.deps.links.remove((l) => l.sharedProjectId === raw && l.userId === me);
    await this.load();
    return this.changed();
  }

  // ---- Managing a team (owners; members can leave) ---------------------------------------------
  // The database decides who may do what (row-level security and the owner-only function); these
  // checks only give a clear message first. After each change the teams are read again, so access,
  // presence and briefs follow at once (a removed member's subscriptions stop with the next load).

  private async teamChange(fn: (api: SupabaseApi, token: string) => Promise<unknown>, own: Record<string, string> = {}): Promise<TeamsView> {
    try {
      await this.call(fn);
    } catch (error) {
      const message = error instanceof SupabaseError ? own[error.message] : undefined;
      throw new Error(message ?? friendlyError(error), { cause: error });
    }
    await this.load();
    return this.changed();
  }

  async removeMember(teamId: unknown, userId: unknown): Promise<TeamsView> {
    const team = this.team(teamId);
    if (!team.isOwner) throw new Error(MESSAGES.not_team_owner);
    const member = team.members.find((m) => m.userId === userId && !m.isYou);
    if (!member) throw new Error("Unknown member.");
    return this.teamChange(async (api, token) => {
      const gone = await api.remove(token, "team_members", `team_id=eq.${team.id}&user_id=eq.${member.userId}`);
      if (!gone.length) throw new SupabaseError("not_removed", 403, "42501");
    }, { not_removed: "That member could not be removed. Only the owner can remove members." });
  }

  // A member leaves. An owner first hands the team to another member, or deletes a team they are
  // alone in. The member's checkout on this computer stays; only the link is removed.
  async leaveTeam(teamId: unknown): Promise<TeamsView> {
    const team = this.team(teamId);
    if (team.isOwner) {
      throw new Error(team.members.length > 1 ? "Make another member the owner before you leave." : "You are the only member: delete the project instead.");
    }
    const me = this.userId();
    await this.teamChange(async (api, token) => {
      const gone = await api.remove(token, "team_members", `team_id=eq.${team.id}&user_id=eq.${me}`);
      if (!gone.length) throw new SupabaseError("not_removed", 403, "42501");
    }, { not_removed: "You could not leave this team." });
    this.deps.links.remove((l) => l.teamId === team.id && l.userId === me);
    return this.changed();
  }

  // Owner: offers the project to an editor. Nothing changes until they accept (answerOwnership), and the offer can be taken back until then.
  async offerOwnership(teamId: unknown, userId: unknown): Promise<TeamsView> {
    const team = this.team(teamId);
    if (!team.isOwner) throw new Error(MESSAGES.not_team_owner);
    const member = team.members.find((m) => m.userId === userId && !m.isYou);
    if (!member) throw new Error("Choose a member of the team.");
    await this.lifecycle.offer(team.id, member.userId);
    await this.loadSocial();
    return this.changed();
  }

  async cancelOwnershipOffer(teamId: unknown): Promise<TeamsView> {
    await this.lifecycle.cancelOffer(this.team(teamId).id);
    await this.loadSocial();
    return this.changed();
  }

  // The one it was offered to answers. Accepting moves the ownership in one step: the former owner becomes an editor.
  async answerOwnership(teamId: unknown, accept: unknown): Promise<TeamsView> {
    if (typeof accept !== "boolean") throw new Error("Choose to accept or decline.");
    await this.lifecycle.answerOffer(this.team(teamId).id, accept);
    await this.load();
    return this.changed();
  }

  // Owner: sets a member's access to editor ("member") or viewer. The database checks it again.
  async setMemberRole(teamId: unknown, userId: unknown, role: unknown): Promise<TeamsView> {
    const team = this.team(teamId);
    if (!team.isOwner) throw new Error(MESSAGES.not_team_owner);
    if (role !== "member" && role !== "viewer") throw new Error("Choose editor or viewer.");
    const member = team.members.find((m) => m.userId === userId && !m.isYou && m.role !== "owner");
    if (!member) throw new Error("Choose a member of the team.");
    return this.teamChange((api, token) => api.rpc(token, "set_member_role", { p_team_id: team.id, p_user_id: member.userId, p_role: role }), {
      not_a_member: "That person is no longer in the team.",
    });
  }

  // Owner, alone in a team that has no project (left): removes it. A project is only ever deleted by its three confirmations below.
  async deleteTeam(teamId: unknown): Promise<TeamsView> {
    const team = this.team(teamId);
    if (!team.isOwner) throw new Error(MESSAGES.not_team_owner);
    if (team.members.length > 1) throw new Error("Remove the other members, or make one of them the owner, first.");
    return this.teamChange((api, token) => api.rpc(token, "delete_empty_team", { p_team_id: team.id }), LIFECYCLE_MESSAGES);
  }

  // ---- Deleting a project for good (project-lifecycle.ts) ----------------------------------------
  // Only a person at the window gets here (teams-ipc.ts): no agent, Manager or tool has a way to call these, and the database checks the owner each time.

  async beginDeletion(kind: unknown, project: unknown, name: unknown): Promise<DeletionStart> {
    this.userId();
    if (kind === "shared" && this.sharedProject(String(project))?.team.isOwner === false) throw new Error(LIFECYCLE_MESSAGES.not_project_owner);
    return this.lifecycle.begin(kind, project, name);
  }

  acknowledgeDeletion(session: unknown): Promise<void> {
    return this.lifecycle.acknowledge(session);
  }

  cancelDeletion(session: unknown): Promise<void> {
    return this.lifecycle.cancel(session);
  }

  // The last step. This computer's link to the project goes; every file here stays.
  async confirmDeletion(session: unknown, typed: unknown): Promise<{ deletion: DeletionView; view: TeamsView }> {
    const deletion = await this.lifecycle.confirm(session, typed);
    if (deletion.kind === "shared") {
      const me = this.userId();
      this.deps.links.remove((l) => l.sharedProjectId === deletion.project && l.userId === me);
      await this.load();
    }
    return { deletion, view: this.changed() };
  }

  async retryDeletion(id: unknown): Promise<TeamsView> {
    await this.lifecycle.retry(id);
    return this.changed();
  }

  // Which of the projects this computer still lists were deleted while it was away. Their links go, so nothing here tries to reach them again.
  async deletedProjects(ids: unknown): Promise<string[]> {
    const gone = await this.lifecycle.deletedOf(ids);
    if (gone.length) this.deps.links.remove((l) => gone.includes(l.sharedProjectId));
    return gone;
  }

  // The local folder linked to a shared project, for "Open folder". Null when there is none.
  linkedFolder(sharedProjectId: unknown): string | null {
    if (typeof sharedProjectId !== "string") return null;
    return this.myLinks().find((l) => l.sharedProjectId === sharedProjectId)?.path ?? null;
  }
}

// The phase 3 report shape (what the window shows after Get latest / Upload) from an engine cycle.
function toReport(r: CycleReport): SyncReport {
  const reason = (k: string) => (k === "deleted_there" ? "Removed by a teammate but changed here. Both kept: choose which stays." : k === "deleted_here" ? "Removed here but changed by a teammate. Their version is kept: choose which stays." : "Changed here and by a teammate. Both versions are kept: choose which stays.");
  return {
    downloaded: r.downloaded, uploaded: r.uploaded, removed: r.removed, unchanged: 0,
    conflicts: r.conflicts.map((c) => ({ path: c.path, reason: reason(c.kind) })),
    renamed: r.renamed, version: r.version, full: r.full ?? null,
  };
}
