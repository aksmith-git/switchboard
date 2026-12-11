// Every spinner turns in step. A CSS animation starts when its element mounts, so rows that appear at different times
// showed different angles. Each spinner gets a negative animation-delay from one shared clock, which puts it where a
// spinner that had been turning since time zero would be. All spinners therefore share one period (SPIN_MS, also the
// duration in shell.css and base.css). Pure helper tested in spinSync.test.ts; installSpinSync applies it to the DOM.

/** One turn, in milliseconds: the animation duration of .spinner and .glyph-spin. */
export const SPIN_MS = 1000;

/** The animation-delay (a negative number of ms) that puts a spinner starting at `now` in phase with the shared clock. */
export function spinDelayMs(now: number, period = SPIN_MS): number {
  const phase = ((now % period) + period) % period;
  return phase === 0 ? 0 : -phase;
}

export const SPINNER_SELECTOR = '.spinner, .glyph-spin';

function sync(el: Element): void {
  (el as HTMLElement | SVGElement).style.animationDelay = `${spinDelayMs(performance.now())}ms`;
}

function syncWithin(node: Node): void {
  if (!(node instanceof Element)) return;
  if (node.matches(SPINNER_SELECTOR)) sync(node);
  node.querySelectorAll(SPINNER_SELECTOR).forEach(sync);
}

/** Syncs the spinners already in the page and every one added later (a microtask after it mounts, before it paints). */
export function installSpinSync(root: Node = document.documentElement): () => void {
  syncWithin(root);
  const observer = new MutationObserver(records => { for (const r of records) r.addedNodes.forEach(syncWithin); });
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}
