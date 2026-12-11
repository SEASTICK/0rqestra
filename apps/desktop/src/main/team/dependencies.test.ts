import { describe, expect, it } from "vitest";
import { contractText, enforceDependencies, filesNamed, parseContracts, pinnedFiles } from "./dependencies.js";
import { parsePlan, type Plan } from "./plan.js";

const roles = ["Developer", "Tester"];
// The shape of benchmark run B-3: the plan ran the server next to the database task it calls.
const sideBySide = (extra: Record<string, unknown> = {}) => ({
  goal: "A padel booking app",
  tasks: [
    { id: "t2", title: "Database and booking rules", role: "Developer", goal: "Write the SQLite storage and booking rules.", dependsOn: [], deliverables: ["src/db.ts", "src/bookings.ts"] },
    { id: "t3", title: "Express server", role: "Developer", goal: "Serve the API, calling the booking rules in src/bookings.ts.", dependsOn: [], deliverables: ["src/app.ts", "src/server.ts"] },
    { id: "t5", title: "API tests", role: "Tester", goal: "Test the API routes the spec states, through HTTP only.", dependsOn: [], deliverables: ["test/api.test.ts"] },
  ],
  ...extra,
});

describe("dependencies the engine adds itself", () => {
  it("makes a task that names another task's file wait for it, even when the plan runs them side by side, and says why", () => {
    const plan = parsePlan(sideBySide(), roles);
    expect(plan.tasks.find((t) => t.id === "t3")!.dependsOn).toEqual(["t2"]);
    expect(plan.addedDependencies).toEqual([{ taskId: "t3", dependsOn: "t2", file: "src/bookings.ts", reason: "task t3 names src/bookings.ts, which task t2 writes, and no shared contract pins its signatures" }]);
    // Work that uses only what the spec states keeps running at once.
    expect(plan.tasks.find((t) => t.id === "t5")!.dependsOn).toEqual([]);
  });

  it("lets them run side by side when a shared contract pins the file's signatures, and every task receives it", () => {
    const contracts = [{ file: "src/bookings.ts", exports: ["createBooking(db: DatabaseSync, input: NewBooking): Booking", "cancelBooking(db: DatabaseSync, id: number): boolean"] }];
    const plan = parsePlan(sideBySide({ contracts }), roles);
    expect(plan.tasks.find((t) => t.id === "t3")!.dependsOn).toEqual([]);
    expect(plan.addedDependencies).toBeUndefined();
    expect(contractText(plan.contracts)).toContain("src/bookings.ts: createBooking(db: DatabaseSync, input: NewBooking): Booking; cancelBooking(");
  });

  it("does not count names without parameters as a contract", () => {
    expect(pinnedFiles([{ file: "src/bookings.ts", exports: ["createBooking", "cancelBooking"] }]).size).toBe(0);
    const plan = parsePlan(sideBySide({ contracts: [{ file: "src/bookings.ts", exports: ["createBooking", "cancelBooking"] }] }), roles);
    expect(plan.tasks.find((t) => t.id === "t3")!.dependsOn).toEqual(["t2"]);
  });

  it("never makes a circle, and leaves the plan's own order alone", () => {
    const plan: Plan = { goal: "g", tasks: [
      { id: "a", title: "A", role: "Developer", goal: "Uses b.js.", dependsOn: [], deliverables: ["a.js"] },
      { id: "b", title: "B", role: "Developer", goal: "Builds on a.js.", dependsOn: ["a"], deliverables: ["b.js"] },
    ] };
    const { added, skipped } = enforceDependencies(plan);
    expect(added).toEqual([]);
    expect(skipped).toEqual([expect.objectContaining({ taskId: "a", on: "b", reason: expect.stringMatching(/circle/) })]);
    expect(plan.tasks[0]!.dependsOn).toEqual([]);
  });

  it("reads files only from the task's own words, not the plan's goal", () => {
    expect(filesNamed({ id: "x", title: "X", role: "Developer", goal: "Change ./src/a.ts and docs/notes.md, version 1.2.", dependsOn: [], deliverables: ["src/a.ts"] })).toEqual(["docs/notes.md"]);
    expect(parseContracts([{ file: "../etc/passwd", exports: ["x()"] }, { file: "src/x.ts", exports: [] }, "junk"])).toEqual([]);
  });
});
