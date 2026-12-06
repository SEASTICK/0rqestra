#!/usr/bin/env node
// Every migration must say which Supabase projects it is for (supabase/migration-environments.json).
// This keeps Dev and Commercial from drifting apart by accident: a migration is for both projects unless
// the manifest says otherwise, with a reason. Run: node tools/check-migration-environments.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'migrations');
const ENVIRONMENTS = new Set(['dev', 'commercial']);

export function checkManifest(files, manifest) {
  const problems = [];
  const entries = manifest && typeof manifest.migrations === 'object' && manifest.migrations ? manifest.migrations : null;
  if (!entries) return ['migration-environments.json has no "migrations" object'];
  for (const file of files) {
    const entry = entries[file];
    if (!entry) {
      problems.push(`${file}: not listed in migration-environments.json. Add it with "environments": ["dev", "commercial"], or one of them and a "reason".`);
      continue;
    }
    const envs = entry.environments;
    if (!Array.isArray(envs) || envs.length === 0 || envs.some((e) => !ENVIRONMENTS.has(e)) || new Set(envs).size !== envs.length) {
      problems.push(`${file}: "environments" must be a non-empty list of "dev" and/or "commercial"`);
      continue;
    }
    if (envs.length < ENVIRONMENTS.size && !(typeof entry.reason === 'string' && entry.reason.trim().length >= 10)) {
      problems.push(`${file}: is for ${envs.join(', ')} only, so it needs a "reason" saying why`);
    }
  }
  for (const listed of Object.keys(entries)) {
    if (!files.includes(listed)) problems.push(`${listed}: listed in migration-environments.json but there is no such migration file`);
  }
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, '..', 'migration-environments.json'), 'utf8'));
  } catch (err) {
    console.error(`supabase/migration-environments.json could not be read: ${err.message}`);
    process.exit(1);
  }
  const problems = checkManifest(files, manifest);
  if (problems.length) {
    console.error('Migration environments are not declared correctly:\n- ' + problems.join('\n- '));
    process.exit(1);
  }
  const only = files.filter((f) => manifest.migrations[f].environments.length < ENVIRONMENTS.size);
  console.log(`${files.length} migrations declared; ${only.length} for one project only: ${only.join(', ') || 'none'}`);
}
