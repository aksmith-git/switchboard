import { z } from 'zod';
import type { PermissionUpdate } from './permissions.ts';
import {
  EffortSchema, ModelAlias, OpenableUrl, ProjectName, SESSIONS_LIST_MAX, SessionAgentSchema, type AccountInfo, type ClaudeDefaults, type Effort,
  type ProjectDetail, type SessionAgent, type SessionOrigin, type SessionSummary,
} from './runner.ts';

// ---- Shared names ----

export const MachineName = z.string().regex(/^[a-z0-9-]{1,32}$/);
export const TaskModeSchema = z.enum(['auto', 'bypass']);
export type TaskMode = z.infer<typeof TaskModeSchema>;

/**
 * queued: waiting for a slot · held: its machine is offline · starting: process starting · working: a turn is running ·
 * waiting: an approval or question is open · idle: the last turn finished, process alive · asleep: process stopped
 * after being idle (a message resumes it) · stopped: the user or the router stopped it · interrupted: the process was lost
 * (runner restart or reboot) · failed: Claude exited with an error · paused: usage limit · expired: held too long.
 */
export type TaskState =
  | 'queued' | 'held' | 'starting' | 'working' | 'waiting' | 'idle'
  | 'asleep' | 'stopped' | 'interrupted' | 'failed' | 'paused' | 'expired';
/**
 * Who did something: the person using the app (user), the thread's router, another task (its start_task tool: the
 * task's parentTaskId names it), or a script: a REST call without the web app's client header (CLIENT_HEADER). The
 * script label is a hint, not a security boundary: any process that can reach the coordinator can send the header.
 */
export type Source = 'user' | 'router' | 'task' | 'script';
/** Who made a thread: the web app (user), or a REST call without the web app's client header (script). */
export type ThreadStarter = 'user' | 'script';
/** The header the web app sends on every API call; a thread or task made without it is labelled as started by a script. */
export const CLIENT_HEADER = 'x-switchboard-client';
/** CLIENT_HEADER's value from the web app (and the installed app, which is the same page). */
export const WEB_CLIENT = 'web';

/** The Switchboard tools a task may call (its /mcp/task server is named switchboard): never a Claude Code permission card. */
export const TASK_MCP_TOOLS = [
  'mcp__switchboard__rename_task', 'mcp__switchboard__rename_thread', 'mcp__switchboard__share_file',
  'mcp__switchboard__start_task', 'mcp__switchboard__child_tasks', 'mcp__switchboard__child_task_result',
  'mcp__switchboard__stop_child_task',
];
/** The approval card a task's start_task opens (its toolName); the input is a StartTaskRequest. */
export const START_TASK_TOOL = 'mcp__switchboard__start_task';
/** What a task asks to start, as its approval card shows it (ApprovalInfo.input when toolName is START_TASK_TOOL). */
export interface StartTaskRequest {
  machine: string;
  project: string;
  /** bypass only when the asking task runs in Bypass itself; the card says so in words. */
  mode: TaskMode;
  prompt: string;
  title?: string;
  model?: string;
  effort?: Effort;
  /** Absent: Claude; 'codex': GPT through the Codex CLI. The card says which. */
  agent?: 'claude' | 'codex';
  /** The asking task: its title, machine, project and mode. */
  parent: { id: string; title: string; machine: string; project: string; mode: TaskMode };
  /** How deep the new task would be (1: started by a task the user or the router started). */
  depth: number;
}
export type MachineState = 'connecting' | 'online' | 'offline' | 'needs_login' | 'incompatible' | 'unauthorized';

// ---- Resources ----

export interface MachineStatus {
  name: string;
  state: MachineState;
  detail: string | null;
  hostname: string | null;
  os: string | null;
  runnerVersion: string | null;
  claudeVersion: string | null;
  projects: string[];
  /** Each project's folder and the root it was found under (null: listed in the runner config). */
  projectDetails: ProjectDetail[];
  busy: number;
  routerCapable: boolean;
  lastSeen: string | null;
  /** The machine's load from its last /health; null while it is not online. */
  stats: MachineStats | null;
  /** The Claude account its runner uses (null: unknown, or a runner that cannot say). */
  account?: AccountInfo | null;
  /** The model and effort Claude itself would use there (its settings file); null/absent: unknown, or a runner that cannot say. */
  claudeDefaults?: ClaudeDefaults | null;
  /** The runner can sign Claude in and out from the app. */
  canManageAccount?: boolean;
  /** Whether GPT tasks (the Codex CLI) can run there, and if not, why; absent from an older coordinator. */
  gpt?: GptStatus;
}

