import type { TreeThread } from './tree.ts';

// The thread switcher (Ctrl/Cmd+K), a VS Code quick pick: which threads match what was typed, best first, and where
// the arrow keys move the active row. Pure (switcher.test.ts); the command palette and the project picker use moveActive and switcherMeta.

export const SWITCHER_LIMIT = 50;

/**
 * The threads matching the query, best first: a title that starts with it, then one with a word that does, then one
 * that contains it, then a thread with a task whose title contains it. Ties keep the tree's order (most recently
 * active first). An empty query keeps every thread.
 */
export function switcherMatches(nodes: readonly TreeThread[], query: string, limit = SWITCHER_LIMIT): TreeThread[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes.slice(0, limit);
  const ranked: { n: TreeThread; rank: number; i: number }[] = [];
  nodes.forEach((n, i) => {
    const title = n.thread.title.toLowerCase();
    let rank = -1;
    if (title.startsWith(q)) rank = 0;
    else if (title.split(/[\s\-_/.:]+/).some(w => w.startsWith(q))) rank = 1;
    else if (title.includes(q)) rank = 2;
    else if (n.tasks.some(t => t.title.toLowerCase().includes(q))) rank = 3;
    if (rank >= 0) ranked.push({ n, rank, i });
  });
  return ranked.sort((a, b) => a.rank - b.rank || a.i - b.i).slice(0, limit).map(r => r.n);
}

/** The active row after a key: Down and Up wrap, Home and End jump. null for any other key. */
export function moveActive(index: number, count: number, key: string): number | null {
  if (count === 0) return null;
  switch (key) {
    case 'ArrowDown': return (index + 1) % count;
    case 'ArrowUp': return (index - 1 + count) % count;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}

/** The row's meta: "2 need you", else "3 tasks", else "No tasks". */
export function switcherMeta(n: Pick<TreeThread, 'needs' | 'tasks'>): string {
  if (n.needs > 0) return `${n.needs} need${n.needs === 1 ? 's' : ''} you`;
  if (n.tasks.length === 0) return 'No tasks';
  return `${n.tasks.length} task${n.tasks.length === 1 ? '' : 's'}`;
}
