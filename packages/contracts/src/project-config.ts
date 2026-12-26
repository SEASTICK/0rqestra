// The one description of what a project is: its type, the platforms it targets, where it runs and what it needs.
// The window saves it on the project (`project.config`), so it follows the account like the rest of the project.
// Pure data and functions with no imports, so the window, the main process and the cloud worker can all use it.
//
// Resource limits are not here on purpose: the worker that enforces them owns them (apps/cloud/src/limits.ts).

export const CONFIG_VERSION = 1;

export type Service = "preview" | "backend" | "database" | "websockets";
export type Multiplayer = "identities" | "leaderboards" | "lobbies" | "realtime";

interface TypeInfo { label: string; services: Service[]; multiplayer: Multiplayer[] }
const t = (label: string, services: Service[] = [], multiplayer: Multiplayer[] = []): TypeInfo => ({ label, services, multiplayer });

export const PROJECT_TYPES = {
  "game-single": t("Singleplayer game", ["preview"]),
  "game-leaderboard": t("Competitive game with leaderboards", ["preview", "backend", "database"], ["identities", "leaderboards"]),
  "game-lobby": t("Multiplayer lobby game", ["preview", "backend", "websockets"], ["identities", "lobbies", "realtime"]),
  "game-persistent": t("Persistent online game", ["preview", "backend", "database", "websockets"], ["identities", "realtime"]),
  "website": t("Static website", ["preview"]),
  "web-app": t("Web application", ["preview", "backend"]),
  "saas": t("SaaS platform", ["preview", "backend", "database"]),
  "ecommerce": t("E-commerce platform", ["preview", "backend", "database"]),
  "mobile-app": t("Mobile application", ["preview"]),
  "desktop-app": t("Desktop application"),
  "social": t("Social platform", ["preview", "backend", "database", "websockets"], ["identities", "realtime"]),
  "ai-app": t("AI application", ["preview", "backend"]),
  "dashboard": t("Dashboard or analytics application", ["preview", "backend", "database"]),
  "api": t("Backend or API service", ["preview", "backend"]),
  "automation": t("Automation tool"),
  "custom": t("Custom project", ["preview"]),
} satisfies Record<string, TypeInfo>;

export type ProjectType = keyof typeof PROJECT_TYPES;

export const PLATFORMS = { web: "Web", windows: "Windows", macos: "macOS", linux: "Linux", ios: "iOS", android: "Android" } as const;
export type Platform = keyof typeof PLATFORMS;

export const HOSTING_MODES = { cloud: "0rqestra Cloud", local: "Local development", external: "External infrastructure" } as const;
export type HostingMode = keyof typeof HOSTING_MODES;

export interface ProjectConfig {
  version: number;
  type: ProjectType;
  platforms: Platform[];
  hosting: HostingMode;
  collaboration: "solo" | "team";
  services: Service[];
  multiplayer: Multiplayer[];
}

const SERVICES: Service[] = ["preview", "backend", "database", "websockets"];
const MODULES: Multiplayer[] = ["identities", "leaderboards", "lobbies", "realtime"];

const own = <T extends object>(o: T, k: unknown): k is keyof T => typeof k === "string" && Object.prototype.hasOwnProperty.call(o, k);
// The known values of `raw`, once each, in the order of `all`.
const some = <T extends string>(all: readonly T[], raw: unknown): T[] => all.filter((x) => Array.isArray(raw) && raw.includes(x));
const platforms = (raw: unknown): Platform[] => {
  const found = some(Object.keys(PLATFORMS) as Platform[], raw);
  return found.length ? found : ["web"];
};

export function newConfig(input: { type?: unknown; platforms?: unknown; hosting?: unknown; collaboration?: unknown } = {}): ProjectConfig {
  const type: ProjectType = own(PROJECT_TYPES, input.type) ? input.type : "custom";
  return {
    version: CONFIG_VERSION,
    type,
    platforms: platforms(input.platforms),
    // The safe default: nothing leaves the computer unless the person chose it.
    hosting: own(HOSTING_MODES, input.hosting) ? input.hosting : "local",
    collaboration: input.collaboration === "team" ? "team" : "solo",
    services: [...PROJECT_TYPES[type].services],
    multiplayer: [...PROJECT_TYPES[type].multiplayer],
  };
}

