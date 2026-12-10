// Long router messages fold to their first few lines behind a "Show more" toggle (components/FoldedMarkdown.tsx), so a
// phone is not given a wall of text. Tested in test/fold.test.ts and e2e/routerFold.spec.ts.

/** A message longer than this many characters folds. */
export const FOLD_CHARS = 400;
/** ...or with more non-blank lines than this. */
export const FOLD_LINES = 5;

/** Whether a router message is long enough to fold. Short messages and the user's own are never folded. */
export function shouldFold(text: string): boolean {
  if (text.trim().length > FOLD_CHARS) return true;
  return text.split('\n').filter(l => l.trim() !== '').length > FOLD_LINES;
}

// Which messages the user opened. Kept outside React so it survives the row re-rendering or remounting on live updates
// and scrolling; keyed by the message's sequence number within its thread.
const opened = new Set<string>();

export const isOpened = (key: string): boolean => opened.has(key);
export function setOpened(key: string, open: boolean): void {
  if (open) opened.add(key); else opened.delete(key);
}
