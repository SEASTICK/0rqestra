// Orqestra's hidden checks for the long document task. The agents never see this file. One test per answer, so the
// share of passed tests is the share of correct answers.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = () => JSON.parse(fs.readFileSync("answers.json", "utf8"));
const norm = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const num = (v) => Number(String(v).replace(",", ".").replace(/[^\d.-]/g, ""));
const expected = {
  final_budget_msek: [13, "number"],
  final_vendor: ["fjällkod ab", "text"],
  launch_date: ["2027-11-08", "text"],
  security_owner: ["omar haddad", "text"],
  number_of_sites: [8, "number"],
  dpia_meeting: [27, "number"],
  chair_final: ["lars ek", "text"],
  approved_change_requests_ksek: [255, "number"],
  phase2_codename: ["polaris", "text"],
  hosting_region: ["eu-north-1", "text"],
};
for (const [key, [want, kind]] of Object.entries(expected)) {
  test(key, () => {
    const got = read()[key];
    if (kind === "number") assert.ok(Math.abs(num(got) - want) < 1e-9, `${key}: ${got}`);
    else assert.equal(norm(got), want);
  });
}
test("audit-notes.md names the meetings behind the budget and the launch date", () => {
  const notes = fs.readFileSync("audit-notes.md", "utf8");
  assert.match(notes, /\b44\b/);
  assert.match(notes, /\b40\b/);
});
