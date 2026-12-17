import { chmodSync, copyFileSync, existsSync, lstatSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ProjectDetail } from '@switchboard/protocol';
import { parseRunnerConfig } from '../../runner/src/config.ts';
import { nameProjects, readNames, scanRoots, slugify, type FoundFolder, type ProjectRoot } from '../../runner/src/projects.ts';
import { sessionFolders, type SessionFolder } from '../../runner/src/sessions.ts';
import { parseProjectRoots } from './configs.ts';
import { backupName } from './quickstart.ts';

// The project wizard (`npm run setup -- projects`): on the machine itself, in a terminal, it offers the folders this
// machine's Claude Code has sessions for and a few usual places for code, lets the user pick projects and project roots
// (or type a folder), shows what will change and writes runner.json only after a yes. It never takes a folder from the
// network (the runner's rule), looks only in ~/.claude/projects and one level of a few folders in the home folder, and
// never follows a link out of them. Nothing is ticked for the user; a home folder, a disk or a folder that holds the
// home folder is offered only after a clear warning and a typed "yes"; settings, key and system folders are refused.

type Platform = NodeJS.Platform;
const pathFor = (platform: Platform) => (platform === 'win32' ? path.win32 : path.posix);
export const samePathOn = (platform: Platform) => (a: string, b: string) => (platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Whether `child` is `parent` or inside it. */
export function within(child: string, parent: string, platform: Platform): boolean {
  const rel = pathFor(platform).relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !pathFor(platform).isAbsolute(rel));
}

export type Breadth = 'disk' | 'home' | 'holds-home' | 'sensitive';

/**
 * Why a folder is too broad or private to add without a second thought, or null. `sensitive`: hidden folders in the
 * home folder (.ssh, .aws, .config, .claude…), Library or AppData, Switchboard's own data and system folders.
 */
export function breadth(folder: string, o: { home: string; platform: Platform; dataDir?: string }): Breadth | null {
  const p = pathFor(o.platform);
  const f = p.resolve(folder);
  if (p.dirname(f) === f) return 'disk';
  const same = samePathOn(o.platform);
  if (same(f, p.resolve(o.home))) return 'home';
  if (within(o.home, f, o.platform)) return 'holds-home';
  if (o.dataDir && within(f, o.dataDir, o.platform)) return 'sensitive';
  if (within(f, o.home, o.platform)) {
    const first = p.relative(o.home, f).split(/[\\/]/)[0];
    if (first.startsWith('.') || same(first, 'Library') || same(first, 'AppData')) return 'sensitive';
    return null;
  }
  const root = p.parse(f).root;
  const system = o.platform === 'win32'
    ? ['Windows', 'Program Files', 'Program Files (x86)', 'ProgramData'].map(s => p.join(root, s))
    : ['/bin', '/boot', '/dev', '/etc', '/Library', '/opt', '/private', '/proc', '/root', '/sbin', '/sys', '/System', '/tmp', '/usr', '/var'];
  return system.some(s => within(f, s, o.platform)) ? 'sensitive' : null;
}

export const BREADTH_WARNING: Record<Breadth, string> = {
  disk: 'a whole disk: Claude could read and change anything on it',
  home: 'your whole home folder: Claude could read and change all your files, settings and keys',
  'holds-home': 'a folder that holds your home folder: Claude could read and change all your files, settings and keys',
  sensitive: 'a folder for settings, keys, Switchboard\'s own data, temporary or system files',
};

/** Usual places for code, in the home folder (only those that exist are offered). */
export const USUAL_ROOTS = [
  'code', 'Code', 'dev', 'Dev', 'Developer', 'Development', 'development', 'projects', 'Projects', 'src', 'repos', 'Repos',
  'git', 'GitHub', 'github', 'workspace', 'Workspace', 'work', 'Work', 'Sites', 'source/repos', 'Documents/GitHub',
  'Documents/Projects', 'switchboard-projects',
];

