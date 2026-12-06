// Shared helpers for the fake command-line tools used by test-setup-github-environments.ps1.
// They never touch the network: all "GitHub" state lives in the JSON file FAKE_GH_STATE.
import fs from 'node:fs';

function log(tool, args) {
  if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool, args }) + '\n');
}
function loadState() {
  const file = process.env.FAKE_GH_STATE;
  if (!file || !fs.existsSync(file)) return { environments: {}, secrets: {}, counter: 0 };
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function saveState(state) {
  fs.writeFileSync(process.env.FAKE_GH_STATE, JSON.stringify(state, null, 2));
}
function fail(msg, code) {
  process.stderr.write(msg + '\n');
  process.exit(code || 1);
}
export { log, loadState, saveState, fail };
