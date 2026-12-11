// Builds the web app's bridge (src/bridge.ts) into one script, dist/bridge.js. Node built-ins and Electron
// point to the browser versions in src/shims. The interface itself is the desktop app's, built by
// apps/desktop/scripts/build-ui.mjs and copied next to it by scripts/build.mjs.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const shim = (name: string) => fileURLToPath(new URL(`./src/shims/${name}.ts`, import.meta.url));
const modules: Record<string, string> = {
  electron: shim("electron"),
  fs: shim("fs"),
  "fs/promises": shim("fs-promises"),
  path: shim("path"),
  os: shim("os"),
  crypto: shim("crypto"),
  buffer: shim("buffer"),
  events: shim("events"),
  url: shim("url"),
  util: shim("util"),
  stream: shim("stream"),
  "stream/promises": shim("stream"),
  child_process: shim("desktop-only"),
  http: shim("desktop-only"),
  https: shim("desktop-only"),
  net: shim("desktop-only"),
  zlib: shim("desktop-only"),
  vm: shim("desktop-only"),
  readline: shim("desktop-only"),
};
const alias = Object.entries(modules).flatMap(([name, file]) => [
  { find: new RegExp(`^node:${name.replace("/", "\\/")}$`), replacement: file },
  { find: new RegExp(`^${name.replace("/", "\\/")}$`), replacement: file },
]);

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  resolve: { alias },
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "es2022",
    minify: false,
    sourcemap: true,
    lib: { entry: fileURLToPath(new URL("./src/bridge.ts", import.meta.url)), formats: ["iife"], name: "OrqestraWeb", fileName: () => "bridge.js" },
  },
});
