// Fake ssh-keygen: generates a recognisable dummy key pair, or prints a fingerprint for `-l -f`.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { log, fail } from './common.mjs';

const args = process.argv.slice(2);
log('ssh-keygen', args);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

if (args.includes('-l')) {
  const text = fs.readFileSync(opt('-f'), 'utf8');
  if (!/ssh-ed25519 /.test(text)) fail('not a public key file', 1);
  const fp = process.env.FAKE_HOSTKEY === 'bad' ? 'SHA256:AAAAbadbadbadbadbadbadbadbadbadbadbadbadbad' : 'SHA256:LdkTY/jY6xHkoRldI7tUR+5CYTUzy8PBvsirzfjAUMY';
  process.stdout.write(`256 ${fp} 201.79.3.175 (ED25519)\n`);
  process.exit(0);
}

if (opt('-N') !== '') fail('fake ssh-keygen: expected an empty passphrase argument, got ' + JSON.stringify(opt('-N')), 3);
if (opt('-t') !== 'ed25519') fail('fake ssh-keygen: expected -t ed25519', 3);
const file = opt('-f');
const comment = opt('-C');
if (fs.existsSync(file)) fail('fake ssh-keygen: refusing to overwrite ' + file, 3);
const id = crypto.randomBytes(12).toString('hex');
fs.writeFileSync(file, `-----BEGIN OPENSSH PRIVATE KEY-----\nFAKE-PRIVATE-${id}\n-----END OPENSSH PRIVATE KEY-----\n`);
fs.writeFileSync(file + '.pub', `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAFAKE${id} ${comment}\n`);
process.exit(0);
