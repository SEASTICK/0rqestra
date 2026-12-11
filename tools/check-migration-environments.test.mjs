import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkManifest } from './check-migration-environments.mjs';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'migrations');

describe('migration environments', () => {
  it('declares every migration in the repository', () => {
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    const manifest = JSON.parse(readFileSync(join(dir, '..', 'migration-environments.json'), 'utf8'));
    expect(checkManifest(files, manifest)).toEqual([]);
  });

  it('keeps gateway, account sync and billing migrations Commercial-only and the Phase 7 prototype Dev-only', () => {
    const { migrations } = JSON.parse(readFileSync(join(dir, '..', 'migration-environments.json'), 'utf8'));
    for (const [file, entry] of Object.entries(migrations)) {
      const expected = file === '20261206171811_shared_orchestration_resources.sql'
        ? ['dev']
        : file.includes('_ai_gateway_') || ['20261211120000_account_sync.sql', '20261212100000_billing_stripe.sql', '20261213100000_beta_guard.sql', '20261214100000_cloud_runs.sql'].includes(file) ? ['commercial'] : ['dev', 'commercial'];
      expect(entry.environments, file).toEqual(expected);
    }
  });

  it('refuses an undeclared migration, an unknown project, a missing reason and a stale entry', () => {
    const ok = { environments: ['dev', 'commercial'] };
    expect(checkManifest(['a.sql'], { migrations: {} })[0]).toMatch(/a\.sql: not listed/);
    expect(checkManifest(['a.sql'], { migrations: { 'a.sql': { environments: ['prod'] } } })[0]).toMatch(/non-empty list/);
    expect(checkManifest(['a.sql'], { migrations: { 'a.sql': { environments: [] } } })[0]).toMatch(/non-empty list/);
    expect(checkManifest(['a.sql'], { migrations: { 'a.sql': { environments: ['dev', 'dev'] } } })[0]).toMatch(/non-empty list/);
    expect(checkManifest(['a.sql'], { migrations: { 'a.sql': { environments: ['commercial'] } } })[0]).toMatch(/needs a "reason"/);
    expect(checkManifest(['a.sql'], { migrations: { 'a.sql': { environments: ['dev'], reason: 'Dev-only test data seeding.' } } })).toEqual([]);
    expect(checkManifest(['a.sql'], { migrations: { 'a.sql': ok, 'gone.sql': ok } })[0]).toMatch(/gone\.sql: listed/);
    expect(checkManifest(['a.sql'], {})[0]).toMatch(/no "migrations"/);
  });
});
