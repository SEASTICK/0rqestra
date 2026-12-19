// Pairing, user A: becomes friends with B (unless already), creates this run's shared project with its files in
// the Cloud workspace, and invites B. Runs at the same time as pair-b.cjs.
const L = require("../lib.cjs");
const fs = require("fs");
const path = require("path");

module.exports = async ({ win, shot, log, check, signal, waitFor, until }) => {
  const me = L.state("a");
  const peer = L.state("b");
  const name = `E2E ${L.RUN}`;
  await win.waitForTimeout(5000);
  await L.dismissFirstRun(win);

  // 1. Friends. The relation comes from the account itself (seed), so a second run skips what is done.
  const before = me.friends.find((f) => f.username === peer.username)?.state ?? "none";
  log("friendship before", before);
  if (before !== "friend") {
    await win.getByRole("button", { name: /^Friends/ }).first().click();
    await win.waitForTimeout(2500);
    if (before === "incoming") {
      await win.getByRole("button", { name: /^Accept/ }).first().click();
    } else if (before === "none") {
      await win.getByRole("button", { name: "Add friend" }).first().click();
      await win.waitForTimeout(1200);
      const input = win.locator("input[type=text], input:not([type])").first();
      await input.fill(peer.username);
      await input.press("Enter");
      await win.waitForTimeout(2500);
      await win.getByRole("button", { name: "Send request" }).click();
    }
    await win.waitForTimeout(2500);
    await shot("pair-friends");
  }
  signal("a-friend-asked");
  await waitFor("b-friend-ok", 180000);

  // 2. This run's shared project, with its files in the Cloud workspace.
  await win.keyboard.press("Escape").catch(() => {});
  await L.dismissFirstRun(win);
  // The sidebar has a "New project" button and a plus icon with the same name; both open the same wizard:
  // quick step ("Advanced options"), then name, where the files live (0rqestra Cloud), repository (none), friends and team (skipped), Create.
  await win.getByRole("button", { name: "New project" }).first().click();
  const wizard = win.locator("form.new-project-wizard");
  await wizard.waitFor({ timeout: 30000 });
  const next = () => wizard.getByRole("button", { name: "Next", exact: true }).click();
  await wizard.getByLabel("Project name").fill(name);
  const advanced = wizard.getByRole("button", { name: "Advanced options", exact: true });
  if (await advanced.isVisible().catch(() => false)) await advanced.click();
  await next();
  await wizard.locator('[data-choice="cloud"]').click();
  await next();
  await wizard.locator('[data-choice="none"]').click();
  await next();
  await next();
  await wizard.getByRole("button", { name: "Create", exact: true }).click();
  // The wizard closes itself when every step is done; a failed step stays open with "One step did not work".
  let failed = null;
  const created = await until(async () => {
    if (await win.getByText("One step did not work").count()) {
      failed = (await win.locator(".new-project-wizard").innerText()).slice(0, 400);
      return true;
    }
    return (await win.locator(".new-project-wizard").count()) === 0;
  }, 120000, 2000);
  if (failed) {
    await shot("pair-create-failed");
    throw new Error(`creating the project failed: ${failed}`);
  }
  await shot("pair-created");
  const links = await until(async () => {
    const all = JSON.parse(fs.readFileSync(path.join(L.DIR, "ud", "a", "teams", "links.json"), "utf8")).links;
    return all.filter((l) => l.path).sort((x, y) => String(y.linkedAt).localeCompare(String(x.linkedAt)))[0] ?? null;
  }, 120000, 2000);
  check("A creates a shared project with a Cloud workspace", Boolean(created && links), { created: Boolean(created), linked: Boolean(links) });
  if (!links) throw new Error("the project was not linked to a Cloud workspace");
  L.saveState("project.json", { name, sharedProjectId: links.sharedProjectId });

  // 3. Invite B from Access.
  await L.openProject(win, name);
  // Sharing is in the project's ⋯ menu in the sidebar ("Add a teammate…", earlier "Access…"); older versions had a button.
  const accessButton = win.getByRole("button", { name: /^(Access|Add a teammate)/ });
  if (await accessButton.count()) await accessButton.first().click();
  else {
    await win.getByRole("button", { name: `More for ${name}` }).first().click();
    await win.getByRole("menuitem", { name: /^(Access|Add a teammate)/ }).first().click();
  }
  await win.waitForTimeout(1500);
  const dialog = win.locator("[role=dialog]").last();
  await dialog.getByText(`@${peer.username}`).first().click();
  await win.getByRole("button", { name: "Send invitation" }).click();
  await win.waitForTimeout(2500);
  await shot("pair-invited");
  await win.keyboard.press("Escape");
  signal("invited");
  await waitFor("joined", 240000);
  const seen = await until(async () => { const t = await L.accessText(win); return t.includes(peer.username) && /Editor|Viewer/.test(t) ? t : null; }, 90000, 3000);
  check("B is a member of the project, seen by A", Boolean(seen), seen);
  signal("a-pair-done");
};
