/* eslint-disable no-undef, @typescript-eslint/no-require-imports -- a plain CommonJS script (Playwright is loaded from where it is installed); page.evaluate runs in the window */
// Two real windows of the built desktop app, an owner's and a member's, go through Project Settings, handing over, leaving and deleting, against a local
// stand-in for the account server (server.mjs). Electron's sandbox is on: run it as a user that is not root, never with --no-sandbox.
//   LW_ELECTRON=<electron> LW_APP=<apps/desktop> LW_DIR=<writable folder> LW_PORT=<port of server.mjs> node drive.cjs
const { _electron } = require('playwright');
const fs = require('fs');
const path = require('path');
const DIR = process.env.LW_DIR;
const URLX = `http://127.0.0.1:${process.env.LW_PORT}`;
let failed = 0;
const check = (name, ok, value) => { if (!ok) failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` :: ${JSON.stringify(value)}`}`); };
const srv = async (js) => { const r = await fetch(`${URLX}/test`, { method: 'POST', body: JSON.stringify({ js }) }); const t = await r.text(); if (!r.ok) throw new Error(t); return JSON.parse(t); };

async function start(name) {
  const home = path.join(DIR, `home-${name}`);
  fs.mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), ORQESTRA_SUPABASE_URL: URLX, ORQESTRA_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', ORQESTRA_LIVE_URL: `ws://127.0.0.1:${Number(process.env.LW_PORT) + 1}` };
  delete env.NODE_OPTIONS; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: process.env.LW_ELECTRON, args: [process.env.LW_APP, `--user-data-dir=${path.join(DIR, 'ud', name)}`], env, timeout: 90000, chromiumSandbox: true });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(String(e)));
  await win.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
  await win.waitForTimeout(3000);
  return { name, app, win, errors, shot: (n) => win.screenshot({ path: path.join(DIR, `${n}.png`) }) };
}
const teams = (c, fn, ...args) => c.win.evaluate(([f, a]) => window.orqestra.teams[f](...a), [fn, args]);
async function signIn(c) {
  await teams(c, 'register', `${c.name}@example.test`, c.name, 'Correct-horse-9', 'Correct-horse-9');
  await teams(c, 'verifyCode', await srv(`s.signupCodes.get('${c.name}@example.test')`), { keep: false });
  await c.win.waitForTimeout(1500);
  for (let i = 0; i < 4; i += 1) {
    const b = c.win.getByRole('button', { name: /^(Later|Not now|Skip|Continue|Skip for now|Get started)$/ });
    if (!(await b.count())) break;
    await b.first().click().catch(() => {});
    await c.win.waitForTimeout(700);
  }
}
const menu = async (c, project, item) => {
  await c.win.locator('.nav-project').filter({ hasText: project }).first().hover();
  await c.win.getByRole('button', { name: `More for ${project}` }).first().click();
  if (item) await c.win.getByRole('menuitem', { name: item }).first().click();
};
const items = async (c, project) => { await menu(c, project); const t = await c.win.locator('.project-menu-list').innerText(); await c.win.keyboard.press('Escape'); return t; };
const dialog = (c) => c.win.locator('[role=dialog]').last();
const press = (c, name) => dialog(c).getByRole('button', { name, exact: true }).click();
const listed = (c, project) => c.win.locator('.nav-project').filter({ hasText: project }).count();
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };
module.exports = { start, signIn, teams, menu, items, dialog, press, listed, until, srv, check };

async function newProject(c, name) {
  await c.win.getByRole('button', { name: 'New project' }).first().click();
  const w = c.win.locator('form.new-project-wizard');
  await w.waitFor({ timeout: 15000 });
  await w.getByLabel('Project name').fill(name);
  // The dialog is one step by default; a Cloud workspace is chosen in the full steps.
  await w.getByRole('button', { name: 'Advanced options' }).click();
  const next = () => w.getByRole('button', { name: 'Next', exact: true }).click();
  await next();
  await w.locator('[data-choice="cloud"]').click();
  await next();
  await w.locator('[data-choice="none"]').click();
  await next(); await next();
  await w.getByRole('button', { name: 'Create', exact: true }).click();
  await until(async () => (await w.count()) === 0, 60000);
}

