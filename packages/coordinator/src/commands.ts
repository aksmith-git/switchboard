import type { CommandList, SlashCommand } from '@switchboard/protocol';
import { ApiError } from './errors.ts';
import type { Machines } from './machines/registry.ts';
import type { CommandOrigin, StoredCommands, Store, TaskRow } from './store/store.ts';

/** init's names as commands with no description or hint (until commands_changed brings the full list). */
export function fromNames(names: string[]): SlashCommand[] {
  return names.map(name => ({ name, description: '', argumentHint: '' }));
}

export function sameCommands(a: SlashCommand[], b: SlashCommand[]): boolean {
  return a.length === b.length && a.every((c, i) => c.name === b[i].name && c.description === b[i].description && c.argumentHint === b[i].argumentHint);
}

/** Names-only commands take the description and hint of the same name in a fuller list, when it has one. */
export function enrich(names: SlashCommand[], full: SlashCommand[]): SlashCommand[] {
  const byName = new Map(full.map(c => [c.name, c]));
  return names.map(c => (c.description || c.argumentHint ? c : (byName.get(c.name) ?? c)));
}

/**
 * Whether a newly reported list replaces a stored one: a commands_changed list always does (when it differs), init's
 * names only replace names (never a full list, which they would strip of its descriptions).
 */
export function replaces(stored: StoredCommands | null, next: StoredCommands): boolean {
  if (!stored) return true;
  if (next.origin === 'init' && stored.origin === 'changed') return false;
  return stored.origin !== next.origin || !sameCommands(stored.commands, next.commands);
}

/**
 * Records a list a task's Claude reported (inside the line's transaction): as the task's own, and as the cache for its
 * machine and project. Returns whether the task's list changed (its commandsVersion went up).
 */
export function recordTaskCommands(store: Store, task: TaskRow, commands: SlashCommand[], origin: CommandOrigin): boolean {
  const next: StoredCommands = { commands, origin };
  const cached = store.projectCommands(task.machine, task.project);
  if (replaces(cached, next)) store.setProjectCommands(task.machine, task.project, next);
  if (!replaces(store.taskCommands(task.id), next)) return false;
  store.setTaskCommands(task.id, next);
  return true;
}

/** GET /api/tasks/:id/commands and GET /api/commands. */
export class CommandService {
  readonly #store: Store;
  readonly #machines: Machines;

  constructor(store: Store, machines: Machines) {
    this.#store = store;
    this.#machines = machines;
  }

  /** The task's own list (init's names filled in from the cache), else its machine and project's cache, else none. */
  forTask(taskId: string): CommandList {
    const task = this.#store.getTask(taskId);
    if (!task) throw new ApiError(404, 'not_found', 'there is no such task');
    const own = this.#store.taskCommands(task.id);
    const cached = this.#store.projectCommands(task.machine, task.project);
    if (own) return { commands: own.origin === 'init' && cached ? enrich(own.commands, cached.commands) : own.commands, source: 'session' };
    return cached ? { commands: cached.commands, source: 'cache' } : { commands: [], source: 'none' };
  }

  /** The latest list any task reported for the project. 400 for a machine or project that is not known (and not cached). */
  forProject(machine: string, project: string): CommandList {
    if (!this.#machines.names().includes(machine)) throw new ApiError(400, 'unknown_machine', `there is no machine called "${machine}"`);
    const cached = this.#store.projectCommands(machine, project);
    if (cached) return { commands: cached.commands, source: 'cache' };
    if (!this.#machines.hasProject(machine, project)) throw new ApiError(400, 'unknown_project', `the ${machine} has no project called "${project}"`);
    return { commands: [], source: 'none' };
  }
}
