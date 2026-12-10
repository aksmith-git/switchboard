// Fuzzy matching for the project picker and the command palette, in the style of VS Code's quick open: the query's
// letters must appear in the text in order (the first one at the start of a word, unless the query is in the text as
// typed), and the best alignment wins. Letters at the start of the text or of a word count most, runs of consecutive
// letters next, and skipped letters cost a little. Pure (fuzzy.test.ts).

const SEPARATOR = /[\s\-_/\\.:·()[\]]/;

/** How much a matched letter at position j of the text is worth on its own. */
function letterScore(text: string, lower: string, j: number): number {
  if (j === 0) return 9;
  const prev = text[j - 1];
  if (SEPARATOR.test(prev)) return 7;
  // camelCase: a capital after a lower-case letter starts a word.
  if (text[j] !== lower[j] && prev === lower[j - 1] && /[a-z]/.test(prev)) return 6;
  return 1;
}

const CONSECUTIVE = 5;
const GAP = 0.25;
const NONE = -Infinity;

/**
 * The best score for the query's letters in the text, in order, or null when they are not all there. Case is ignored.
 * An empty query scores 0. Higher is better; a whole-text match and a prefix get a bonus, and a shorter text wins a tie.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!q) return 0;
  const lower = text.toLowerCase();
  const n = q.length;
  const m = lower.length;
  if (n > m) return null;
  // prev[j]: the best score with the previous query letter matched at j. Linear gaps let the best earlier match be
  // kept as a running maximum of prev[k] + GAP * k, so the whole search is O(n * m).
  // Unless the query is in the text as typed, its first letter must start a word: "dark" should not find the
  // scattered letters of "thread as markdown".
  const anywhere = lower.includes(q);
  let prev: number[] = Array.from({ length: m }, () => NONE);
  for (let j = 0; j < m; j++) {
    if (lower[j] !== q[0]) continue;
    const s = letterScore(text, lower, j);
    if (anywhere || s > 1) prev[j] = s - GAP * j * 0.2;
  }
  for (let i = 1; i < n; i++) {
    const cur: number[] = Array.from({ length: m }, () => NONE);
    let best = NONE; // max over k < j - 1 of prev[k] + GAP * k
    for (let j = 1; j < m; j++) {
      if (j >= 2 && prev[j - 2] !== NONE) best = Math.max(best, prev[j - 2] + GAP * (j - 2));
      if (lower[j] !== q[i]) continue;
      const joined = prev[j - 1] === NONE ? NONE : prev[j - 1] + CONSECUTIVE;
      const gapped = best === NONE ? NONE : best - GAP * (j - 1);
      const from = Math.max(joined, gapped);
      if (from !== NONE) cur[j] = from + letterScore(text, lower, j);
    }
    prev = cur;
  }
  const top = Math.max(...prev);
  if (top === NONE) return null;
  let score = top;
  if (lower === q) score += 20;
  else if (lower.startsWith(q)) score += 10;
  else if (lower.includes(q)) score += 4;
  return score - m * 0.01;
}

/** The text's ranges (start, end) that best show where the query matched, for bold highlighting: the first substring
 * match when there is one, else each matched letter from a left-to-right pass. */
export function matchRanges(query: string, text: string): [number, number][] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const lower = text.toLowerCase();
  const at = lower.indexOf(q);
  if (at >= 0) return [[at, at + q.length]];
  const out: [number, number][] = [];
  let j = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    while (j < lower.length && lower[j] !== ch) j++;
    if (j >= lower.length) return [];
    const last = out[out.length - 1];
    if (last && last[1] === j) last[1] = j + 1;
    else out.push([j, j + 1]);
    j++;
  }
  return out;
}
