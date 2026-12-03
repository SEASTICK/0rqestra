import { describe, expect, it } from 'vitest';
import { texParts, texText } from './tex.mjs';
import { texParts as mainParts } from '../main/docs/tex.ts';

const samples = [
  'F_v = 0.7 \\cdot R_{p0.2} \\cdot A_s',
  '\\sigma = \\frac{F}{A} \\leq \\sigma_{till}',
  'M^{2} + \\sqrt{x^2 + y} \\approx 3\\pi',
  '\\Delta L = \\frac{F \\cdot L}{E \\cdot A}',
  '\\text{kN} \\times 10^{3}',
];

describe('equation text', () => {
  it('turns common equation code into readable text', () => {
    expect(texParts('F_v = 0.7 \\cdot R_{p0.2}')).toEqual([{ t: 'F' }, { t: 'v', s: 'sub' }, { t: ' = 0.7 · R' }, { t: 'p0.2', s: 'sub' }]);
    expect(texText('\\sigma = \\frac{F}{A} \\leq 2')).toBe('σ = F/A ≤ 2');
    expect(texText('\\frac{F \\cdot L}{E A}')).toBe('(F · L)/(E A)');
    expect(texParts('10^{3}')).toEqual([{ t: '10' }, { t: '3', s: 'sup' }]);
    expect(texText('\\text{kN}')).toBe('kN');
    expect(texText('\\unknown x')).toBe('unknown x');
  });
  it('is the same in the chat and in Word and PDF', () => {
    for (const s of samples) expect(mainParts(s)).toEqual(texParts(s));
  });
  it('never leaves backslashes or braces for the common cases', () => {
    for (const s of samples) expect(texText(s)).not.toMatch(/[\\{}]/);
  });
});
