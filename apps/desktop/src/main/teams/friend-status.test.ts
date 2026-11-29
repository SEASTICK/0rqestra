import { describe, expect, it } from "vitest";
import { aggregate, autoState, AWAY_AFTER_MS, FriendActivity, IDLE_AFTER_MS, type MyStatus } from "./friend-status";

describe("my status for friends", () => {
  it("is Online, then Idle after 5 minutes and Away after 15 without activity in 0rqestra", () => {
    expect(autoState(0)).toBe("online");
    expect(autoState(IDLE_AFTER_MS - 1)).toBe("online");
    expect(autoState(IDLE_AFTER_MS)).toBe("idle");
    expect(autoState(AWAY_AFTER_MS - 1)).toBe("idle");
    expect(autoState(AWAY_AFTER_MS)).toBe("away");
  });

  it("goes Idle and Away on its own, and back to Online on activity", () => {
    let now = 1_000_000;
    const changes: MyStatus[] = [];
    const a = new FriendActivity({ now: () => now, onChange: (s) => changes.push(s) });
    expect(a.current()).toEqual({ state: "online", manual: false });
    now += IDLE_AFTER_MS;
    a.tick();
    now += AWAY_AFTER_MS - IDLE_AFTER_MS;
    a.tick();
    a.tick();
    a.record();
    expect(changes).toEqual([{ state: "idle", manual: false }, { state: "away", manual: false }, { state: "online", manual: false }]);
  });

  it("keeps a manual Away through activity until going back to automatic, and remembers it", () => {
    let now = 0;
    const changes: MyStatus[] = [];
    const saved: boolean[] = [];
    const a = new FriendActivity({ now: () => now, onChange: (s) => changes.push(s), onManual: (on) => saved.push(on) });
    a.setManualAway(true);
    now += 60_000;
    a.record();
    a.tick();
    expect(a.current()).toEqual({ state: "away", manual: true });
    a.setManualAway(false);
    expect(a.current()).toEqual({ state: "online", manual: false });
    expect(changes).toEqual([{ state: "away", manual: true }, { state: "online", manual: false }]);
    expect(saved).toEqual([true, false]);
    // Starting again with the saved choice: Away at once.
    expect(new FriendActivity({ manualAway: true, onChange: () => {} }).current()).toEqual({ state: "away", manual: true });
  });
});

describe("a friend's status from their sessions", () => {
  it("uses the most active live session, Away set by hand wins, and no session is Offline", () => {
    expect(aggregate([])).toBeNull();
    expect(aggregate([{ state: "away" }, { state: "idle" }])).toBe("idle");
    expect(aggregate([{ state: "idle" }, { state: "online" }])).toBe("online");
    expect(aggregate([{ state: "online" }, { state: "away", manual: true }])).toBe("away");
    // A session from an older app without a state counts as Online.
    expect(aggregate([{ session: "x" }])).toBe("online");
  });
});
