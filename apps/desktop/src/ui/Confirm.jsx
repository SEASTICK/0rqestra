import React, { useEffect, useRef, useState } from 'react';
import { splitQuestion } from './confirm-ui.mjs';

// The app's own "Are you sure?" dialog, instead of the system box window.confirm shows.
// askConfirm(question, { confirm, danger }) answers true or false. The first paragraph of the
// question is the heading; the paragraphs after it (split on a blank line) explain it.
let show = null;

export function askConfirm(question, { confirm = 'Continue', cancel = 'Cancel', danger = false } = {}) {
  if (!show) return Promise.resolve(window.confirm(question));
  return new Promise((resolve) => show({ question, confirm, cancel, danger, resolve }));
}

export function ConfirmHost() {
  const [asking, setAsking] = useState(null);
  const box = useRef(null);
  const answer = (yes) => setAsking((current) => { current?.resolve(yes); return null; });
  useEffect(() => {
    show = (next) => setAsking((current) => { current?.resolve(false); return next; });
    return () => { show = null; };
  }, []);
  useEffect(() => {
    if (!asking) return undefined;
    const previous = document.activeElement;
    const el = box.current;
    // A risky choice starts on Cancel, so Enter never does it by accident.
    el.querySelector(asking.danger ? '.confirm-cancel' : '.confirm-ok')?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); answer(false); }
      if (e.key === 'Tab') {
        const items = [...el.querySelectorAll('button')];
        if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items.at(-1)?.focus(); }
        else if (!e.shiftKey && document.activeElement === items.at(-1)) { e.preventDefault(); items[0]?.focus(); }
      }
    };
    el.addEventListener('keydown', onKey);
    return () => { el.removeEventListener('keydown', onKey); previous?.focus?.(); };
  }, [asking]);
  if (!asking) return null;
  const { title, body } = splitQuestion(asking.question);
  return (
    <div className="modal-scrim confirm-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) answer(false); }}>
      <div className="modal confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby={body.length ? 'confirm-body' : undefined} ref={box}>
        <h2 id="confirm-title">{title}</h2>
        {body.length > 0 && <div id="confirm-body" className="dialog-description">{body.map((p, i) => <p key={i}>{p}</p>)}</div>}
        <div className="dialog-footer">
          <button type="button" className="button confirm-cancel" onClick={() => answer(false)}>{asking.cancel}</button>
          <button type="button" className={`button primary-button confirm-ok ${asking.danger ? 'confirm-danger' : ''}`} onClick={() => answer(true)}>{asking.confirm}</button>
        </div>
      </div>
    </div>
  );
}
