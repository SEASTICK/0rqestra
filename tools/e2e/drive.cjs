// Launches the real desktop app as one separate instance and runs a step script against it.
//   node drive.cjs <instance> <steps.cjs>
// Configuration (see tools/e2e/README.md): E2E_DIR, E2E_APP, E2E_ELECTRON, and optionally E2E_PROXY and E2E_CA.
// Each instance has its own user-data folder (<E2E_DIR>/ud/<instance>) and HOME, so two instances behave like two
// computers. Logs never contain the test accounts' email addresses (they are replaced with <email>).
const { _electron } = require("playwright-core");
const fs = require("fs");
const path = require("path");
const L = require("./lib.cjs");

(async () => {
  const [inst, stepsFile] = process.argv.slice(2);
  const env = { ...process.env, HOME: path.join(L.DIR, `home-${inst}`) };
  if (process.env.E2E_CA) env.NODE_EXTRA_CA_CERTS = process.env.E2E_CA;
  if (process.env.E2E_PROXY) env.NODE_USE_ENV_PROXY = "1";
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    executablePath: process.env.E2E_ELECTRON,
    args: [
      process.env.E2E_APP,
      ...(process.env.E2E_PROXY ? [`--proxy-server=${process.env.E2E_PROXY}`] : []),
      "--password-store=gnome-libsecret",
      `--user-data-dir=${path.join(L.DIR, "ud", inst)}`,
    ],
    env,
    timeout: 90000,
  });
  const main = (d) => String(d).split("\n").filter((l) => l && !/dbus|Fontconfig|dconf/.test(l)).forEach((l) => process.env.MAINLOG && console.log(`[${inst} main]`, L.redact(l.slice(0, 300))));
  app.process().stdout.on("data", main);
  app.process().stderr.on("data", main);
  const win = await app.firstWindow();
  const errors = [];
  win.on("pageerror", (e) => errors.push(String(e)));
  win.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await win.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
  const out = path.join(L.DIR, "out");
  const ctx = {
    inst,
    app,
    win,
    errors,
    shot: (name) => win.screenshot({ path: path.join(out, `${inst}-${name}.png`) }).catch(() => {}),
    text: async () => (await win.innerText("body")).replace(/\n+/g, " | "),
    signal: L.signal,
    waitFor: L.waitFor,
    until: L.until,
    log: (...a) => console.log(`[${inst}]`, ...a.map((x) => L.redact(typeof x === "string" ? x : JSON.stringify(x)))),
  };
  ctx.check = (name, ok, value) => ctx.log(`CHECK ${ok ? "PASS" : "FAIL"} ${name} ::`, JSON.stringify(value ?? null).slice(0, 400));
  const killer = setTimeout(() => { console.log(`[${inst}] HARD TIMEOUT`); app.process().kill("SIGKILL"); process.exit(2); }, Number(process.env.STEP_TIMEOUT || 600000));
  let failed = false;
  try { await require(path.resolve(stepsFile))(ctx); }
  catch (e) { failed = true; ctx.log("STEP ERROR", String(e).slice(0, 800)); await ctx.shot("error"); }
  ctx.log("window errors:", JSON.stringify(errors.slice(0, 10)));
  if (errors.length) ctx.check(`${inst}: no window errors`, false, errors.slice(0, 3));
  clearTimeout(killer);
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5000))]);
  try { app.process().kill("SIGKILL"); } catch { /* already gone */ }
  fs.writeFileSync(path.join(out, `${inst}-${path.basename(stepsFile, ".cjs")}.done`), failed ? "error" : "ok");
  process.exit(0);
})();
