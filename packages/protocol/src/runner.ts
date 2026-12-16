import { z } from 'zod';

/**
 * Bumped whenever a runner message changes shape; runner and coordinator must match.
 * 2 (plan 7): `effort` on spawn; health gains `projectDetails` and `stats`.
 */
export const PROTOCOL_VERSION = 2;

const MB = 1024 * 1024;
/** Attachments sent to Claude as content blocks (the coordinator's attachmentKind): an image up to 5 MB, a PDF up to 20 MB. */
export const INLINE_IMAGE_MAX = 5 * MB;
export const INLINE_PDF_MAX = 20 * MB;
/** At most this much of one message's files goes inline; the rest are only saved (so the largest PDF still fits alone). */
export const INLINE_MESSAGE_MAX = INLINE_PDF_MAX;
/** The longest line the coordinator sends to Claude: a message's inline files in base64, and 4 MB for its text and JSON. */
export const MAX_SEND_LINE = Math.ceil(INLINE_MESSAGE_MAX / 3) * 4 + 4 * MB;
/** The largest WebSocket message on the runner link, both ways: a send of MAX_SEND_LINE with its envelope. */
export const LINK_MAX_PAYLOAD = MAX_SEND_LINE + MB;

const RequestId = z.string().min(1).max(64);
export const ProjectName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const Uuid = z.uuid();
export const ModelAlias = z.string().regex(/^[a-z0-9][a-z0-9.\-[\]]{0,39}$/);
/** Claude Code's `--effort` levels (2.1.339). */
export const EffortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type Effort = z.infer<typeof EffortSchema>;

export const HelloRequest = z.strictObject({
  id: RequestId, op: z.literal('hello'), protocolVersion: z.number().int(),
});

/** Where a Claude process reaches Switchboard's MCP server, and the bearer token that names the process there. */
export const McpAccess = z.strictObject({ url: z.url(), token: z.string().min(32).max(256) });

export const SpawnTaskRequest = z.strictObject({
  id: RequestId, op: z.literal('spawn'), kind: z.literal('task'),
  project: ProjectName,
  mode: z.enum(['auto', 'bypass']),
  resumeSessionId: Uuid.optional(),
  fork: z.boolean().optional(),
  model: ModelAlias.optional(),
  effort: EffortSchema.optional(),
  /** The task's own Switchboard MCP server (rename_task, rename_thread); only to a runner with the task-mcp feature. */
  mcp: McpAccess.optional(),
  /** Which CLI runs the task: absent is Claude Code; 'codex' (GPT) only to a runner whose hello lists the 'agents' feature. */
  agent: z.enum(['claude', 'codex']).optional(),
});

export const SpawnRouterRequest = z.strictObject({
  id: RequestId, op: z.literal('spawn'), kind: z.literal('router'),
  routerId: z.string().regex(/^[a-z0-9-]{1,64}$/),
  systemPrompt: z.string().min(1).max(50_000),
  mcp: McpAccess,
  resumeSessionId: Uuid.optional(),
  model: ModelAlias.optional(),
  effort: EffortSchema.optional(),
});

export const SendRequest = z.strictObject({
  id: RequestId, op: z.literal('send'), procId: Uuid, line: z.string().min(2).max(MAX_SEND_LINE),
});
export const AttachRequest = z.strictObject({
  id: RequestId, op: z.literal('attach'), procId: Uuid, fromSeq: z.number().int().min(1),
});
export const KillRequest = z.strictObject({
  id: RequestId, op: z.literal('kill'), procId: Uuid, graceMs: z.number().int().min(0).max(60_000).optional(),
});
export const ListRequest = z.strictObject({ id: RequestId, op: z.literal('list') });
/** Whose session file it is: Claude Code's (~/.claude/projects) or Codex's (~/.codex/sessions). */
export const SessionAgentSchema = z.enum(['claude', 'codex']);
export type SessionAgent = z.infer<typeof SessionAgentSchema>;
/** The most sessions one list asks for. */
export const SESSIONS_LIST_MAX = 500;
/**
 * agents and limit need the runner's 'import-sessions' feature (an older runner refuses them): without them, the newest
 * 50 Claude Code sessions.
 */
export const ListSessionsRequest = z.strictObject({
  id: RequestId, op: z.literal('listSessions'), project: ProjectName,
  agents: z.array(SessionAgentSchema).min(1).max(2).optional(),
  limit: z.number().int().min(1).max(SESSIONS_LIST_MAX).optional(),
});
/** agent 'codex' needs the 'import-sessions' feature; absent means Claude Code. */
export const ReadSessionRequest = z.strictObject({
  id: RequestId, op: z.literal('readSession'), project: ProjectName, sessionId: Uuid,
  limit: z.number().int().min(1).max(500).optional(),
  agent: SessionAgentSchema.optional(),
});