// What a saved project says. A project from before this has none and reads as a local custom project. `writable` is
// false when a newer app wrote it: then it is shown but never saved over, so nothing the newer app added is lost.
export function readConfig(raw: unknown): { config: ProjectConfig; writable: boolean } {
  const c = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const base = newConfig(c);
  return {
    config: {
      ...base,
      services: Array.isArray(c.services) ? some(SERVICES, c.services) : base.services,
      multiplayer: Array.isArray(c.multiplayer) ? some(MODULES, c.multiplayer) : base.multiplayer,
    },
    writable: !(typeof c.version === "number" && c.version > CONFIG_VERSION),
  };
}

// A change made in the project's settings. A new type adds what it needs and takes nothing away: what a project already
// uses (a database with data in it) is removed only by saying so in `services` or `multiplayer`.
export function changeConfig(config: ProjectConfig, patch: Partial<Omit<ProjectConfig, "version">>): ProjectConfig {
  const next = readConfig({ ...config, ...patch }).config;
  if (patch.type && patch.type !== config.type) {
    const d = PROJECT_TYPES[next.type];
    if (!patch.services) next.services = some(SERVICES, [...config.services, ...d.services]);
    if (!patch.multiplayer) next.multiplayer = some(MODULES, [...config.multiplayer, ...d.multiplayer]);
  }
  return next;
}

const NATIVE: Partial<Record<Platform, string>> = {
  windows: "A Windows build is made and tried on a Windows computer.",
  macos: "A macOS build needs a Mac; signing needs an Apple Developer account.",
  linux: "A Linux build is made and tried on a Linux computer.",
  ios: "An iOS build needs a Mac with Xcode and an Apple Developer account.",
  android: "An Android build needs the Android SDK; publishing needs a Google Play account.",
};

// What the chosen platforms need that 0rqestra Cloud cannot do: it runs web projects, and builds no native apps.
export const platformNotes = (config: ProjectConfig): string[] => config.platforms.flatMap((p) => NATIVE[p] ?? []);

// The summary before a project is made. It promises only what exists today.
export function infrastructureSummary(config: ProjectConfig): string[] {
  const has = (s: Service) => config.services.includes(s);
  const lines: string[] = [];
  if (config.hosting === "cloud") {
    lines.push("A shared workspace in 0rqestra Cloud that keeps everyone's files in step.");
    if (has("preview")) lines.push("Hosting for a web preview, started by itself the first time you open the app.");
    if (has("websockets")) lines.push("WebSocket connections to your project's own server.");
    if (has("database")) lines.push("No database yet: 0rqestra Cloud does not provide one. Your project keeps its data itself.");
  } else if (config.hosting === "external") {
    lines.push("Nothing is prepared: you run the infrastructure yourself.");
  } else {
    lines.push("Files and preview stay on this computer.");
  }
  return [...lines, ...platformNotes(config)];
}

// The few lines an agent gets about the project. No addresses, keys or infrastructure details.
export function agentContext(config: ProjectConfig): string {
  const list = (a: string[]) => (a.length ? a.join(", ") : "none");
  return [
    `Project type: ${PROJECT_TYPES[config.type].label}`,
    `Target platforms: ${config.platforms.map((p) => PLATFORMS[p]).join(", ")}`,
    `Hosting: ${HOSTING_MODES[config.hosting]}`,
    `Needs: ${list(config.services)}`,
    `Multiplayer features: ${list(config.multiplayer)}`,
    ...(config.hosting === "cloud" && config.services.includes("database") ? ["There is no managed database: do not assume one exists."] : []),
  ].join("\n");
}
