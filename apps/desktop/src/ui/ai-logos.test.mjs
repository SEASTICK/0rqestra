import { describe, expect, it } from 'vitest';
import { AI_LOGOS, colorFor, logoFor } from './ai-logos.mjs';

describe('AI logos', () => {
  it('has a logo for every tool and every Add AI provider with a known logo', () => {
    for (const id of ['claude', 'codex', 'gemini', 'copilot', 'kimi', 'anthropic', 'openai', 'google', 'github', 'moonshot', 'xai', 'mistral', 'deepseek', 'alibaba', 'meta', 'perplexity', 'cohere']) expect(logoFor(id), id).not.toBeNull();
    expect(logoFor('custom')).toBeNull();
    expect(logoFor('conn_abcdef12345')).toBeNull();
  });
  it('is only fixed SVG data, safe as an image or a CSS mask', () => {
    for (const [key, logo] of Object.entries(AI_LOGOS)) {
      expect(logo.url.startsWith('data:image/svg+xml,'), key).toBe(true);
      expect(logo.url, key).not.toMatch(/["#]|script|href|on[a-z]+=/i);
    }
  });
  it('gives each AI its own arm colour, Claude orange', () => {
    expect(colorFor('claude')).toBe('#d97757');
    expect(new Set(['claude', 'codex', 'gemini', 'copilot', 'kimi'].map(colorFor)).size).toBe(5);
    expect(colorFor('conn_abcdef12345')).toBeNull();
  });
});
