import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { formatSize } from '@switchboard/protocol';
import { linkEnv, openOutside, outsideMode } from '../links.ts';
import {
  downloadHref, dragOutcome, isImage, isLocal, kindText, openLabel, prefetchForShare, step, viewer, viewerActions,
  type ViewerEnv, type ViewerItem, type ViewerState,
} from '../viewer.ts';
import { Icon } from './Icons.tsx';

// The file viewer (viewer.ts): over the whole app, drawn into <body> so the app under it (made inert) keeps its
// scroll positions, drafts and open menus exactly as they were. A large Close, Escape, a swipe down or up, a swipe in
// from the left edge and Back all close it; focus goes back to what opened it.

/** The viewer's buttons for this device (links.ts knows whether this is the iOS home-screen app). */
function viewerEnv(): ViewerEnv {
  const env = linkEnv();
  return {
    outside: env ? outsideMode(env) : 'tab',
    share: typeof navigator.share === 'function',
    iosApp: !!env && env.standalone && env.ios !== null,
  };
}

/** Draws the open viewer, if any (App mounts it once). */
export function ViewerHost() {
  const state = useSyncExternalStore(viewer.subscribe, viewer.get);
  return state ? createPortal(<Viewer state={state} />, document.body) : null;
}

interface Drag { id: number; x0: number; y0: number; dx: number; dy: number; moved: boolean }

