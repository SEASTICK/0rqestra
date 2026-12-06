// The two-user scenario, user A. Runs at the same time as scenario-b.cjs, after a restart of both apps.
// Team chat, the shared checklist, file sync both ways, simultaneous edits, and B's network being cut.
const L = require("../lib.cjs");

module.exports = async ({ win, shot, text, check, signal, waitFor, until }) => {
  const peer = L.state("b");
  const { name } = L.project();
  const item = `Skriv README för projektet ${L.RUN}`;
  await win.waitForTimeout(5000);
  await L.openGroupChat(win, name);
  const live = await until(async () => { const s = await L.liveStatus(text); return s && /Connected/.test(s) ? s : null; }, 60000, 2000);
  check("A: Live Sync connected", Boolean(live), live);
  const ws = L.workspace("a");
  check("A: the project's files are linked after a restart", Boolean(ws), Boolean(ws));
  signal("a-ready");
  await waitFor("b-ready", 180000);

  // 1. Team chat.
  await L.teamSay(win, `Lagchatt: hej från A ${L.RUN}`);
  signal("a-chat");
  await waitFor("b-chat", 120000);
  check("A sees B's team chat message", await until(async () => (await text()).includes(`Lagchatt: svar från B ${L.RUN}`), 60000), null);

  // 2. Shared checklist: A adds an item for B, B starts it.
  await win.getByRole("button", { name: /^Checklist/ }).first().click();
  await win.waitForTimeout(1000);
  await win.getByRole("button", { name: "Add item" }).click();
  await win.waitForTimeout(1000);
  await win.getByPlaceholder("What needs doing?").fill(item);
  const select = win.locator("select:visible").last();
  const options = await select.locator("option").allInnerTexts();
  const forB = options.find((o) => o.includes(peer.username));
  if (forB) await select.selectOption({ label: forB });
  await win.getByRole("button", { name: "Add", exact: true }).click();
  await win.waitForTimeout(2000);
  signal("a-item");
  await waitFor("b-item-done", 180000).catch(() => {});
  const row = async () => { const t = await text(); const i = t.indexOf(item); return i < 0 ? null : t.slice(i, i + 200); };
  const started = await until(async () => { const r = await row(); return r && /In progress/.test(r) ? r : null; }, 60000, 2000);
  check("A sees that B started the checklist item", Boolean(started), started || await row());
  await shot("scenario-checklist");
  await win.keyboard.press("Escape");

  // 3. File sync both ways.
  L.write(ws, L.n("notes-a.md"), "# Från A\n");
  signal("a-file");
  await waitFor("b-file", 180000);
  const notesB = await until(async () => L.read(ws, L.n("notes-b.md")), 120000, 2000);
  check("A gets B's file", notesB === "# Från B\n", notesB);

  // 4. Different files at the same time.
  await waitFor("b-ready2", 60000);
  signal("a-ready2");
  L.write(ws, L.n("samtidigt-a.txt"), "A\n");
  const simB = await until(async () => L.read(ws, L.n("samtidigt-b.txt")), 120000, 2000);
  check("A gets B's file written at the same time", simB === "B\n", simB);

  // 5. The same file at the same time: neither version may silently disappear.
  signal("a-ready3");
  await waitFor("b-ready3", 60000);
  L.write(ws, L.n("delad.md"), "Version från A\n");
  await win.waitForTimeout(60000);
  const mine = L.read(ws, L.n("delad.md"));
  const conflicts = L.conflicts("a");
  check("Same file at the same time: A's version is kept", mine === "Version från A\n" || conflicts.length > 0, { content: mine, conflicts });
  signal("a-same-done");
  await waitFor("b-same-done", 120000);

  // 6. B's network is cut; A goes on working.
  signal("cut");
  await waitFor("cut.done", 30000);
  await win.waitForTimeout(8000);
  await L.openGroupChat(win, name).catch(() => {});
  await L.teamSay(win, `Medan du var borta: meddelande från A ${L.RUN}`);
  L.write(ws, L.n("under-avbrott.md"), "Skrivet medan B var utan nät\n");
  await win.waitForTimeout(25000);
  const during = await until(async () => { const t = await L.accessText(win); return /Offline/.test(t) ? t : null; }, 90000, 5000);
  check("A sees B offline during the network cut", Boolean(during), during);
  signal("restore");
  await waitFor("restore.done", 30000);
  await waitFor("b-back", 300000).catch(() => {});
  const after = await until(async () => { const t = await L.accessText(win); return /Online/.test(t) ? t : null; }, 150000, 5000);
  check("A sees B online again after the cut", Boolean(after), after);
  await shot("scenario-end");
  signal("a-done");
  await waitFor("b-done", 120000).catch(() => {});
};
