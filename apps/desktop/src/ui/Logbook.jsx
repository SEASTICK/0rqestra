import React, { useEffect, useState } from 'react';
import { displayName, logbookEntries } from './teams-ui.mjs';

// The loggbok of one person in a shared project: short summaries of what they have done and when,
// newest first, grouped by day. It opens from the person's box in the team tree.
export function LogbookDialog({ api, project, person, you, Icon, onClose }) {
  const [state, setState] = useState({ loading: true, items: [], problem: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true, problem: null }));
    (api?.logbook ? api.logbook(project.id, person.userId) : Promise.resolve({ ok: false, problem: 'The loggbok works in the installed app.' }))
      .then((r) => { if (live) setState(r?.ok ? { loading: false, items: r.items, problem: null } : { loading: false, items: [], problem: r?.problem || 'Could not load the loggbok.' }); })
      .catch((e) => { if (live) setState({ loading: false, items: [], problem: String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }); });
    return () => { live = false; };
  }, [project.id, person.userId, tick]);
  const days = logbookEntries(state.items);
  const name = you ? 'You' : `@${displayName(person.name)}`;
  return (
    <div className="logbook" role="dialog" aria-label={`Loggbok, ${name}`} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="chat" size={20}/></span><button className="icon-button" type="button" aria-label="Close the loggbok" onClick={onClose}><Icon name="close"/></button></div>
      <h2 id="dialog-title">Loggbok</h2>
      <p className="dialog-description">{name} in {project.name}. Short summaries of what was done and when; the last 30 days.</p>
      {state.loading && <p className="logbook-note">Loading…</p>}
      {state.problem && <div className="setup-error" role="alert"><span>{state.problem}</span><button type="button" className="button" onClick={() => setTick((t) => t + 1)}>Try again</button></div>}
      {!state.loading && !state.problem && days.length === 0 && <p className="logbook-note">Nothing in the loggbok yet. A run in this project writes a line here when it starts and when it ends.</p>}
      <div className="logbook-days">
        {days.map((d) => (
          <section key={d.key} className="logbook-day">
            <h3>{d.label}</h3>
            <ul>
              {d.entries.map((e) => (
                <li key={e.id} className={`logbook-entry logbook-${e.status}`}>
                  <span className="logbook-time">{e.time}</span>
                  <span className="logbook-body"><strong>{e.title}</strong><small>{e.statusText}{e.summary ? ` · ${e.summary}` : ''}</small></span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