/**
 * GPT tasks on a machine (its runner's Codex CLI, from /health). ready: the runner can run them and Codex is there, new
 * enough and signed in (as last checked: the runner looks again every few minutes). problem: what to do there when not
 * ready, or a warning when ready (signed in with an API key); null when all is well.
 */
export interface GptStatus { ready: boolean; problem: string | null }

export interface MachineStats {
  /** Percent of all cores busy (0–100), or null before the runner has two samples. */
  cpu: number | null;
  /** Bytes. */
  memUsed: number;
  memTotal: number;
  /** The machine's uptime in seconds. */
  uptime: number;
  /** How many tasks may run on the machine at once (the coordinator's maxTasksPerMachine). */
  slots: number;
  /** Tasks holding one of those slots now (starting, working or waiting). */
  busy: number;
}

export interface ProjectInfo { name: string; machines: string[] }

/**
 * none: no router session yet · starting: its process is starting · working: a router turn is running ·
 * idle: the process waits for the next message · asleep: stopped after being idle (the next message resumes it) ·
 * failed: it exited with an error (the next message starts it again, resuming the session).
 */
export type RouterState = 'none' | 'starting' | 'working' | 'idle' | 'asleep' | 'failed';

/**
 * What the user says about the work in a thread, whatever its router and tasks are doing (issue #11). active: the
 * default · parked: set aside on purpose, with a next step to pick it up again · done: finished. Only the user changes
 * it; nothing is stopped or started by it.
 */
export const ThreadWorkStatusSchema = z.enum(['active', 'parked', 'done']);
export type ThreadWorkStatus = z.infer<typeof ThreadWorkStatusSchema>;

export interface ThreadInfo {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  lastSeq: number;
  routerState: RouterState;
  routerDetail: string | null;
  /** Messages for the router waiting for its current turn to finish. */
  routerQueued: number;
  /** The machine hosting the thread's router, or null before it has had one. */
  routerMachine?: string | null;
  /** Pinned threads come first in their section. */
  pinned: boolean;
  /** The user's group for the thread (1–60 characters), or null. */
  group: string | null;
  /** The thread's place in the user's own order (Sort by Manual), within its pinned, group or ungrouped list; null: never placed, so it comes first, newest first. */
  position?: number | null;
  /** When the thread was archived (by hand or by auto-archive), or null. */
  archivedAt: string | null;
  /** Active, parked or done: the user's own word on the work, separate from routerState and the tasks' states. */
  workStatus: ThreadWorkStatus;
  /** A parked thread's note: what to do first when picking it up again (1–500 characters). Null unless parked. */
  nextStep: string | null;
  /** A parked thread's day to look at it again (YYYY-MM-DD, the user's own calendar day), or null. Null unless parked. */
  reviewOn: string | null;
  /** Defaults for new tasks in this thread (before the Settings defaults); null = no thread default. */
  taskModel: string | null;
  taskEffort: Effort | null;
  /** script: made by a REST call without the web app's client header; shown apart, under "Started by a script". Absent: user. */
  startedBy?: ThreadStarter;
}

/** A group of threads the user made: its name and place among the groups (0 first). Empty groups are kept. */
export interface GroupInfo { name: string; position: number }

/** An existing session on a machine: Claude Code's (CLI, VS Code or Switchboard) or, for importing, Codex's (agent). */
export interface SessionInfo extends SessionSummary {
  machine: string;
  project: string;
  /** Its file changed in the last 2 minutes: it is probably open somewhere else, so continue it as a fork. */
  openElsewhere: boolean;
}

/** What a thread message did: went to the router, or straight to a task (`@pc` / `@mac`). */
export type MessageResult = { target: 'router' } | { target: 'task'; task: TaskInfo };

