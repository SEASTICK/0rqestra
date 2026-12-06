// Pairing, user B: accepts A's friend request (unless already friends), then accepts the project invitation
// ("Accept & Join Project"). Runs at the same time as pair-a.cjs.
const L = require("../lib.cjs");

module.exports = async ({ win, shot, text, log, check, signal, waitFor, until }) => {
  const me = L.state("b");
  const peer = L.state("a");
  await win.waitForTimeout(5000);
  await waitFor("a-friend-asked", 180000);

  const before = me.friends.find((f) => f.username === peer.username)?.state ?? "none";
  log("friendship before", before);
  if (before !== "friend") {
    // A's request arrives as "incoming"; B accepts it (when B had asked, A accepted it instead).
    const accepted = await until(async () => {
      await win.getByRole("button", { name: /^Friends/ }).first().click();
      await win.waitForTimeout(1500);
      const accept = win.getByRole("button", { name: /^Accept$/ });
      if (before !== "outgoing" && await accept.count()) { await accept.first().click(); await win.waitForTimeout(2500); return "accepted"; }
      return before === "outgoing" ? "accepted by A" : null;
    }, 120000, 4000);
    await shot("pair-friends-b");
    check("A and B are friends", Boolean(accepted), accepted);
  } else {
    check("A and B are friends", true, "already");
  }
  signal("b-friend-ok");

  await waitFor("invited", 300000);
  const project = L.project();
  const join = await until(async () => {
    const b = win.getByRole("button", { name: /^Accept & Join/ });
    return (await b.count()) ? b.first() : null;
  }, 90000, 2000);
  if (join) await join.click();
  const joined = await until(async () => (await text()).includes(project.name) && L.workspace("b") ? true : null, 180000, 3000);
  await shot("pair-joined-b");
  check("B accepts the invitation and gets the project with its files", Boolean(join && joined), { invitationShown: Boolean(join), linked: Boolean(L.workspace("b")) });
  signal("joined");
  await waitFor("a-pair-done", 180000).catch(() => {});
};