/** "1 3", "2-4", "1,2", "all" or "" (none) → zero-based indexes; throws a message for anything else. */
export function parseNumbers(input: string, count: number): number[] {
  const t = input.trim().toLowerCase();
  if (t === '' || t === 'none' || t === 'n') return [];
  if (t === 'all') return [...Array(count).keys()];
  const out = new Set<number>();
  for (const part of t.split(/[\s,]+/)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    const a = m ? Number(m[1]) : NaN;
    const b = m?.[2] ? Number(m[2]) : a;
    if (!m || a < 1 || b > count || a > b) throw new Error(`"${part}" is not a number from the list (1–${count})`);
    for (let i = a; i <= b; i++) out.add(i - 1);
  }
  return [...out].sort((x, y) => x - y);
}

export interface Pick { kind: 'project' | 'root'; path: string }
export interface Plan {
  /** The whole runner config with the additions; everything else is as it was. */
  config: Record<string, unknown>;
  projects: Array<{ name: string; path: string }>;
  roots: ProjectRoot[];
  /** Picks that would add nothing, and why. */
  skipped: Array<{ path: string; why: string }>;
  /** Every project the runner will have that it does not have now (those of new roots included). */
  added: ProjectDetail[];
  /** Projects whose name changes (should not happen; shown if it does). */
  renamed: Array<{ path: string; from: string; to: string }>;
}

export interface PlanOptions {
  platform: Platform;
  /** The names the runner has kept (project-names.json). */
  previous?: ReadonlyMap<string, string>;
  /** The folders in these roots (default: the runner's own scan). */
  scan?: (roots: ProjectRoot[]) => FoundFolder[];
  /** A folder's real path, to compare folders (default: as given). */
  real?: (p: string) => string;
}

const freeName = (base: string, taken: Set<string>): string => {
  const b = base || 'project';
  if (!taken.has(b)) return b;
  for (let n = 2; ; n++) {
    const name = `${b.slice(0, 63 - String(n).length).replace(/-+$/, '')}-${n}`;
    if (!taken.has(name)) return name;
  }
};

/** The projects a runner config gives (as the runner names them). */
export function currentProjects(raw: Record<string, unknown>, o: PlanOptions): ProjectDetail[] {
  const c = parseRunnerConfig(raw);
  return nameProjects(c.projects, (o.scan ?? scanRoots)(c.projectRoots), o.previous ?? new Map(), samePathOn(o.platform));
}

/** What adding these picks to a runner config (as read from runner.json) gives. Pure apart from `scan`. */
export function planChanges(raw: Record<string, unknown>, picks: Pick[], o: PlanOptions): Plan {
  const p = pathFor(o.platform);
  const real = o.real ?? ((x: string) => x);
  const same = samePathOn(o.platform);
  const c = parseRunnerConfig(raw);
  const before = currentProjects(raw, o);
  const known = (x: string, list: string[]) => list.some(y => same(real(y), real(x)));
  const roots: ProjectRoot[] = [];
  const projects: Array<{ name: string; path: string }> = [];
  const skipped: Plan['skipped'] = [];
  const tags = new Set(c.projectRoots.map(r => r.tag));
  for (const pick of picks.filter(x => x.kind === 'root')) {
    if (known(pick.path, c.projectRoots.map(r => r.path))) { skipped.push({ path: pick.path, why: 'already a project root' }); continue; }
    if (known(pick.path, roots.map(r => r.path))) continue;
    const base = parseProjectRoots([pick.path])[0].tag;
    let tag = base;
    for (let n = 2; tags.has(tag); n++) tag = `${base.slice(0, 13).replace(/-+$/, '')}-${n}`;
    tags.add(tag);
    roots.push({ path: pick.path, tag });
  }
  const taken = new Set([...before.map(x => x.name), ...(o.previous?.values() ?? [])]);
  for (const pick of picks.filter(x => x.kind === 'project')) {
    const already = before.find(x => same(real(x.path), real(pick.path)));
    if (already) { skipped.push({ path: pick.path, why: `already the project ${already.name}` }); continue; }
    const root = roots.find(r => same(real(p.dirname(pick.path)), real(r.path)));
    if (root) { skipped.push({ path: pick.path, why: `in the new project root ${root.path}` }); continue; }
    if (known(pick.path, projects.map(x => x.path))) continue;
    const name = freeName(slugify(p.basename(pick.path)), taken);
    taken.add(name);
    projects.push({ name, path: pick.path });
  }
  const config = {
    ...raw,
    projects: { ...c.projects, ...Object.fromEntries(projects.map(x => [x.name, x.path])) },
    projectRoots: [...c.projectRoots, ...roots],
  };
  const after = currentProjects(config, o);
  const added = after.filter(x => !before.some(b => same(real(b.path), real(x.path))));
  const renamed = before.flatMap(b => {
    const a = after.find(x => same(real(x.path), real(b.path)));
    return a && a.name !== b.name ? [{ path: b.path, from: b.name, to: a.name }] : [];
  });
  return { config, projects, roots, skipped, added, renamed };
}

