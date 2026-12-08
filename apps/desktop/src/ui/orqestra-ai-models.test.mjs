import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MODEL_NAMES, modelLabel } from './reply-facts.mjs';
import { BOX, FAMILIES, familyOf, familyPositions, projectTree, treeLayout } from './project-tree.mjs';
import { logoFor } from './ai-logos.mjs';

// Models offered by Orqestra AI plus retired IDs retained for historical replies.
const GATEWAY = ['gpt-6.2-sol', 'gpt-6-luna', 'gpt-5.6-terra', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.1-pro-preview', 'deepseek-flash', 'deepseek-v4-pro', 'grok-4.7', 'grok-4.3', 'groq-gpt-oss-20b', 'groq-gpt-oss-120b', 'openrouter-free', 'cloudflare-gemma-4-26b', 'cloudflare-glm-4.7-flash', 'cloudflare-nemotron-3-120b', 'kimi-k3.1-pro', 'cloudflare-llama-3.3-70b', 'cloudflare-mistral-small-3.1', 'command-a-plus-05-2026'];

describe("Orqestra AI's models in the window", () => {
  it('names every model as the routing profiles do', () => {
    const profiles = fs.readFileSync(path.resolve(import.meta.dirname, '../main/model-profiles.ts'), 'utf8');
    const named = Object.fromEntries([...profiles.matchAll(/"([a-z0-9.-]+)": \{\s*name: "([^"]+)"/g)].map((m) => [m[1], m[2]]));
    for (const id of GATEWAY) {
      expect(named[id], id).toBeTruthy();
      expect(modelLabel(id), id).toBe(named[id]);
    }
    for (const id of Object.keys(MODEL_NAMES)) expect(GATEWAY).toContain(id);
  });

  it('puts every model in a family, by its maker where one has a box', () => {
    for (const id of GATEWAY) expect(familyOf(id, 'orqestra'), id).toBeTruthy();
    expect(familyOf('groq-gpt-oss-120b')).toBe('openai');
    expect(familyOf('cloudflare-gemma-4-26b')).toBe('gemini');
    expect(familyOf('cloudflare-llama-3.3-70b')).toBe('llama');
    expect(familyOf('cloudflare-mistral-small-3.1')).toBe('mistral');
    expect(familyOf('command-a-plus-05-2026')).toBe('cohere');
    expect(familyOf('cloudflare-glm-4.7-flash')).toBe('open');
    expect(familyOf('openrouter-free')).toBe('open');
    expect(logoFor('open')).toBeTruthy();
  });

  it('shows Open models only when it is connected or has worked', () => {
    const ids = (tree) => tree.families.map((f) => f.id);
    expect(ids(projectTree({}))).not.toContain('open');
    const tools = [{ provider: 'orqestra', models: [{ id: 'cloudflare-glm-4.7-flash' }, { id: 'grok-4.7' }] }];
    const tree = projectTree({ tools });
    expect(ids(tree)).toContain('open');
    expect(tree.families.find((f) => f.id === 'open').connected).toBe(true);
    expect(tree.families.find((f) => f.id === 'kimi').connected).toBe(false);
  });

  it('lays out thirteen families with the second row in the gaps of the first', () => {
    const at = familyPositions(undefined, FAMILIES.map((f) => f.id));
    const row1 = FAMILIES.slice(0, 7).map((f) => at[f.id]);
    const row2 = FAMILIES.slice(7).map((f) => at[f.id]);
    for (const a of row1) for (const b of row2) expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual(BOX.fam.w / 2);
    for (const p of [...row1, ...row2]) { expect(p.x - BOX.fam.w / 2).toBeGreaterThan(0); expect(p.x + BOX.fam.w / 2).toBeLessThan(1440); }
    const layout = treeLayout(projectTree({ tools: [{ provider: 'orqestra', models: [{ id: 'openrouter-free' }] }] }));
    expect(layout.pos['fam:open']).toBeTruthy();
  });
});

describe('What the server offers', () => {
  const core = fs.readFileSync(path.resolve(import.meta.dirname, '../../../../supabase/functions/ai-gateway/core.ts'), 'utf8');
  const cloudflare = [...core.match(/const CLOUDFLARE_MODELS[^{]*\{([^}]*)\}/)[1].matchAll(/"([a-z0-9.-]+)":/g)].map((m) => m[1]);
  it('never offers Nemotron again: it stays only to name old replies', () => {
    expect(cloudflare).toEqual(expect.arrayContaining(['cloudflare-llama-3.3-70b', 'cloudflare-mistral-small-3.1']));
    expect(cloudflare.some((id) => id.includes('nemotron'))).toBe(false);
    expect(core).not.toMatch(/nemotron/i);
    for (const id of cloudflare) expect(GATEWAY, id).toContain(id);
  });
  it('offers Cohere only to its named test users, and never in a project', () => {
    expect(core).toMatch(/r\.provider !== "cohere" \|\| cohereAllowed\(config, user\)/);
    expect(core).toMatch(/rate\.provider === "cohere" && \(!cohereAllowed\(config, user\) \|\| req\.projectId !== null\)/);
  });
  it('has a logo for every family', () => {
    for (const f of FAMILIES) expect(logoFor(f.vendor) || logoFor(f.id), f.id).toBeTruthy();
  });
});