function Viewer({ state }: { state: ViewerState }) {
  const item = state.items[state.index]!;
  const count = state.items.length;
  const several = count > 1;
  const [env] = useState(viewerEnv);
  const actions = viewerActions(item, env);
  const closeRef = useRef<HTMLButtonElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  /** A drag just ended: the click that follows it is not a tap. */
  const dragged = useRef(false);
  const [zoom, setZoom] = useState(false);
  const [failed, setFailed] = useState(false);
  const [blob, setBlob] = useState<Blob | null>(item.blob ?? null);

  // A modal over the app: the app is inert (no focus, no screen reader) until it closes, then focus goes back.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const app = document.getElementById('root');
    app?.setAttribute('inert', '');
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      app?.removeAttribute('inert');
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  // Each item starts fitted, and Share gets the file itself ahead of the tap (the share sheet needs the tap's
  // permission, which waiting for a download would use up).
  useEffect(() => {
    setZoom(false);
    setFailed(false);
    setBlob(item.blob ?? null);
    if (!prefetchForShare(item, env)) return;
    const ctl = new AbortController();
    fetch(item.url, { signal: ctl.signal })
      .then(r => (r.ok ? r.blob() : null))
      .then(b => { if (b) setBlob(b); })
      .catch(() => {});
    return () => ctl.abort();
  }, [item, env]);

  // Escape closes, the arrow keys move; ahead of the app's own keys (Escape there goes Home).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') viewer.close();
      else if (e.key === 'ArrowRight' && several) viewer.show(state.index + 1);
      else if (e.key === 'ArrowLeft' && several) viewer.show(state.index - 1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [several, state.index]);

  const place = (dx: number, dy: number) => {
    const frame = frameRef.current, root = rootRef.current;
    if (!frame || !root) return;
    const vertical = Math.abs(dy) >= Math.abs(dx);
    frame.style.transform = vertical ? `translateY(${dy}px)` : `translateX(${dx}px)`;
    root.style.setProperty('--viewer-fade', String(vertical ? Math.min(0.6, Math.abs(dy) / 400) : 0));
  };
  /** Puts the file back: springing back after a short drag, at once when the drag closed the viewer or turned it. */
  const settle = (spring: boolean) => {
    const frame = frameRef.current, root = rootRef.current;
    if (!frame || !root) return;
    if (spring) delete root.dataset.drag;
    frame.style.transform = '';
    root.style.removeProperty('--viewer-fade');
    if (!spring) {
      void frame.offsetWidth; // the reset is drawn before the transition comes back on
      delete root.dataset.drag;
    }
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (zoom || e.button !== 0 || (e.target as Element).closest('button, a')) return;
    drag.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, moved: false };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    d.dx = e.clientX - d.x0;
    d.dy = e.clientY - d.y0;
    if (!d.moved && Math.hypot(d.dx, d.dy) > 8) {
      d.moved = true;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* a pointer the browser no longer tracks */ }
      if (rootRef.current) rootRef.current.dataset.drag = '1';
    }
    if (d.moved) place(d.dx, d.dy);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.id !== e.pointerId || !d.moved) return;
    dragged.current = true;
    setTimeout(() => { dragged.current = false; }, 0);
    const out = e.type === 'pointercancel' ? 'none' : dragOutcome({ x0: d.x0, dx: d.dx, dy: d.dy }, several);
    const to = out === 'next' ? step(state.index, 1, count) : out === 'prev' ? step(state.index, -1, count) : state.index;
    // Past either end there is nothing to turn to: the file springs back.
    settle(out === 'none' || ((out === 'next' || out === 'prev') && to === state.index));
    if (out === 'close') viewer.close();
    else if (to !== state.index) viewer.show(to);
  };

  const image = isImage(item) && !failed;
  const canShare = !!blob || !isLocal(item);
  const share = () => {
    const file = blob ? new File([blob], item.name, { type: item.mime || blob.type }) : null;
    const data: ShareData | null = file && navigator.canShare?.({ files: [file] })
      ? { files: [file], title: item.name }
      : isLocal(item) ? null : { url: new URL(item.url, location.origin).href, title: item.name };
    if (data) navigator.share(data).catch(() => {});
  };

  return (
    <div ref={rootRef} className="viewer" role="dialog" aria-modal="true" aria-label={item.name}>
      <div className="viewer-bar">
        <button ref={closeRef} type="button" className="viewer-close" onClick={() => viewer.close()}>
          <Icon name="close" size={20} />
          <span>Close</span>
        </button>
        <div className="viewer-title">
          <span className="viewer-name" title={item.name}>{item.name}</span>
          <span className="viewer-meta">{kindText(item, formatSize)}{several && ` · ${state.index + 1} of ${count}`}</span>
        </div>
      </div>
      <div className={`viewer-stage${zoom ? ' zoomed' : ''}`} data-testid="viewer-stage"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onClick={e => {
          // A tap on the space around the file closes the viewer; a tap on the image toggles its actual size.
          if (dragged.current) return;
          if (e.target === e.currentTarget || e.target === frameRef.current) viewer.close();
        }}>
        <div ref={frameRef} className="viewer-frame">
          {image
            ? (
              <img key={item.url} className="viewer-img" src={item.url} alt={item.name} draggable={false}
                onError={() => setFailed(true)}
                onClick={() => { if (!dragged.current) setZoom(z => !z); }} />
            )
            : <FileCard item={item} broken={isImage(item)} />}
        </div>
        {several && (
          <>
            <button type="button" className="viewer-step viewer-prev" aria-label="Previous" disabled={state.index === 0}
              onClick={() => viewer.show(state.index - 1)}><Icon name="back" size={22} /></button>
            <button type="button" className="viewer-step viewer-next" aria-label="Next" disabled={state.index === count - 1}
              onClick={() => viewer.show(state.index + 1)}><Icon name="chevron" size={22} /></button>
          </>
        )}
      </div>
      <div className="viewer-actions">
        {actions.open && (
          <button type="button" className="btn" onClick={() => openOutside(item.url)}>
            <Icon name="external" size={16} />{openLabel(actions.open)}
          </button>
        )}
        {actions.share && (
          <button type="button" className="btn" onClick={share} disabled={!canShare}>
            <Icon name="share" size={16} />Share
          </button>
        )}
        {actions.download && (
          <a className="btn" href={downloadHref(item)} download={item.name}>
            <Icon name="download" size={16} />Download
          </a>
        )}
      </div>
    </div>
  );
}

/** A file the viewer does not draw: its name, kind and size, with the buttons below to open or save it. */
function FileCard({ item, broken }: { item: ViewerItem; broken: boolean }) {
  return (
    <div className="viewer-card">
      <Icon name="file" size={48} />
      <span className="viewer-card-name">{item.name}</span>
      <span className="viewer-card-meta">{kindText(item, formatSize)}</span>
      {broken && <span className="viewer-card-meta">This image could not be shown here.</span>}
    </div>
  );
}
