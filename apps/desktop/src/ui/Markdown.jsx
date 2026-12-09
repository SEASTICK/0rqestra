// Draws chat Markdown (markdown.mjs) as React elements, like Claude's chat: readable text, real lists and
// tables, and code in its own block with a Copy button. Text is only ever text here: no HTML is parsed. The one
// exception is math, which KaTeX draws (math.mjs): its HTML comes from KaTeX with trust off, never from the model.
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { parseBlocks, parseInline, safeLink, withoutOpenMath } from './markdown.mjs';
import { GalleryImage } from './ImageGallery.jsx';
import { mathFallback, renderMath } from './math.mjs';
import { isVisualLang } from './visuals.mjs';
import { VisualBlock } from './Visual.jsx';

// An equation as readable text, for when KaTeX cannot draw it: \cdot → ·, x_{a} → x with a lowered a.
const Equation = ({ src }) => mathFallback(src).map((p, i) => (p.s === 'sub' ? <sub key={i}>{p.t}</sub> : p.s === 'sup' ? <sup key={i}>{p.t}</sup> : <React.Fragment key={i}>{p.t}</React.Fragment>));

// One expression, drawn by KaTeX. While a display block is still being written (open), the last version that could be
// drawn stays on screen, and before there is one a quiet placeholder shows: no half-written code.
// block: a block of its own (a div); math inside a paragraph is always a span, also when shown as display math.
function MathView({ src, display = false, block = false, open = false }) {
  const html = renderMath(src, display);
  const last = useRef(null);
  if (html) last.current = html;
  const Tag = block ? 'div' : 'span';
  const className = display ? 'md-math-block' : 'md-math';
  if (html) return <Tag className={`${className} md-katex`} dangerouslySetInnerHTML={{ __html: html }} />;
  if (open) return last.current
    ? <Tag className={`${className} md-katex md-math-pending`} dangerouslySetInnerHTML={{ __html: last.current }} />
    : <Tag className={`${className} md-math-pending`} aria-label="Equation being written">…</Tag>;
  return <Tag className={`${className} md-math-text`}><Equation src={src} /></Tag>;
}

// Where pictures in the text come from: a project's folders, relative to the document (set by whoever shows
// a report or a reply). Without it, a picture shows as its caption.
export const MarkdownImages = createContext(null);

function joinPath(base, src) {
  const parts = [];
  for (const p of `${base ? `${base}/` : ''}${src}`.split('/')) {
    if (!p || p === '.') continue;
    if (p === '..') { if (!parts.length) return null; parts.pop(); } else parts.push(p);
  }
  return parts.join('/');
}

function Picture({ alt, src, figure }) {
  const where = useContext(MarkdownImages);
  const [url, setUrl] = useState(null);
  const local = !/^[a-z]+:/i.test(src) && !src.startsWith('/') && /\.(png|jpe?g|gif|webp)$/i.test(src);
  const rel = where?.projectId && local ? joinPath(where.base || '', src) : null;
  useEffect(() => {
    let live = true;
    if (rel) window.orqestra?.chat?.workImage?.(where.projectId, rel, true).then((u) => { if (live) setUrl(u || null); }).catch(() => {});
    return () => { live = false; };
  }, [where?.projectId, rel]);
  const caption = alt ? <Inline parts={parseInline(alt)} /> : null;
  if (!figure) return url ? <img className="md-inline-img" src={url} alt={alt} /> : <em>{caption}</em>;
  return <figure className="md-figure">
    {url && <GalleryImage className="md-figure-img" item={{ kind: 'work', projectId: where.projectId, path: rel, name: alt || src }} src={url} alt={alt}/>}
    {caption && <figcaption>{caption}</figcaption>}
  </figure>;
}

function Inline({ parts }) {
  return parts.map((p, i) => {
    switch (p.t) {
      case 'bold': return <strong key={i}><Inline parts={p.c} /></strong>;
      case 'italic': return <em key={i}><Inline parts={p.c} /></em>;
      case 'strike': return <del key={i}><Inline parts={p.c} /></del>;
      case 'code': return <code key={i} className="md-inline-code">{p.v}</code>;
      case 'math': return <MathView key={i} src={p.v} display={Boolean(p.display)} />;
      case 'image': return <Picture key={i} alt={p.alt} src={p.src} />;
      case 'link': {
        const href = safeLink(p.href);
        return href
          ? <a key={i} href={href} className="md-link" title={href} onClick={(e) => { e.preventDefault(); window.orqestra?.chat?.openLink?.(href); }}><Inline parts={p.c} /></a>
          : <span key={i}><Inline parts={p.c} /></span>;
      }
      default: return <React.Fragment key={i}>{p.v}</React.Fragment>;
    }
  });
}

function CodeBlock({ lang, text, closed }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const done = () => { setCopied(true); setTimeout(() => setCopied(false), 1500); };
    const api = window.orqestra?.chat?.copy;
    if (api) api(text).then(done).catch(() => {});
    else navigator.clipboard?.writeText(text).then(done).catch(() => {});
  };
  return <div className="md-code">
    <div className="md-code-head"><span>{lang || 'code'}</span>{closed !== false && <button type="button" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>}</div>
    <pre><code>{text}</code></pre>
  </div>;
}

function Blocks({ blocks }) {
  return blocks.map((b, i) => {
    switch (b.type) {
      case 'heading': { const Tag = `h${Math.min(b.level + 1, 6)}`; return <Tag key={i} className={`md-h md-h${b.level}`}><Inline parts={b.inline} /></Tag>; }
      case 'paragraph': return <p key={i}><Inline parts={b.inline} /></p>;
      case 'code': return isVisualLang(b.lang) ? <VisualBlock key={i} lang={b.lang} text={b.text} closed={b.closed}/> : <CodeBlock key={i} {...b} />;
      case 'math': return <MathView key={i} src={b.text} display block open={Boolean(b.open)} />;
      case 'rule': return <hr key={i} />;
      case 'figure': return <Picture key={i} alt={b.alt} src={b.src} figure />;
      case 'quote': return <blockquote key={i}><Blocks blocks={b.blocks} /></blockquote>;
      case 'list': {
        const Tag = b.ordered ? 'ol' : 'ul';
        return <Tag key={i} start={b.ordered && b.start !== 1 ? b.start : undefined}>{b.items.map((item, j) => <li key={j}><Blocks blocks={item} /></li>)}</Tag>;
      }
      case 'table': return <div key={i} className="md-table-wrap"><table>
        <thead><tr>{b.head.map((c, j) => <th key={j}><Inline parts={c} /></th>)}</tr></thead>
        <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}><Inline parts={c} /></td>)}</tr>)}</tbody>
      </table></div>;
      default: return null;
    }
  });
}

// streaming: the text is still being written, so math that is not closed yet at its end is held back.
export function Markdown({ text, streaming = false }) {
  return <div className="md"><Blocks blocks={parseBlocks(streaming ? withoutOpenMath(text) : text)} /></div>;
}
