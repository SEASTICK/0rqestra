import { describe, expect, it } from 'vitest';
import { directSummary, kindLabel, locationDetail, networkFormProblem, networkProtocol, remoteFormProblem, splitAddress } from './workspace-ui.mjs';

describe('workspace in the window', () => {
  it('names every kind and explains unavailable locations', () => {
    expect(kindLabel('github')).toBe('GitHub repository');
    expect(kindLabel('nope')).toBe('Location');
    expect(locationDetail({ kind: 'local', available: true, path: 'C:\\code\\app' })).toBe('C:\\code\\app');
    expect(locationDetail({ kind: 'remote', available: false, path: null, problem: 'Mount it.' })).toBe('Mount it.');
    expect(locationDetail({ kind: 'app', available: true, path: 'x' })).toMatch(/Team runs always write here first/);
  });

  it('says where Work directly happens, and why it fell back', () => {
    expect(directSummary({ direct: { dir: '/x', source: 'app', fallbackReason: null }, locations: [] })).toBe('Work directly uses the project folder inside 0rqestra.');
    expect(directSummary({ direct: { dir: '/Users/ana/app', source: 'primary', fallbackReason: null }, locations: [] })).toBe('Work directly uses /Users/ana/app.');
    expect(directSummary({ direct: { dir: '/x', source: 'app', fallbackReason: 'Not granted.' }, locations: [{ label: 'Dev', primary: true }] })).toMatch(/Dev: Not granted\.$/);
    expect(directSummary(null)).toBe('');
  });

  it('checks the server form', () => {
    expect(splitAddress('ana@dev.example.com')).toEqual({ user: 'ana', host: 'dev.example.com' });
    expect(splitAddress('dev')).toEqual({ user: '', host: 'dev' });
    expect(remoteFormProblem({ address: 'ana@dev.example.com', port: '2222', path: '/srv/app' })).toBeNull();
    expect(remoteFormProblem({ address: 'dev', port: '', path: '~/app' })).toBeNull();
    expect(remoteFormProblem({ address: '', path: '/srv' })).toMatch(/Enter the server/);
    expect(remoteFormProblem({ address: 'bad host', path: '/srv' })).toMatch(/not valid/);
    expect(remoteFormProblem({ address: 'a b@dev', path: '/srv' })).toMatch(/user name/);
    expect(remoteFormProblem({ address: 'dev', port: '70000', path: '/srv' })).toMatch(/port/);
    expect(remoteFormProblem({ address: 'dev', path: 'srv/app' })).toMatch(/starting with/);
  });

  it('checks the network form and picks the protocol', () => {
    expect(networkFormProblem({ uri: 'smb://nas/team' })).toBeNull();
    expect(networkFormProblem({ uri: '\\\\nas\\team' })).toBeNull();
    expect(networkFormProblem({ uri: 'ftp://nas' })).toMatch(/Start with/);
    expect(networkFormProblem({ uri: '' })).toMatch(/Enter the share/);
    expect(networkProtocol('nfs://nas/x')).toBe('nfs');
    expect(networkProtocol('https://dav.example.com/x')).toBe('webdav');
    expect(networkProtocol('\\\\nas\\team')).toBe('smb');
  });
});

describe('shared workspace usage', () => {
  it('says how full it is and how old versions are handled', async () => {
    const { usageLine, usageWarning, bytesText } = await import('./workspace-ui.mjs');
    const u = { usedBytes: 900 * 1024 ** 2, quotaBytes: 1024 ** 3, percent: 87.9, historyBytes: 200 * 1024 ** 2, retentionDays: 30, warning: 'high', cloudWarning: null };
    expect(bytesText(1536)).toBe('2 kB');
    expect(usageLine(u)).toMatch(/^900 MB of 1\.0 GB used \(88 %\)\. Old versions: 200 MB, removed automatically after 30 days/);
    expect(usageWarning(u)).toMatchObject({ level: 'high' });
    expect(usageWarning({ ...u, warning: 'full' }).text).toMatch(/full even after removing old versions/);
    expect(usageWarning({ ...u, warning: null, cloudWarning: 'full' }).level).toBe('full');
    expect(usageWarning({ ...u, warning: null })).toBeNull();
    expect(usageLine({ ...u, retentionDays: null })).toBe('900 MB of 1.0 GB used (88 %).');
  });
});
