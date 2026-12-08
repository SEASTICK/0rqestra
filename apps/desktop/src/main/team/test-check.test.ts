import { describe, expect, it } from "vitest";
import { blamedFiles, countResults, findSuites, installArgs, runTests, testArgs, type TestResult } from "./test-check.js";

describe("findSuites", () => {
  it("runs Python tests from the folder with requirements.txt, and Node.js tests with a real test script", () => {
    const pkg: Record<string, string> = {
      "web/package.json": JSON.stringify({ scripts: { test: "vitest run" } }),
      "tool/package.json": JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }),
    };
    const suites = findSuites(["padel/requirements.txt", "padel/app/main.py", "padel/tests/test_api.py", "padel/tests/test_admin.py", "web/package.json", "tool/package.json", "node_modules/x/test_a.py"], (p) => pkg[p] ?? null);
    expect(suites).toEqual([
      { kind: "python", root: "padel", files: ["padel/tests/test_api.py", "padel/tests/test_admin.py"] },
      { kind: "node", root: "web", files: ["web/package.json"] },
    ]);
  });

  it("without requirements.txt runs from the folder above tests/", () => {
    expect(findSuites(["api/main.py", "api/tests/test_main.py"], () => null)).toEqual([{ kind: "python", root: "api", files: ["api/tests/test_main.py"] }]);
  });
});

describe("the containers", () => {
  const suite = { kind: "python" as const, root: "padel", files: [] };
  it("runs the tests without network, without root and without this computer's environment", () => {
    const args = testArgs(suite, "/tmp/x", "n");
    expect(args).toEqual(expect.arrayContaining(["--network", "none", "--cap-drop", "ALL", "--user", "1000:1000"]));
    expect(args.join(" ")).not.toMatch(/KEY|TOKEN|SECRET/i);
    expect(args.filter((a) => a === "-v")).toHaveLength(1);
  });
  it("installs with the network the test environment adds, and nothing else from it", () => {
    const args = installArgs(suite, "/tmp/x", "n", ["--network", "host"]);
    expect(args).toEqual(expect.arrayContaining(["--network", "host", "--cap-drop", "ALL"]));
  });
});

describe("results", () => {
  it("counts pytest's summary", () => {
    expect(countResults("..F.\n1 failed, 13 passed, 2 warnings in 0.4s")).toEqual({ passed: 13, failed: 1 });
    expect(countResults("14 passed in 0.2s")).toEqual({ passed: 14, failed: 0 });
  });
  it("blames the written files the failing output names", () => {
    const result: TestResult = { state: "failed", note: "", suites: [{ kind: "python", root: "padel", files: [], state: "failed", passed: 1, failed: 1, note: "", output: 'File "/work/app/app/main.py", line 40\nFAILED tests/test_api.py::test_cancel' }] };
    expect(blamedFiles(result, ["padel/app/main.py", "padel/tests/test_api.py", "padel/README.md"])).toEqual(["padel/app/main.py", "padel/tests/test_api.py"]);
  });
  it("never says passed without Docker", async () => {
    const r = await runTests(null, "/nowhere", [{ kind: "python", root: "", files: ["test_a.py"] }]);
    expect(r.state).toBe("not_run");
    expect(r.note).toMatch(/Docker is not available/);
  });
});
