import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';

const Gallery = createContext(null);

// Ett galleri följer miniatyrernas ordning i chatten. Bildbytesanrop går genom samma
// kontrollerade API som tidigare; endast den aktuella bilden hämtas i full storlek.
export function ImageGalleryProvider({ children, scope }) {
  const [gallery, setGallery] = useState(null);
  useEffect(() => { setGallery(null); }, [scope]);
  const api = useMemo(() => ({ open(element) {
    const scope = element.closest('[data-gallery-scope]') || element.parentElement;
    const buttons = [...scope.querySelectorAll('[data-gallery-item]')];
    const index = buttons.indexOf(element);
    if (index < 0) return;
    const items = buttons.map(button => ({ ...JSON.parse(button.dataset.galleryItem), thumb: button.querySelector('img')?.src || null }));
    setGallery({ items, index, opener: element });
  } }), []);
  return <Gallery.Provider value={api}>{children}{gallery && <ImageGallery items={gallery.items} initialIndex={gallery.index} opener={gallery.opener} onClose={() => setGallery(null)}/>}</Gallery.Provider>;
}

export function GalleryImage({ item, src, alt = '', className, title, children }) {
  const gallery = useContext(Gallery);
  return <button type="button" className={className} title={title || item.name} aria-label={`Show ${item.name || 'picture'}`} data-gallery-item={JSON.stringify(item)} onClick={e => { e.preventDefault(); gallery?.open(e.currentTarget); }}>
    <img src={src} alt={alt}/>{children}
  </button>;
}

function GallerySlide({ item }) {
  const [src, setSrc] = useState(item.thumb);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    const load = item.kind === 'attachment'
      ? window.orqestra?.chat?.attachmentImage?.(item.id)
      : window.orqestra?.chat?.workImage?.(item.projectId, item.path, true);
    Promise.resolve(load).then(url => { if (live) { if (url) setSrc(url); else setError(true); } }, () => { if (live) setError(true); });
    return () => { live = false; };
  }, [item]);
  return <>{src ? <img className="gallery-picture" src={src} alt={item.name || 'Picture'} draggable={false} onError={() => { setSrc(null); setError(true); }}/> : <p role="status">{error ? 'This picture is unavailable.' : 'Loading…'}</p>}{error && src && <p className="gallery-warning" role="status">Full-size picture unavailable. Showing the thumbnail.</p>}</>;
}

function ImageGallery({ items, initialIndex, opener, onClose }) {
  const dialog = useRef(null);
  const touch = useRef(null);
  const [index, setIndex] = useState(initialIndex);
  const move = delta => setIndex(current => Math.max(0, Math.min(items.length - 1, current + delta)));
  useEffect(() => {
    const el = dialog.current;
    const previous = document.activeElement;
    el.showModal();
    el.querySelector('[aria-label="Close the picture"]')?.focus();
    return () => { el.close(); if (opener?.isConnected) opener.focus(); else if (previous?.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    const active = document.activeElement;
    if (!dialog.current?.contains(active) || active?.disabled) dialog.current?.querySelector('[aria-label="Close the picture"]')?.focus();
  }, [index]);
  return <dialog ref={dialog} className="image-gallery" aria-label="Image gallery" onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={e => {
    e.stopPropagation();
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.nativeEvent?.isComposing) return;
    if (['Escape', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) e.preventDefault();
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowLeft') move(-1);
    else if (e.key === 'ArrowRight') move(1);
    else if (e.key === 'Home') setIndex(0);
    else if (e.key === 'End') setIndex(items.length - 1);
  }}>
    <button type="button" className="gallery-close" aria-label="Close the picture" title="Close (Esc)" onClick={onClose}>×</button>
    <div className="gallery-stage" onClick={e => { if (e.target === e.currentTarget) onClose(); }} onPointerDown={e => { if (e.pointerType === 'touch') touch.current = { x: e.clientX, y: e.clientY }; }} onPointerCancel={() => { touch.current = null; }} onPointerUp={e => {
      const start = touch.current; touch.current = null;
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) move(dx < 0 ? 1 : -1);
    }}><GallerySlide key={index} item={items[index]}/></div>
    <footer className="gallery-footer">
      <span className="gallery-name" title={items[index].name}>{items[index].name}</span>
      <div className="gallery-navigation" aria-label="Picture navigation">
        <button type="button" aria-label="Previous picture" title="Previous (←)" disabled={index === 0} onClick={() => move(-1)}>‹</button>
        <span className="gallery-counter" role="status" aria-live="polite" aria-atomic="true">{index + 1} of {items.length}</span>
        <button type="button" aria-label="Next picture" title="Next (→)" disabled={index === items.length - 1} onClick={() => move(1)}>›</button>
      </div>
    </footer>
  </dialog>;
}
