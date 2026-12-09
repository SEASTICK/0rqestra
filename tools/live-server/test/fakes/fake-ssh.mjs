// Fake ssh: behaves like `ssh -o StrictHostKeyChecking=accept-new ...` against a server that refuses the login:
// it writes the server's ed25519 host key to the UserKnownHostsFile and exits with 255.
import fs from 'node:fs';
import { log, fail } from './common.mjs';

const args = process.argv.slice(2);
log('ssh', args);
const opts = {};
args.forEach((a, i) => { if (args[i - 1] === '-o') { const [k, ...v] = a.split('='); opts[k] = v.join('='); } });
const target = args[args.length - 2];
const host = target.split('@').pop();

if (process.env.FAKE_SSH === 'unreachable') fail(`ssh: connect to host ${host} port 22: Connection timed out`, 255);
const expect = { BatchMode: 'yes', StrictHostKeyChecking: 'accept-new', HostKeyAlgorithms: 'ssh-ed25519', HashKnownHosts: 'no',
  PubkeyAuthentication: 'no', PasswordAuthentication: 'no', KbdInteractiveAuthentication: 'no' };
for (const [k, v] of Object.entries(expect)) if (opts[k] !== v) fail(`fake ssh: expected -o ${k}=${v}, got ${opts[k]}`, 3);
if (/sntrup/.test(opts.KexAlgorithms || 'sntrup')) fail('choose_kex: unsupported KEX method sntrup761x25519-sha512@openssh.com', 255);
const file = opts.UserKnownHostsFile;
if (!file || file.includes('\\')) fail('fake ssh: UserKnownHostsFile must use forward slashes, got ' + file, 3);
if (!args.includes('-F')) fail('fake ssh: expected -F with an empty config', 3);
fs.appendFileSync(file, `${host} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFAKEHOSTKEY\n`);
process.stderr.write(`${target}: Permission denied (publickey).\n`);
process.exit(255);
