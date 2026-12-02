// Live Sync phase 1 in the Team Bridge: the Live Event Server connection for this shared project, a test
// event to send to the other members, and the test events received. Shown only when a Live Event Server
// is configured (ORQESTRA_LIVE_URL or liveUrl); otherwise nothing changes. No AI calls are involved.
import React, { useEffect, useState } from 'react';

const CONNECTION_TEXT = { connecting: 'Connecting…', live: 'Connected', reconnecting: 'Reconnecting…', off: 'Off' };
const PROJECT_TEXT = { joining: 'Joining…', live: 'Live', forbidden: 'No access to this project', unavailable: 'Access could not be checked; retrying' };
const ERROR_TEXT = {
  not_connected: 'Not connected to the Live Event Server right now.',
  forbidden: 'You cannot send events in this project.',
  rate_limited: 'Too many events. Wait a moment.',
  invalid_message: 'Write 1–500 characters.',
  timeout: 'The server did not answer in time.',
  disconnected: 'The connection dropped. It reconnects by itself.',
};

// Received events, kept for this window session (per project, newest last).
const received = {};
let listeners = new Set();
let lastState = { connection: 'off', projects: {} };
let subscribed = false;
function subscribe() {
  if (subscribed || !window.orqestra?.teams?.onLive) return;
  subscribed = true;
  window.orqestra.teams.onLive((m) => {
    if (m?.type === 'event' && m.event) {
      const list = (received[m.event.projectId] = received[m.event.projectId] || []);
      list.push(m.event);
      if (list.length > 20) list.shift();
    }
    if (m?.type === 'state' && m.state) lastState = m.state;
    listeners.forEach((fn) => fn());
  });
  window.orqestra.teams.liveState?.().then((s) => {
    if (s) lastState = s;
    listeners.forEach((fn) => fn());
  });
}

export function LiveTestSection({ projectId, nameOf }) {
  const [, setTick] = useState(0);
  const [text, setText] = useState('');
  const [status, setStatus] = useState(null);
  useEffect(() => {
    subscribe();
    const fn = () => setTick((t) => t + 1);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, []);
  if (lastState.connection === 'off') return null;
  const project = lastState.projects?.[projectId] || 'joining';
  const events = received[projectId] || [];
  const send = async (e) => {
    e.preventDefault();
    setStatus('Sending…');
    const r = await window.orqestra.teams.liveTest(projectId, text);
    if (r?.ok) {
      setText('');
      setStatus(`Sent (#${r.seq}).`);
    } else setStatus(ERROR_TEXT[r?.error] || `Not sent (${r?.error || 'error'}).`);
  };
  return (
    <section className="live-test" aria-label="Live Sync test">
      <h3>Live Sync (test)</h3>
      <p className="team-muted" role="status" data-live-connection={lastState.connection} data-live-project={project}>
        {CONNECTION_TEXT[lastState.connection] || lastState.connection}{lastState.connection === 'live' ? ` · ${PROJECT_TEXT[project] || project}` : ''}
      </p>
      <form onSubmit={send} className="live-test-form">
        <input aria-label="Test event message" maxLength={500} value={text} onChange={(e) => setText(e.target.value)} placeholder="Send a test event to your teammates"/>
        <button type="submit" className="button" disabled={!text.trim() || project !== 'live'}>Send</button>
      </form>
      {status && <p className="team-muted">{status}</p>}
      {events.length > 0 && <ul className="team-briefs live-test-events">
        {events.map((ev) => <li key={ev.id}><strong>{(nameOf && nameOf(ev.senderId)) || 'Teammate'}</strong> <small>#{ev.seq} · {ev.sentAt ? new Date(ev.sentAt).toLocaleTimeString() : ''}</small><div>{ev.message}</div></li>)}
      </ul>}
    </section>
  );
}
