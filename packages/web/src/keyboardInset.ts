/**
 * The on-screen keyboard's height as the layout sees it (--kb-inset), so the composer sits just above it on iOS.
 *
 * iOS does not resize the layout viewport for the keyboard: the visual viewport shrinks (and may pan down, offsetTop),
 * and the events for that can arrive before, after or not at all relative to focus and blur. So the inset is never kept
 * as state that an event must undo: it is recomputed from the viewports every time anything might have changed, and it
 * is forced to zero whenever no text field has the focus (the keyboard cannot be up then).
 */

/** Below this the "keyboard" is browser chrome (the Safari toolbar collapsing), not a keyboard. */
const MIN_INSET = 80;
/** Re-measures after a focus: the keyboard animates for about 300 ms and its events may be late or missing. */
const SETTLE_MS = [0, 60, 150, 300, 500, 800];

/** The pixels at the bottom of the layout viewport that the visual viewport does not show. */
export function keyboardInset(layoutHeight: number, vvHeight: number, vvOffsetTop: number, editing: boolean): number {
  if (!editing) return 0;
  const inset = layoutHeight - vvHeight - vvOffsetTop;
  return inset >= MIN_INSET ? Math.round(inset) : 0;
}

/** True for an element the keyboard opens for. */
export function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) {
    return !el.readOnly && !el.disabled && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'image'].includes(el.type);
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

/**
 * Starts tracking; returns the stop function. Updates --kb-inset and [data-keyboard] on the root element. Does nothing
 * (inset stays 0) where there is no visualViewport.
 */
export function trackKeyboardInset(win: Window = window): () => void {
  const vv = win.visualViewport;
  const doc = win.document;
  const root = doc.documentElement;
  if (!vv) return () => {};
  let timers: ReturnType<typeof setTimeout>[] = [];

  const apply = (inset: number) => {
    root.style.setProperty('--kb-inset', `${inset}px`);
    // While the keyboard is up the status bar would sit under it; the composer takes its place (app.css).
    root.toggleAttribute('data-keyboard', inset > 0);
  };
  const update = () => {
    const inset = keyboardInset(win.innerHeight, vv.height, vv.offsetTop, isEditable(doc.activeElement));
    // The page itself never scrolls (overflow hidden); iOS sometimes scrolls it anyway to reveal the field.
    if (inset > 0 && win.scrollY !== 0) win.scrollTo(0, 0);
    apply(inset);
  };
  const clear = () => { timers.forEach(clearTimeout); timers = []; };
  const settle = () => {
    clear();
    update();
    timers = SETTLE_MS.map(ms => setTimeout(update, ms));
  };
  /** Gone for sure: reset now, then re-check once the focus has settled on its next element. */
  const reset = () => { clear(); apply(0); settle(); };
  const onFocusOut = () => {
    // Focus moving from one field to another passes through here: wait a tick before deciding.
    setTimeout(update, 0);
    setTimeout(update, 120);
  };
  const onVisibility = () => { if (doc.visibilityState === 'visible') reset(); else apply(0); };

  settle();
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  win.addEventListener('resize', update);
  win.addEventListener('orientationchange', reset);
  win.addEventListener('pageshow', reset);
  doc.addEventListener('focusin', settle);
  doc.addEventListener('focusout', onFocusOut);
  doc.addEventListener('visibilitychange', onVisibility);
  return () => {
    clear();
    vv.removeEventListener('resize', update);
    vv.removeEventListener('scroll', update);
    win.removeEventListener('resize', update);
    win.removeEventListener('orientationchange', reset);
    win.removeEventListener('pageshow', reset);
    doc.removeEventListener('focusin', settle);
    doc.removeEventListener('focusout', onFocusOut);
    doc.removeEventListener('visibilitychange', onVisibility);
    apply(0);
  };
}
