// Signs the test account in with its password and stores the session the way the app does (encrypted with
// safeStorage in teams/session.bin), because the app's own sign-in sends a one-time code by email.
// Also gives the account its username if it has none yet (the same call the app makes), and records the
// account's id, username and friends in state/<inst>.json for the other steps. Nothing secret is logged or saved
// outside the app's own encrypted session file.
const fs = require("fs");
const path = require("path");
const L = require("../lib.cjs");

module.exports = async ({ inst, app, check, log }) => {
  const creds = JSON.parse(fs.readFileSync(path.join(L.DIR, "creds", `${inst}.json`), "utf8"));
  const backend = JSON.parse(fs.readFileSync(path.join(process.env.E2E_APP, "teams-config.json"), "utf8"));
  const r = await app.evaluate(async ({ app: eapp, safeStorage, net }, c) => {
    const fs = process.getBuiltinModule("fs");
    const path = process.getBuiltinModule("path");
    const out = { encryption: safeStorage.isEncryptionAvailable() };
    const res = await net.fetch(`${c.url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: c.key, "content-type": "application/json" }, body: JSON.stringify({ email: c.email, password: c.password }) });
    const j = await res.json().catch(() => ({}));
    out.status = res.status;
    if (!res.ok) return { ...out, error: j.error_code || j.msg || j.error || "sign-in failed" };
    const auth = { apikey: c.key, authorization: `Bearer ${j.access_token}`, "content-type": "application/json" };
    const rest = async (p, body) => {
      const r2 = await net.fetch(`${c.url}/rest/v1/${p}`, body === undefined ? { headers: auth } : { method: "POST", headers: auth, body: JSON.stringify(body) });
      const t = await r2.text();
      if (!r2.ok) throw new Error(`${p}: HTTP ${r2.status} ${t.slice(0, 200)}`);
      return t ? JSON.parse(t) : null;
    };
    out.userId = j.user.id;
    let rows = await rest(`profiles?select=username&user_id=eq.${j.user.id}`);
    if (!rows.length) {
      await rest("rpc/set_username", { p_username: c.username });
      rows = await rest(`profiles?select=username&user_id=eq.${j.user.id}`);
      out.usernameSet = true;
    }
    out.username = rows[0]?.username ?? null;
    out.friends = ((await rest("rpc/list_friends", {})) || []).map((f) => ({ username: f.username, state: f.state }));
    if (out.encryption) {
      const session = { accessToken: j.access_token, refreshToken: j.refresh_token, expiresAt: j.expires_at, user: { id: j.user.id, email: j.user.email, displayName: (j.user.user_metadata || {}).display_name || null } };
      const dir = path.join(eapp.getPath("userData"), "teams");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "session.bin"), safeStorage.encryptString(JSON.stringify({ server: c.url, session })));
      out.saved = true;
    }
    return out;
  }, { url: backend.supabaseUrl.replace(/\/+$/, ""), key: backend.publishableKey, email: creds.email, password: creds.password, username: creds.username });
  log("seed", JSON.stringify({ status: r.status, encryption: r.encryption, saved: r.saved, username: r.username, usernameSet: r.usernameSet, friends: r.friends, error: r.error }));
  check(`${inst}: signed in (session stored with the system keyring)`, r.status === 200 && r.saved === true, { status: r.status, encryption: r.encryption, error: r.error });
  check(`${inst}: has a username`, Boolean(r.username), r.username);
  if (r.userId) L.saveState(`${inst}.json`, { userId: r.userId, username: r.username, friends: r.friends ?? [] });
};