export interface TaskInfo {
  id: string;
  threadId: string;
  machine: string;
  project: string;
  title: string;
  mode: TaskMode;
  /** The model the task's process starts with (or was switched to); null = Claude's default. */
  model: string | null;
  /** The effort the task's next process starts with; null = Claude's default. */
  effort: Effort | null;
  state: TaskState;
  detail: string | null;
  sessionId: string | null;
  procId: string | null;
  pausedUntil: string | null;
  lastAction: string | null;
  costUsd: number;
  source: Source;
  parentTaskId: string | null;
  /** 'codex' when GPT runs the task through the Codex CLI; absent for Claude Code. */
  agent?: 'codex';
  /**
   * The session the task was imported from (the Import screen), absent when it was not. A Claude session continues as
   * a fork; a Codex one became a new Claude session given its history (Switchboard cannot run Codex itself yet).
   */
  importedFrom?: ImportedFrom;
  createdAt: string;
  updatedAt: string;
  lastSeq: number;
  /** Goes up by one each time the task's slash command list changes: refetch GET /api/tasks/:id/commands then. */
  commandsVersion: number;
  /**
   * The subagents (Agent tool calls) of the task's live process: those running, and those that ended since the user's
   * last message. Kept by the coordinator in memory, so absent or empty when there are none (or after it restarts).
   */
  subagents?: SubagentInfo[];
  /**
   * The background jobs (a Bash run in the background, a monitor) the task's live process has running. Claude may be waiting
   * for one with its turn over, so the task is not finished. In memory like `subagents`: absent when none run, and after
   * the coordinator or the process restarts.
   */
  backgroundJobs?: BackgroundJobInfo[];
}

/** A background job still running, from Claude's background_tasks_changed and task_started lines. */
export interface BackgroundJobInfo {
  /** Claude's task id for it. */
  id: string;
  /** What it is ("Sleep 10 seconds then echo done"). */
  description: string;
}

/** running, then Claude's task_notification status: completed, failed or stopped. */
export type SubagentStatus = 'running' | 'completed' | 'failed' | 'stopped';

/** A subagent Claude started with the Agent tool, from its system/task_* lines (docs/notes/claude-cli.md). */
export interface SubagentInfo {
  /** Claude's task id for it. */
  id: string;
  /** The Agent call's description ("Read a.txt contents"). */
  description: string;
  /** Its agent type ("general-purpose", "Explore"), or null. */
  agentType: string | null;
  status: SubagentStatus;
  /** Its latest step ("Reading a.txt"), then the first line of its report once it ends; null before either. */
  action: string | null;
  /** It runs on after the turn that started it ends (Claude reports when it finishes). */
  background: boolean;
  /** Tool calls it has made. */
  toolUses: number;
  startedAt: string;
  endedAt: string | null;
}

/** A slash command Claude Code offers, as its system/commands_changed lists them ("" when it gives no text). */
export interface SlashCommand {
  /** Without the slash: "compact", "review-pr", "superpowers:brainstorming". */
  name: string;
  description: string;
  /** What it takes after its name ("<pr-number>"), or "". */
  argumentHint: string;
}

/**
 * Where a command list came from. session: the task's own Claude process (its commands_changed, or until that arrives
 * the names in its init) · cache: the latest list any task reported for that machine and project · none: no list yet.
 */
export type CommandSource = 'session' | 'cache' | 'none';
export interface CommandList { commands: SlashCommand[]; source: CommandSource }

export type ApprovalKind = 'permission' | 'question' | 'plan';
export type ApprovalState = 'pending' | 'allowed' | 'denied' | 'cancelled';

export interface ApprovalInfo {
  id: string;
  taskId: string;
  threadId: string;
  requestId: string;
  kind: ApprovalKind;
  toolName: string;
  input: unknown;
  summary: string;
  reason: string | null;
  state: ApprovalState;
  note: string | null;
  createdAt: string;
  decidedAt: string | null;
  /**
   * Claude Code's `permission_suggestions` as sent, or null when it sent none. `decision: "always"` allows the call and
   * gives back the ones alwaysUpdates keeps (allow rules and directories), and Claude saves the rules (in the project's
   * `.claude/settings.local.json` for its usual `localSettings` suggestions). The coordinator always sets it; it is
   * optional only because approvals stored before plan 6 (inside older `approval_requested` events) lack it.
   */
  suggestions?: PermissionUpdate[] | null;
}

