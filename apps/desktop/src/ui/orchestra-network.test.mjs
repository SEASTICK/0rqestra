import { describe, expect, it } from 'vitest';
import { networkNodes, orchestraLayout, orchestraModel, nodeFacts } from './orchestra.mjs';

const catalog = [
  { id: 'anthropic', name: 'Anthropic', product: 'Claude Code', methods: [{ supported: true, kind: 'cli' }] },
  { id: 'google', name: 'Google', product: 'Gemini', methods: [{ supported: true, kind: 'api', models: ['gemini-3.8-flash'] }] },
  { id: 'mistral', name: 'Mistral', product: 'Mistral and Devstral', methods: [{ supported: false, kind: 'cli' }, { supported: true, kind: 'api', models: ['devstral-latest', 'mistral-medium-latest'] }] },
  { id: 'xai', name: 'xAI', product: 'Grok', methods: [{ supported: true, kind: 'api' }] },
  { id: 'cohere', name: 'Cohere', product: 'Command', methods: [{ supported: false, kind: 'api', models: ['command-a'] }] },
  { id: 'custom', name: 'Local or self-hosted model', product: 'Ollama', methods: [{ supported: true, kind: 'custom' }] },
];
const tools = [{ provider: 'conn_orqestraai', name: 'Orqestra AI', models: [{ id: 'claude-sonnet-5-5' }, { id: 'gemini-3.8-flash' }] }];

describe('the wider network in the orchestra view', () => {
  it('adds the catalogue models that are not connected, and nothing already connected', () => {
    const model = orchestraModel({ tools, catalog });
    expect(model.nodes.map((n) => n.model)).toEqual(['claude-sonnet-5-5', 'gemini-3.8-flash']);
    // Gemini is connected and Anthropic has a connected model; Cohere is not supported; Local has no model of its own.
    expect(model.network.map((n) => n.id)).toEqual(['network|mistral|devstral-latest', 'network|mistral|mistral-medium-latest', 'network|xai']);
    expect(model.network.find((n) => n.id === 'network|xai').name).toBe('Grok');
    expect(model.network.every((n) => n.network && n.vendor)).toBe(true);
  });
  it('never makes network models work, lead or show numbers', () => {
    const [n] = networkNodes(catalog, []).filter((x) => x.vendor === 'google');
    expect(n).not.toHaveProperty('active');
    expect(nodeFacts(n).map((r) => r.label)).toEqual(['Status', 'Company', 'To use it']);
    expect(nodeFacts(n)[0].value).toBe('Not connected');
  });
  it('keeps the view as before without a catalogue', () => {
    expect(orchestraModel({ tools }).network).toEqual([]);
    expect(orchestraLayout(5, 'circle')).toMatchObject({ radius: 36, outer: null, network: [] });
  });
  it('puts the network on an outer ring, or in rows below the connected models', () => {
    const circle = orchestraLayout(5, 'circle', 14);
    expect(circle.network).toHaveLength(14);
    expect(circle.outer).toBeGreaterThan(circle.radius);
    for (const p of [...circle.nodes, ...circle.network]) { expect(p.x).toBeGreaterThanOrEqual(0); expect(p.x).toBeLessThanOrEqual(100); expect(p.y).toBeGreaterThanOrEqual(0); expect(p.y).toBeLessThanOrEqual(100); }
    const row = orchestraLayout(5, 'row', 14);
    const lowest = Math.max(...row.nodes.map((p) => p.y));
    expect(row.network.every((p) => p.y > lowest && p.y <= 100)).toBe(true);
  });
});
