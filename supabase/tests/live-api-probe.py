#!/usr/bin/env python3
"""Read-only check of which tables, added columns and public RPCs from supabase/migrations a live project has
(docs/commercial-database-parity.md). Uses only GET with the public publishable key; PostgREST runs GET in a
read-only transaction, so nothing can be written. RPCs are called with their exact parameter names (from the
latest definition on main) and dummy values; "permission denied" or a type error means the function exists.

  python3 -I supabase/tests/live-api-probe.py <project-ref> <publishable-key>
"""
import glob, json, os, re, ssl, sys, urllib.error, urllib.parse, urllib.request

ref, key = sys.argv[1], sys.argv[2]
if not re.fullmatch(r"[a-z0-9]{20}", ref) or not key.startswith("sb_publishable_"):
    sys.exit("usage: live-api-probe.py <project-ref> <sb_publishable_ key>")
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "migrations")
cafile = os.environ.get("SSL_CERT_FILE") or (os.path.exists("/root/.ccr/ca-bundle.crt") and "/root/.ccr/ca-bundle.crt") or None
ctx = ssl.create_default_context(cafile=cafile)

def get(path):
    req = urllib.request.Request(f"https://{ref}.supabase.co/rest/v1/{path}", headers={"apikey": key})
    try:
        with urllib.request.urlopen(req, context=ctx, timeout=20) as r:
            return r.status, {}
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except ValueError:
            return e.code, {}

def signatures(sql):
    for m in re.finditer(r"create (?:or replace )?function public\.(\w+)\s*\(([^)]*)\)", sql, re.I):
        params = []
        for a in (x.strip() for x in m.group(2).split(",") if x.strip()):
            parts = re.sub(r"\s+default\s+.*$", "", a, flags=re.I).split()
            if parts and parts[0].lower() in ("in", "out", "inout", "variadic"):
                parts = parts[1:]
            if len(parts) >= 2:
                params.append(parts[0])
        yield m.group(1), params

files = sorted(glob.glob(os.path.join(root, "*.sql")))
latest = {}  # a function is checked with its latest parameter list (later migrations may change it)
for path in files:
    for name, params in signatures(open(path, encoding="utf-8").read()):
        latest[name] = params

missing = 0
for path in files:
    sql = open(path, encoding="utf-8").read()
    checks = []
    for t in sorted(set(re.findall(r"create table (?:if not exists )?public\.(\w+)", sql, re.I))):
        code, body = get(f"{t}?select=*&limit=0")
        checks.append((f"table {t}", body.get("code") != "PGRST205"))
    for t, col in re.findall(r"alter table (?:if exists )?public\.(\w+)\s+add column (?:if not exists )?(\w+)", sql, re.I):
        code, body = get(f"{t}?select={col}&limit=0")
        checks.append((f"column {t}.{col}", body.get("code") not in ("42703", "PGRST204", "PGRST205")))
    for name, _ in dict(signatures(sql)).items():
        params = latest[name]
        q = "&".join(f"{urllib.parse.quote(p)}=00000000-0000-0000-0000-000000000000" for p in params)
        code, body = get(f"rpc/{name}" + (f"?{q}" if q else ""))
        checks.append((f"rpc {name}({','.join(params)})", body.get("code") != "PGRST202"))
    gone = [n for n, ok in checks if not ok]
    missing += len(gone)
    print(f"{os.path.basename(path)}: {len(checks) - len(gone)}/{len(checks)}" + (f"  MISSING: {', '.join(gone)}" if gone else ""))
print("all present" if missing == 0 else f"{missing} missing")