export interface UsageLimit { limit: string; label: string; percent: number; resetsAt: string | null; status: string }
/**
 * One machine's plan usage, read from the Claude account that machine is signed in to (the machines can use different
 * accounts). machine is null only for a reading saved before readings were kept per machine.
 */
export interface UsageInfo { limits: UsageLimit[]; readAt: string | null; machine: string | null }

export const AUTO_ARCHIVE_DAYS = [0, 7, 14, 30] as const;
export type AutoArchiveDays = (typeof AUTO_ARCHIVE_DAYS)[number];

/** One machine's default model and effort for new tasks; null = do not pass one (Claude's own default on that machine). */
export interface MachineDefaults { model: string | null; effort: Effort | null }

export interface Settings {
  usageAlerts: boolean;
  notifyTurnDone: boolean;
  /** Defaults for new tasks when neither the task nor its thread sets one; null = Claude's default. */
  taskModel: string | null;
  taskEffort: Effort | null;
  /** The router process's model and effort, from its next start; null = the coordinator config, then Claude's default. */
  routerModel: string | null;
  routerEffort: Effort | null;
  /**
   * Per machine, the model and effort for new tasks started there (a machine not listed: none). Below the task's own and
   * its thread's, above the Settings-wide taskModel and taskEffort. The router has its own, machine-independent pair above.
   */
  machineDefaults: Record<string, MachineDefaults>;
  /**
   * The machine routers start on while it is usable (online, Claude signed in, not at a usage limit); null = no default,
   * the first usable machine. Routers fall back to another machine when it is not, and come back when it is (the next
   * time they sleep). Seeded once from coordinator.json's router.machine.
   */
  routerMachine: string | null;
  /** Archive threads idle this many days with nothing running (checked hourly); 0 = off. */
  autoArchiveDays: AutoArchiveDays;
  /**
   * While Switchboard is in use on any device (presence on /ws), send no pushes: the user sees the app there. Off: every
   * device gets every push. (The name predates the rule, which once covered only desktops.)
   */
  quietWhileOnDesktop: boolean;
  /**
   * Now and then the coordinator asks GitHub for Switchboard's latest release (no sign-in, nothing about this install), so
   * the app can say when a newer one is out (GET /api/update). Off: no request at all. It never installs anything.
   */
  updateCheck: boolean;
}

/** GET /api/update: whether a newer Switchboard release is out than the coordinator (and which runners are behind it). */
export interface UpdateInfo {
  /** Settings' updateCheck: false = no check, and latest is null. */
  enabled: boolean;
  /** The coordinator's own version. */
  current: string;
  /** The latest release's version (x.y.z), when a check has succeeded; null: unknown or off. */
  latest: string | null;
  /** latest is newer than current. */
  available: boolean;
  /** That release on GitHub (built from the version, only ever on Switchboard's own repository); null without latest. */
  releaseUrl: string | null;
  /** The README's upgrade steps. */
  upgradeUrl: string;
  /** When the last successful check was; null: none yet. */
  checkedAt: string | null;
  /** Machines whose runner reports a version older than latest (offline machines: their last known version). */
  machinesBehind: string[];
}

/** GET /api/stats: today and this week are the coordinator's local day and week (from Monday). */
export interface CoordinatorStats {
  /** Task turns finished today: their cost and how many. */
  costToday: number;
  costWeek: number;
  turnsToday: number;
  /** Tasks starting or working, waiting for a slot or their machine (queued, held), and waiting for the user. */
  running: number;
  queued: number;
  waiting: number;
}

// ---- Event logs (one per thread and one per task; seq starts at 1 with no gaps) ----

export interface StoredEvent<T> { seq: number; at: string; body: T }

