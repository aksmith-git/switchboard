import type {
  ApprovalInfo, CoordinatorStats, ImportResult, ImportSessionsBody, Effort, MachineStatus, MessageResult, ProjectInfo, SessionInfo, SessionMessage, Settings, StoredEvent,
  TaskEventBody, TaskInfo, TaskMode, ThreadEventBody, ThreadInfo, ThreadWorkStatus, UploadInfo, UsageInfo,
} from '@switchboard/protocol';
import type { Agent, BulkThreadAction, BulkThreadsResult, CommandList, GroupInfo, UpdateInfo } from '@switchboard/protocol';
import { CLIENT_HEADER, WEB_CLIENT } from '@switchboard/protocol';
import { shortName } from './attachments.ts';

/** What PATCH /api/threads/:id changes (any of these, at least one). */
export interface ThreadChanges {
  title?: string;
  pinned?: boolean;
  group?: string | null;
  archived?: boolean;
  /** The user's own word on the work. parked needs nextStep; active and done clear nextStep and reviewOn. */
  workStatus?: ThreadWorkStatus;
  /** A parked thread's next step (1–500 characters) and the day to look at it again (YYYY-MM-DD; null clears it). */
  nextStep?: string;
  reviewOn?: string | null;
  taskModel?: string | null;
  taskEffort?: Effort | null;
  /** user: keeps a thread a script started as one of the user's own (it leaves "Started by a script"). */
  startedBy?: 'user';
}

// The coordinator's REST API (docs/notes/api.md). Same origin: tailscale serve adds the login header to every request.
// Every call also sends CLIENT_HEADER, so the coordinator can tell the app from a script (which it labels).

/** The headers every request from the app carries (CLIENT_HEADER: without it, threads and messages count as a script's). */
export const clientHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({ [CLIENT_HEADER]: WEB_CLIENT, ...extra });

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface Page<T> { events: StoredEvent<T>[]; lastSeq: number }

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** An upload with no progress for this long is given up (a failed chip with Retry). */
export const UPLOAD_STALL_MS = 60_000;

/** The parts of XMLHttpRequest that upload() uses (a fake in api.test.ts). */
export type XhrLike = Pick<XMLHttpRequest,
  'open' | 'setRequestHeader' | 'send' | 'abort' | 'status' | 'responseText' | 'onload' | 'onerror' | 'onabort' | 'ontimeout'> & {
  upload: Pick<XMLHttpRequestUpload, 'onprogress'>;
};

