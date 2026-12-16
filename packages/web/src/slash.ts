import type { Effort, SlashCommand } from '@switchboard/protocol';
import { fuzzyScore } from './fuzzy.ts';
import { EFFORTS, isEffort, MODELS } from './modelEffort.ts';

// Slash commands (plan 8, S2 to S4): typing `/` at the very start of a composer opens a Claude Code-style menu above it.
// This module decides what the menu lists (Switchboard's own commands, then Claude's built-ins, then skills and other
// commands), how it filters and ranks as you type, and how Switchboard's own commands parse when sent. Pure
// (slash.test.ts); SlashMenu draws the menu and useSlashCommands runs the commands.

export type SlashGroup = 'switchboard' | 'claude' | 'skills';
export const SLASH_GROUPS: readonly SlashGroup[] = ['switchboard', 'claude', 'skills'];
export const SLASH_GROUP_LABEL: Record<SlashGroup, string> = { switchboard: 'Switchboard', claude: 'Claude', skills: 'Skills and commands' };

export interface SlashItem extends SlashCommand { group: SlashGroup }

/** Which composer: a task tab's, or the Router tab's. */
export type SlashTab = 'task' | 'router';

/**
 * What ships with Claude Code (as its sessions list them in 2.1.339 to 2.1.346, probed): its commands and bundled skills,
 * shown under Claude. Everything else in a session's list is the user's: their skills, plugin commands and custom
 * commands, under Skills and commands.
 */
export const CLAUDE_BUILTINS: ReadonlySet<string> = new Set([
  'advisor', 'auto-mode-setup', 'autocompact', 'batch', 'claude-api', 'claude-approvals', 'clear', 'code-review', 'color',
  'compact', 'config', 'context', 'dataviz', 'debug', 'design', 'design-consent', 'design-revoke', 'design-sync', 'doctor',
  'effort', 'eval-builder', 'fast', 'fewer-permission-prompts', 'focus', 'goal', 'heapdump', 'import', 'init', 'insights',
  'list-agents', 'loop', 'mcp', 'model', 'output-style', 'plugin-authoring', 'recap', 'reload-plugins', 'reload-skills',
  'rename', 'run', 'run-skill-generator', 'schedule', 'security-review', 'send-to-project', 'simplify', 'skill-doctor',
  'team-onboarding', 'ultrareview', 'update-config', 'usage', 'usage-credits', 'verify', 'workflow-authoring',
]);

/**
 * Built-ins that do nothing useful outside Claude Code's own terminal, hidden from the task menu (S4): /focus is not
 * available there, /color colours a prompt bar Switchboard does not have, /heapdump writes a file on the machine.
 */
export const INTERACTIVE_ONLY: ReadonlySet<string> = new Set(['color', 'focus', 'heapdump']);

/** Not for people: Claude Code's internal commands, and the names it keeps only to say they were removed or renamed. */
export function hiddenCommand(name: string, description: string): boolean {
  return name.startsWith('__') || name === 'workflow-launch-exec' || /^\(removed\)|^Renamed to \//.test(description);
}

/** The only Claude commands the Router tab offers: the router has no tools, so it can't run skills (S4). */
export const ROUTER_CLAUDE: readonly SlashCommand[] = [
  { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '[instructions]' },
  { name: 'context', description: 'Show current context usage', argumentHint: '' },
  { name: 'usage', description: 'Show session cost and plan usage', argumentHint: '' },
];

interface SwitchboardSpec { name: string; argumentHint: string; task: string | null; router: string | null }

const MODEL_HINT = `<${MODELS.map(m => m.id).join('|')}|default>`;
const EFFORT_HINT = `<${EFFORTS.join('|')}|default>`;

/** Switchboard's own commands (S3) and what each says in each tab (null: not offered there). */
const SWITCHBOARD: readonly SwitchboardSpec[] = [
  { name: 'model', argumentHint: MODEL_HINT, task: "Set this task's model", router: 'Set the model for new tasks in this thread' },
  { name: 'effort', argumentHint: EFFORT_HINT, task: "Set this task's effort (from its next start)", router: 'Set the effort for new tasks in this thread' },
  { name: 'mode', argumentHint: '<auto|bypass>', task: "Set this task's permission mode", router: null },
  { name: 'stop', argumentHint: '', task: 'Stop this task', router: null },
  { name: 'new', argumentHint: '[title]', task: 'Start a new thread', router: 'Start a new thread' },
  { name: 'rename', argumentHint: '<title>', task: 'Rename this task', router: 'Rename this thread' },
  { name: 'archive', argumentHint: '', task: 'Archive this thread', router: 'Archive this thread' },
  { name: 'help', argumentHint: '', task: 'List every command', router: 'List every command' },
];

