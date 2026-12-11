// What one cloud run may use. The person (or their plan) asks for limits; the operator's ceiling (CLOUD_CEILING) is
// never exceeded, whatever is asked. Every limit is enforced in code by the worker or by the container runtime, never
// by asking the model to stay within it.

export interface CloudLimits {
  // CPU cores (docker --cpus) and memory in MB (--memory, with swap off).
  cpus: number;
  memoryMb: number;
  // Processes and threads in the container (--pids-limit).
  pids: number;
  // The project folder plus everything commands write into it (node_modules included), in MB. Checked while commands
  // run and after each step; a run over it is stopped. /tmp and the home folder are memory-backed with their own size.
  diskMb: number;
  tmpMb: number;
  // Wall-clock time for the whole run, and for one command.
  runMs: number;
  commandMs: number;
  // AI cost for the run, in micro-dollars (the engine's RunBudget, and the gateway's run cap on the server).
  budgetMicros: number;
  // Bytes a run may download through the egress proxy (installs, git clone).
  egressBytes: number;
}

export const CLOUD_CEILING: CloudLimits = {
  cpus: 2,
  memoryMb: 4096,
  pids: 512,
  diskMb: 4096,
  tmpMb: 1024,
  runMs: 2 * 60 * 60_000,
  commandMs: 15 * 60_000,
  budgetMicros: 5_000_000,
  egressBytes: 1_000_000_000,
};

// What a run gets when nothing else is asked: small, so a prototype run costs little.
export const CLOUD_DEFAULTS: CloudLimits = {
  cpus: 1,
  memoryMb: 1024,
  pids: 256,
  diskMb: 1024,
  tmpMb: 256,
  runMs: 30 * 60_000,
  commandMs: 10 * 60_000,
  budgetMicros: 1_000_000,
  egressBytes: 300_000_000,
};

const MIN: CloudLimits = { cpus: 0.25, memoryMb: 128, pids: 32, diskMb: 64, tmpMb: 16, runMs: 60_000, commandMs: 5_000, budgetMicros: 0, egressBytes: 0 };

// Limits from untrusted input (the queue row): anything missing, malformed or out of range falls back or is clamped.
export function clampLimits(asked: unknown, ceiling: CloudLimits = CLOUD_CEILING, defaults: CloudLimits = CLOUD_DEFAULTS): CloudLimits {
  const a = asked && typeof asked === "object" ? (asked as Record<string, unknown>) : {};
  const out = {} as CloudLimits;
  for (const key of Object.keys(defaults) as (keyof CloudLimits)[]) {
    const v = a[key];
    const base = Math.min(defaults[key], ceiling[key]);
    const n = typeof v === "number" && Number.isFinite(v) ? v : base;
    out[key] = Math.max(MIN[key], Math.min(ceiling[key], n));
  }
  // Whole numbers where the runtime wants them.
  for (const key of ["memoryMb", "pids", "diskMb", "tmpMb", "runMs", "commandMs", "budgetMicros", "egressBytes"] as const) out[key] = Math.floor(out[key]);
  out.cpus = Math.round(out.cpus * 100) / 100;
  return out;
}

// Hosts that a command the person approved for the network may reach, through the egress proxy: package registries
// only. GitHub is not on it: a command that could push could send the project anywhere on GitHub, so cloning is done
// by the worker itself (GITHUB_HOSTS), outside the agents' reach.
export const REGISTRY_HOSTS = ["registry.npmjs.org", "registry.yarnpkg.com", "pypi.org", "files.pythonhosted.org"];

// Hosts for the worker's own git clone of the project's repository, before any agent runs.
export const GITHUB_HOSTS = ["github.com", "codeload.github.com", "objects.githubusercontent.com"];
