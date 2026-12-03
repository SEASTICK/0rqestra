// "Open in": a report (or a long reply) in Word, as a PDF, in Google Docs, or a saved copy. The main process
// makes the file (main/docs/docs-ipc.ts) without the writers' notes, with the pictures.
import React, { useEffect, useRef, useState } from 'react';

const message = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const CHOICES = [
  { format: 'word', label: 'Word', hint: '.docx' },
  { format: 'pdf', label: 'PDF', hint: '.pdf' },
  { format: 'google', label: 'Google Docs', hint: 'paste' },
  { format: 'save', label: 'Save a copy…', hint: '' },
];

export function OpenAs({ source, notify, compact = false }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.docs : null;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(null);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); };
  }, [open]);
  if (!api) return null;
  const run = async (format) => {
    setOpen(false);
    setBusy(format);
    try {
      const r = await api.open(source, format);
      if (r?.kind === 'clipboard') notify?.('A new Google Doc opened. Paste the report with Ctrl+V.');
      else if (r?.kind === 'shown') notify?.('The file is ready. It is shown in its folder.');
      else if (r?.kind === 'saved') notify?.('Saved.');
    } catch (error) {
      notify?.(message(error));
    } finally {
      setBusy(null);
    }
  };
  return (
    <span className={`open-as ${compact ? 'is-compact' : ''}`} ref={ref}>
      <button type="button" className="open-as-button" aria-haspopup="menu" aria-expanded={open} disabled={Boolean(busy)} onClick={() => setOpen(!open)}>
        {busy ? 'Opening…' : 'Open in'}<span aria-hidden="true" className="open-as-chevron">⌄</span>
      </button>
      {open && <span className="open-as-menu" role="menu">
        {CHOICES.map((c) => <button key={c.format} type="button" role="menuitem" onClick={() => void run(c.format)}><span>{c.label}</span>{c.hint && <small>{c.hint}</small>}</button>)}
      </span>}
    </span>
  );
}

// A reply long and structured enough to be a document someone wants in Word or as a PDF.
export function looksLikeDocument(text) {
  const t = String(text || '');
  if (t.length < 1500) return false;
  const headings = (t.match(/^#{1,3}\s+\S/gm) || []).length;
  const tables = (t.match(/^\s*\|.*\|\s*$/gm) || []).length;
  return headings >= 2 || (headings >= 1 && tables >= 3);
}
