import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resolveHandoff } from "./handoff";
import type { Plan } from "./plan";
import { reviewPrompt } from "./prompts";

// Seen in the commercial end-to-end test (2026-12-06): the reviewer, who has no tools, rejected correct code
// three times because pytest had not been run, which the author could not fix. Unrun checks are reported as
// not verified by the app; they are not a problem for the author.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-review-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("review prompt", () => {
  it("tells the reviewer that unrun tests are not a reason to reject", () => {
    const plan: Plan = { goal: "Stats module", tasks: [{ id: "t1", title: "Write stats.py and tests", role: "Developer", goal: "mean and median", dependsOn: [], deliverables: ["stats.py", "test_stats.py"] }] };
    const task = plan.tasks[0]!;
    const resolved = resolveHandoff(plan, task, tmp, new Map(), 10_000);
    const text = reviewPrompt(plan, task, { id: "r", name: "Fresh eyes", role: "Reviewer" }, { id: "a", name: "Module writer", role: "Developer" }, [], resolved, []);
    expect(text).toMatch(/A problem is something the author can fix by changing the files/);
    expect(text).toMatch(/not been run is not one/);
    expect(text).not.toMatch(/cannot be checked from it, say so in a problem/);
  });
});