/** Switchboard's commands for a tab; in the Router tab each machine adds `/<machine>` (open its project picker). */
export function switchboardItems(tab: SlashTab, machines: readonly string[] = []): SlashItem[] {
  const out: SlashItem[] = [];
  for (const s of SWITCHBOARD) {
    const description = s[tab];
    if (description) out.push({ name: s.name, description, argumentHint: s.argumentHint, group: 'switchboard' });
    // The machines go after /archive, before /help.
    if (s.name === 'archive' && tab === 'router') {
      for (const m of machines) out.push({ name: m, description: `Send straight to the ${m}: pick a project`, argumentHint: '[project]', group: 'switchboard' });
    }
  }
  return out;
}

const byName = (a: SlashCommand, b: SlashCommand) => a.name.localeCompare(b.name);

/**
 * The menu's list for a tab, in group order. Task: Switchboard's, then the task's Claude commands without the
 * interactive-only built-ins, built-ins under Claude and the rest under Skills and commands (each by name). Router:
 * Switchboard's and only compact, context and usage. Switchboard's commands win over Claude's of the same name (S3).
 */
export function slashItems(tab: SlashTab, claude: readonly SlashCommand[], machines: readonly string[] = []): SlashItem[] {
  const own = switchboardItems(tab, machines);
  const taken = new Set(own.map(i => i.name));
  if (tab === 'router') return [...own, ...ROUTER_CLAUDE.filter(c => !taken.has(c.name)).map(c => ({ ...c, group: 'claude' as const }))];
  const seen = new Set<string>();
  const builtins: SlashItem[] = [];
  const skills: SlashItem[] = [];
  for (const c of claude) {
    const name = c.name.replace(/^\//, '');
    if (!name || taken.has(name) || seen.has(name) || INTERACTIVE_ONLY.has(name) || hiddenCommand(name, c.description ?? '')) continue;
    seen.add(name);
    const item: SlashItem = { name, description: c.description ?? '', argumentHint: c.argumentHint ?? '', group: CLAUDE_BUILTINS.has(name) ? 'claude' : 'skills' };
    (item.group === 'claude' ? builtins : skills).push(item);
  }
  return [...own, ...builtins.sort(byName), ...skills.sort(byName)];
}

/**
 * The name being typed, while the text is only `/` and a name with no space yet; null otherwise (the menu is closed).
 * Only at the very start: " /x" and "a /x" are not commands.
 */
export function slashQuery(text: string): string | null {
  const m = /^\/([^\s/]*)$/.exec(text);
  return m ? m[1] : null;
}

export interface SlashSection { group: SlashGroup; items: SlashItem[] }

/** A description match counts this much less than a name match, so names come first. */
const DESCRIPTION_PENALTY = 15;

function itemScore(q: string, item: SlashItem): number | null {
  const byNameScore = fuzzyScore(q, item.name);
  const byDescription = item.description ? fuzzyScore(q, item.description) : null;
  if (byNameScore === null && byDescription === null) return null;
  return Math.max(byNameScore ?? -Infinity, byDescription === null ? -Infinity : byDescription - DESCRIPTION_PENALTY);
}

/**
 * The menu's sections for what was typed after `/`, in group order. An empty query lists everything as given. Otherwise
 * each group keeps its matches (fuzzy, on the name and, less, the description) best first, ties by name; `active` is
 * the flat index of the best match overall, where the highlight starts.
 */
export function filterSlash(items: readonly SlashItem[], query: string): { sections: SlashSection[]; active: number } {
  const q = query.trim();
  const sections: SlashSection[] = [];
  let best = -Infinity;
  let active = 0;
  let index = 0;
  for (const group of SLASH_GROUPS) {
    const pool = items.filter(i => i.group === group);
    let list: SlashItem[];
    if (!q) list = pool;
    else {
      const scored = pool.flatMap(item => {
        const score = itemScore(q, item);
        return score === null ? [] : [{ item, score }];
      });
      scored.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
      if (scored.length && scored[0].score > best) { best = scored[0].score; active = index; }
      list = scored.map(s => s.item);
    }
    if (!list.length) continue;
    sections.push({ group, items: list });
    index += list.length;
  }
  return { sections, active };
}

/** Picking an item: `/name ` with a space, ready for its argument. */
export const completeSlash = (name: string): string => `/${name} `;

/**
 * With the menu open, Enter completes the highlighted command, except when the text already is that whole command and
 * it takes no argument (`/stop`, `/context`): then Enter sends it, as in Claude Code. Tab always completes.
 */
export const enterSends = (text: string, item: SlashItem | undefined): boolean => !!item && text === `/${item.name}` && !item.argumentHint;

// ---- Switchboard's own commands, when sent (S3) ----

export type SwitchboardCommand =
  | { name: 'model'; model: string | null }
  | { name: 'effort'; effort: Effort | null }
  | { name: 'mode'; mode: 'auto' | 'bypass' }
  | { name: 'stop' }
  | { name: 'new'; title: string | null }
  | { name: 'rename'; title: string }
  | { name: 'archive' }
  | { name: 'machine'; machine: string; project: string | null }
  | { name: 'help' };

/** none: not one of Switchboard's commands (send it as typed, to Claude or the router); error: show the message. */
export type SlashParse = { kind: 'none' } | { kind: 'error'; message: string } | { kind: 'run'; command: SwitchboardCommand };

const TITLE_MAX = 200;
const MODEL_NAME = /^claude-[a-z0-9.[\]-]+$/i;
const MODEL_LIST = `${MODELS.map(m => m.id).join(', ')} or default`;
const EFFORT_LIST = `${EFFORTS.join(', ')} or default`;

/**
 * Parses a sent message as one of Switchboard's commands for this tab. A Switchboard command used in the wrong tab, or
 * with a bad argument, is an error (it is never sent to Claude); anything else is `none`.
 */
export function parseSwitchboard(text: string, tab: SlashTab, machines: readonly string[] = []): SlashParse {
  const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return { kind: 'none' };
  const name = m[1].toLowerCase();
  const arg = (m[2] ?? '').trim();
  const error = (message: string): SlashParse => ({ kind: 'error', message });
  const run = (command: SwitchboardCommand): SlashParse => ({ kind: 'run', command });
  const noArg = (command: SwitchboardCommand): SlashParse => (arg ? error(`/${name} takes no argument.`) : run(command));
  const spec = SWITCHBOARD.find(s => s.name === name);

  if (machines.includes(name)) {
    if (tab !== 'router') return error(`/${name} works in the Router tab.`);
    if (arg && !/^[a-z0-9][a-z0-9-]{0,63}$/i.test(arg)) return error(`“${arg}” isn’t a project name.`);
    return run({ name: 'machine', machine: name, project: arg ? arg.toLowerCase() : null });
  }
  if (!spec) return { kind: 'none' };
  if (!spec[tab]) return error(`/${name} works in a task tab.`);

  switch (name) {
    case 'model': {
      if (!arg) return error(`Name a model: ${MODEL_LIST}.`);
      const lower = arg.toLowerCase();
      if (lower === 'default') return run({ name: 'model', model: null });
      if (MODELS.some(x => x.id === lower)) return run({ name: 'model', model: lower });
      if (MODEL_NAME.test(arg)) return run({ name: 'model', model: arg });
      return error(`Unknown model “${arg}”. Use ${MODEL_LIST}.`);
    }
    case 'effort': {
      if (!arg) return error(`Name an effort: ${EFFORT_LIST}.`);
      const lower = arg.toLowerCase();
      if (lower === 'default') return run({ name: 'effort', effort: null });
      if (isEffort(lower)) return run({ name: 'effort', effort: lower });
      return error(`Unknown effort “${arg}”. Use ${EFFORT_LIST}.`);
    }
    case 'mode': {
      const lower = arg.toLowerCase();
      if (lower === 'auto' || lower === 'bypass') return run({ name: 'mode', mode: lower });
      return error(arg ? `Unknown mode “${arg}”. Use auto or bypass.` : 'Name a mode: auto or bypass.');
    }
    case 'new':
      if (arg.length > TITLE_MAX) return error(`A title is at most ${TITLE_MAX} characters.`);
      return run({ name: 'new', title: arg || null });
    case 'rename':
      if (!arg) return error('Give the new title: /rename <title>.');
      if (arg.length > TITLE_MAX) return error(`A title is at most ${TITLE_MAX} characters.`);
      return run({ name: 'rename', title: arg });
    case 'stop': return noArg({ name: 'stop' });
    case 'archive': return noArg({ name: 'archive' });
    case 'help': return noArg({ name: 'help' });
  }
  return { kind: 'none' };
}

// ---- Claude's command list for a task (S4) ----

/** A stable key for a task's command list: refetch when it changes (a new session, or commandsVersion going up). */
export function commandsKey(task: { id: string; machine: string; project: string; sessionId: string | null }, version: number): string {
  return task.sessionId ? `task:${task.id}:${version}` : `project:${task.machine}/${task.project}`;
}
