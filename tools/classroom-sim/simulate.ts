import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitRunner } from "../../apps/desktop/src/main/teams/git-checkout";
import { LinkStore, SessionStore, type SecretBox } from "../../apps/desktop/src/main/teams/local-store";
import { FakeSupabase } from "../../apps/desktop/src/main/teams/fake-supabase.fixture";
import { limitedFetch, type ClassroomLimits } from "../../apps/desktop/src/main/teams/classroom-limits.fixture";
import { TeamsService } from "../../apps/desktop/src/main/teams/teams-service";
// The same retry rule as the account form (the window does not run here, its planner does).
import { retryPlan } from "../../apps/desktop/src/ui/account-ui.mjs";

// N students register and enter their code at the same time, behind one network address, against a LOCAL stand-in for
// Supabase (FakeSupabase) with Supabase's documented limits in front of it. Time is virtual: a run takes about a second.
// It never touches the dev or commercial project: there is no network code in here, only the stand-in.
export interface Outcome { signedIn: boolean; seconds: number; retries: number; lastMessage: string }
export interface Report { students: number; signedIn: number; gaveUp: number; refusedHard: number; retries: number; medianSeconds: number; maxSeconds: number; refused: Record<string, number>; outcomes: Outcome[]; messages: string[] }

const box: SecretBox = { available: () => true, encrypt: (t) => Buffer.from(t), decrypt: (d) => d.toString() };
const mulberry = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

export async function simulateClass(students: number, limits: ClassroomLimits, { arriveWithinSeconds = 5, typeCodeSeconds = 20, seed = 1 } = {}): Promise<Report> {
  const rand = mulberry(seed);
  const server = new FakeSupabase();
  const { fetch, counts } = limitedFetch(server, limits);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-class-"));
  const t0 = server.now;
  const sleepers: { at: number; wake: () => void }[] = [];
  const sleep = (ms: number) => new Promise<void>((wake) => sleepers.push({ at: server.now + ms, wake }));
  const messages = new Set<string>();

  // One step of the form: tries again by itself as the form does, or stops with the words the person sees.
  async function step(fn: () => Promise<unknown>, o: Outcome): Promise<boolean> {
    for (let attempt = 0; ; attempt++) {
      try { await fn(); return true; } catch (e) {
        const message = (e as Error).message;
        const plan = retryPlan(message, attempt, rand);
        o.lastMessage = plan ? plan.text : message;
        messages.add(o.lastMessage);
        if (!plan?.retryInMs) return false;
        o.retries++;
        await sleep(plan.retryInMs);
      }
    }
  }
  async function student(i: number): Promise<Outcome> {
    const o: Outcome = { signedIn: false, seconds: 0, retries: 0, lastMessage: "" };
    const dir = fs.mkdtempSync(path.join(tmp, "u-"));
    const service = new TeamsService({ config: () => ({ ok: true, config: { url: "https://local.test", publishableKey: "sb_publishable_test", source: "sim" } }), fetch, sessions: new SessionStore(path.join(dir, "s.bin"), box), links: new LinkStore(path.join(dir, "l.json")), git: gitRunner(() => process.env), emit: () => {}, now: () => server.now });
    await sleep(Math.floor(rand() * arriveWithinSeconds * 1000));
    const start = server.now;
    const name = `student${i}`;
    if (await step(() => service.register(`${name}@school.test`, `${name}_x`, "Correct-horse-9", "Correct-horse-9"), o)) {
      await sleep(typeCodeSeconds * 1000);
      o.signedIn = await step(() => service.verifyCode("123456"), o);
    }
    o.seconds = Math.round((server.now - start) / 1000);
    return o;
  }

  let finished = false;
  const all = Promise.all(Array.from({ length: students }, (_, i) => student(i)));
  void all.then(() => { finished = true; });
  while (!finished) {
    for (let i = 0; i < 30 && !finished; i++) await new Promise((r) => setImmediate(r));
    if (finished) break;
    if (!sleepers.length) throw new Error("The simulation is stuck: nobody is waiting and nobody is done.");
    sleepers.sort((a, b) => a.at - b.at);
    server.now = Math.max(server.now, sleepers[0]!.at);
    for (const s of sleepers.splice(0, sleepers.length, ...sleepers.filter((s) => s.at > server.now))) if (s.at <= server.now) s.wake();
  }
  const outcomes = await all;
  fs.rmSync(tmp, { recursive: true, force: true });
  const times = outcomes.filter((o) => o.signedIn).map((o) => o.seconds).sort((a, b) => a - b);
  const failed = outcomes.filter((o) => !o.signedIn);
  void t0;
  return {
    students, signedIn: times.length, outcomes, messages: [...messages], refused: counts.refused,
    gaveUp: failed.filter((o) => /still busy/.test(o.lastMessage)).length, refusedHard: failed.filter((o) => !/still busy/.test(o.lastMessage)).length,
    retries: outcomes.reduce((n, o) => n + o.retries, 0), medianSeconds: times[Math.floor(times.length / 2)] ?? 0, maxSeconds: times.at(-1) ?? 0,
  };
}

export function formatReport(title: string, r: Report): string {
  const refused = Object.entries(r.refused).map(([k, n]) => `${k}: ${n}`).join(", ") || "none";
  return [`## ${title}`, `  signed in: ${r.signedIn}/${r.students}   gave up after retries: ${r.gaveUp}   stopped at once (long limit): ${r.refusedHard}`,
    `  automatic retries: ${r.retries}   time to sign in (virtual): median ${r.medianSeconds} s, slowest ${r.maxSeconds} s`, `  refused by the limits: ${refused}`,
    ...r.messages.map((m) => `  shown to a student: "${m}"`)].join("\n");
}
