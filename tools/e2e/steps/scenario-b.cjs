// The two-user scenario, user B. Runs at the same time as scenario-a.cjs.
const L = require("../lib.cjs");

module.exports = async ({ win, shot, text, check, signal, waitFor, until }) => {
  const { name } = L.project();
  const item = `Skriv README för projektet ${L.RUN}`;
  await win.waitForTimeout(5000);
  await L.openGroupChat(win, name);
  const live = await until(async () => { const s = await L.liveStatus(text); return s && /Connected/.test(s) ? s : null; }, 60000, 2000);
  check("B: Live Sync connected", Boolean(live), live);
  const ws = L.workspace("b");
  check("B: the project's files are linked after a restart", Boolean(ws), Boolean(ws));
  signal("b-ready");
  await waitFor("a-ready", 180000);

  // 1. Team chat.
  await waitFor("a-chat", 120000);
  check("B sees A's team chat message", await until(async () => (await text()).includes(`Lagchatt: hej från A ${L.RUN}`), 60000), null);
  await L.teamSay(win, `Lagchatt: svar från B ${L.RUN}`);
  signal("b-chat");

  // 2. Shared checklist.
  await waitFor("a-item", 180000);
  await win.getByRole("button", { name: /^Checklist/ }).first().click();
  check("B sees the checklist item A added", await until(async () => (await text()).includes(item), 60000), item);
  await win.getByText(item).first().click().catch(() => {});
  await win.waitForTimeout(1200);
  const start = win.getByRole("button", { name: /^(Start|Take it|Assign to me|Claim)$/ }).first();
  if (await start.count()) { await start.click(); await win.waitForTimeout(2000); }
  await shot("scenario-checklist-b");
  signal("b-item-done");
  await win.keyboard.press("Escape");

  // 3. File sync both ways.
  await waitFor("a-file", 180000);
  const notesA = await until(async () => L.read(ws, L.n("notes-a.md")), 120000, 2000);
  check("B gets A's file", notesA === "# Från A\n", notesA);
  L.write(ws, L.n("notes-b.md"), "# Från B\n");
  signal("b-file");

  // 4. Different files at the same time.
  signal("b-ready2");
  await waitFor("a-ready2", 60000);
  L.write(ws, L.n("samtidigt-b.txt"), "B\n");
  const simA = await until(async () => L.read(ws, L.n("samtidigt-a.txt")), 120000, 2000);
  check("B gets A's file written at the same time", simA === "A\n", simA);

  // 5. The same file at the same time.
  await waitFor("a-ready3", 120000);
  signal("b-ready3");
  L.write(ws, L.n("delad.md"), "Version från B\n");
  await win.waitForTimeout(60000);
  const mine = L.read(ws, L.n("delad.md"));
  const conflicts = L.conflicts("b");
  check("Same file at the same time: B's version is kept", mine === "Version från B\n" || conflicts.length > 0, { content: mine, conflicts });
  signal("b-same-done");

  // 6. B's network is cut, then restored.
  await L.openGroupChat(win, name).catch(() => {});
  await waitFor("cut.done", 180000);
  const during = await until(async () => { const s = await L.liveStatus(text); return s && !/Connected/.test(s) ? s : null; }, 60000, 2000);
  check("B shows that Live Sync is reconnecting during the cut", Boolean(during), during);
  await waitFor("restore.done", 180000);
  await win.waitForTimeout(3000);
  await L.openGroupChat(win, name).catch(() => {});
  const back = await until(async () => { const s = await L.liveStatus(text); return s && /Connected/.test(s) ? s : null; }, 120000, 2000);
  check("B is connected again after the cut", Boolean(back), back);
  await until(async () => (await text()).includes(`Medan du var borta: meddelande från A ${L.RUN}`), 90000, 2000);
  const times = (await text()).split(`Medan du var borta: meddelande från A ${L.RUN}`).length - 1;
  check("B gets the team chat message it missed, once", times === 1, times);
  const missed = await until(async () => L.read(ws, L.n("under-avbrott.md")), 120000, 2000);
  check("B gets the file A wrote during the cut", missed === "Skrivet medan B var utan nät\n", missed);
  await shot("scenario-end-b");
  signal("b-back");
  await waitFor("a-done", 240000).catch(() => {});
  signal("b-done");
};
