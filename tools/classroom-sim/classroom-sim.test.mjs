import { describe, expect, it } from "vitest";
import { SUPABASE_DEFAULTS } from "../../apps/desktop/src/main/teams/classroom-limits.fixture.ts";
import { formatReport, simulateClass } from "./simulate.ts";

// 30 students sign up at once, locally. Print the report: CLASSROOM_REPORT=1 npx vitest run tools/classroom-sim
const show = (title, r) => { if (process.env.CLASSROOM_REPORT) console.log(formatReport(title, r)); };
const N = Number(process.env.CLASSROOM_STUDENTS) || 30;

describe("a class signs up together", () => {
  it("custom email with Supabase's defaults (30 an hour): everyone gets in", async () => {
    const r = await simulateClass(N, SUPABASE_DEFAULTS);
    show(`${N} students, custom SMTP, Supabase defaults`, r);
    expect(r.signedIn).toBe(Math.min(N, 30));
  });
  it("one email limit too low (built-in email, assumed 2 an hour): the app retries, then says so plainly and keeps going nowhere", async () => {
    const r = await simulateClass(N, { ...SUPABASE_DEFAULTS, emailsPerHour: 2 });
    show(`${N} students, built-in email (2 an hour, assumed)`, r);
    expect(r.signedIn).toBe(2);
    expect(r.gaveUp).toBe(N - 2);
    expect(r.messages.some((m) => /Many people are signing up right now.*still busy/.test(m))).toBe(true);
  });
  it("our web server's limits per visitor block a class behind one address, with an honest message", async () => {
    const r = await simulateClass(N, { ...SUPABASE_DEFAULTS, emailsPerHour: 100, web: { perMinute: 20, accountsPerHour: 5 } });
    show(`${N} students, web server limits as shipped (20 a minute, 5 new accounts an hour)`, r);
    expect(r.signedIn).toBeLessThan(N);
    expect(r.messages.join(" ")).toMatch(/another network/);
    expect(r.messages.join(" ")).not.toMatch(/friend/);
  });
  it("the web server's limits raised for the event: everyone gets in", async () => {
    const r = await simulateClass(N, { ...SUPABASE_DEFAULTS, emailsPerHour: 100, web: { perMinute: 300, accountsPerHour: 100 } });
    show(`${N} students, web limits raised to 300 a minute and 100 accounts an hour`, r);
    expect(r.signedIn).toBe(N);
  });
});
