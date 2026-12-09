// Checks that a session of one environment only works there:
//   node separation.mjs <own teams-config.json> <other teams-config.json> <creds.json>
// Signs in to the own backend with the test account's password, then:
//   - the own Live Sync server accepts the session (so the checks below are not refused for another reason),
//   - the other backend refuses it,
//   - the other Live Sync server refuses it.
// Prints CHECK lines like the app steps. The token and the credentials are never printed.
import fs from "node:fs";

const [ownPath, otherPath, credsPath] = process.argv.slice(2);
const own = JSON.parse(fs.readFileSync(ownPath, "utf8"));
const other = JSON.parse(fs.readFileSync(otherPath, "utf8"));
const creds = JSON.parse(fs.readFileSync(credsPath, "utf8"));
const check = (name, ok, value) => console.log(`[separation] CHECK ${ok ? "PASS" : "FAIL"} ${name} ::`, JSON.stringify(value ?? null));
const base = (u) => u.replace(/\/+$/, "");

// The first answer of a Live Sync server to the session: "ready", or how it refused.
function liveAnswer(url, token) {
  return new Promise((resolve) => {
    let ws;
    const done = (v) => { clearTimeout(timer); try { ws.close(); } catch { /* already closed */ } resolve(v); };
    const timer = setTimeout(() => done({ answer: "timeout" }), 20000);
    try { ws = new WebSocket(`${base(url)}/v1/live`); } catch (e) { return done({ answer: "error", error: String(e) }); }
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "auth", token })));
    ws.addEventListener("message", (e) => {
      let frame = {};
      try { frame = JSON.parse(String(e.data)); } catch { /* not JSON */ }
      if (frame.type === "ready") done({ answer: "ready", environment: frame.environment ?? null });
      else if (frame.type === "error") done({ answer: "error frame", code: frame.code ?? null });
    });
    ws.addEventListener("close", (e) => done({ answer: "closed", code: e.code }));
    ws.addEventListener("error", () => done({ answer: "connection error" }));
  });
}

const res = await fetch(`${base(own.supabaseUrl)}/auth/v1/token?grant_type=password`, {
  method: "POST",
  headers: { apikey: own.publishableKey, "content-type": "application/json" },
  body: JSON.stringify({ email: creds.email, password: creds.password }),
});
const session = await res.json().catch(() => ({}));
if (!res.ok || !session.access_token) {
  check("separation: signed in to the own backend", false, { status: res.status });
  process.exit(0);
}
const token = session.access_token;

const mine = await liveAnswer(own.liveUrl, token);
check("separation: the own Live Sync server accepts the session", mine.answer === "ready", mine);

const user = await fetch(`${base(other.supabaseUrl)}/auth/v1/user`, { headers: { apikey: other.publishableKey, authorization: `Bearer ${token}` } }).catch((e) => ({ status: null, error: String(e.cause?.message || e.message || e) }));
check("separation: the other backend refuses the session", user.status === 401 || user.status === 403, { status: user.status, error: user.error });

const theirs = await liveAnswer(other.liveUrl, token);
check("separation: the other Live Sync server refuses the session", theirs.answer !== "ready" && theirs.answer !== "timeout" && theirs.answer !== "connection error", theirs);
