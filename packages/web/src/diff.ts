// The inline diff of an Edit, MultiEdit or Write tool call (HANDOFF-B §5 "Edit and diff"): a line diff of the old and
// new text, with long unchanged runs folded away. Pure (diff.test.ts); ToolRow draws it.

export type DiffLine =
  | { kind: 'add' | 'del' | 'same'; text: string }
  /** Unchanged lines left out. */
  | { kind: 'skip'; count: number }
  /** Between the edits of a MultiEdit. */
  | { kind: 'gap' };

/** Above this many cells (old lines × new lines) the diff is not worth computing: every old line goes, every new one comes. */
const MAX_CELLS = 250_000;
/** Unchanged lines kept around each change. */
const CONTEXT = 3;

const splitLines = (s: string): string[] => (s === '' ? [] : s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'));

/** The lines of `a` and `b` as removed, added and unchanged (longest common subsequence), in order. */
export function lineDiff(a: string, b: string): DiffLine[] {
  const x = splitLines(a);
  const y = splitLines(b);
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let endX = x.length;
  let endY = y.length;
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) { endX--; endY--; }

  const same = (s: string): DiffLine => ({ kind: 'same', text: s });
  const out: DiffLine[] = x.slice(0, start).map(same);
  const midX = x.slice(start, endX);
  const midY = y.slice(start, endY);
  if (midX.length * midY.length > MAX_CELLS) {
    out.push(...midX.map(t => ({ kind: 'del' as const, text: t })), ...midY.map(t => ({ kind: 'add' as const, text: t })));
  } else {
    // lcs[i][j]: the common subsequence length of midX[i..] and midY[j..].
    const n = midX.length;
    const m = midY.length;
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) lcs[i][j] = midX[i] === midY[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midX[i] === midY[j]) { out.push(same(midX[i])); i++; j++; }
      else if (i < n && (j === m || lcs[i + 1][j] >= lcs[i][j + 1])) { out.push({ kind: 'del', text: midX[i] }); i++; }
      else { out.push({ kind: 'add', text: midY[j] }); j++; }
    }
    // Removed lines read better before the lines that replace them.
    reorderRuns(out);
  }
  out.push(...x.slice(endX).map(same));
  return out;
}

/** Within each run of changed lines, the removed ones first. */
function reorderRuns(lines: DiffLine[]): void {
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind !== 'add' && lines[i].kind !== 'del') { i++; continue; }
    let j = i;
    while (j < lines.length && (lines[j].kind === 'add' || lines[j].kind === 'del')) j++;
    const run = lines.slice(i, j);
    const sorted = [...run.filter(l => l.kind === 'del'), ...run.filter(l => l.kind === 'add')];
    lines.splice(i, j - i, ...sorted);
    i = j;
  }
}

/** Unchanged runs longer than the context on both sides are folded into a skip. */
export function foldContext(lines: readonly DiffLine[], context = CONTEXT): DiffLine[] {
  const changed = lines.map(l => l.kind === 'add' || l.kind === 'del' || l.kind === 'gap');
  if (!changed.includes(true)) return [...lines];
  const keep = lines.map((_, i) => {
    for (let d = -context; d <= context; d++) if (changed[i + d]) return true;
    return false;
  });
  const out: DiffLine[] = [];
  let skipped = 0;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (skipped) out.push({ kind: 'skip', count: skipped });
      skipped = 0;
      out.push(l);
    } else skipped++;
  });
  if (skipped) out.push({ kind: 'skip', count: skipped });
  return out;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/**
 * The diff a file tool's input describes: Edit's old and new string, each edit of a MultiEdit, or Write's content as
 * all new. Null for other tools, and for an input the coordinator cut short or that lacks the fields.
 */
export function toolDiff(name: string, input: unknown): DiffLine[] | null {
  const o = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (name === 'Edit') {
    const a = str(o.old_string);
    const b = str(o.new_string);
    return a === null || b === null ? null : foldContext(lineDiff(a, b));
  }
  if (name === 'MultiEdit') {
    if (!Array.isArray(o.edits)) return null;
    const out: DiffLine[] = [];
    for (const e of o.edits as unknown[]) {
      const r = (e ?? {}) as Record<string, unknown>;
      const a = str(r.old_string);
      const b = str(r.new_string);
      if (a === null || b === null) return null;
      if (out.length) out.push({ kind: 'gap' });
      out.push(...foldContext(lineDiff(a, b)));
    }
    return out;
  }
  if (name === 'Write') {
    const c = str(o.content);
    return c === null ? null : splitLines(c).map(text => ({ kind: 'add', text }));
  }
  return null;
}

export function diffStats(lines: readonly DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === 'add') added++;
    else if (l.kind === 'del') removed++;
  }
  return { added, removed };
}
