import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'server.mjs'), 'utf8');
const policy = /"permissions-policy": "([^"]*)"/.exec(server)?.[1];

describe('web permissions policy', () => {
  it('lets the site itself use the microphone for voice input, and nothing else gets it', () => {
    expect(policy?.split(', ')).toContain('microphone=(self)');
  });
  it('keeps the camera, location and payments off', () => {
    expect(policy?.split(', ')).toEqual(expect.arrayContaining(['camera=()', 'geolocation=()', 'payment=()']));
  });
});
