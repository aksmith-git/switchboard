import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SlashCommand, TaskInfo, ThreadInfo } from '@switchboard/protocol';
import { useApp, useServices } from '../app.ts';
import { withTarget } from '../composer.ts';
import { taskBusy } from '../format.ts';
import { modelName } from '../modelEffort.ts';
import { machineProjects, withRecent } from '../projects.ts';
import { ROUTER_TAB } from '../route.ts';
import { commandsKey, parseSwitchboard, slashItems, type SlashItem, type SwitchboardCommand } from '../slash.ts';
import { withTasks, withThread } from '../store.ts';
import { recentProjects } from '../ui.ts';
import { useTaskControls } from './actions.tsx';
import { setTargetEffort, setTargetModel, type ModelTarget } from './ModelPill.tsx';

// The composers' slash commands (plan 8, S3 and S4): the menu's list for the tab, and running Switchboard's own
// commands when one is sent, so they never reach Claude. In a task tab the list adds the task's Claude commands
// (GET /api/tasks/:id/commands, or the project's list before the task has a session), fetched when the menu first
// opens and again when the task's commandsVersion changes. The Router tab offers only compact, context and cost of
// Claude's (slash.ts).

/** What running a command asks of the composer: a status line, new text for the box, or a machine's project picker. */
export interface SlashOutcome { status?: string; draft?: string; picker?: string }

export type SlashTarget =
  | { kind: 'task'; task: TaskInfo | undefined }
  | { kind: 'router'; thread: ThreadInfo | undefined; machines: readonly string[] };

export interface SlashCommands {
  /** The menu's list. */
  commands: SlashItem[];
  /** The menu opened: fetch Claude's commands if not yet. */
  want: () => void;
  /** Runs a sent message if it is one of Switchboard's commands; null when it is not (send it as typed). Throws for a bad argument. */
  run: (text: string) => Promise<SlashOutcome | null>;
  /** The Bypass confirmation (`/mode bypass`). */
  dialog: ReactNode;
}

const NO_MACHINES: readonly string[] = [];

export function useSlashCommands(target: SlashTarget): SlashCommands {
  const services = useServices();
  const { api, store, router } = services;
  const task = target.kind === 'task' ? target.task : undefined;
  const thread = target.kind === 'router' ? target.thread : undefined;
  const machines = target.kind === 'router' ? target.machines : NO_MACHINES;
  const statuses = useApp(s => s.machines);
  const controls = useTaskControls(task);
  const [wanted, setWanted] = useState(false);
  const claude = useClaudeCommands(task, wanted);
  const commands = useMemo(() => slashItems(target.kind, claude, machines), [target.kind, claude, machines]);
  const want = useCallback(() => setWanted(true), []);

  const exec = async (c: SwitchboardCommand): Promise<SlashOutcome> => {
    const model: ModelTarget | null = task ? { kind: 'task', task } : thread ? { kind: 'thread', thread } : null;
    const threadId = task?.threadId ?? thread?.id ?? null;
    switch (c.name) {
      case 'model': {
        if (!model) throw new Error('Nothing to set yet.');
        await setTargetModel(services, model, c.model);
        const name = c.model ? modelName(c.model) : 'the default model';
        return { status: model.kind === 'task' ? `Model set to ${name}.` : `New tasks in this thread use ${name}.` };
      }
      case 'effort': {
        if (!model) throw new Error('Nothing to set yet.');
        await setTargetEffort(services, model, c.effort);
        const level = c.effort ?? 'the default';
        return { status: model.kind === 'task' ? `Effort set to ${level}, from the task's next start.` : `New tasks in this thread use effort ${level}.` };
      }
      case 'mode': {
        if (!task) throw new Error('No task.');
        if (c.mode === task.mode) return { status: `Already in ${c.mode === 'bypass' ? 'Bypass' : 'Auto'} mode.` };
        if (c.mode === 'bypass') { controls.askBypass(); return {}; }
        const t = await api.setMode(task.id, 'auto');
        store.set(s => withTasks(s, [t]));
        return { status: 'Switched to Auto.' };
      }
      case 'stop': {
        if (!task) throw new Error('No task.');
        if (!taskBusy(task.state)) throw new Error('The task isn’t running.');
        const t = await api.stopTask(task.id);
        store.set(s => withTasks(s, [t]));
        return { status: 'Stopping the task.' };
      }
      case 'new': {
        const t = await api.createThread(c.title ? { title: c.title } : { reuseEmpty: true });
        store.set(s => withThread(s, t));
        router.go({ name: 'thread', threadId: t.id, tab: ROUTER_TAB });
        return {};
      }
      case 'rename': {
        if (task) {
          const t = await api.patchTask(task.id, { title: c.title });
          store.set(s => withTasks(s, [t]));
        } else if (thread) {
          const t = await api.renameThread(thread.id, c.title);
          store.set(s => withThread(s, t));
        }
        return { status: `Renamed to “${c.title}”.` };
      }
      case 'archive': {
        if (!threadId) throw new Error('No thread.');
        const t = await api.patchThread(threadId, { archived: true });
        store.set(s => withThread(s, t));
        router.go({ name: 'threads' });
        return {};
      }
      case 'machine': {
        if (!c.project) return { picker: c.machine };
        const known = machineProjects(statuses.find(m => m.name === c.machine)).some(p => p.name === c.project);
        if (!known) throw new Error(`No project “${c.project}” on the ${c.machine}.`);
        recentProjects.set(r => withRecent(r, c.machine, c.project!));
        return { draft: withTarget('', machines, c.machine, c.project) };
      }
      case 'help':
        return { draft: '/', status: 'Every command: type to filter, Tab to complete.' };
    }
  };

  const run = async (text: string): Promise<SlashOutcome | null> => {
    const parsed = parseSwitchboard(text, target.kind, machines);
    if (parsed.kind === 'none') return null;
    if (parsed.kind === 'error') throw new Error(parsed.message);
    return exec(parsed.command);
  };

  return { commands, want, run, dialog: controls.dialog };
}

/** Lists fetched this page, by commandsKey; a project's list is fetched again after a minute. */
const fetched = new Map<string, { at: number; commands: SlashCommand[] }>();
const PROJECT_FRESH_MS = 60_000;
const EMPTY: SlashCommand[] = [];

/** The task's Claude commands, once wanted; refetched when its key (session, commandsVersion) changes. */
function useClaudeCommands(task: TaskInfo | undefined, wanted: boolean): SlashCommand[] {
  const { api } = useServices();
  const key = task ? commandsKey(task, task.commandsVersion) : null;
  const [list, setList] = useState<SlashCommand[]>(() => (key ? fetched.get(key)?.commands ?? EMPTY : EMPTY));
  useEffect(() => {
    if (!wanted || !key || !task) return;
    const hit = fetched.get(key);
    if (hit && (task.sessionId || Date.now() - hit.at < PROJECT_FRESH_MS)) { setList(hit.commands); return; }
    let live = true;
    (task.sessionId ? api.taskCommands(task.id) : api.projectCommands(task.machine, task.project)).then(
      r => {
        fetched.set(key, { at: Date.now(), commands: r.commands });
        if (live) setList(r.commands);
      },
      // No list (an older coordinator, or none known yet): the menu still has Switchboard's commands.
      () => {},
    );
    return () => { live = false; };
    // The key holds everything about the task that matters here.
  }, [wanted, key, api]);
  return list;
}
