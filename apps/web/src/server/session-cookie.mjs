// The web app's session (server.mjs): the refresh token, which can keep someone signed in for weeks, stays in an
// HttpOnly cookie that scripts on the page cannot read. The page only ever sees the short-lived access token (an hour),
// and "httponly" where the refresh token would be. This server swaps the two on the way to and from Supabase Auth.
//
//   - A sign-in, a code or a refresh (POST /auth/v1/token, /auth/v1/verify, /auth/v1/signup) that returns a session:
//     its refresh_token goes into the cookie, and the page gets "httponly" in its place.
//   - A refresh from the page with refresh_token "httponly": the cookie's token is sent to Supabase instead. Without a
//     cookie the answer is Supabase's own "refresh_token_not_found", so the app asks the person to sign in again.
//   - A sign-out clears the cookie.
//
// The cookie is SameSite=Strict, limited to /supabase/auth/v1/, and the requests need the apikey header, which another
// site cannot send without a CORS preflight this server never allows. Desktop apps talk to Supabase directly and
// never see this.

export const PLACEHOLDER = "httponly";
export const COOKIE = "orq_rt";
const PATH = "/supabase/auth/v1/";
// As long as Supabase keeps a session; the cookie goes with it at sign-out or when Supabase refuses the token.
const MAX_AGE = 60 * 60 * 24 * 30;

const ISSUING = /^\/auth\/v1\/(token|verify|signup)(\?|$)/;
const REFRESH = /^\/auth\/v1\/token\?(.*&)?grant_type=refresh_token(&|$)/;
const LOGOUT = /^\/auth\/v1\/logout(\?|$)/;

export const issuesSession = (path) => ISSUING.test(path);
export const isRefresh = (path) => REFRESH.test(path);
export const isLogout = (path) => LOGOUT.test(path);

export function readCookie(header, name = COOKIE) {
  for (const part of String(header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export function setCookie(token, secure) {
  return `${COOKIE}=${encodeURIComponent(token)}; Path=${PATH}; Max-Age=${MAX_AGE}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
}

export function clearCookie(secure) {
  return `${COOKIE}=; Path=${PATH}; Max-Age=0; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
}

// The request body for Supabase: a refresh with the placeholder gets the cookie's token. Returns null when there is
// no cookie to use (the caller answers as Supabase would for an unknown token).
export function refreshBody(body, cookieHeader) {
  let data;
  try {
    data = JSON.parse(Buffer.from(body ?? []).toString("utf8"));
  } catch {
    return body;
  }
  if (!data || data.refresh_token !== PLACEHOLDER) return body;
  const token = readCookie(cookieHeader);
  if (!token) return null;
  return Buffer.from(JSON.stringify({ ...data, refresh_token: token }));
}

// Supabase's answer for the page: the session without its refresh token, and the token for the cookie.
export function withdrawRefresh(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { text, token: null };
  }
  if (!data || typeof data !== "object" || typeof data.refresh_token !== "string" || !data.refresh_token) return { text, token: null };
  const token = data.refresh_token;
  return { text: JSON.stringify({ ...data, refresh_token: PLACEHOLDER }), token };
}

export const NO_SESSION = JSON.stringify({ code: 400, error_code: "refresh_token_not_found", msg: "Your session has ended. Sign in again." });

// Whether the visitor reached the site over HTTPS (Caddy in front says so), so the cookie can be Secure.
export function secureRequest(req, trustProxy) {
  if (process.env.ORQESTRA_WEB_SECURE_COOKIE === "1") return true;
  if (trustProxy && String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() === "https") return true;
  return Boolean(req.socket?.encrypted);
}
