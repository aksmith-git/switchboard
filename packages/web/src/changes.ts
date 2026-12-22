// Recent changes (issue #21, the smallest version: the list alone): what changed lately in the Switchboard this app was
// built from, for Settings → Updates. The list is made when the web app is built, from the commit history of the folder
// it is built in (vite.config.ts), and compiled into the app. Nothing is fetched and the coordinator is not asked.
// A release package is built in a folder without history, so scripts/package.ts hands the build a file of the same list.
//
// One line per change: `git log --first-parent`, so a merged branch is its one merge line and not every commit on it.

export interface Change {
  /** When it was committed: ISO 8601, as git's %cI gives it. */
  date: string;
  text: string;
}

/** How many changes the app carries. */
export const MAX_CHANGES = 30;
const MAX_TEXT = 200;

/**
 * The `git log` arguments whose output changesFromGitLog reads: date, subject and body, with the unit and record
 * separators between them. It asks for more commits than MAX_CHANGES because some merges are left out.
 */
export const GIT_LOG_ARGS: readonly string[] = ['log', '--first-parent', '-n', String(MAX_CHANGES * 3), '--format=%cI%x1f%s%x1f%b%x1e'];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/;
const isDate = (v: unknown): v is string => typeof v === 'string' && ISO_DATE.test(v) && !Number.isNaN(Date.parse(v));

/** One line, trimmed, at most MAX_TEXT characters. */
function line(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT - 1)}…` : t;
}

/**
 * What a commit says changed, or null for a merge that says nothing about one:
 * - "Merge <branch>: <what it brought>" (how this repository merges) → what it brought;
 * - "Merge pull request #N from …" (GitHub's merge) → the pull request's title, the first line of the body;
 * - any other merge ("Merge branch 'main' into …", "Merge <commit> into <commit>") → null.
 */
function changeText(subject: string, body: string): string | null {
  const ours = /^Merge [\w./-]+: (.+)$/.exec(subject);
  if (ours) return ours[1]!.charAt(0).toUpperCase() + ours[1]!.slice(1);
  if (/^Merge pull request #\d+ /.test(subject)) return body.split('\n').map(l => l.trim()).find(Boolean) ?? null;
  if (subject.startsWith('Merge ')) return null;
  return subject;
}

/** The changes in `git log` output made with GIT_LOG_ARGS, newest first. Anything it cannot read is skipped. */
export function changesFromGitLog(out: string, max = MAX_CHANGES): Change[] {
  const changes: Change[] = [];
  for (const record of out.split('\x1e')) {
    if (changes.length >= max) break;
    const [date, subject, body] = record.replace(/^\s+/, '').split('\x1f');
    if (!isDate(date) || subject === undefined) continue;
    const text = line(changeText(subject.trim(), body ?? '') ?? '');
    if (text) changes.push({ date, text });
  }
  return changes;
}

/** The list as the build carries it (or as scripts/package.ts wrote it): only dated lines of text are kept. */
export function parseChanges(raw: unknown): Change[] {
  if (!Array.isArray(raw)) return [];
  const changes: Change[] = [];
  for (const item of raw as unknown[]) {
    if (changes.length >= MAX_CHANGES) break;
    if (typeof item !== 'object' || item === null) continue;
    const { date, text } = item as Record<string, unknown>;
    if (!isDate(date) || typeof text !== 'string' || !line(text)) continue;
    changes.push({ date, text: line(text) });
  }
  return changes;
}

/** The day of a change in the viewer's time zone: "17 Dec", with the year when it is not this year's. */
export function changeDay(iso: string, now: number): string {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}
