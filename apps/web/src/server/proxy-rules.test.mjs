import { describe, expect, it } from 'vitest';
import { RateLimit, SENSITIVE, allowedPath, clientAddress } from './proxy-rules.mjs';

describe('web server forwarding rules', () => {
  it('forwards only the parts of Supabase the app uses', () => {
    for (const ok of ['/auth/v1/token?grant_type=password', '/auth/v1/user', '/rest/v1/rpc/sync_pull', '/functions/v1/ai-gateway/v1/chat/completions', '/storage/v1/object/public/a.png']) expect(allowedPath(ok), ok).toBe(true);
    for (const bad of ['/auth/v1/admin/users', '/pg/query', '/graphql/v1', '/rest/v1/../auth/v1/admin', '/rest/v1/%2e%2e/x', '/functions/v1/../../x', 'http://evil', '/auth/v1/tokenx', '/realtime/v1/api/broadcast']) expect(allowedPath(bad), bad).toBe(false);
  });

  it('limits sign-in and e-mail requests per visitor', () => {
    let t = 0;
    const limit = new RateLimit({ limit: 3, windowMs: 1000, now: () => t });
    expect([1, 2, 3, 4].map(() => limit.allow('a'))).toEqual([true, true, true, false]);
    expect(limit.allow('b')).toBe(true);
    t = 1500;
    expect(limit.allow('a')).toBe(true);
    expect(SENSITIVE.test('/auth/v1/signup')).toBe(true);
    expect(SENSITIVE.test('/auth/v1/user')).toBe(false);
  });

  it('trusts a forwarded address only behind its own proxy', () => {
    const req = { headers: { 'x-forwarded-for': '6.6.6.6, 1.2.3.4' }, socket: { remoteAddress: '10.0.0.1' } };
    expect(clientAddress(req, false)).toBe('10.0.0.1');
    expect(clientAddress(req, true)).toBe('1.2.3.4');
  });
});
