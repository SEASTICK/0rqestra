// The quiet animation behind a new, empty chat: slow ribbons of violet and indigo light drifting through the hero (the
// logo, the greeting and the input box), partly behind them. Its band is measured from where those really are, so it
// stays with them at every window size; the input box is opaque and the ribbons are faint, so text stays readable.
// Only decoration: it shows no data, sits behind everything (pointer-events off), fades out softly once the first
// message is sent, and stands still for people who ask for reduced motion (livechat.css).
import React, { useEffect, useRef, useState } from 'react';
import { heroBand } from './hero-band.mjs';

const WIDTH = 2400; // Two periods of 1200, so sliding the strands by half their width loops without a seam.
const PERIOD = 1200;

// One strand of a ribbon: a sum of waves that all repeat every PERIOD, so the loop is seamless.
function strand(base, phase, amp, twist) {
  const pts = [];
  for (let x = 0; x <= WIDTH; x += 24) {
    const t = (2 * Math.PI * x) / PERIOD;
    const y = base + amp * Math.sin(t + phase) + amp * 0.35 * Math.sin(2 * t + phase * 1.7 + twist) + amp * 0.12 * Math.sin(3 * t - phase);
    pts.push(`${x} ${y.toFixed(1)}`);
  }
  return `M ${pts.join(' L ')}`;
}

// A ribbon of fine strands that fan apart and come together, like silk in motion.
function ribbon(count, base, amp, spread, twist) {
  return Array.from({ length: count }, (_, i) => {
    const k = i / (count - 1) - 0.5;
    return strand(base + k * spread, k * 0.9, amp * (1 - Math.abs(k) * 0.35), twist);
  });
}

const RIBBONS = [
  { id: 'a', gradient: 'aura-violet', paths: ribbon(22, 185, 70, 46, 0.4), width: 1.1 },
  { id: 'b', gradient: 'aura-indigo', paths: ribbon(16, 215, 56, 38, 2.1), width: 1 },
  { id: 'c', gradient: 'aura-mix', paths: ribbon(10, 160, 84, 28, 4.2), width: 0.9 },
];

// Shown while the chat is empty; when the first message arrives it fades out, then leaves the page. Switching to
// another chat shows or hides it at once (no fade between chats).
export function ChatAura({ show, chatKey }) {
  const [state, setState] = useState(show ? 'on' : 'off');
  const root = useRef(null);
  const [band, setBand] = useState(null);
  useEffect(() => {
    const el = root.current;
    const panel = el?.parentElement;
    if (!el || !panel || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      const r = (s) => panel.querySelector(s)?.getBoundingClientRect() ?? null;
      const next = heroBand(panel.getBoundingClientRect(), r('.welcome-hello'), r('.composer-wrap .composer') ?? r('.composer-wrap'));
      setBand((b) => (b && next && b.top === next.top && b.height === next.height ? b : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(panel);
    for (const s of ['.welcome-hello', '.composer-wrap']) { const n = panel.querySelector(s); if (n) ro.observe(n); }
    return () => ro.disconnect();
  }, [state === 'off', chatKey]);
  const lastKey = useRef(chatKey);
  useEffect(() => {
    if (lastKey.current !== chatKey) { lastKey.current = chatKey; setState(show ? 'on' : 'off'); return; }
    setState((s) => (show ? 'on' : s === 'on' ? 'leaving' : s));
  }, [show, chatKey]);
  useEffect(() => {
    if (state !== 'leaving') return undefined;
    const t = setTimeout(() => setState('off'), 1200);
    return () => clearTimeout(t);
  }, [state]);
  if (state === 'off') return null;
  return (
    <div ref={root} className={`chat-aura ${state === 'leaving' ? 'is-leaving' : ''}`} aria-hidden="true" style={band ? { '--aura-top': `${band.top}px`, '--aura-h': `${band.height}px` } : undefined}>
      <div className="chat-aura-glow chat-aura-glow-violet"/>
      <div className="chat-aura-glow chat-aura-glow-indigo"/>
      <svg className="chat-aura-waves" viewBox={`0 0 ${PERIOD} 420`} preserveAspectRatio="xMidYMid slice">
        {/* Gradients repeat every period and move with the strands, so the loop has no seam; the edges fade with a mask. */}
        <defs>
          <linearGradient id="aura-violet" gradientUnits="userSpaceOnUse" x1="0" x2={PERIOD} y1="0" y2="0" spreadMethod="repeat">
            <stop offset="0" stopColor="#6d4dff"/><stop offset=".5" stopColor="#b9a2ff"/><stop offset="1" stopColor="#6d4dff"/>
          </linearGradient>
          <linearGradient id="aura-indigo" gradientUnits="userSpaceOnUse" x1="0" x2={PERIOD} y1="0" y2="0" spreadMethod="repeat">
            <stop offset="0" stopColor="#5b4bd8"/><stop offset=".5" stopColor="#8f7bff"/><stop offset="1" stopColor="#5b4bd8"/>
          </linearGradient>
          <linearGradient id="aura-mix" gradientUnits="userSpaceOnUse" x1="0" x2={PERIOD} y1="0" y2="0" spreadMethod="repeat">
            <stop offset="0" stopColor="#9b7bff"/><stop offset=".5" stopColor="#d4c8ff"/><stop offset="1" stopColor="#9b7bff"/>
          </linearGradient>
        </defs>
        {RIBBONS.map((r) => (
          <g key={r.id} className={`chat-aura-ribbon chat-aura-ribbon-${r.id}`} stroke={`url(#${r.gradient})`} strokeWidth={r.width} fill="none" vectorEffect="non-scaling-stroke">
            {r.paths.map((d, i) => <path key={i} d={d}/>)}
          </g>
        ))}
      </svg>
    </div>
  );
}
