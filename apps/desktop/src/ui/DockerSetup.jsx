// Docker, ready to run the apps the team builds: one card with Docker's state and the one button to press
// (Start Docker, Install Docker, Check again). The same card is in the first-time setup, in Settings → Docker
// and in the preview when Docker is missing. The main process does every step (main/sandbox/docker-setup.ts),
// and only on a click here.
import React, { useEffect, useState } from 'react';
import { DOCKER_LICENSE, DOCKER_STEP_KEY, DOCKER_WHY, dockerCard } from './app-run-ui.mjs';

const message = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// Docker's state, kept fresh: events from the main process while a step runs, and a light check every few
// seconds while it is not ready, so Docker started by hand (or finished installing) shows at once.
export function useDocker() {
  const api = typeof window !== 'undefined' ? window.orqestra?.docker : null;
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!api) return undefined;
    let alive = true;
    const stop = api.subscribe((v) => { if (alive && v?.state) setView(v); });
    const check = () => api.status().then((v) => { if (alive && v?.state) setView(v); }).catch(() => {});
    check();
    const timer = setInterval(check, 6000);
    return () => { alive = false; clearInterval(timer); stop?.(); };
  }, []);
  const act = async (kind) => {
    if (!api) return;
    setError('');
    try {
      const v = kind === 'start' ? await api.start() : kind === 'install' ? await api.install() : kind === 'docs' ? (await api.openPage('docs'), await api.status()) : await api.status();
      if (v?.state) setView(v);
    } catch (e) { setError(message(e)); }
  };
  return { api, view, act, error };
}

export function DockerCard({ docker, compact = false, heading = true }) {
  const { view, act, error, api } = docker;
  if (!api) return <p className="settings-note">Docker setup is available in the installed app.</p>;
  const card = dockerCard(view);
  return (
    <div className={`docker-card docker-${card.tone} ${compact ? 'docker-compact' : ''}`} aria-live="polite">
      {heading && <p className="docker-why">{DOCKER_WHY}</p>}
      <div className="docker-state">
        <span className="docker-mark" aria-hidden="true">{card.tone === 'done' ? '✓' : card.busy ? <span className="setup-spinner"/> : card.tone === 'problem' ? '!' : '•'}</span>
        <div>
          <strong>{card.title}</strong>
          {card.text && <small>{card.text}</small>}
          {card.progress != null && <span className="docker-progress" role="progressbar" aria-label="Download progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={card.progress}><i style={{ width: `${card.progress}%` }}/></span>}
        </div>
      </div>
      {card.license && <p className="docker-license">{DOCKER_LICENSE} <button type="button" className="link-button" onClick={() => api.openPage('license')}>Docker’s terms ↗</button></p>}
      {error && <p className="account-error" role="alert">{error}</p>}
      {(card.action || card.secondary) && (
        <div className="docker-actions">
          {card.action && <button type="button" className="button primary-button" onClick={() => act(card.action.kind)}>{card.action.label}</button>}
          {card.secondary && <button type="button" className="button" onClick={() => act(card.secondary.kind)}>{card.secondary.label}</button>}
        </div>
      )}
    </div>
  );
}

// First-time setup: the "Run and preview apps" step, shown once. "Later" changes nothing else.
export function DockerWelcome({ onDone }) {
  const docker = useDocker();
  const finish = () => { try { localStorage.setItem(DOCKER_STEP_KEY, docker.view?.state === 'ready' ? 'ready' : 'later'); } catch { /* shown again next time */ } onDone(); };
  const ready = docker.view?.state === 'ready';
  return (
    <div className="account-screen" role="dialog" aria-modal="true" aria-labelledby="docker-step-title">
      <div className="account-card docker-welcome">
        <div className="account-brand"><img src="logo.png" alt="" width="56" height="56"/><span>Orqestra</span></div>
        <span className="eyebrow">SETUP · RUN AND PREVIEW APPS</span>
        <h2 id="docker-step-title">Run and preview apps</h2>
        <DockerCard docker={docker}/>
        <div className="account-actions">
          <button type="button" className={`button ${ready ? 'primary-button' : ''}`} onClick={finish}>{ready ? 'Continue' : 'Later'}</button>
        </div>
        <p className="account-footnote">You can do this any time from Settings → Docker, or from the preview when an app needs it.</p>
      </div>
    </div>
  );
}
