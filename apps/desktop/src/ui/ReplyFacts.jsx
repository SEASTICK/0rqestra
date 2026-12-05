// The label under a reply or run (the model and level with its company's logo, or "Orqestra AI · 3 models · 4
// agents") and the details it opens: which models assessed the task, wrote the answer and reviewed it, with their
// level, tokens, cost and time, and any switch on the way. Built by reply-facts.mjs from real calls only.
import React from 'react';
import { AILogo } from './AddAI.jsx';

export function WhoLabel({ label }) {
  if (!label) return null;
  return <span className="who-label">{label.vendor && <AILogo id={label.vendor} size={13} className="who-logo"/>}{label.multi && <span className="who-multi" aria-hidden="true"/>}<span>{label.text}</span></span>;
}

export function ReplyDetails({ facts, title = 'How this reply was made' }) {
  if (!facts) return null;
  return (
    <div className="reply-facts" role="region" aria-label={title}>
      {facts.about.length > 0 && <dl className="reply-facts-about">{facts.about.map((r) => <div key={r.label}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>}
      {facts.sections.map((s) => (
        <section key={s.title} className="reply-facts-section">
          <h4>{s.title}</h4>
          <ul>
            {s.calls.map((c, i) => (
              <li key={i}>
                <div className="reply-facts-model">{c.vendor && <AILogo id={c.vendor} size={14}/>}<strong>{c.name}</strong>{c.effort && <span className="reply-facts-effort">{c.effort}</span>}</div>
                {c.task && <p className="reply-facts-task">{c.task}</p>}
                <p className="reply-facts-numbers">{c.facts.join(' · ')}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {facts.changes.length > 0 && <section className="reply-facts-section"><h4>Changes along the way</h4><ul className="reply-facts-plain">{facts.changes.map((c, i) => <li key={i}>{c}</li>)}</ul></section>}
      {facts.review && <section className="reply-facts-section"><h4>Quality review</h4><p className="reply-facts-plain">{facts.review}</p></section>}
      {facts.total.length > 0 && <dl className="reply-facts-total">{facts.total.map((r) => <div key={r.label}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>}
    </div>
  );
}
