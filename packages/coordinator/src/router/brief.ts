import { clip } from '../claude/lines.ts';

export interface Refs { commits: string[]; branches: string[]; files: string[] }

const unique = (xs: string[], max: number): string[] => [...new Set(xs)].slice(0, max);
const trimEnd = (s: string): string => s.replace(/[.,;:!?)\]'"`]+$/, '');

/** Commit hashes, branch names and file paths a task's reply mentions, for the handoff brief. */
export function extractRefs(text: string): Refs {
  const noUrls = text.replace(/https?:\/\/\S+/g, ' ');
  const commits = [...noUrls.matchAll(/\b[0-9a-f]{7,40}\b/g)].map(m => m[0]).filter(h => /[0-9]/.test(h) && /[a-f]/.test(h));
  const branches = [
    ...[...noUrls.matchAll(/\bbranch\s+[`'"]?([A-Za-z0-9._/-]+)/gi)].map(m => m[1]),
    ...[...noUrls.matchAll(/\b(?:origin|upstream)\/([A-Za-z0-9._/-]+)/g)].map(m => m[1]),
  ].map(trimEnd).filter(b => b.length > 0 && !/^[0-9a-f]{7,40}$/.test(b));
  const files = [...noUrls.matchAll(/(?:[A-Za-z]:)?(?:[\w.-]+[\\/])+[\w.-]+\.[A-Za-z0-9]{1,8}\b/g)]
    .map(m => m[0]).filter(f => !/^(origin|upstream)\//.test(f));
  return { commits: unique(commits, 10), branches: unique(branches, 10), files: unique(files, 20) };
}

export interface BriefInput {
  instructions: string;
  from: { machine: string; project: string; title: string; result: string | null };
}

/** The prompt of a handoff task: the user's instructions, the source task's result and what it referred to. */
export function buildBrief(b: BriefInput): string {
  const result = b.from.result?.trim() ? clip(b.from.result.trim(), 6000) : '(it has not reported a result yet)';
  const refs = extractRefs(b.from.result ?? '');
  const refLines = [
    refs.commits.length ? `- Commits: ${refs.commits.join(', ')}` : null,
    refs.branches.length ? `- Branches: ${refs.branches.join(', ')}` : null,
    refs.files.length ? `- Files: ${refs.files.join(', ')}` : null,
  ].filter((l): l is string => l !== null);
  return [
    `Handoff from the ${b.from.machine} (project ${b.from.project}, task "${b.from.title}").`,
    '',
    'Instructions:',
    b.instructions.trim(),
    '',
    `What the ${b.from.machine} task reported:`,
    result,
    ...(refLines.length ? ['', 'References it mentioned:', ...refLines] : []),
    '',
    'Files are not copied between machines: get the code through the repository (pull the commits or branch above).',
  ].join('\n');
}