export function createApi(fetchFn: FetchLike = (u, i) => fetch(u, i), newXhr: () => XhrLike = () => new XMLHttpRequest()) {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetchFn(path, {
      method,
      headers: clientHeaders(body === undefined ? {} : { 'content-type': 'application/json' }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    const json: unknown = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string } } | null)?.error;
      throw new ApiError(res.status, err?.code ?? 'error', err?.message ?? `HTTP ${res.status}`);
    }
    return json as T;
  }
  const q = (params: Record<string, string | number>) => new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();

  return {
    machines: () => call<MachineStatus[]>('GET', '/api/machines'),
    /** Starts signing Claude in on a machine (`claude auth login` there): answers the address to sign in at. */
    accountLogin: (machine: string, body: { email?: string; sso?: boolean } = {}) =>
      call<{ url: string }>('POST', `/api/machines/${encodeURIComponent(machine)}/account/login`, body),
    /** The code the sign-in page showed; answers the machine's status once Claude on it has signed in. */
    accountCode: (machine: string, code: string) => call<MachineStatus>('POST', `/api/machines/${encodeURIComponent(machine)}/account/code`, { code }),
    accountCancel: (machine: string) => call<Record<string, never>>('POST', `/api/machines/${encodeURIComponent(machine)}/account/cancel`, {}),
    accountLogout: (machine: string) => call<MachineStatus>('POST', `/api/machines/${encodeURIComponent(machine)}/account/logout`, {}),
    projects: () => call<ProjectInfo[]>('GET', '/api/projects'),
    threads: () => call<ThreadInfo[]>('GET', '/api/threads'),
    /** reuseEmpty: answers the newest untitled thread with no messages and no tasks instead, when there is one. */
    createThread: (opts: { title?: string; reuseEmpty?: boolean } = {}) =>
      call<ThreadInfo>('POST', '/api/threads', { ...(opts.title ? { title: opts.title } : {}), ...(opts.reuseEmpty ? { reuseEmpty: true } : {}) }),
    thread: (id: string) => call<{ thread: ThreadInfo; tasks: TaskInfo[] }>('GET', `/api/threads/${id}`),
    /** title: 1–200 characters once trimmed. Every client also gets a live `thread` message. */
    renameThread: (id: string, title: string) => call<ThreadInfo>('PATCH', `/api/threads/${id}`, { title }),
    threadEvents: (id: string, after: number) => call<Page<ThreadEventBody>>('GET', `/api/threads/${id}/events?${q({ after, limit: 500 })}`),
    /**
     * project: the project an `@pc …` message is for (like `@pc/<project> …`); 400 unknown_project when there is none.
     * attachments: upload ids (at most 10); with some, the text may be empty. agent: for a message to a machine, the AI
     * its task runs on (the composer's Claude/GPT chip).
     */
    postMessage: (id: string, text: string, ifOffline: 'refuse' | 'hold' = 'refuse', project?: string, attachments: readonly string[] = [], agent?: Agent) =>
      call<MessageResult>('POST', `/api/threads/${id}/messages`, {
        text, ifOffline, ...(project === undefined ? {} : { project }), ...(attachments.length ? { attachments } : {}), ...(agent ? { agent } : {}),
      }),
    /**
     * Any of the fields (at least one). archived: true archives (keeping an earlier archive time), false unarchives;
     * group, taskModel and taskEffort take null to clear. updatedAt stays; every client gets a live `thread` message.
     */
    patchThread: (id: string, patch: ThreadChanges) => call<ThreadInfo>('PATCH', `/api/threads/${id}`, patch),
    /**
     * 409 conflict while a task is starting, working or waiting or the router is busy, unless stop (then they are
     * stopped first); 409 offline when a process is on an offline machine. Every client gets a live `thread_deleted`.
     */
    deleteThread: (id: string, stop = false) => call<void>('DELETE', `/api/threads/${id}${stop ? '?stop=1' : ''}`),
    /**
     * Archives, unarchives or deletes up to 500 threads; answers which were done and which were skipped and why. Deletes
     * skip busy threads unless stop (then their tasks and router are stopped first). Live `thread` / `thread_deleted`
     * messages go out as usual.
     */
    bulkThreads: (action: BulkThreadAction, ids: string[], stop = false) =>
      call<BulkThreadsResult>('POST', '/api/threads/bulk', stop ? { action, ids, stop: true } : { action, ids }),
    /** to: null ungroups them. Answers the threads it changed. */
    renameGroup: (from: string, to: string | null) => call<ThreadInfo[]>('POST', '/api/thread-groups/rename', { from, to }),
    groups: () => call<GroupInfo[]>('GET', '/api/thread-groups'),
    /** Makes a group (nothing happens when it exists); answers all the groups. */
    createGroup: (name: string) => call<GroupInfo[]>('POST', '/api/thread-groups/create', { name }),
    /** Deletes the group; its threads stay, ungrouped. Answers the threads it changed. */
    deleteGroup: (name: string) => call<ThreadInfo[]>('POST', '/api/thread-groups/delete', { name }),
    /** The named groups go first, in this order. Answers all the groups. */
    orderGroups: (names: string[]) => call<GroupInfo[]>('POST', '/api/thread-groups/order', { names }),
    /** Gives the threads positions 1, 2, 3… in this order (the order of one list: pinned, a group, or ungrouped). */
    orderThreads: (ids: string[]) => call<ThreadInfo[]>('POST', '/api/threads/order', { ids }),
    stopRouter: (id: string) => call<ThreadInfo>('POST', `/api/threads/${id}/router/stop`),
    /** Every task in every thread, newest first, at most 1000. */
    tasks: () => call<TaskInfo[]>('GET', '/api/tasks'),
    task: (id: string) => call<TaskInfo>('GET', `/api/tasks/${id}`),
    taskEvents: (id: string, after: number) => call<Page<TaskEventBody>>('GET', `/api/tasks/${id}/events?${q({ after, limit: 500 })}`),
    /** attachments: upload ids (at most 10); with some, the text may be empty. */
    messageTask: (id: string, text: string, attachments: readonly string[] = []) =>
      call<TaskInfo>('POST', `/api/tasks/${id}/messages`, attachments.length ? { text, attachments } : { text }),
    stopTask: (id: string) => call<TaskInfo>('POST', `/api/tasks/${id}/stop`),
    /** Deletes one task from its thread; stop ends it first when it is running (else 409 conflict). */
    deleteTask: (id: string, stop = false) => call<void>('DELETE', `/api/tasks/${id}${stop ? '?stop=1' : ''}`),
    setMode: (id: string, mode: TaskMode) => call<TaskInfo>('POST', `/api/tasks/${id}/mode`, { mode }),
    /** A live process switches at once; otherwise the next start uses it. null = Claude's default. */
    setTaskModel: (id: string, model: string | null) => call<TaskInfo>('POST', `/api/tasks/${id}/model`, { model }),
    /** Applies when the task's process next starts. null = Claude's default. */
    setTaskEffort: (id: string, effort: Effort | null) => call<TaskInfo>('POST', `/api/tasks/${id}/effort`, { effort }),
    /** title: 1–200 characters once trimmed. */
    patchTask: (id: string, patch: { title: string }) => call<TaskInfo>('PATCH', `/api/tasks/${id}`, patch),
    retryBlocked: (id: string, seq: number) => call<TaskInfo>('POST', `/api/tasks/${id}/retry-blocked`, { seq }),
    pendingApprovals: () => call<ApprovalInfo[]>('GET', '/api/approvals?state=pending'),
    /** always: only when alwaysUpdates(suggestions) has some (otherwise 400 bad_request); it is stored as allowed. */
    decide: (id: string, body: { decision: 'allow' | 'deny' | 'always'; note?: string; answers?: Record<string, string> }) =>
      call<ApprovalInfo>('POST', `/api/approvals/${id}`, body),
    usage: () => call<UsageInfo[]>('GET', '/api/usage'),
    ping: () => call<{ serverTime: string }>('GET', '/api/ping'),
    /** Today and this week are the coordinator's local day and week (from Monday). */
    stats: () => call<CoordinatorStats>('GET', '/api/stats'),
    settings: () => call<Settings>('GET', '/api/settings'),
    saveSettings: (s: Partial<Settings>) => call<Settings>('PUT', '/api/settings', s),
    /** The update notice: whether a newer Switchboard release is out (the coordinator checks GitHub; never installs). */
    update: () => call<UpdateInfo>('GET', '/api/update'),
    pushKey: () => call<{ publicKey: string | null }>('GET', '/api/push/key'),
    subscribePush: (sub: PushSubscriptionJSON) => call<void>('POST', '/api/push/subscribe', sub),
    unsubscribePush: (endpoint: string) => call<void>('POST', '/api/push/unsubscribe', { endpoint }),
    sessions: (machine: string, project: string) => call<SessionInfo[]>('GET', `/api/sessions?${q({ machine, project })}`),
    sessionPreview: (id: string, machine: string, project: string) =>
      call<SessionMessage[]>('GET', `/api/sessions/${id}?${q({ machine, project, limit: 20 })}`),
    /** The Import screen's list: Claude Code and Codex sessions of a project, newest first. */
    importSessions: (machine: string, project: string) => call<SessionInfo[]>('GET', `/api/import/sessions?${q({ machine, project })}`),
    /** Imports sessions as resting tasks (nothing runs until a message): into a thread, or a new one. */
    importChats: (body: ImportSessionsBody) => call<ImportResult>('POST', '/api/import', body),
    continueSession: (id: string, body: { machine: string; project: string; fork: boolean }) =>
      call<TaskInfo>('POST', `/api/sessions/${id}/continue`, body),
    /** Fork into a new task (the task ⋯ menu): the session forked as a task in the given thread. */
    forkSession: (sessionId: string, body: { machine: string; project: string; threadId: string }) =>
      call<TaskInfo>('POST', `/api/sessions/${sessionId}/continue`, { ...body, fork: true }),
    /** Resumes a resting task's session (asleep, stopped, interrupted, failed or expired). */
    resumeTask: (id: string) => call<TaskInfo>('POST', `/api/tasks/${id}/resume`, {}),
    /**
     * The task's slash commands: its own Claude's list (source "session"), else its machine and project's cache, else
     * none. Refetch when the task's commandsVersion changes.
     */
    taskCommands: (id: string) => call<CommandList>('GET', `/api/tasks/${id}/commands`),
    /** The latest slash command list reported for a machine's project (source "cache"), or none yet. */
    projectCommands: (machine: string, project: string) => call<CommandList>('GET', `/api/commands?${q({ machine, project })}`),
    /**
     * Uploads a file for a thread's messages (POST /api/uploads; over 200 MB: 413 too_large). onProgress gets 0 to 1.
     * An XHR, since fetch cannot report upload progress. Rejects with an ApiError: status 0 with code offline (no
     * connection), aborted (the signal) or stalled (no progress for stallMs; not a total timeout, since a big file over
     * a phone's connection may take many minutes).
     */
    upload: (threadId: string, file: Blob, name: string, onProgress: (p: number) => void,
      opts: { signal?: AbortSignal; stallMs?: number } = {}): Promise<UploadInfo> =>
      new Promise((resolve, reject) => {
        const { signal, stallMs = UPLOAD_STALL_MS } = opts;
        if (signal?.aborted) { reject(new ApiError(0, 'aborted', 'Upload cancelled')); return; }
        const x = newXhr();
        let stalled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const watch = () => {
          clearTimeout(timer);
          timer = setTimeout(() => { stalled = true; x.abort(); }, stallMs);
        };
        const onAbort = () => x.abort();
        const fail = (e: ApiError) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(e); };
        const stall = () => new ApiError(0, 'stalled', `Upload stalled: no progress for ${Math.round(stallMs / 1000)} s`);
        // The coordinator takes names of up to 200 characters.
        x.open('POST', `/api/uploads?${q({ thread: threadId, name: shortName(name, 200) })}`);
        x.setRequestHeader('content-type', file.type || 'application/octet-stream');
        x.setRequestHeader(CLIENT_HEADER, WEB_CLIENT);
        x.upload.onprogress = e => { watch(); if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total); };
        x.onload = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          let json: unknown = null;
          try { json = JSON.parse(x.responseText); } catch { /* not JSON */ }
          if (x.status === 201 && json) { resolve(json as UploadInfo); return; }
          const err = (json as { error?: { code?: string; message?: string } } | null)?.error;
          reject(new ApiError(x.status, err?.code ?? 'error', err?.message ?? `Upload failed (HTTP ${x.status})`));
        };
        x.onerror = () => fail(new ApiError(0, 'offline', 'Upload failed: no connection'));
        x.onabort = () => fail(stalled ? stall() : new ApiError(0, 'aborted', 'Upload cancelled'));
        x.ontimeout = () => fail(stall());
        signal?.addEventListener('abort', onAbort, { once: true });
        watch();
        x.send(file);
      }),
  };
}

export type Api = ReturnType<typeof createApi>;

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
