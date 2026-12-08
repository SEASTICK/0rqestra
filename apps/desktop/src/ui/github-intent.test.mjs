import { describe, expect, it } from 'vitest';
import { historyFor } from './live-chat.mjs';
import { repoSlug, suggestRepoName, validRepoName, wantsNewRepo } from './github-intent.mjs';

describe('a new GitHub repository from the chat', () => {
  it('hears the request in Swedish and English, and not otherwise', () => {
    for (const t of ['Bygg en bokningsplattform och skapa ett GitHub-repo åt mig', 'Skapa ett nytt repo på GitHub för det här', 'Build a todo app and create a GitHub repository for it', 'set up a new github repo please'])
      expect(wantsNewRepo(t), t).toBe(true);
    for (const t of ['Bygg en bokningsplattform', 'Läs README i GitHub-repot', 'Skapa inte något GitHub-repo', 'push it to github', "don't create a github repo"])
      expect(wantsNewRepo(t), t).toBe(false);
  });
  it('names the repository after what is being built, else the project', () => {
    expect(suggestRepoName('Bygg en bokningsplattform och skapa ett GitHub-repo åt mig', 'General')).toBe('bokningsplattform');
    expect(suggestRepoName('Build a padel booking site and create a GitHub repo', 'x')).toBe('padel-booking-site');
    expect(suggestRepoName('Skapa ett GitHub-repo', 'Café Ölen')).toBe('cafe-olen');
    expect(suggestRepoName('Skapa ett GitHub-repo', 'General')).toBe('orqestra-project');
    expect(repoSlug('  Åre Bokning!! ')).toBe('are-bokning');
    expect(validRepoName('a b')).toBe(false);
    expect(validRepoName('..')).toBe(false);
  });
  it('tells the Manager about a created repository, and nothing about one only offered', () => {
    const h = historyFor([{ kind: 'user', text: 'x' }, { kind: 'githubRepo', status: 'ask', name: 'a' }, { kind: 'githubRepo', status: 'created', repo: 'philip-s/a' }]);
    expect(h).toHaveLength(2);
    expect(h[1].text).toMatch(/Created the private GitHub repository philip-s\/a/);
  });
});
