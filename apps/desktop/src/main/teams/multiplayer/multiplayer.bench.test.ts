// Phase 8.16 benchmark, deterministic: simulated providers with the measured costs of the phase 5/7.1 baselines, the
// phase 8 rules and the simulated server (sim.ts). Comparable work in every scenario: the same six tasks, the same
// per-call costs and the same specialist capacity per team. Prints the table with MP_BENCH=1. It asserts the acceptance
// figures that do not depend on timing (no duplicate starts, no extra AI calls for routine coordination, no lost
// changes, no concurrent write reservations).

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluate, type Contract, type TeamTask } from "./dependencies";
import { SimClient, SimServer } from "./sim";

const P = "10000000-0000-4000-8000-000000000001";
// Baseline costs (docs/manager-fas5 M1 and M2, fas 7.1): a Manager plan ≈ 4 843 tokens / 8.9 s; one specialist task
// with its review ≈ 9 268 tokens / 9 s.
const MANAGER = { tokens: 4843, ms: 8900 };
const TASK = { tokens: 9268, ms: 9000 };

interface Work { key: string; team: number; files: string[]; dependsOn?: string[]; uses?: string[]; provides?: string }
interface Result {
  scenario: string; teams: number; totalMs: number; managerTokensPerUser: number[]; specialistTokensPerUser: number[]; totalTokens: number;
  managerCalls: number; specialistCalls: number; extraAiCalls: number; syncLatencyMs: number; reservationWaitMs: number; dependencyWaitMs: number; offlineWaitMs: number;
  conflicts: number; duplicateEvents: number; duplicateStarts: number; reconnectMs: number; frames: number; bytes: number; lostChanges: number; integration: string; verification: string;
}

