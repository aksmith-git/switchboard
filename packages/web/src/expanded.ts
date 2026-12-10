// Which tool rows and cards are expanded (plan 6, D5), kept outside React in a module-level map keyed by tab and item
// ("task:<id>:<seq>"), so a fold, a resize or a tab switch that remounts a pane opens it as it was. It lasts for the
// page's life, like the scroll anchors. Tested in expanded.test.ts; useExpanded is the React side.

const open = new Map<string, boolean>();
const listeners = new Set<() => void>();

export function isExpanded(key: string, fallback = false): boolean {
  return open.get(key) ?? fallback;
}

export function setExpanded(key: string, value: boolean): void {
  if (open.get(key) === value) return;
  open.set(key, value);
  for (const l of listeners) l();
}

export function subscribeExpanded(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/** The key for an item in a pane: the pane key ("task:<id>" or "thread:<id>") and the item's own key. */
export const expandedKey = (paneKey: string, item: string | number): string => `${paneKey}:${item}`;

/** For tests. */
export function clearExpanded(): void {
  open.clear();
}
