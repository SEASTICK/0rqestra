// The page used to check source-file isolation on a live worker (examples/isolation-check): only the page itself is published.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectHosting } from "./detect";
import { publishStatic } from "./publish";

const example = path.resolve("apps/cloud/examples/isolation-check");

describe("the isolation check example", () => {
  it("is a static app of which only the page is served", () => {
    const files = fs.readdirSync(example);
    const plan = detectHosting({ packageJson: null, files });
    expect(plan).toMatchObject({ framework: "static", start: null });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isolation-"));
    fs.cpSync(example, dir, { recursive: true });
    fs.writeFileSync(path.join(dir, ".env"), "MUST-NOT-BE-SERVED\n");
    const published = publishStatic(dir, plan.staticDir!);
    expect(published.ok).toBe(true);
    if (published.ok) expect(fs.readdirSync(published.root)).toEqual(["index.html"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