export type TaskEventBody =
  /** imported: a message of the session the task was imported from (sentAt: when it was sent there, if known). */
  | { type: 'user_message'; text: string; source: Source; attachments?: AttachmentRecord[]; imported?: true; sentAt?: string }
  | { type: 'assistant_text'; text: string; imported?: true; sentAt?: string }
  | { type: 'tool_use'; toolUseId: string; name: string; summary: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; isError: boolean; text: string }
  | { type: 'approval_requested'; approval: ApprovalInfo }
  | { type: 'approval_decided'; approvalId: string; state: ApprovalState; note: string | null }
  | { type: 'auto_blocked'; toolName: string; toolUseId: string | null; summary: string; input: unknown }
  | { type: 'turn_done'; result: string; isError: boolean; costUsd: number; durationMs: number | null }
  | { type: 'state'; state: TaskState; detail: string | null }
  | { type: 'mode'; mode: TaskMode; source: Source }
  | { type: 'notice'; text: string }
  /**
   * The task shared a file (the share_file tool). The card links /api/files/<shareId> (and ?download=1) until expiresAt.
   * inline: the browser can show it in place (images, PDF, text, sandboxed HTML); otherwise Open downloads it.
   */
  | { type: 'file_shared'; shareId: string; name: string; mime: string; size: number; inline: boolean; expiresAt: string };

export type ThreadEventBody =
  /**
   * target: the machine of an `@pc` / `@mac` message, or null when it went to the router. project: the project it named
   * (`@pc/<project>` or the body's `project`), absent when it named none.
   */
  | { type: 'user_message'; text: string; target: string | null; bypass: boolean; project?: string; attachments?: AttachmentRecord[]; source?: 'script' }
  | { type: 'router_text'; text: string }
  | { type: 'router_state'; state: RouterState; detail: string | null }
  | { type: 'task_created'; taskId: string; machine: string; project: string; title: string; source: Source }
  | { type: 'task_state'; taskId: string; state: TaskState; detail: string | null }
  /** The user deleted the task: its tab, transcript and approvals are gone (the task_created above it stays, for order). */
  | { type: 'task_deleted'; taskId: string; title: string }
  | { type: 'notice'; text: string }
  /** The router shared a file (its share_file tool): same card as a task's, in the router tab. */
  | { type: 'file_shared'; shareId: string; name: string; mime: string; size: number; inline: boolean; expiresAt: string };

export type TaskEvent = StoredEvent<TaskEventBody>;
export type ThreadEvent = StoredEvent<ThreadEventBody>;

/** The cat's clips the router may ask for (the cat_emote tool): the friendly, safe ones. Grin is the smile. */
export const CatEmoteSchema = z.enum(['grin', 'happy', 'wink', 'blep']);
export type CatEmote = z.infer<typeof CatEmoteSchema>;

/** Everything `/ws` sends. Clients catch up through the REST event endpoints using `seq`. */
export type LiveMessage =
  | { kind: 'hello'; serverTime: string }
  | { kind: 'thread_event'; threadId: string; event: ThreadEvent }
  | { kind: 'task_event'; taskId: string; threadId: string; event: TaskEvent }
  | { kind: 'task_delta'; taskId: string; threadId: string; text: string }
  | { kind: 'thread'; thread: ThreadInfo }
  /** The thread, its tasks, their events and approvals are gone. */
  | { kind: 'thread_deleted'; threadId: string }
  /** The user's groups changed (created, renamed, deleted, reordered): the whole list, in order. */
  | { kind: 'groups'; groups: GroupInfo[] }
  | { kind: 'thread_delta'; threadId: string; text: string }
  | { kind: 'task'; task: TaskInfo }
  | { kind: 'machine'; machine: MachineStatus }
  | { kind: 'approval'; approval: ApprovalInfo }
  | { kind: 'usage'; usage: UsageInfo }
  /** The router asks the companion cat to play a clip. Not stored: only the clients open now see it, and each cat decides whether it is in the mood. */
  | { kind: 'cat'; emote: CatEmote };

/**
 * What a client sends on `/ws`: its presence, on every (re)connect and, while the user uses it, at most every 30 s.
 * device: phone for a small touch-only screen, tablet for a large one (an iPad without a trackpad), else desktop.
 * endpoint: this browser's push subscription, or null. active: the user used this client just now (touched, clicked,
 * typed, scrolled, or brought it to the front; a phone or tablet also while its app is in front). away: a phone or
 * tablet app went to the background, so it is not in use any more (a desktop never sends it: a hidden desktop tab
 * still counts until its use expires).
 */