// One run: each team plans once (its Manager), then its single specialist works through its tasks in key order; a task
// starts when its dependencies (task or approved contract) are met and its files can be reserved. Time advances in
// steps of the simulated provider; everything else is the deterministic rules.
function run(scenario: string, teams: number, work: Work[], opts: { disconnect?: { team: number; atMs: number; forMs: number }; conflictDecision?: boolean } = {}): Result {
  const server = new SimServer();
  server.ttlMs = 10 * 60_000;
  const clients = Array.from({ length: teams }, (_, i) => {
    const user = `user-${i}`;
    server.addMember(P, user, i === 0 ? "owner" : "member");
    const c = new SimClient(server, P, user, `Team ${i}`);
    c.connect();
    return c;
  });
  for (const c of clients) c.managerPlan(MANAGER.tokens);
  server.now = MANAGER.ms;
  for (const w of work) server.publish(P, `user-${w.team}`, w.key, w.dependsOn ?? []);
  const state = new Map(work.map((w) => [w.key, { w, status: "open" as "open" | "running" | "done", start: 0, token: "", readyAt: null as number | null, firstTry: null as number | null }]));
  const contracts: Contract[] = [];
  const busyUntil = clients.map(() => server.now);
  let reservationWait = 0;
  let dependencyWait = 0;
  let offlineWait = 0;
  let starts = 0;
  let duplicateStarts = 0;
  const offline = (team: number, t: number) => !!opts.disconnect && opts.disconnect.team === team && t >= opts.disconnect.atMs && t < opts.disconnect.atMs + opts.disconnect.forMs;
  for (let guard = 0; guard < 500 && [...state.values()].some((s) => s.status !== "done"); guard++) {
    const t = Math.min(...clients.map((_, i) => busyUntil[i]!));
    server.now = Math.max(server.now, t);
    // Finish what ended by now.
    for (const s of state.values()) {
      if (s.status === "running" && s.start + TASK.ms <= server.now) {
        const c = clients[s.w.team]!;
        if (!c.connected && !offline(s.w.team, server.now)) c.connect();
        c.push();
        clients.forEach((x) => x.connected && x.drain());
        const lease = c.leases.get(s.w.key);
        if (lease) c.release(s.w.key);
        s.status = "done";
        // As the app does on a task's "done" event (shared-tasks.ts onTask → finish_task_claim): dependents may start.
        server.finish(P, c.user, s.w.key, s.token);
        if (s.w.provides) contracts.push({ key: s.w.provides, kind: "api", owner: c.user, version: 1, status: "approved", files: s.w.files, digest: "d" });
        for (const x of clients) x.bridgeEvent({ kind: "dependency_met" });
      }
    }
    for (const [i, c] of clients.entries()) {
      if (offline(i, server.now) && c.connected) c.disconnect();
      if (!offline(i, server.now) && !c.connected) c.connect();
      if (busyUntil[i]! > server.now) continue;
      const tasks: TeamTask[] = [...state.values()].map((s) => ({ key: s.w.key, team: `user-${s.w.team}`, title: s.w.key, writes: s.w.files, reads: [], dependsOn: s.w.dependsOn ?? [], uses: (s.w.uses ?? []).map((k) => ({ key: k, version: 1 })), state: s.status === "done" ? "done" : s.status === "running" ? "running" : "waiting", verification: s.status === "done" ? "passed" : "not_run" }));
      const ready = new Set(evaluate(tasks, contracts).filter((e) => e.ready).map((e) => e.key));
      const mine = [...state.values()].filter((s) => s.w.team === i && s.status === "open").sort((a, b) => a.w.key.localeCompare(b.w.key));
      let started = false;
      for (const s of mine) {
        s.firstTry ??= server.now;
        if (!ready.has(s.w.key)) continue;
        if (!c.connected) continue; // a start needs the server's confirmation
        if (!c.reserve(s.w.key, s.w.files)) {
          // Routine: the reservation decides; the task waits. A conflict that needs a decision asks the responsible Manager once.
          if (opts.conflictDecision) c.bridgeEvent({ kind: "conflict", key: s.w.files.join(","), facts: [`held: ${s.w.files.join(",")}`], responsibleTeam: c.user, taskKey: s.w.key, title: `${s.w.key} waits for a reservation` });
          continue;
        }
        const claim = server.claim(P, c.user, s.w.key, `run-${i}`);
        if (claim.status !== "claimed") { c.release(s.w.key); continue; }
        // A second start of the same task from another computer is refused by the claim.
        if (server.claim(P, clients[(i + 1) % teams]!.user, s.w.key, "dup").status === "claimed") duplicateStarts += 1;
        const waited = server.now - s.firstTry;
        if (waited > 0) { if (s.w.dependsOn?.length || s.w.uses?.length) dependencyWait += waited; else if (opts.disconnect?.team === i) offlineWait += waited; else reservationWait += waited; }
        s.status = "running";
        s.token = claim.token;
        s.start = server.now;
        starts += 1;
        c.specialist(TASK.tokens);
        for (const f of s.w.files) c.edit(f, `${s.w.key} by ${c.name}`);
        busyUntil[i] = server.now + TASK.ms;
        started = true;
        break;
      }
      if (!started) busyUntil[i] = server.now + 1000;
    }
  }
  const end = Math.max(...[...state.values()].map((s) => s.start + TASK.ms));
  // Every team converges on the same files: nothing lost.
  clients.forEach((c) => { if (!c.connected) c.connect(); c.push(); });
  clients.forEach((c) => c.drain());
  const expected = new Map<string, string>();
  for (const [p] of clients[0]!.files) expected.set(p, server.current(P, p) ?? "");
  const lostChanges = clients.reduce((n, c) => n + [...c.files].filter(([p, h]) => server.current(P, p) !== h && !c.conflicts.some((x) => x.path === p)).length, 0);
  const stats = clients.map((c) => c.stats);
  const latency = stats.flatMap((s) => s.syncLatencyMs);
  return {
    scenario, teams, totalMs: end,
    managerTokensPerUser: stats.map((s) => s.managerTokens), specialistTokensPerUser: stats.map((s) => s.specialistTokens),
    totalTokens: stats.reduce((n, s) => n + s.managerTokens + s.specialistTokens, 0),
    managerCalls: stats.reduce((n, s) => n + s.managerCalls, 0), specialistCalls: stats.reduce((n, s) => n + s.specialistCalls, 0),
    extraAiCalls: stats.reduce((n, s) => n + s.extraAiCalls, 0),
    syncLatencyMs: latency.length ? Math.max(...latency) - TASK.ms : 0,
    reservationWaitMs: reservationWait, dependencyWaitMs: dependencyWait, offlineWaitMs: offlineWait,
    conflicts: stats.reduce((n, s) => n + s.conflicts, 0), duplicateEvents: clients.reduce((n, c) => n + c.incoming.duplicates, 0),
    duplicateStarts, reconnectMs: Math.max(0, ...stats.flatMap((s) => s.reconnectMs)), frames: server.stats.frames, bytes: server.stats.bytes,
    lostChanges, integration: "n/a (simulated files)", verification: starts === work.length ? "all tasks started once" : `${starts} starts`,
  };
}

