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
    expect(seen).toEqual([["p1", cmd], ["p1", { commands: false, browser: false }]]);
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
