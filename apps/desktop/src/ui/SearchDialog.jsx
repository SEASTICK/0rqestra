import React, { useEffect, useMemo, useRef, useState } from 'react';
import { searchIndex, searchWorkspace } from './workspace-search.mjs';

export function SearchDialog({ projects, Icon, onOpen, onClose }) {
  const dialog = useRef(null);
  const input = useRef(null);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [active, setActive] = useState(0);
  const [error, setError] = useState('');
  const index = useMemo(() => searchIndex(projects), [projects]);
  const results = useMemo(() => searchWorkspace(index, query, kind), [index, query, kind]);
  const shown = results.slice(0, 100);
  const selected = Math.min(active, Math.max(0, shown.length - 1));
  useEffect(() => {
    const previous = document.activeElement;
    const el = dialog.current;
    el.showModal();
    input.current?.focus();
    return () => { el.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  useEffect(() => { dialog.current?.querySelector(`[data-result="${selected}"]`)?.scrollIntoView({ block: 'nearest' }); }, [selected, query, kind]);
  const choose = result => { const outcome = onOpen(result); if (typeof outcome === 'string') setError(outcome); else onClose(); };
  return <dialog ref={dialog} className="workspace-search" aria-labelledby="workspace-search-title" onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); onClose(); } }}>
    <div className="workspace-search-content" onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); } }}>
      <header className="workspace-search-head">
        <h2 id="workspace-search-title" className="sr-only">Search chats and projects</h2>
        <Icon name="search" size={21}/>
        <input ref={input} value={query} onChange={e => { setQuery(e.target.value); setActive(0); }} placeholder="Search all chats and projects" aria-label="Search all chats and projects" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="workspace-search-results" aria-activedescendant={shown.length ? `workspace-result-${selected}` : undefined} onKeyDown={e => {
          if (e.isComposing || e.nativeEvent?.isComposing) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive(shown.length ? (selected + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length : 0); }
          if (e.key === 'Enter') { e.preventDefault(); if (shown[selected]) choose(shown[selected]); }
        }}/>
        <button type="button" className="icon-button" aria-label="Close search" onClick={onClose}><Icon name="close" size={19}/></button>
      </header>
      <div className="workspace-search-filters" role="group" aria-label="Search in">
        {[['all', 'All'], ['project', 'Projects'], ['chat', 'Chats']].map(([value, label]) => <button key={value} type="button" aria-pressed={kind === value} onClick={() => { setKind(value); setActive(0); input.current?.focus(); }}>{label}</button>)}
      </div>
      <p className="workspace-search-count" role="status">{query.trim() ? `${results.length} ${results.length === 1 ? 'result' : 'results'}` : 'Your projects and chats'}{results.length > shown.length ? ' · Showing the first 100; type more to narrow the search.' : ''}</p>
      {error && <p className="workspace-search-count" role="alert">{error}</p>}
      <div className="workspace-search-results" id="workspace-search-results" role="listbox" aria-label="Search results">
        {shown.map((result, i) => <button key={result.key} id={`workspace-result-${i}`} data-result={i} type="button" role="option" tabIndex={-1} aria-selected={selected === i} className="workspace-search-result" onClick={() => choose(result)}>
          <Icon name={result.kind === 'project' ? 'folder' : 'chat'} size={19}/>
          <span><strong>{result.title}</strong><small>{result.kind === 'project' ? 'Project' : result.projectName}</small>{query.trim() && result.snippet && <span className="workspace-search-snippet">{result.snippet}</span>}</span>
          <span className="workspace-search-enter" aria-hidden="true">↵</span>
        </button>)}
      </div>
      {!shown.length && <p className="workspace-search-empty">{query.trim() ? 'No matches. Try other words.' : 'Your saved projects and chats will appear here.'}</p>}
      <footer className="workspace-search-footer"><span><kbd>↑</kbd> <kbd>↓</kbd> Choose</span><span><kbd>Enter</kbd> Open</span><span><kbd>Esc</kbd> Close</span></footer>
    </div>
  </dialog>;
}