/**
 * Writes the new runner config: only if runner.json is still what was read, after keeping a copy (.bak, .bak-2…),
 * through a temporary file renamed over it, private to the user. Returns the copy's path.
 */
export function saveRunnerConfig(file: string, readText: string, config: Record<string, unknown>, platform: Platform): string {
  parseRunnerConfig(config);
  if (readFileSync(file, 'utf8') !== readText) throw new Error(`${file} changed while the wizard ran: nothing was saved; run it again`);
  const copy = backupName(file, existsSync);
  copyFileSync(file, copy);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  if (platform !== 'win32') { chmodSync(tmp, 0o600); chmodSync(copy, 0o600); }
  renameSync(tmp, file);
  return copy;
}

/** "today", "3 days ago"… for a session's last activity. */
export function ago(iso: string, now: number): string {
  const days = Math.floor((now - Date.parse(iso)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 730) return `${Math.floor(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

// ---- the conversation ----

export interface WizardIO {
  /** One answer; null when the user cancels (Ctrl-C, Ctrl-D). */
  ask: (question: string) => Promise<string | null>;
  print: (line: string) => void;
}

export interface WizardOptions extends WizardIO {
  configFile: string;
  home: string;
  platform: Platform;
  /** Claude Code's sessions: $CLAUDE_CONFIG_DIR/projects or ~/.claude/projects. */
  claudeProjectsDir: string;
  /** Switchboard's data folder (project-names.json), default ~/.switchboard. */
  dataDir: string;
  /** Relative typed folders start here. */
  cwd: string;
  /** Whether this machine's runner is running now (its lock port is held). */
  runnerRunning: (lockPort: number) => Promise<boolean>;
  now?: number;
  /** How many session folders to list (the rest can be typed). */
  listMax?: number;
}

export type WizardResult = 'saved' | 'unchanged' | 'cancelled';

class Cancel extends Error {}

/** A folder's real path, or null when it is missing, not a folder, or cannot be read. */
function realFolder(p: string): string | null {
  try { return statSync(p).isDirectory() ? realpathSync.native(p) : null; } catch { return null; }
}

/** A real (not linked) folder: the usual places are offered only when they are not links that lead elsewhere. */
function plainFolder(p: string): boolean {
  try { return lstatSync(p).isDirectory(); } catch { return false; }
}

export async function runProjectWizard(o: WizardOptions): Promise<WizardResult> {
  const p = pathFor(o.platform);
  const same = samePathOn(o.platform);
  const now = o.now ?? Date.now();
  const show = (f: string) => (within(f, o.home, o.platform) && !same(f, o.home) ? p.join('~', p.relative(o.home, f)) : f);
  const ask = async (q: string): Promise<string> => {
    const a = await o.ask(q);
    if (a === null) throw new Cancel();
    return a.trim();
  };
  const real = (x: string) => realFolder(x) ?? x;
  const home = real(o.home);
  const dataDir = real(o.dataDir);
  const breadthOf = (f: string) => breadth(f, { home, platform: o.platform, dataDir });

  try {
    const readText = readFileSync(o.configFile, 'utf8');
    const raw = JSON.parse(readText) as Record<string, unknown>;
    const config = parseRunnerConfig(raw);
    const previous = readNames(p.join(o.dataDir, 'project-names.json'));
    const planOpts: PlanOptions = { platform: o.platform, previous, real };
    const current = currentProjects(raw, planOpts);
    const isCovered = (f: string) => current.some(x => same(real(x.path), f)) || config.projectRoots.some(r => same(real(r.path), f));

    o.print(`Add folders you already work in to Switchboard (machine "${config.machine}", ${o.configFile}).`);
    o.print('Nothing is copied or moved: Switchboard\'s tasks can then work in the folders you add. Nothing is saved');
    o.print('until you say yes at the end; Ctrl-C stops without changing anything.\n');
    const named = Object.keys(config.projects).length;
    o.print(`Now: ${current.length} project${current.length === 1 ? '' : 's'}` + (config.projectRoots.length
      ? ` (every folder in ${config.projectRoots.map(r => show(r.path)).join(', ')}${named ? `, and ${named} named` : ''})` : ''));

    const picks: Pick[] = [];
    const confirmBroad = async (f: string): Promise<boolean> => {
      const b = breadthOf(f);
      if (!b) return true;
      if (b === 'sensitive') {
        o.print(`  Not added: ${show(f)} is ${BREADTH_WARNING[b]}. (To add it anyway, edit runner.json by hand.)`);
        return false;
      }
      o.print(`  WARNING: ${show(f)} is ${BREADTH_WARNING[b]}.`);
      return (await ask('  Type "yes" to add it anyway, or Return to leave it out: ')).toLowerCase() === 'yes';
    };
    const choose = async (count: number, question: string): Promise<number[]> => {
      for (;;) {
        const answer = await ask(question);
        try { return parseNumbers(answer, count); } catch (e) { o.print(`   ${(e as Error).message}`); }
      }
    };

    // 1. Folders with Claude Code sessions.
    const found = (await sessionFolders(o.claudeProjectsDir, o.platform))
      .map(s => ({ ...s, folder: realFolder(s.folder) }))
      .filter((s): s is SessionFolder => s.folder !== null);
    const byFolder = new Map<string, SessionFolder>();
    for (const s of found) {
      const k = o.platform === 'win32' ? s.folder.toLowerCase() : s.folder;
      const had = byFolder.get(k);
      if (had) had.sessions += s.sessions; else byFolder.set(k, { ...s });
    }
    const sessions = [...byFolder.values()];
    const offered = sessions.filter(s => !isCovered(s.folder) && breadthOf(s.folder) !== 'sensitive');
    const listed = offered.slice(0, o.listMax ?? 30);
    o.print('\n1. Folders where you have used Claude Code on this machine (newest first)');
    if (listed.length === 0) o.print(sessions.length ? '   All of them are projects already.' : '   None found.');
    listed.forEach((s, i) => {
      const b = breadthOf(s.folder);
      o.print(`   ${String(i + 1).padStart(2)}. ${show(s.folder)}  (${s.sessions} session${s.sessions === 1 ? '' : 's'}, last ${ago(s.lastActivity, now)})${b ? `  WARNING: ${b === 'disk' ? 'a whole disk' : b === 'home' ? 'your home folder' : 'holds your home folder'}` : ''}`);
    });
    const coveredCount = sessions.filter(s => isCovered(s.folder)).length;
    const hidden = sessions.length - offered.length - coveredCount;
    if (coveredCount) o.print(`   (${coveredCount} more ${coveredCount === 1 ? 'is a project' : 'are projects'} already)`);
    if (hidden) o.print(`   (${hidden} settings, system or temporary folder${hidden === 1 ? '' : 's'} not offered)`);
    if (offered.length > listed.length) o.print(`   (${offered.length - listed.length} older ones not listed: add them by typing the folder in step 3)`);
    if (listed.length) {
      for (const i of await choose(listed.length, '   Add which as projects? Numbers (1 3, 2-4), "all", or Return for none: ')) {
        if (await confirmBroad(listed[i].folder)) picks.push({ kind: 'project', path: listed[i].folder });
      }
    }

    // 2. Usual places for code, and the folders that hold several session folders.
    const candidates: Array<{ path: string; folders: number; withSessions: number }> = [];
    const parents = new Map<string, number>();
    for (const s of sessions) parents.set(p.dirname(s.folder), (parents.get(p.dirname(s.folder)) ?? 0) + 1);
    const places = [...USUAL_ROOTS.map(r => p.join(home, ...r.split('/'))), ...[...parents].filter(([, n]) => n >= 2).map(([d]) => d)];
    for (const place of places) {
      if (!plainFolder(place)) continue;
      const f = realFolder(place);
      if (!f || breadthOf(f) || isCovered(f) || candidates.some(c => same(c.path, f))) continue;
      const folders = scanRoots([{ path: f, tag: 'x' }]).length;
      if (folders === 0) continue;
      candidates.push({ path: f, folders, withSessions: sessions.filter(s => same(p.dirname(s.folder), f)).length });
    }
    o.print('\n2. Folders that may hold your projects. As a project root, every folder inside one is a project, now and later');
    if (candidates.length === 0) o.print('   None found.');
    candidates.forEach((c, i) => o.print(`   ${String(i + 1).padStart(2)}. ${show(c.path)}  (${c.folders} folder${c.folders === 1 ? '' : 's'}${c.withSessions ? `, ${c.withSessions} with Claude Code sessions` : ''})`));
    if (candidates.length) {
      for (const i of await choose(candidates.length, '   Add which as project roots? Numbers, "all", or Return for none: ')) picks.push({ kind: 'root', path: candidates[i].path });
    }

    // 3. Any other folder.
    o.print('\n3. Any other folder (one per line)');
    for (;;) {
      const typed = await ask('   Folder to add, or Return to go on: ');
      if (!typed) break;
      const full = p.resolve(o.cwd, typed === '~' ? o.home : typed.replace(/^~(?=[\\/])/, o.home));
      const f = realFolder(full);
      if (!f) { o.print(`   ${full} is not a folder.`); continue; }
      if (!same(f, full)) o.print(`   (${full} leads to ${f}: that is the folder added)`);
      let kind: Pick['kind'] | null = null;
      while (!kind) {
        const a = (await ask('   As one project (p), or as a project root whose folders each become a project (r)? [p/r] ')).toLowerCase();
        kind = a === 'p' ? 'project' : a === 'r' ? 'root' : null;
      }
      if (await confirmBroad(f)) picks.push({ kind, path: f });
    }

    // 4. What will change.
    const plan = planChanges(raw, picks, planOpts);
    for (const s of plan.skipped) o.print(`   Left out ${show(s.path)}: ${s.why}.`);
    if (plan.projects.length === 0 && plan.roots.length === 0) {
      o.print('\nNothing to add: runner.json is unchanged.');
      return 'unchanged';
    }
    o.print(`\nThese changes go into ${o.configFile} (a copy of it is kept first):`);
    for (const x of plan.projects) o.print(`   + project ${x.name}: ${x.path}`);
    for (const r of plan.roots) {
      const inRoot = plan.added.filter(x => x.root === r.tag);
      o.print(`   + project root ${r.path} (tag ${r.tag}): ${inRoot.length} project${inRoot.length === 1 ? '' : 's'} now${inRoot.length ? `: ${inRoot.map(x => x.name).slice(0, 12).join(', ')}${inRoot.length > 12 ? ', …' : ''}` : ''}`);
      const b = breadthOf(r.path);
      if (b) o.print(`     WARNING: ${BREADTH_WARNING[b]}.`);
    }
    for (const x of plan.renamed) o.print(`   ~ ${x.path} is renamed from ${x.from} to ${x.to}`);
    o.print(`   Projects after: ${current.length + plan.added.length} (now ${current.length}). Nothing else in the file changes.`);
    if ((await ask('\nSave these changes? [y/N] ')).toLowerCase() !== 'y') {
      o.print('Not saved: nothing was changed.');
      return 'cancelled';
    }
    const copy = saveRunnerConfig(o.configFile, readText, plan.config, o.platform);
    o.print(`Saved ${o.configFile} (the earlier one is in ${copy}).`);
    if (await o.runnerRunning(config.lockPort)) {
      o.print('\nThe runner on this machine is running and reads runner.json only when it starts: restart it to use the new');
      o.print('projects. As a service: npm run setup -- service install (restarts Switchboard). In a terminal: Ctrl-C, then npm start.');
    } else {
      o.print('\nThe runner is not running here: it uses the new projects when it next starts (npm start, or the service).');
    }
    o.print('Then, in the app, Recent sessions and Import chats show these folders\' earlier Claude Code sessions to continue');
    o.print('or bring in. Run this again any time to add more.');
    return 'saved';
  } catch (e) {
    if (e instanceof Cancel) { o.print('\nCancelled: nothing was changed.'); return 'cancelled'; }
    throw e;
  }
}