if (require.main === module) (async () => {
  const ada = await start('ada');
  const ben = await start('ben');
  const wins = [ada, ben];
  try {
    // The sandbox: the window's process is really sandboxed, and nothing on the command line turned it off.
    for (const c of wins) check(`${c.name}: the window runs in Electron's sandbox`, await c.app.evaluate(({ app }) => !process.argv.includes('--no-sandbox') && !app.commandLine.hasSwitch('no-sandbox')), 'no-sandbox');
    // Linux says it too: the renderer runs under a seccomp filter (2) and cannot gain privileges.
    const sandboxed = async (c, page, what) => {
      const pid = await (await c.app.browserWindow(page)).evaluate((w) => w.webContents.getOSProcessId());
      const st = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      check(`${c.name}: ${what} has a seccomp filter and no new privileges`, /Seccomp:\s+2/.test(st) && /NoNewPrivs:\s+1/.test(st), st.match(/Seccomp:.*|NoNewPrivs:.*/g));
    };
    for (const c of wins) await sandboxed(c, c.win, 'the renderer');
    for (const c of wins) await signIn(c);
    await srv(`(() => { const [a, b] = ['ada', 'ben'].map((n) => s.users.get(n + '@example.test')); s.friendships.push({ id: 'f1', requester: a, addressee: b, status: 'accepted' }); return 1; })()`);
    for (const c of wins) await teams(c, 'status', true);
    await newProject(ada, 'Padel & Co');
    await ada.shot('01-created');
    check('ada: the project is in the sidebar', await listed(ada, 'Padel & Co') === 1);
    const shared = await srv('s.projects[0]?.id');
    check('ada: the project is shared, with a Cloud workspace', Boolean(shared), shared);

    // Ben is invited in the window's own Access dialog and joins from the card.
    await menu(ada, 'Padel & Co', /^Add a teammate/);
    await dialog(ada).getByRole('radio').first().click();
    await press(ada, 'Send invitation');
    await ada.win.waitForTimeout(800);
    await ada.win.keyboard.press('Escape');
    await teams(ben, 'status', true);
    await ben.win.getByRole('button', { name: /^Accept & Join/ }).click();
    check('ben: the project opens for the member', await until(async () => await listed(ben, 'Padel & Co') === 1, 40000));
    await teams(ada, 'status', true);

    // Who sees what.
    const adaMenu = await items(ada, 'Padel & Co');
    const benMenu = await items(ben, 'Padel & Co');
    check('ada: her menu has Project Settings, and neither Leave nor Delete', /Project Settings/.test(adaMenu) && !/Leave Project|Delete/.test(adaMenu), adaMenu);
    check('ben: his menu has Leave Project, and no Delete', /Leave Project/.test(benMenu) && !/Delete/.test(benMenu), benMenu);
    await menu(ben, 'Padel & Co', /^Project Settings/);
    let t = await dialog(ben).innerText();
    await ben.shot('02-member-settings');
    check('ben: his settings have Leave Project, and no Danger Zone, Transfer or Delete', /Leave Project/.test(t) && !/Danger Zone|Transfer Ownership|Delete Project/.test(t), t);
    const direct = await ben.win.evaluate((id) => window.orqestra.teams.deletionBegin('shared', id).then(() => 'began', (e) => String(e)), shared);
    check('ben: calling the deletion straight from the window is refused', /Only the project's owner/.test(direct), direct);

    // Handing over: an offer, taken back, offered again, accepted.
    await ben.win.keyboard.press('Escape');
    await menu(ada, 'Padel & Co', /^Project Settings/);
    t = await dialog(ada).innerText();
    await ada.shot('03-owner-settings');
    check('ada: her settings have Transfer Ownership and the Danger Zone, and no Leave', /Transfer Ownership/.test(t) && /Danger Zone/.test(t) && !/Leave Project/.test(t), t);
    const offer = async () => {
      await dialog(ada).getByLabel('New owner').selectOption({ index: 1 });
      await press(ada, 'Transfer…');
      await ada.win.getByRole('button', { name: 'Send offer' }).click();
      return until(async () => /Waiting for ben/.test(await ada.win.locator('.project-settings').innerText()));
    };
    check('ada: the offer waits for Ben', await offer());
    check('ada: she owns the project until he accepts', await srv(`s.teams[0].owner_id === s.users.get('ada@example.test')`));
    await press(ada, 'Take back the offer');
    check('ada: the offer can be taken back', await until(async () => (await srv('s.offers.length')) === 0));
    await offer();
    await ada.shot('04-offer-sent');
    await ada.win.keyboard.press('Escape');
    // Ada has a deletion under way (two steps taken) when the ownership goes.
    const open = await ada.win.evaluate(async (id) => { const s = await window.orqestra.teams.deletionBegin('shared', id); await window.orqestra.teams.deletionAcknowledge(s.session); return s; }, shared);
    await teams(ben, 'status', true);
    await ben.win.locator('.project-notices').getByRole('button', { name: 'Accept', exact: true }).waitFor();
    await ben.shot('05-offer-received');
    await ben.win.locator('.project-notices').getByRole('button', { name: 'Accept', exact: true }).click();
    check('ben: he owns the project after accepting', await until(async () => srv(`s.teams[0].owner_id === s.users.get('ben@example.test')`)));
    const stale = await ada.win.evaluate(({ id, name }) => window.orqestra.teams.deletionConfirm(id, name).then(() => 'deleted', (e) => String(e)), { id: open.session, name: open.name });
    check('ada: her open confirmation is worth nothing after the handover', /Nothing was deleted/.test(stale), stale);
    await teams(ada, 'status', true);
    const after = await items(ada, 'Padel & Co');
    check('ada: as an editor she has Leave Project', /Leave Project/.test(after), after);

    // Back to Ada, so that Ben can leave and Ada delete.
    await menu(ben, 'Padel & Co', /^Project Settings/);
    await dialog(ben).getByLabel('New owner').selectOption({ index: 1 });
    await press(ben, 'Transfer…');
    await ben.win.getByRole('button', { name: 'Send offer' }).click();
    await until(async () => (await srv('s.offers.length')) === 1);
    await ben.win.keyboard.press('Escape');
    await teams(ada, 'status', true);
    await ada.win.locator('.project-notices').getByRole('button', { name: 'Accept', exact: true }).click();
    await until(async () => srv(`s.teams[0].owner_id === s.users.get('ada@example.test')`));
    await teams(ben, 'status', true);

    // Hosting: the one shared app node, its row, and the same state for both. The worker is made up (server.mjs); the windows are real.
    await srv(`(() => { s.host.artifacts.push({ id: '70000000-0000-4000-8000-000000000001', artifact_key: '0123456789abcdef', kind: 'app', name: 'Padel game', icon: 'globe', entry: 'game/package.json', app_kind: 'web', hosting_project: null, hosting_owner: null, version: 1, deleted_at: null }); return 1; })()`);
    const openApp = async (c) => {
      // Another project first, so the project's nodes are read again (a real server announces a new node; the stand-in does not).
      await c.win.locator('.nav-project').first().locator('.project-button').click();
      await c.win.locator('.nav-project').filter({ hasText: 'Padel & Co' }).first().locator('.project-button').click();
      const tree = c.win.getByRole('button', { name: 'Show Tree' });
      if (await tree.count()) await tree.first().click().catch(() => {});
      const node = c.win.getByText('Padel game', { exact: true });
      if (!await until(async () => (await node.count()) > 0, 40000)) return false;
      await node.first().click();
      return until(async () => (await c.win.locator('.hosting-bar').count()) === 1);
    };
    const bar = (c) => c.win.locator('.hosting-bar');
    const click = (c, name) => bar(c).getByRole('button', { name, exact: true }).click();
    for (const c of wins) check(`${c.name}: the shared app node opens with its hosting row`, await openApp(c), await c.shot(`node-${c.name}`).then(() => null));
    await ada.shot('05a-hosting-not-deployed');
    await click(ben, 'Deploy');
    const seen = [];
    check('ben: building shows after Deploy', await until(async () => { const t = (await bar(ben).innerText()).split('\n')[0]; if (seen.at(-1) !== t) seen.push(t); return /Building/i.test(t); }), seen);
    for (const c of wins) check(`${c.name}: the same deploy is running`, await until(async () => /Running/i.test(await bar(c).innerText()), 30000), await bar(c).innerText());
    check('one deploy, one hosting for both', await srv('s.host.builds === 1'));

    // It is seen here and nowhere else: each opens the one running game in a window of their own app.
    for (const c of wins) { const html = await bar(c).innerHTML(); check(`${c.name}: there is no address and no link to give anyone`, !/https?:|padel-1234|Share|Copy link/i.test(html) && /Open App/.test(html), html); }
    // Under "Remote" the preview panel shows the running app too: a page of its own, lying over the panel.
    const panel = (c) => c.app.evaluate(async ({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) {
        for (const v of w.contentView.children) {
          if (!v.webContents || v.webContents === w.webContents || !v.webContents.getURL().startsWith('http://127.0.0.1')) continue;
          const read = (js) => v.webContents.executeJavaScript(js);
          return { visible: v.getVisible(), bounds: v.getBounds(), url: v.webContents.getURL(), text: await read('document.body.innerText'), reach: await read('[typeof window.orqestra, typeof window.require].join()') };
        }
      }
      return null;
    });
    for (const c of wins) check(`${c.name}: the preview panel shows the running game inside the app`, await until(async () => /You are player/.test((await panel(c))?.text ?? '')), await panel(c));
    const inPanel = await panel(ada);
    const stage = await ada.win.locator('.preview-hosted-place').boundingBox();
    check('ada: it lies over the panel’s stage and has no way to the app', inPanel.visible && inPanel.reach === 'undefined,undefined' && Math.abs(inPanel.bounds.x - stage.x) <= 2 && Math.abs(inPanel.bounds.width - stage.width) <= 2, { inPanel, stage });
    await ada.shot('05-panel-ada');
    await click(ada, 'Open Files');
    check('ada: a dialog over the panel takes the page away', await until(async () => (await panel(ada))?.visible === false), await panel(ada));
    await ada.win.keyboard.press('Escape');
    check('ada: and it is back when the dialog closes', await until(async () => (await panel(ada))?.visible === true), await panel(ada));
    await click(ada, 'Local');
    check('ada: Local takes the server’s page out of the panel', await until(async () => (await panel(ada)) === null), await panel(ada));
    await click(ada, 'Remote');
    check('ada: and Remote brings it back', await until(async () => /You are player/.test((await panel(ada))?.text ?? '')), await panel(ada));
    const hosted = {};
    const text = (c) => hosted[c.name].locator('body').innerText();
    for (const c of wins) {
      const opened = c.app.waitForEvent('window', { timeout: 20000 });
      await click(c, 'Open App');
      hosted[c.name] = await opened;
      // The page asks "leave?" when it is left. The window does not (hosted-windows.ts), so Playwright finds no question to answer.
      hosted[c.name].on('dialog', (d) => d.accept().catch(() => {}));
      check(`${c.name}: Open App shows the running game in a window here`, await until(async () => /You are player/.test(await text(c))), await text(c).catch(String));
      check(`${c.name}: the window is named after the project, not by the page`, await (await c.app.browserWindow(hosted[c.name])).evaluate((w) => w.getTitle()) === 'Padel game');
      await sandboxed(c, hosted[c.name], 'the hosted window');
    }
    for (const c of wins) check(`${c.name}: with the app in its own window, the panel steps aside`, await until(async () => (await panel(c)) === null), await panel(c));
    check('both are in the same game, on one server', await until(async () => /2 playing/.test(await text(ada)) && /2 playing/.test(await text(ben))) && await srv('s.players.clients.size === 2'), [await text(ada), await text(ben)]);
    // The panels were in the game first, so the windows are not players 1 and 2.
    const adaPlayer = /You are player (\d+)/.exec(await text(ada))?.[1];
    await hosted.ada.getByRole('button', { name: 'Serve' }).click();
    check('ben: what Ada does in it shows for him', await until(async () => new RegExp(`Player ${adaPlayer} served`).test(await text(ben))), await text(ben));
    await hosted.ada.screenshot({ path: path.join(DIR, '05-hosted-ada.png') });
    await hosted.ben.screenshot({ path: path.join(DIR, '05-hosted-ben.png') });
    const inside = await hosted.ben.evaluate(async (port) => ({
      app: [typeof window.orqestra, typeof window.require, typeof window.process], cookie: document.cookie, popup: window.open('https://example.com/') === null,
      computer: await fetch(`http://127.0.0.1:${port}/test`, { mode: 'no-cors' }).then(() => 'reached', () => 'blocked'),
      allowed: (await Promise.all(['microphone', 'camera', 'geolocation', 'notifications', 'clipboard-read'].map((name) => navigator.permissions.query({ name })))).filter((p) => p.state !== 'denied').map((p) => p.name),
    }), process.env.LW_PORT);
    check('ben: the page has no way to the app, its key, the computer, the microphone or the like', JSON.stringify(inside) === JSON.stringify({ app: ['undefined', 'undefined', 'undefined'], cookie: '', popup: true, computer: 'blocked', allowed: [] }), inside);
    const at = hosted.ben.url();
    await hosted.ben.evaluate(() => { location.href = 'https://example.com/'; });
    await hosted.ben.waitForTimeout(500);
    check('ben: the page cannot take the window anywhere else', hosted.ben.url() === at && /2 playing/.test(await text(ben)), hosted.ben.url());
    check('no other program on the computer gets in', (await fetch(at)).status === 403);
    await click(ada, 'Build log');
    check('ada: the build log', await until(async () => /built version 1/.test(await bar(ada).innerText())), await bar(ada).innerText());
    await srv('(s.host.failNext = true, 1)');
    await click(ada, 'Redeploy');
    check('ada: a failed build has its own log, and the earlier version still runs', await until(async () => /broken on purpose/.test(await bar(ada).innerText()) && /Running/i.test(await bar(ada).innerText()), 30000), await bar(ada).innerText());
    await ada.shot('05b-build-log');
    await click(ada, 'Runtime log');
    await srv(`(s.host.logs.find((l) => l.kind === 'runtime').lines.push('player joined'), 1)`);
    check('ada: the runtime log follows the running app', await until(async () => /player joined/.test(await bar(ada).innerText())), await bar(ada).innerText());
    await click(ben, 'Secrets');
    await bar(ben).getByLabel('Secret name').fill('API_KEY');
    await bar(ben).getByLabel('Secret value').fill('value-1234');
    await click(ben, 'Save');
    check('ben: a secret is saved, and its value is nowhere in the window again', await until(async () => /API_KEY/.test(await bar(ben).innerText())) && !(await ben.win.content()).includes('value-1234') && await bar(ben).getByLabel('Secret value').inputValue() === '');
    await ben.shot('05c-secrets');
    await click(ben, 'Stop');
    check('ada: Ben’s Stop shows for her too', await until(async () => /Stopped/i.test(await bar(ada).innerText()), 20000), await bar(ada).innerText());
    check('ada: her game ends with it', await until(async () => /Not connected/.test(await text(ada))), await text(ada));
    await hosted.ada.reload();
    check('ada: the window says that it is not running', /This project is not running right now/.test(await text(ada)), await text(ada));
    await hosted.ada.screenshot({ path: path.join(DIR, '05-hosted-stopped.png') });
    await click(ada, 'Run');
    check('ada: it comes back by itself when the project runs again', await until(async () => /You are player/.test(await text(ada)), 20000), await text(ada));
    await hosted.ben.reload();
    check('ben: and for him', await until(async () => /2 playing/.test(await text(ben))), await text(ben));
    // Closing its own window gives the panel the app back; opening it again takes it.
    await (await ada.app.browserWindow(hosted.ada)).evaluate((w) => w.destroy());
    check('ada: closing that window brings the panel back', await until(async () => /You are player/.test((await panel(ada))?.text ?? '')), await panel(ada));
    const again = ada.app.waitForEvent('window', { timeout: 20000 });
    await click(ada, 'Open App');
    hosted.ada = await again;
    hosted.ada.on('dialog', (d) => d.accept().catch(() => {}));
    check('ada: and opening it again takes it out of the panel', await until(async () => (await panel(ada)) === null && /2 playing/.test(await text(ben))), await panel(ada));
    await click(ada, 'Open Files');
    check('ada: Open Files shows the project’s own files', await until(async () => (await ada.win.locator('[role=dialog]').count()) > 0));
    await ada.shot('05d-open-files');
    await ada.win.keyboard.press('Escape');
    // A viewer sees it run and can start nothing.
    await srv(`(() => { s.members.find((m) => m.user_id === s.users.get('ben@example.test')).role = 'viewer'; return 1; })()`);
    await teams(ben, 'status', true);
    check('ben: as a viewer the row has nothing that changes the hosting', await until(async () => { const t = await bar(ben).getByRole('button').allInnerTexts(); return t.includes('Open Files') && t.includes('Open App') && !t.some((x) => /Deploy|Redeploy|Run|Stop|Restart|Previous|log|Secrets|Share/.test(x)); }), await bar(ben).getByRole('button').allInnerTexts());
    const refused = await ben.win.evaluate((p) => window.orqestra.hosting.request(p.p, 'deploy', null, { sharedProjectId: p.s, key: '0123456789abcdef' }).then(() => 'taken', (e) => String(e)), { p: `${shared}-0123456789abcdef`, s: shared });
    check('ben: as a viewer a deploy straight from the window is refused', /Only a member/.test(refused), refused);
    await srv(`(() => { s.members.find((m) => m.user_id === s.users.get('ben@example.test')).role = 'member'; return 1; })()`);
    await teams(ben, 'status', true);

    // Leaving. Ben's files stay on his computer, the project stays for Ada.
    const links = () => { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'ud', 'ben', 'teams', 'links.json'), 'utf8')).links; } catch { return []; } };
    const folder = links().find((l) => l.path)?.path;
    if (folder) fs.writeFileSync(path.join(folder, 'mine.txt'), 'local');
    await menu(ben, 'Padel & Co', /^Leave Project/);
    await ben.shot('06-leave');
    await press(ben, 'Leave Project');
    check('ben: the project is off his list', await until(async () => await listed(ben, 'Padel & Co') === 0));
    check('ben: his files are still on his computer', Boolean(folder) && fs.existsSync(path.join(folder, 'mine.txt')), folder);
    check('the project is still there for the others', await srv('s.projects.length === 1 && s.members.length === 1'));
    check('ben: leaving deleted nothing', await srv('s.deletions.length === 0'));
    check('ben: the game he had open ends, and Ada plays on', await until(async () => /Not connected/.test(await text(ben)) && /1 playing/.test(await text(ada))), [await text(ben), await text(ada)]);
    await hosted.ben.reload();
    check('ben: and it does not open for him again', /This project is not shared with you/.test(await text(ben)), await text(ben));

    // He comes back as a member and is offline for the deletion.
    await srv(`(() => { s.members.push({ team_id: s.teams[0].id, user_id: s.users.get('ben@example.test'), email: '', role: 'member' }); return 1; })()`);
    await teams(ben, 'status', true);
    await teams(ada, 'status', true);
    const back = await ben.win.evaluate(async () => { const v = await window.orqestra.teams.status(true); return v.teams.length; });
    check('ben: he is a member again', back === 1, back);

    // The three steps.
    const adaFolder = JSON.parse(fs.readFileSync(path.join(DIR, 'ud', 'ada', 'teams', 'links.json'), 'utf8')).links.find((l) => l.path)?.path;
    fs.writeFileSync(path.join(adaFolder, 'game.js'), 'local work');
    await srv(`(() => { const p = s.projects[0].id; for (const i of [1, 2, 3]) { const sha = String(i).repeat(64); s.workspaceBlobs.push({ project_id: p, sha256: sha, size: 9, state: 'stored', uploaded_by: null, created_at: 0, released_at: null }); s.storageObjects.set(p + '/blobs/' + sha, Buffer.from('123456789')); } s.hostingLeft = 1; return 1; })()`);
    const untouched = () => srv('s.projects.length === 1 && s.deletions.length === 0 && s.storageObjects.size >= 3');
    await menu(ada, 'Padel & Co', /^Project Settings/);
    await press(ada, 'Delete Project…');
    t = await dialog(ada).innerText();
    await ada.shot('07-step1');
    check('step 1 asks the question, says everyone loses it, and has Cancel and Continue', /Delete this project permanently\?/.test(t) && /every member/.test(t) && /Cancel/.test(t) && /Continue/.test(t), t);
    await press(ada, 'Cancel');
    check('cancel in step 1 changes nothing', await untouched());

    await menu(ada, 'Padel & Co', /^Project Settings/);
    await press(ada, 'Delete Project…');
    await press(ada, 'Continue');
    await dialog(ada).getByText('What will be deleted').waitFor();
    t = await dialog(ada).innerText();
    await ada.shot('08-step2');
    check('step 2 lists what goes and what stays', ['Hosting', 'Cloud files', 'Project history', 'Agent tree', 'Secrets', 'Deployment history', 'Shared resources', 'GitHub repository'].every((x) => t.includes(x)), t);
    check('step 2: Continue waits for the box', await dialog(ada).getByRole('button', { name: 'Continue', exact: true }).isDisabled());
    check('nothing is deleted after step 1', await untouched());
    await dialog(ada).getByRole('checkbox').check();
    await press(ada, 'Back');
    check('Back goes to step 1 and gives the confirmation up', /permanently\?/.test(await dialog(ada).innerText()) && await until(async () => srv('s.deletionSessions.size === 0')));
    await press(ada, 'Continue');
    await dialog(ada).getByText('What will be deleted').waitFor();
    check('the box is empty again after Back', !(await dialog(ada).getByRole('checkbox').isChecked()));
    await dialog(ada).getByRole('checkbox').check();
    await press(ada, 'Continue');
    const input = dialog(ada).getByLabel('Project name');
    await input.waitFor();
    const button = dialog(ada).getByRole('button', { name: 'Permanently Delete Project' });
    check('nothing is deleted after step 2', await untouched());
    const off = [];
    for (const wrong of ['', 'Padel', 'padel & co', 'Padel & Co ']) { await input.fill(wrong); off.push(await button.isDisabled()); }
    check('step 3: the button is off for any other name', off.every(Boolean), off);
    await ada.shot('09-step3');
    await ada.win.keyboard.press('Escape');
    check('Escape in step 3 changes nothing and gives the confirmation up', await untouched() && await until(async () => srv('s.deletionSessions.size === 0')));

    await menu(ada, 'Padel & Co', /^Project Settings/);
    await press(ada, 'Delete Project…');
    await press(ada, 'Continue');
    await dialog(ada).getByRole('checkbox').check();
    await press(ada, 'Continue');
    await dialog(ada).getByLabel('Project name').fill('Padel & Co');
    await button.click();
    check('ada: the project is off her list', await until(async () => await listed(ada, 'Padel & Co') === 0));
    const notice = () => ada.win.locator('.project-notices').innerText();
    check('ada: she sees that hosting is being stopped', await until(async () => /Deleting project/.test(await notice()) && /Stopping hosting/.test(await notice())), await notice().catch(() => ''));
    await ada.shot('10-deleting');
    check('the cloud files are deleted by her app, and it is not finished while a server has something left', await until(async () => srv('s.storageObjects.size === 0')) && await srv(`s.deletions.length === 1 && s.projects.length === 0`));
    await srv('(s.deletions[0].hosting = 0, 1)');
    check('ada: it says Project deleted when the server is clean too', await until(async () => /Project deleted/.test(await notice()), 30000), await notice().catch(() => ''));
    await ada.shot('11-deleted');
    check('ada: her files are still on her computer', fs.readFileSync(path.join(adaFolder, 'game.js'), 'utf8') === 'local work');

    // Ben reconnects.
    await teams(ben, 'status', true);
    check('ben: the project is gone when he comes back', await until(async () => await listed(ben, 'Padel & Co') === 0));
    check('ben: his files are still on his computer afterwards', Boolean(folder) && fs.existsSync(path.join(folder, 'mine.txt')));
    await ben.shot('12-member-back');

    // A project's window goes with the person who opened it, and with the app.
    await teams(ada, 'signOut');
    check('ada: her project’s window closes when she signs out', await until(async () => hosted.ada.isClosed()));
    const ended = ben.app.waitForEvent('close', { timeout: 15000 }).then(() => true, () => false);
    await ben.win.close();
    check('ben: closing Orqestra closes the project’s window too', await ended);
  } catch (e) {
    failed += 1;
    console.log('STEP ERROR', String(e).slice(0, 900));
    for (const c of wins) await c.shot(`error-${c.name}`).catch(() => {});
  }
  for (const c of wins) check(`${c.name}: no errors in the window`, c.errors.length === 0, c.errors.slice(0, 3));
  for (const c of wins) await c.app.close().catch(() => {});
  console.log(failed ? `${failed} failed` : 'All checks passed');
  process.exit(failed ? 1 : 0);
})();
