// The workspace server's copy of the built-in sync rules (Universal Workspace phase 4): paths it never
// stores, whoever sends them: credentials (.env files, private keys, credential files and folders),
// dependencies, caches and the app's own folders. The desktop app applies the same rules when sending
// and receiving (apps/desktop/src/main/workspace/sync-policy.ts; a test keeps the two in step), and the
// database applies them to managed workspaces (private.is_syncable_path).

const DEP_DIRS = ["node_modules", "bower_components", "jspm_packages", ".pnpm-store", ".venv", "venv", "__pypackages__", "pods"];
const CACHE_DIRS = [".cache", ".parcel-cache", ".turbo", ".next", ".nuxt", ".svelte-kit", ".angular", ".gradle", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", "__pycache__", ".terraform", "graphify-out"];
const SECRET_DIRS = [".ssh", ".aws", ".gnupg", ".azure", ".kube", ".docker"];
const APP_DIRS = [".git", ".orqestra", ".orqestra-sync", ".hg", ".svn"];

const SECRET_FILES: RegExp[] = [
  /^\.env$/,
  /^\.env\.(?!(example|sample|template|dist)$).+$/,
  /\.(pem|key|p12|pfx|p8|ppk|jks|keystore|kdbx|tfstate)$/,
  /\.tfstate\.[^/]+$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$).*$/,
  /^(\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|credentials|credentials\.json|\.secrets|secrets\.(json|ya?ml|toml))$/,
];
const JUNK_FILES: RegExp[] = [/\.pyc$/, /^\.ds_store$/, /^thumbs\.db$/, /^desktop\.ini$/, /^\.eslintcache$/, /\.sw[pox]$/, /^\.#/, /^~\$/, /\.(crdownload|part)$/, /\.orqestra-tmp$/, /~$/];

export type Exclusion = "secret" | "dependency" | "cache" | "app" | "junk";

export function builtinExclusion(rel: string): Exclusion | null {
  const parts = rel.toLowerCase().split("/");
  const dirs = parts.slice(0, -1);
  const name = parts[parts.length - 1] ?? "";
  for (const d of dirs) {
    if (APP_DIRS.includes(d)) return "app";
    if (SECRET_DIRS.includes(d)) return "secret";
    if (DEP_DIRS.includes(d)) return "dependency";
    if (CACHE_DIRS.includes(d)) return "cache";
  }
  if (SECRET_FILES.some((r) => r.test(name))) return "secret";
  if (JUNK_FILES.some((r) => r.test(name))) return "junk";
  return null;
}
