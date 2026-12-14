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

/** Whether a class attribute value (null: none) makes an element a spinner. */
export function classIsSpinner(value: string | null): boolean {
  return value !== null && value.split(/\s+/).some(c => c === 'spinner' || c === 'glyph-spin');
}

/** Syncs the spinners already in the page, every one added later, and every element that starts spinning by a class
 *  change (React reuses an <svg> when a task's state turns to working). Only a change from not-spinning to spinning
 *  is re-phased, so a running spinner is never nudged. */
export function installSpinSync(root: Node = document.documentElement): () => void {
  syncWithin(root);
  const observer = new MutationObserver(records => {
    for (const r of records) {
      if (r.type === 'attributes') {
        const el = r.target as Element;
        if (!classIsSpinner(r.oldValue) && el.matches(SPINNER_SELECTOR)) sync(el);
      } else r.addedNodes.forEach(syncWithin);
    }
  });
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  return () => observer.disconnect();
}