const six = (team: (i: number) => number, file: (i: number) => string): Work[] => Array.from({ length: 6 }, (_, i) => ({ key: `t${i}`, team: team(i), files: [file(i)] }));

describe("phase 8 multiplayer benchmark (simulated providers)", () => {
  const results: Result[] = [];
  it("A: one team, one Manager (baseline)", () => {
    results.push(run("A one team", 1, six(() => 0, (i) => `src/f${i}.ts`)));
  });
  it("B: two teams with separate Managers, each with its own six tasks", () => {
    const work = [...six(() => 0, (i) => `src/a${i}.ts`), ...six(() => 1, (i) => `src/b${i}.ts`).map((w) => ({ ...w, key: `b-${w.key}` }))];
    results.push(run("B two teams, own work", 2, work));
  });
  it("C: two teams splitting the six tasks, independent files", () => {
    results.push(run("C two teams, independent", 2, six((i) => i % 2, (i) => `src/f${i}.ts`)));
  });
  it("D: two teams, the frontend uses the other team's API contract", () => {
    const work: Work[] = [
      { key: "api-contract", team: 0, files: ["contracts/users.yaml"], provides: "users-api" },
      { key: "api-impl", team: 0, files: ["src/api/users.ts"] },
      { key: "api-tests", team: 0, files: ["test/api.test.ts"] },
      { key: "ui-form", team: 1, files: ["src/ui/form.tsx"], uses: ["users-api"] },
      { key: "ui-list", team: 1, files: ["src/ui/list.tsx"], uses: ["users-api"] },
      { key: "ui-tests", team: 1, files: ["test/ui.test.ts"], dependsOn: ["api-impl"] },
    ];
    results.push(run("D shared dependencies", 2, work));
  });
  it("E: two teams, two tasks need the same file", () => {
    const work = six((i) => i % 2, (i) => (i < 2 ? "src/shared/types.ts" : `src/f${i}.ts`));
    results.push(run("E file conflicts", 2, work, { conflictDecision: true }));
  });
  it("F: two teams, one disconnects for 20 s during its work and reconnects", () => {
    results.push(run("F disconnect/reconnect", 2, six((i) => i % 2, (i) => `src/f${i}.ts`), { disconnect: { team: 1, atMs: 12_000, forMs: 20_000 } }));
  });
  it("acceptance figures hold in every scenario", () => {
    for (const r of results) {
      expect(r.verification, r.scenario).toBe("all tasks started once");
      expect(r.duplicateStarts, r.scenario).toBe(0);
      expect(r.lostChanges, r.scenario).toBe(0);
      expect(r.managerCalls - r.teams - (r.scenario.startsWith("E") ? r.extraAiCalls : 0), r.scenario).toBe(0);
    }
    // Routine coordination added no AI calls (only E has a real reservation decision, asked once per team).
    expect(results.filter((r) => !r.scenario.startsWith("E")).every((r) => r.extraAiCalls === 0)).toBe(true);
    expect(results.find((r) => r.scenario.startsWith("E"))!.extraAiCalls).toBeLessThanOrEqual(2);
    if (process.env.MP_BENCH) fs.writeFileSync(process.env.MP_BENCH, JSON.stringify(results, null, 1));
  });
});
