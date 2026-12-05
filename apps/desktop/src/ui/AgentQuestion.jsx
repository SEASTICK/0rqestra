import React, { useState } from 'react';
import { askersText } from './live-chat.mjs';

// Phase 6: a specialist's question for the person, in the Manager chat. No model is asked: the answer goes to the
// tasks that asked it (main/team/communication.ts). Who asks and for which task is always shown.
// onChange: the person replaces the saved decision (action 'replace', with the new answer) or takes it back ('revoke').
export function AgentQuestionCard({ m, onAnswer, onChange, busy }) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  const send = (answer) => {
    if (!answer.trim() || busy) return;
    if (m.answered && editing && onChange) { onChange(m, 'replace', answer.trim()); setEditing(false); setText(''); return; }
    if (!m.answered) onAnswer(m, answer.trim());
  };
  return (
    <div className="message message-assistant agent-question">
      <div className="message-author">{askersText(m.askers)} asks you</div>
      <div className="message-body">
        <p><strong>{m.question}</strong></p>
        {m.why && <p>Why: {m.why}</p>}
        {m.blocker && <p className="muted">{m.blocker} Other tasks continue meanwhile.</p>}
        {m.answered && m.revoked && <p>You took this decision back; the next task that needs it asks again.</p>}
        {m.answered && !m.revoked && !editing && <p>Your answer: {m.answered.text}{m.answered.note ? ` — ${m.answered.note}` : ''}{onChange && <span className="agent-question-actions"> <button type="button" className="button" onClick={() => setEditing(true)}>Change answer</button> <button type="button" className="button" onClick={() => onChange(m, 'revoke')}>Forget this decision</button></span>}</p>}
        {m.answered && !editing ? null : (
          <div className="agent-question-answer">
            {(m.options || []).map((o) => <button type="button" key={o} className="button" disabled={busy} onClick={() => send(o)}>{o}</button>)}
            <form onSubmit={(e) => { e.preventDefault(); send(text); }}>
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Your answer" aria-label="Your answer" />
              <button type="submit" className="button primary-button" disabled={busy || !text.trim()}>Answer</button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
