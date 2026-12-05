// Equation code ($…$ in Markdown) as readable text for Word and PDF. The same rules as ui/tex.mjs, which the
// chat uses; ui/tex.test.mjs checks that the two agree.
export type TexPart = { t: string; s?: "sub" | "sup" };
type Level = "" | "sub" | "sup";
const WORDS: Record<string, string> = {
  cdot: '·', times: '×', div: '÷', pm: '±', mp: '∓', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
  approx: '≈', sim: '∼', equiv: '≡', propto: '∝', infty: '∞', partial: '∂', nabla: '∇', sum: '∑', prod: '∏',
  int: '∫', rightarrow: '→', to: '→', leftarrow: '←', Rightarrow: '⇒', degree: '°', circ: '°', prime: '′', ldots: '…',
  cdots: '⋯', dots: '…', percent: '%', quad: ' ', qquad: '  ',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ',
  phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};
const KEEP = new Set(['text', 'mathrm', 'mathit', 'mathbf', 'operatorname', 'textrm', 'mbox', 'rm', 'left', 'right', 'displaystyle', 'mathbb']);

// One {…} group (or one character) from position i: [content, next index].
function group(s: string, i: number): [string, number] {
  if (s[i] === '{') {
    let depth = 1;
    let j = i + 1;
    for (; j < s.length && depth > 0; j += 1) {
      if (s[j] === '{') depth += 1;
      else if (s[j] === '}') depth -= 1;
    }
    return [s.slice(i + 1, j - 1), j];
  }
  if (s[i] === '\\') {
    const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i));
    return m ? [m[0], i + m[0].length] : ['', i + 1];
  }
  return [s[i] ?? '', i + 1];
}

// Equation code → parts: { t, s } where s is 'sub', 'sup' or absent.
export function texParts(src: unknown, level: Level = ''): TexPart[] {
  const out: TexPart[] = [];
  const push = (t: string, s: Level | undefined = level) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && (last.s || '') === (s || '')) last.t += t;
    else out.push(s ? { t, s } : { t });
  };
  // Environments (matrices, systems, aligned rows) as plain rows: no \begin or \end words.
  const s = String(src).replace(/\\(?:begin|end)\{[A-Za-z*]+\}(?:\{[^}]*\})?/g, '').replace(/\\\\(?:\[[^\]]*\])?/g, '; ').replace(/&/g, ' ');
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === '\\') {
      const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i));
      if (!m) { i += 1; continue; }
      const name = m[1]!;
      i += m[0].length;
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const [a, j] = group(s, skip(s, i));
        const [b, k] = group(s, skip(s, j));
        i = k;
        const wrap = (x: string) => (/^[\w.]+$/.test(x) ? x : `(${x})`);
        for (const p of texParts(`${wrap(a)}/${wrap(b)}`, level)) push(p.t, p.s);
      } else if (name === 'sqrt') {
        const [a, j] = group(s, skip(s, i));
        i = j;
        push('√(', level);
        for (const p of texParts(a, level)) push(p.t, p.s);
        push(')', level);
      } else if (KEEP.has(name)) {
        if (s[i] === '{') {
          const [a, j] = group(s, i);
          i = j;
          for (const p of texParts(a, level)) push(p.t, p.s);
        }
      } else if (name in WORDS) push(WORDS[name]!);
      else if (/^[{}%$&#_ ,;!]$/.test(name)) push(name === ',' || name === ';' ? ' ' : name === '!' ? '' : name);
      else push(name);
    } else if ((c === '_' || c === '^') && !level) {
      const [a, j] = group(s, i + 1);
      i = j;
      for (const p of texParts(a, c === '_' ? 'sub' : 'sup')) push(p.t, p.s);
    } else if (c === '{' || c === '}') i += 1;
    else if (c === '~') { push(' '); i += 1; }
    else { push(c); i += 1; }
  }
  return out;
}
const skip = (s: string, i: number): number => { while (s[i] === ' ') i += 1; return i; };

// The same as one plain string (for copying and for places without lowered text).
export const texText = (src: unknown): string => texParts(src).map((p) => (p.s === 'sub' ? `_${p.t}` : p.s === 'sup' ? `^${p.t}` : p.t)).join('');
