import { describe, expect, it } from "vitest";
import { DirectApprovals, directNeeds } from "./direct-approvals";

const both = { commands: true, browser: true };
const cmd = { commands: true, browser: false };
const web = { commands: false, browser: true };
const R1 = "req-allow-0001";
const R2 = "req-other-0002";

describe("Allow / Deny for commands and Chrome, kept in main", () => {
  it("lets nothing through without an approval, and a single Allow covers one request", () => {
    const a = new DirectApprovals();
    expect(a.take("p1", { commands: false, browser: false }, R1)).toBe(true);
    expect(a.take("p1", cmd, R1)).toBe(false);
    a.allow("p1", cmd, "once", R1);
    expect(a.take("p2", cmd, R1)).toBe(false);
    expect(a.take("p1", web, R1)).toBe(false);
    expect(a.take("p1", cmd, R1)).toBe(true);
    expect(a.take("p1", cmd, R1)).toBe(false);
  });
  it("binds a single Allow to the request it answers: no other message, task or agent can use it", () => {
    const a = new DirectApprovals();
    a.allow("p1", both, "once", R1);
    expect(a.take("p1", cmd, R2)).toBe(false);
    expect(a.take("p1", cmd, R1)).toBe(true);
    expect(a.take("p1", cmd, R1)).toBe(false);
    // An Allow without a valid request id grants nothing.
    a.allow("p1", cmd, "once");
    a.allow("p1", cmd, "once", "x");
    expect(a.take("p1", cmd, R1)).toBe(false);
    expect(a.take("p1", cmd, "x")).toBe(false);
  });
  it("lets a single Allow expire if it is not used soon", () => {
    let t = 0;
    const a = new DirectApprovals(() => t);
    a.allow("p1", both, "once", R1);
    t = 11 * 60_000;
    expect(a.take("p1", cmd, R1)).toBe(false);
  });
  it("keeps a standing approval until it is revoked, and tells listeners what is left", () => {
    const a = new DirectApprovals();
    a.allow("p1", both, "standing");
    expect(a.take("p1", both, R1)).toBe(true);
    expect(a.take("p1", both, R1)).toBe(true);
    const seen: unknown[] = [];
    a.onRevoke((projectId, left) => seen.push([projectId, left]));
    a.revoke("p1", { browser: true });
    expect(a.take("p1", cmd, R1)).toBe(true);
    expect(a.take("p1", web, R1)).toBe(false);
    a.revoke("p1");
    expect(a.take("p1", cmd, R1)).toBe(false);
    expect(seen).toEqual([["p1", { ...cmd, web: false }], ["p1", { commands: false, browser: false, web: false }]]);
  });
  it("revoking also takes back a single Allow not yet used", () => {
    const a = new DirectApprovals();
    a.allow("p1", cmd, "once", R1);
    a.revoke("p1");
    expect(a.take("p1", cmd, R1)).toBe(false);
  });
  it("reads only what a send asks for, and nothing without direct work", () => {
    expect(directNeeds({ directCommands: true })).toEqual({ commands: false, browser: false });
    expect(directNeeds({ direct: true, directBrowser: true })).toEqual(web);
  });
});

describe("web search, asked while the reply waits", () => {
  const W = { commands: false, browser: false, web: true };
  it("asks once per reply: Allow covers that reply's later searches, and only that reply", async () => {
    const a = new DirectApprovals();
    let shown = 0;
    const first = a.ask("p1", R1, W, () => { shown += 1; });
    expect(shown).toBe(1);
    expect(a.answer("p2", R1, "once")).toBe(false);
    expect(a.answer("p1", R1, "once")).toBe(true);
    expect(await first).toBe(true);
    expect(await a.ask("p1", R1, W, () => { shown += 1; })).toBe(true);
    expect(shown).toBe(1);
    void a.ask("p1", R2, W, () => { shown += 1; });
    expect(shown).toBe(2);
    // The answer was for an open question only.
    expect(a.answer("p1", "req-never-asked", "once")).toBe(false);
  });
  it("Deny: no, and the same reply is not asked again", async () => {
    const a = new DirectApprovals();
    let shown = 0;
    const p = a.ask("p1", R1, W, () => { shown += 1; });
    a.answer("p1", R1, "deny");
    expect(await p).toBe(false);
    expect(await a.ask("p1", R1, W, () => { shown += 1; })).toBe(false);
    expect(shown).toBe(1);
  });
  it("Always allow holds for the project, is kept in the store, and is revoked by name only", async () => {
    let saved: string[] = [];
    const store = { load: () => saved, save: (ids: string[]) => { saved = ids; } };
    const a = new DirectApprovals(Date.now, store);
    const p = a.ask("p1", R1, W, () => {});
    a.answer("p1", R1, "standing");
    expect(await p).toBe(true);
    expect(saved).toEqual(["p1"]);
    expect(await a.ask("p1", R2, W, () => { throw Error("asked"); })).toBe(true);
    expect(await new DirectApprovals(Date.now, store).ask("p1", R2, W, () => { throw Error("asked"); })).toBe(true);
    // The Deny of the commands card does not take back web search.
    a.revoke("p1", { commands: true, browser: true });
    expect(a.standingWeb()).toEqual(["p1"]);
    a.revoke("p1", { web: true });
    expect(a.standingWeb()).toEqual([]);
    expect(saved).toEqual([]);
    let shown = false;
    void a.ask("p1", "req-after-revoke", W, () => { shown = true; });
    expect(shown).toBe(true);
  });
  it("a reply that ends answers its open question no and forgets its answer", async () => {
    const a = new DirectApprovals();
    const p = a.ask("p1", R1, W, () => {});
    a.finish(R1);
    expect(await p).toBe(false);
    expect(a.answer("p1", R1, "once")).toBe(false);
  });
  it("ignores a stored list that is not project ids", () => {
    const a = new DirectApprovals(Date.now, { load: () => ["ok-1", "../etc", 5 as never], save: () => {} });
    expect(a.standingWeb()).toEqual(["ok-1"]);
  });
});
