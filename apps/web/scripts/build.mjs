// Builds the web app into apps/web/dist:
//   1. the desktop interface (apps/desktop/scripts/build-ui.mjs), copied unchanged,
//   2. the bridge (vite.config.mts), which runs the desktop main process and preload in the page,
//   3. index.html from the desktop's, with the bridge and the site's config loaded before the interface.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(web, "..", "..");
const desktop = path.join(root, "apps", "desktop");
const out = path.join(web, "dist");

execFileSync(process.execPath, [path.join(desktop, "scripts", "build-ui.mjs")], { cwd: desktop, stdio: "inherit" });
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(desktop, "dist", "renderer"), out, { recursive: true });
execFileSync(process.execPath, [path.join(root, "node_modules", "vite", "bin", "vite.js"), "build", "--config", path.join(web, "vite.config.mts"), "--logLevel", "warn"], { cwd: root, stdio: "inherit" });

let html = fs.readFileSync(path.join(out, "index.html"), "utf8");
// The page talks to this site only (the site forwards to the backend); live updates use the backend's
// websocket, which the site names in config.js and the server adds to connect-src.
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/, "");
html = html.replace('<script src="app.js" defer></script>', '<script src="config.js"></script><script src="bridge.js"></script><script src="app.js" defer></script>');
if (!html.includes("bridge.js")) throw new Error("index.html changed: could not place the bridge before app.js.");
fs.writeFileSync(path.join(out, "index.html"), html);
console.log("Built the Orqestra web app in apps/web/dist.");