/** The most of a thread's first message a title request carries. */
export const TITLE_TEXT_MAX = 4000;
/**
 * A short title for a thread from its first message: one Claude turn with no tools, no MCP servers and no settings, so
 * only this text reaches the model. Only runners whose hello lists the 'title' feature take it.
 */
export const TitleRequest = z.strictObject({
  id: RequestId, op: z.literal('title'), text: z.string().min(1).max(TITLE_TEXT_MAX), model: ModelAlias.optional(),
});

/**
 * The machine's Claude account (only runners whose hello lists the 'account' feature). status: read it now.
 * login_start: run `claude auth login` and answer with the sign-in address; login_code: give it the code the sign-in
 * page shows and wait for the result; login_cancel: abandon a login; logout: sign out. The code is a one-time secret:
 * it is never logged.
 */
export const AccountRequest = z.strictObject({
  id: RequestId, op: z.literal('account'),
  action: z.enum(['status', 'login_start', 'login_code', 'login_cancel', 'logout']),
  /** login_start: pre-fill the sign-in page's email, or force single sign-on. */
  email: z.string().max(254).regex(/^[^\s@]+@[^\s@]+$/).optional(),
  sso: z.boolean().optional(),
  /** login_code: what the sign-in page showed (a long string with a # in it). */
  code: z.string().min(1).max(2048).regex(/^[\w\-#.~+/=%]+$/).optional(),
});

/** The longest address openUrl takes. */
export const OPEN_URL_MAX = 2048;

/**
 * An http or https address as a parsed URL serialises it: no spaces, quotes, angle brackets, backslashes or control
 * characters (the runner parses it again and passes it to the OS as one argument, never through a shell).
 */
export const OpenableUrl = z.string().min(1).max(OPEN_URL_MAX)
  // eslint-disable-next-line no-control-regex
  .regex(/^https?:\/\/[^\s"<>\\\u0000-\u001f\u007f]+$/i, 'an http or https address');

/**
 * Open an address in the machine's default browser (only runners whose hello lists the 'open-url' feature): the web
 * app installed from Chrome on a PC sends its links here, so they open in the browser the user chose, not Chrome.
 */
export const OpenUrlRequest = z.strictObject({ id: RequestId, op: z.literal('openUrl'), url: OpenableUrl });

export const RunnerRequest = z.union([
  HelloRequest, SpawnTaskRequest, SpawnRouterRequest, SendRequest, AttachRequest, KillRequest,
  ListRequest, ListSessionsRequest, ReadSessionRequest, TitleRequest, AccountRequest, OpenUrlRequest,
]);
export type RunnerRequest = z.infer<typeof RunnerRequest>;
export type SpawnTaskRequest = z.infer<typeof SpawnTaskRequest>;
export type SpawnRouterRequest = z.infer<typeof SpawnRouterRequest>;

export type ErrorCode =
  | 'bad_request' | 'not_hello' | 'version_mismatch' | 'unknown_project' | 'unknown_proc' | 'proc_exited'
  | 'router_not_enabled' | 'account_error' | 'claude_not_found' | 'bad_line' | 'unknown_session' | 'internal';

export interface ReplyOk { t: 'reply'; id: string; ok: true; result: unknown }
export interface ReplyErr { t: 'reply'; id: string; ok: false; error: { code: ErrorCode; message: string } }
/** One stdout line of a claude process; seq starts at 1 and has no gaps. */
export interface OutEvent { t: 'out'; procId: string; seq: number; line: string }
export interface ExitEvent { t: 'exit'; procId: string; code: number | null; signal: string | null; stderrTail: string }
/** The session id Claude itself reported (first line carrying one). */
export interface SessionEvent { t: 'session'; procId: string; sessionId: string }
export type RunnerMessage = ReplyOk | ReplyErr | OutEvent | ExitEvent | SessionEvent;

export type ProcKind = 'task' | 'router';
export type ProcMode = 'auto' | 'bypass' | 'dontAsk';
export type ProcState = 'running' | 'exited' | 'lost';

export interface ProcInfo {
  procId: string;
  kind: ProcKind;
  project: string | null;
  routerId: string | null;
  mode: ProcMode;
  sessionId: string;
  pid: number | null;
  startedAt: string;
  endedAt: string | null;
  state: ProcState;
  exitCode: number | null;
  lastSeq: number;
}

export interface HelloResult { protocolVersion: number; runnerVersion: string; machine: string; features?: string[] }
/** PUT /uploads's answer: the path inside the project, the size, and the line count of a text file (null otherwise). */
export interface UploadWritten { path: string; size: number; lines: number | null }
/**
 * POST /shares's answer: the runner's id for the shared file, its size and its base name, and where it is: in the
 * project (or the temp folder), or outside it (a shareable folder such as Downloads), which the user must approve.
 */
export interface ShareRegistered { id: string; size: number; name: string; scope: 'project' | 'outside' }
/** The largest file a task may share (the runner and the coordinator both refuse more). */
export const SHARE_MAX_BYTES = 100 * MB;
export interface SpawnResult { procId: string; sessionId: string }
/** A title request's answer: Claude's reply as it came (trimmed and clipped; the coordinator cleans it). */
export interface TitleResult { title: string }
export interface AttachResult { lastSeq: number; state: ProcState }

/**
 * Where a session was made: Claude Code's terminal CLI, its VS Code extension, the Codex desktop app, or a program
 * driving it (Claude's -p / SDK, as Switchboard's own tasks do; Codex exec).
 */
export type SessionOrigin = 'cli' | 'vscode' | 'app' | 'sdk';

export interface SessionSummary {
  sessionId: string;
  title: string;
  lastPrompt: string | null;
  lastActivity: string;
  sizeBytes: number;
  /** Absent from runners before 'import-sessions': Claude Code. */
  agent?: SessionAgent;
  /** Where it was made, when the file says; absent or null when it does not (or from an older runner). */
  origin?: SessionOrigin | null;
}
export interface SessionMessage { role: 'user' | 'assistant'; text: string; timestamp: string | null }

/** A project on a machine: its name, its folder as configured or found, and the tag of the root it was found in. */
export interface ProjectDetail {
  name: string;
  path: string;
  /** The `projectRoots` tag it was found under; null for an explicit `projects` entry. */
  root: string | null;
}

/** The machine's load, sampled when /health is answered. */
export interface RunnerStats {
  /** Percent of all cores busy since the previous sample (0–100), or null before there are two samples. */
  cpu: number | null;
  /** Bytes. */
  memUsed: number;
  memTotal: number;
  /** The machine's uptime in seconds. */
  uptime: number;
  /** Task processes running on this runner (alive, idle ones included; routers not counted). */
  busy: number;
}

/**
 * The Claude account a machine's runner uses, as `claude auth status` tells it. credential: 'login' is Claude's own
 * sign-in; 'token' is the long-lived token from the runner's Keychain item, which overrides the sign-in and does not
 * say whose it is (email, org and plan are then null); 'none' is nothing; 'unknown' means Claude could not be asked.
 */
export interface AccountInfo {
  credential: 'login' | 'token' | 'none' | 'unknown';
  loggedIn: boolean | null;
  email: string | null;
  orgName: string | null;
  /** Claude's subscriptionType: max, pro, team, enterprise… */
  plan: string | null;
  /** Claude's planTier, such as max_5x. */
  planTier: string | null;
  /** 'firstParty' is the Claude subscription (or console) API; anything else (bedrock, vertex) bills elsewhere. */
  apiProvider: string | null;
  /** The runner's long-lived token is set (the sign-in below is then not what Claude uses). */
  tokenOverrides: boolean;
  /** With tokenOverrides: the stored sign-in that is being ignored (null: none). */
  stored: { email: string | null; orgName: string | null; plan: string | null; planTier: string | null } | null;
}
/** login_start's answer: where to sign in. */
export interface AccountLoginStarted { url: string }

/** What Claude Code's own settings file on a machine names as its default model and effort (null: none set). */
export interface ClaudeDefaults { model: string | null; effort: string | null }

export interface HealthInfo {
  machine: string;
  hostname: string;
  os: string;
  runnerVersion: string;
  protocolVersion: number;
  claude: { path: string; version: string } | null;
  signedIn: boolean | null;
  /** The Claude account in use (a runner with the 'account' feature). */
  account?: AccountInfo | null;
  /** The default model and effort in Claude's own settings file (read each health check). */
  claudeDefaults?: ClaudeDefaults | null;
  /** The project names (same order as projectDetails). */
  projects: string[];
  projectDetails: ProjectDetail[];
  busy: number;
  routerCapable: boolean;
  stats: RunnerStats;
  /** The Codex CLI on this machine, for GPT tasks (a runner with the 'agents' feature); absent from older runners. */
  codex?: CodexHealth;
}

/**
 * The Codex CLI a machine has: null path when none was found. versionOk: at least the version Switchboard was probed
 * with. signedIn: `codex login status` by its exit code (null: could not tell); method: ChatGPT (the plan) or an API key.
 */
export interface CodexHealth {
  path: string | null;
  version: string | null;
  versionOk: boolean;
  minVersion: string;
  signedIn: boolean | null;
  method: 'chatgpt' | 'apikey' | null;
}
