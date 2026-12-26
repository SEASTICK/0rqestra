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

  it('keeps gateway, account sync, billing and voice migrations Commercial-only and the Phase 7 prototype Dev-only', () => {
    const { migrations } = JSON.parse(readFileSync(join(dir, '..', 'migration-environments.json'), 'utf8'));
    for (const [file, entry] of Object.entries(migrations)) {
      const expected = file === '20261206171811_shared_orchestration_resources.sql' || file === '20261222110000_dev_hosting_worker.sql' || file === '20261222150000_hosting_worker_heartbeat.sql' || file === '20261224100000_hosting_testers.sql' || file === '20261224120000_hosting_auto_deploy.sql' || file === '20261225100000_project_configs.sql'
        ? ['dev']
        : file.includes('_ai_gateway_') || ['20261211120000_account_sync.sql', '20261212100000_billing_stripe.sql', '20261213100000_beta_guard.sql', '20261214100000_cloud_runs.sql', '20261215100000_cloud_c1.sql', '20261216100000_cloud_production.sql', '20261221120000_hosting_files.sql', '20261218120000_admin_aal2.sql', '20261222210000_voice_request_idempotency.sql', '20261222220000_guest_chat.sql'].includes(file) ? ['commercial'] : ['dev', 'commercial'];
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
