// Fake ssh-keyscan: prints one ed25519 host key line for the requested host.
import { log, fail } from './common.mjs';

const args = process.argv.slice(2);
log('ssh-keyscan', args);
const host = args[args.length - 1];
if (process.env.FAKE_KEYSCAN === 'empty') process.exit(1);
if (!args.includes('ed25519')) fail('fake ssh-keyscan: expected -t ed25519', 3);
process.stderr.write(`# ${host}:22 SSH-2.0-OpenSSH_9.6\n`);
process.stdout.write(`${host} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFAKEHOSTKEY\n`);
process.exit(0);