export const DeviceKindSchema = z.enum(['phone', 'tablet', 'desktop']);
export type DeviceKind = z.infer<typeof DeviceKindSchema>;
export const ClientPresence = z.strictObject({
  kind: z.literal('presence'),
  device: DeviceKindSchema,
  endpoint: z.url().max(2000).nullable(),
  active: z.boolean(),
  away: z.boolean().optional(),
});
export type ClientPresence = z.infer<typeof ClientPresence>;

// ---- Request bodies ----

const Text = z.string().min(1).max(100_000);

/** An upload's id (coordinator): `up_` and 16 lowercase letters or digits. */
export const UploadId = z.string().regex(/^up_[a-z0-9]{16}$/);
/** At most 10 attachments per message. */
export const Attachments = z.array(UploadId).max(10);
/** inline: an image of at most 5 MB or a PDF of at most 20 MB, sent to Claude as a content block (and saved). */
export type AttachmentKind = 'inline' | 'saved';
export interface UploadInfo { id: string; name: string; mime: string; size: number; kind: AttachmentKind }
/** An attachment as sent with a message. path and lines: where a task's project has it (lines null: not text). */
export interface AttachmentRecord extends UploadInfo { path?: string; lines?: number | null }

/** A message may have no text when it has attachments. */
const MessageText = z.string().max(100_000);
const hasContent = (b: { text?: string; prompt?: string; attachments?: string[] }) =>
  (b.text ?? b.prompt ?? '').trim().length > 0 || (b.attachments?.length ?? 0) > 0;
const NEEDS_CONTENT = { message: 'a message needs text or an attachment' };

