import type { MachineStatus, ProjectDetail } from '@switchboard/protocol';
import { fuzzyScore } from './fuzzy.ts';

// The router composer's project picker (plan 7 P5): a machine's projects from its health (name, folder, root tag),
// the recently used ones first, filtered fuzzily. Pure (projects.test.ts); ProjectPicker draws it.

/** Recently used projects per machine, newest first. */
export type RecentProjects = Readonly<Record<string, readonly string[]>>;

export const RECENT_LIMIT = 8;

export function parseRecents(raw: unknown): RecentProjects {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [machine, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const names = list.filter((x): x is string => typeof x === 'string').slice(0, RECENT_LIMIT);
    if (names.length) out[machine] = names;
  }
  return out;
}

/** The recents with this project moved to the front of its machine's list, at most RECENT_LIMIT kept. */
export function withRecent(r: RecentProjects, machine: string, project: string, limit = RECENT_LIMIT): RecentProjects {
  const list = r[machine] ?? [];
  if (list[0] === project) return r;
  return { ...r, [machine]: [project, ...list.filter(p => p !== project)].slice(0, limit) };
}

/** The machine's projects with their folders: projectDetails, or the bare names from an older runner. */
export function machineProjects(m: Pick<MachineStatus, 'projects' | 'projectDetails'> | undefined): ProjectDetail[] {
  if (!m) return [];
  if (m.projectDetails?.length) return m.projectDetails;
  return m.projects.map(name => ({ name, path: '', root: null }));
}

export interface RankedProject { project: ProjectDetail; recent: boolean }

/**
 * The picker's list. With no query: the recent projects (newest first, those the machine still has), then the rest
 * by name. With a query: the projects whose name (or, weaker, folder) matches fuzzily, best first; a recent one wins
 * a near tie.
 */
export function rankProjects(projects: readonly ProjectDetail[], query: string, recents: readonly string[] = []): RankedProject[] {
  const recentIndex = new Map(recents.map((p, i) => [p, i]));
  const q = query.trim();
  if (!q) {
    const recent = projects.filter(p => recentIndex.has(p.name)).sort((a, b) => recentIndex.get(a.name)! - recentIndex.get(b.name)!);
    const rest = projects.filter(p => !recentIndex.has(p.name)).sort((a, b) => a.name.localeCompare(b.name));
    return [...recent.map(project => ({ project, recent: true })), ...rest.map(project => ({ project, recent: false }))];
  }
  const scored: { project: ProjectDetail; score: number; recent: boolean }[] = [];
  for (const project of projects) {
    const byName = fuzzyScore(q, project.name);
    // A folder only counts when it holds the query as typed (2+ letters): scattered letters across a long path match
    // almost anything.
    const inPath = q.length >= 2 && project.path.toLowerCase().includes(q.toLowerCase());
    const byPath = inPath ? fuzzyScore(q, project.path) : null;
    const best = Math.max(byName ?? -Infinity, byPath === null ? -Infinity : byPath * 0.5);
    if (best === -Infinity) continue;
    const recent = recentIndex.has(project.name);
    scored.push({ project, recent, score: best + (recent ? 2 - recentIndex.get(project.name)! * 0.1 : 0) });
  }
  return scored.sort((a, b) => b.score - a.score || a.project.name.localeCompare(b.project.name)).map(({ project, recent }) => ({ project, recent }));
}

/** The chip's text: "@pc", or "@pc · plum-line-app" once a project is picked. */
export const chipText = (machine: string, project: string | null): string => (project ? `@${machine} · ${project}` : `@${machine}`);

/** A folder for the picker's second line, shortened from the left when long: "…\code\my-app". */
export function shortPath(path: string, max = 48): string {
  if (path.length <= max) return path;
  return `…${path.slice(path.length - max + 1)}`;
}
