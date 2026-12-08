import { describe, expect, it } from "vitest";
import { DirectApprovals, directNeeds } from "./direct-approvals";

const both = { commands: true, browser: true };
const cmd = { commands: true, browser: false };
const web = { commands: false, browser: true };

describe("Allow / Deny for commands and Chrome, kept in main", () => {
  it("lets nothing through without an approval, and a single Allow covers one request", () => {
    const a = new DirectApprovals();
    expect(a.take("p1", { commands: false, browser: false })).toBe(true);
    expect(a.take("p1", cmd)).toBe(false);
    a.allow("p1", cmd, "once");
    expect(a.take("p2", cmd)).toBe(false);
    expect(a.take("p1", web)).toBe(false);
    expect(a.take("p1", cmd)).toBe(true);
    expect(a.take("p1", cmd)).toBe(false);
  });
  it("lets a single Allow expire if it is not used soon", () => {
    let t = 0;
    const a = new DirectApprovals(() => t);
    a.allow("p1", both, "once");
    t = 11 * 60_000;
    expect(a.take("p1", cmd)).toBe(false);
  });
  it("keeps a standing approval until it is revoked, and tells listeners what is left", () => {
    const a = new DirectApprovals();
    a.allow("p1", both, "standing");
    expect(a.take("p1", both)).toBe(true);
    expect(a.take("p1", both)).toBe(true);
    const seen: unknown[] = [];
    a.onRevoke((projectId, left) => seen.push([projectId, left]));
    a.revoke("p1", { browser: true });
    expect(a.take("p1", cmd)).toBe(true);
    expect(a.take("p1", web)).toBe(false);
    a.revoke("p1");
    expect(a.take("p1", cmd)).toBe(false);
    expect(seen).toEqual([["p1", cmd], ["p1", { commands: false, browser: false }]]);
  });
  it("revoking also takes back a single Allow not yet used", () => {
    const a = new DirectApprovals();
    a.allow("p1", cmd, "once");
    a.revoke("p1");
    expect(a.take("p1", cmd)).toBe(false);
  });
  it("reads only what a send asks for, and nothing without direct work", () => {
    expect(directNeeds({ directCommands: true })).toEqual({ commands: false, browser: false });
    expect(directNeeds({ direct: true, directBrowser: true })).toEqual(web);
  });
});
