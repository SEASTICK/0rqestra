// A stand-in for `copilot` and `kimi` in tests: answers in plain text on stdout.
// FAKE_MODE: ok (default) | bullets | k3only | signedout | quota | empty | stall | crash.  FAKE_LOG: file that receives the arguments and the environment check.
import fs from "node:fs";
const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE ?? "ok";
const log = (extra) => { if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ args, tokenReached: ["GH_TOKEN", "GITHUB_TOKEN", "COPILOT_GITHUB_TOKEN"].some((k) => k in process.env), kimiKeyReached: ["KIMI_API_KEY", "MOONSHOT_API_KEY"].some((k) => k in process.env), cwd: process.cwd(), ...extra })}\n`); };
if (args.includes("--version")) { console.log("1.2.3"); process.exit(0); }
log({});
if (mode === "signedout") { console.error("You are not logged in. Run `copilot login`."); process.exit(1); }
if (mode === "quota") { console.error("Error: you have exceeded your premium requests quota (429)."); process.exit(1); }
// "k3only": the default model fails like Kimi Code does when a membership lacks it; any --model works.
if (mode === "k3only" && !args.includes("--model")) { console.error("Prompt turn ended with reason: failed"); process.exit(1); }
if (mode === "crash") { console.error("boom"); process.exit(3); }
if (mode === "empty") process.exit(0);
if (mode === "bullets") { process.stdout.write("• Första stycket.\n\n• Andra stycket:\n- en punkt i en lista\n"); process.exit(0); }
if (mode === "stall") { console.log("Start"); setInterval(() => {}, 1000); }
else { process.stdout.write("Hej "); setTimeout(() => { process.stdout.write("från verktyget\n"); process.exit(0); }, 20); }
