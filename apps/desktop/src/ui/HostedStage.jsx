import React, { useEffect, useRef, useState } from 'react';
import { visibleBounds } from './hosted-stage.mjs';

// The running app from 0rqestra Cloud in the preview panel. The page is a locked view of the main process (main/hosting/hosted-windows.ts)
// lying over this element: the element only says where it is, and takes it away while something else is drawn there.
export function HostedStage({ projectId, version, reloads }) {
  const place = useRef(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const api = window.orqestra?.hosting;
    const element = place.current;
    if (!api?.panelShow || !element) return undefined;
    let asked = false;
    let last = '';
    const look = () => {
      const at = visibleBounds(element.getBoundingClientRect(), (x, y) => element.contains(document.elementFromPoint(x, y)));
      const now = JSON.stringify(at);
      if (now === last || (!asked && !at)) return;
      last = now;
      if (asked) { api.panelMove(at).catch(() => undefined); return; }
      asked = true;
      setError('');
      api.panelShow(projectId, at).catch((e) => setError(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
    };
    look();
    const timer = setInterval(look, 200);
    return () => { clearInterval(timer); api.panelClose().catch(() => undefined); };
  }, [projectId]);

  // A new version of the app, or Reload in the panel's header.
  const shown = useRef(`${version}-${reloads}`);
  useEffect(() => {
    if (shown.current === `${version}-${reloads}`) return;
    shown.current = `${version}-${reloads}`;
    window.orqestra?.hosting?.panelReload?.().catch(() => undefined);
  }, [version, reloads]);

  return <div ref={place} className="preview-hosted-place">{error ? <p role="alert">{error}</p> : <p>The app on Orqestra’s servers is shown here. While it is open in its own window, it is shown there.</p>}</div>;
}
