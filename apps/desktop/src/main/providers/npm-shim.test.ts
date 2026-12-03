import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveNpmShim, spawnTool } from "./process";

// npm's Windows launcher, as `npm install -g` writes it (trimmed to the lines that matter).
const SHIM = [
  "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0",
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', ")",
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@github\\copilot\\npm-loader.js" %*',
].join("\r\n");

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function install(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-shim-"));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, "copilot.cmd"), SHIM);
  const pkg = path.join(dir, "node_modules", "@github", "copilot");
  fs.mkdirSync(pkg, { recursive: true });
  // Answers with the arguments it got, so the test sees exactly what reached the tool.
  fs.writeFileSync(path.join(pkg, "npm-loader.js"), "process.stdout.write(JSON.stringify(process.argv.slice(2)));");
  fs.symlinkSync(process.execPath, path.join(dir, "node.exe"));
  return dir;
}

describe("npm launchers on Windows", () => {
  it("finds the package's script and Node behind the launcher", () => {
    const dir = install();
    const found = resolveNpmShim(path.join(dir, "copilot.cmd"), {});
    expect(found).toEqual({ node: path.join(dir, "node.exe"), script: path.join(dir, "node_modules", "@github", "copilot", "npm-loader.js") });
  });

  it("gives a chat prompt with ?, !, quotes and new lines to the tool unchanged, without cmd.exe", async () => {
    const dir = install();
    const prompt = 'Vad är 2+2? Svara "kort"!\nTack & hej | 100%';
    const child = spawnTool({ bin: { path: path.join(dir, "copilot.cmd"), viaCmd: true }, args: [`--prompt=${prompt}`, "--silent"], env: { PATH: "" } });
    let out = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => { out += d; });
    await new Promise((r) => child.on("close", r));
    expect(JSON.parse(out)).toEqual([`--prompt=${prompt}`, "--silent"]);
  });

  it("says so plainly when a launcher is not npm's, instead of passing the text through cmd.exe", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-shim-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "other.cmd"), "@echo off\r\nsomething.exe %*");
    expect(() => spawnTool({ bin: { path: path.join(dir, "other.cmd"), viaCmd: true }, args: ["hej?"], env: {} })).toThrow(/official installer/);
  });
});