/** reuseEmpty: answer the newest untitled thread with no messages and no tasks instead, when there is one. */
export const CreateThreadBody = z.strictObject({
  title: z.string().min(1).max(200).optional(),
  reuseEmpty: z.literal(true).optional(),
});
/** A thread or task title, 1–200 characters. Surrounding spaces are dropped first, so a title of only spaces is refused. */
export const Title = z.string().trim().min(1).max(200);
export const RenameThreadBody = z.strictObject({ title: Title });
/** A group name, trimmed: 1–60 characters. */
export const GroupName = z.string().trim().min(1).max(60);
/** A parked thread's next step, trimmed: 1–500 characters. */
export const NextStep = z.string().trim().min(1).max(500);
/** A calendar day, YYYY-MM-DD, that exists (no time and no zone: the user's own day). */
export const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDay, 'not a calendar day');
function isDay(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
/**
 * Any of the fields, at least one. archived: true archives (keeping an earlier archive time), false unarchives.
 * workStatus parked needs nextStep (here, or already on the thread); nextStep and reviewOn are only for a thread that is
 * (or becomes) parked, and both are cleared when it becomes active or done. reviewOn: null clears the day.
 */
export const PatchThreadBody = z.strictObject({
  title: Title.optional(),
  pinned: z.boolean().optional(),
  group: GroupName.nullable().optional(),
  archived: z.boolean().optional(),
  workStatus: ThreadWorkStatusSchema.optional(),
  nextStep: NextStep.optional(),
  reviewOn: Day.nullable().optional(),
  taskModel: ModelAlias.nullable().optional(),
  taskEffort: EffortSchema.nullable().optional(),
  /** user: keep a thread a script started as one of the user's own (it leaves "Started by a script"). Only from the web app. */
  startedBy: z.literal('user').optional(),
}).refine(b => Object.keys(b).length > 0, 'give at least one field');
export const DeleteThreadQuery = z.strictObject({ stop: z.enum(['0', '1']).optional() });
/** DELETE /api/tasks/:id: stop=1 stops a running task first. */
export const DeleteTaskQuery = DeleteThreadQuery;
/** to: null ungroups every thread in the group. */
export const RenameGroupBody = z.strictObject({ from: GroupName, to: GroupName.nullable() });
/** POST /api/machines/:name/account/login: start signing Claude in on that machine; answers { url }. */
export const AccountLoginBody = z.strictObject({ email: z.string().max(254).regex(/^[^\s@]+@[^\s@]+$/).optional(), sso: z.boolean().optional() });
/** POST /api/machines/:name/account/code: the code the sign-in page showed; answers the machine's status. */
/** POST /api/open-url: open an address in the default browser of the machine this browser is on (the PC app). */
export const OpenUrlBody = z.strictObject({ url: OpenableUrl });

export const AccountCodeBody = z.strictObject({ code: z.string().min(1).max(2048).regex(/^[\w\-#.~+/=%]+$/) });

/** POST /api/thread-groups/create and /delete (a delete keeps the threads, ungrouped). */
export const GroupNameBody = z.strictObject({ name: GroupName });
/** POST /api/thread-groups/order: the groups in their new order (groups not named keep their order after these). */
export const GroupOrderBody = z.strictObject({ names: z.array(GroupName).min(1).max(500) });


/** POST /api/threads/bulk answers at most this many ids at once. */
export const MAX_BULK_THREADS = 500;
/** POST /api/threads/order: threads in their new order; each gets the next position, so they keep it in their list. */
export const ThreadOrderBody = z.strictObject({ ids: z.array(z.string().min(1).max(100)).min(1).max(MAX_BULK_THREADS) });
export const BulkThreadActionSchema = z.enum(['archive', 'unarchive', 'delete']);
export type BulkThreadAction = z.infer<typeof BulkThreadActionSchema>;
/**
 * ids: the threads, in the order they are handled (repeats count once; an id that is not a thread is skipped as
 * not_found). stop: for delete, stop busy threads' tasks and router first instead of skipping them.
 */
export const BulkThreadsBody = z.strictObject({
  action: BulkThreadActionSchema,
  ids: z.array(z.string().min(1).max(100)).max(MAX_BULK_THREADS),
  stop: z.boolean().optional(),
});
/**
 * Why a bulk action left a thread alone. busy: a task is starting, working or waiting, or the router is busy (delete
 * without stop), or a task was still starting after 30 s · offline: it has a process on a machine that is offline ·
 * not_found: no such thread · deleting: it is being deleted.
 */
export type BulkSkipReason = 'busy' | 'offline' | 'not_found' | 'deleting';
export interface BulkThreadsResult {
  /** The threads the action holds for now, in request order (an archive of a thread already archived counts). */
  done: string[];
  skipped: Array<{ id: string; reason: BulkSkipReason }>;
}

/** Which CLI runs a task: Claude Code, or the Codex CLI for GPT. */
export const AgentSchema = z.enum(['claude', 'codex']);
export type Agent = z.infer<typeof AgentSchema>;

export const CreateTaskBody = z.strictObject({
  /** Absent: Claude. 'codex' runs it with GPT through the Codex CLI on that machine. */
  agent: AgentSchema.optional(),
  machine: MachineName,
  project: ProjectName,
  prompt: MessageText,
  title: z.string().min(1).max(200).optional(),
  mode: TaskModeSchema.default('auto'),
  /** Absent: the thread's taskModel, then the Settings taskModel, then the config's defaultModel, then Claude's. */
  model: ModelAlias.optional(),
  /** Absent: the thread's taskEffort, then the Settings taskEffort, then Claude's. */
  effort: EffortSchema.optional(),
  ifOffline: z.enum(['refuse', 'hold']).default('refuse'),
  attachments: Attachments.optional(),
}).refine(hasContent, NEEDS_CONTENT);

export const TaskMessageBody = z.strictObject({ text: MessageText, attachments: Attachments.optional() })
  .refine(hasContent, NEEDS_CONTENT);
/** project: for an `@pc …` message, the project its task runs in (as `@pc/<project> …` does). */
export const ThreadMessageBody = z.strictObject({
  text: MessageText, ifOffline: z.enum(['refuse', 'hold']).default('refuse'), project: ProjectName.optional(),
  attachments: Attachments.optional(),
  /**
   * For a message to a machine (`@pc …`, or with a project): which AI runs its task. Given, the message goes to the
   * thread's latest task there on the same AI, or starts one; absent, to the latest task whatever its AI (Claude for a
   * new one). Not for a message to the router.
   */
  agent: AgentSchema.optional(),
}).refine(hasContent, NEEDS_CONTENT);
export const ModeBody = z.strictObject({ mode: TaskModeSchema });
/** null: Claude's default model. */
export const TaskModelBody = z.strictObject({ model: ModelAlias.nullable() });
/** null: Claude's default effort. */
export const TaskEffortBody = z.strictObject({ effort: EffortSchema.nullable() });
export const PatchTaskBody = z.strictObject({ title: Title });
export const ResumeBody = z.strictObject({ prompt: Text.optional() });
export const RetryBlockedBody = z.strictObject({ seq: z.number().int().min(1) });

/** always: allow, and let Claude save the allow rules it suggested so it stops asking (only when alwaysUpdates finds some). */
export const DecisionBody = z.strictObject({
  decision: z.enum(['allow', 'deny', 'always']),
  note: z.string().max(2000).optional(),
  answers: z.record(z.string().max(2000), z.string().max(2000)).optional(),
});

export const PushSubscribeBody = z.strictObject({
  endpoint: z.url(),
  expirationTime: z.number().nullable().optional(),
  keys: z.strictObject({ p256dh: z.string().min(1).max(500), auth: z.string().min(1).max(500) }),
});
export const PushUnsubscribeBody = z.strictObject({ endpoint: z.url() });

export const SettingsBody = z.strictObject({
  usageAlerts: z.boolean().optional(),
  notifyTurnDone: z.boolean().optional(),
  taskModel: ModelAlias.nullable().optional(),
  taskEffort: EffortSchema.nullable().optional(),
  routerModel: ModelAlias.nullable().optional(),
  routerEffort: EffortSchema.nullable().optional(),
  /** Replaces the listed machines' defaults; a machine with both null is forgotten. */
  machineDefaults: z.record(MachineName, z.strictObject({ model: ModelAlias.nullable(), effort: EffortSchema.nullable() })).optional(),
  routerMachine: MachineName.nullable().optional(),
  autoArchiveDays: z.literal(AUTO_ARCHIVE_DAYS).optional(),
  quietWhileOnDesktop: z.boolean().optional(),
  updateCheck: z.boolean().optional(),
});

export const EventsQuery = z.strictObject({
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});

export const SessionsQuery = z.strictObject({ machine: MachineName, project: ProjectName });
export const CommandsQuery = z.strictObject({ machine: MachineName, project: ProjectName });
export const SessionPreviewQuery = z.strictObject({
  machine: MachineName, project: ProjectName, limit: z.coerce.number().int().min(1).max(500).default(50),
  agent: SessionAgentSchema.default('claude'),
});
export const ContinueSessionBody = z.strictObject({
  machine: MachineName,
  project: ProjectName,
  fork: z.boolean().default(true),
  prompt: Text.optional(),
  /** The thread to put the task in; a new thread named after the session when absent. */
  threadId: z.uuid().optional(),
  mode: TaskModeSchema.default('auto'),
  model: ModelAlias.optional(),
  effort: EffortSchema.optional(),
});

/** The Import screen's list: Claude Code and Codex sessions, newest first. */
export const ImportSessionsQuery = z.strictObject({
  machine: MachineName, project: ProjectName, limit: z.coerce.number().int().min(1).max(SESSIONS_LIST_MAX).default(300),
});
/** The most sessions one import takes. */
export const IMPORT_MAX = 20;
/** How many of a session's last messages an import shows in the task (and gives Claude, for a Codex session). */
export const IMPORT_MESSAGES = 500;
export const ImportSessionsBody = z.strictObject({
  machine: MachineName,
  project: ProjectName,
  sessions: z.array(z.strictObject({ sessionId: z.uuid(), agent: SessionAgentSchema.default('claude') })).min(1).max(IMPORT_MAX),
  /** The thread to import into; a new one when absent (named after the session, or "Imported chats" for several). */
  threadId: z.uuid().optional(),
  mode: TaskModeSchema.default('auto'),
  model: ModelAlias.optional(),
  effort: EffortSchema.optional(),
});
export type ImportSessionsBody = z.infer<typeof ImportSessionsBody>;
export interface ImportedFrom { agent: SessionAgent; sessionId: string; origin: SessionOrigin | null; messages: number }
/** POST /api/import's answer: the thread and one resting task per session, in the order asked. */
export interface ImportResult { threadId: string; tasks: TaskInfo[] }

export type CreateTaskBody = z.infer<typeof CreateTaskBody>;
export type ContinueSessionBody = z.infer<typeof ContinueSessionBody>;
export type DecisionBody = z.infer<typeof DecisionBody>;
