import { DatabaseSync } from 'node:sqlite';

/** Each entry upgrades the schema by one version; never edit an entry once it has shipped, add a new one. */
const MIGRATIONS: string[] = [
  `
  create table threads (
    id text primary key,
    title text not null,
    created_at text not null,
    updated_at text not null
  );
  create table tasks (
    id text primary key,
    thread_id text not null references threads(id),
    machine text not null,
    project text not null,
    title text not null,
    mode text not null,
    model text,
    state text not null,
    detail text,
    session_id text,
    proc_id text,
    proc_mode text,
    proc_last_seq integer not null default 0,
    proc_cost real not null default 0,
    resume_session_id text,
    fork integer not null default 0,
    pending_prompt text,
    paused_until text,
    held_until text,
    last_action text,
    cost_usd real not null default 0,
    source text not null,
    parent_task_id text,
    last_activity text not null,
    created_at text not null,
    updated_at text not null
  );
  create index tasks_thread on tasks(thread_id);
  create index tasks_state on tasks(state);
  create table events (
    stream text not null,
    seq integer not null,
    at text not null,
    body text not null,
    primary key (stream, seq)
  ) without rowid;
  create table approvals (
    id text primary key,
    task_id text not null references tasks(id),
    request_id text not null,
    kind text not null,
    tool_name text not null,
    input text not null,
    summary text not null,
    reason text,
    state text not null,
    note text,
    response text,
    sent integer not null default 0,
    reminded integer not null default 0,
    created_at text not null,
    decided_at text,
    unique (task_id, request_id)
  );
  create table push_subscriptions (
    endpoint text primary key,
    keys text not null,
    created_at text not null
  );
  create table audit (
    id integer primary key autoincrement,
    at text not null,
    action text not null,
    source text not null,
    machine text,
    task_id text,
    detail text not null
  );
  create table kv (
    key text primary key,
    value text not null
  );
  `,
  // Plan 3: one router session per thread.
  `
  create table routers (
    thread_id text primary key references threads(id),
    state text not null,
    detail text,
    machine text,
    session_id text,
    proc_id text,
    proc_last_seq integer not null default 0,
    proc_cost real not null default 0,
    token_hash text,
    queue text not null default '[]',
    cost_usd real not null default 0,
    last_activity text not null,
    updated_at text not null
  );
  create index routers_token on routers(token_hash);
  `,
  // Plan 6: Claude Code's permission_suggestions, for "Always" (JSON, null when it sent none).
  `
  alter table approvals add column suggestions text;
  `,
  // Plan 7: pinned, grouped and archived threads with their task defaults (unarchived_at: when the user last brought a
  // thread back, so auto-archive leaves it a while); task effort; events by time (GET /api/stats).
  `
  alter table threads add column pinned integer not null default 0;
  alter table threads add column "group" text;
  alter table threads add column archived_at text;
  alter table threads add column unarchived_at text;
  alter table threads add column task_model text;
  alter table threads add column task_effort text;
  alter table tasks add column effort text;
  create index events_at on events(at);
  -- The cost ledger: one row per finished task turn, kept when its thread is deleted (no foreign key), for GET
  -- /api/stats. It starts with the turns already recorded as events.
  create table turn_costs (
    id integer primary key autoincrement,
    at text not null,
    task_id text not null,
    cost_usd real not null
  );
  create index turn_costs_at on turn_costs(at);
  insert into turn_costs (at, task_id, cost_usd)
    select at, substr(stream, 6), coalesce(json_extract(body, '$.costUsd'), 0) from events
    where stream like 'task:%' and json_extract(body, '$.type') = 'turn_done' order by at;
  `,
  // Plan 8: slash commands. Each task's list (origin 'changed': Claude's commands_changed; 'init': only the names its
  // init listed) and its version number for clients, and the latest list per machine and project. Additions only, with
  // no foreign keys, so a version 4 coordinator still runs on this database (deleting a thread leaves its rows behind
  // there, which nothing reads).
  `
  alter table tasks add column commands_version integer not null default 0;
  create table task_commands (
    task_id text primary key,
    commands text not null,
    origin text not null,
    updated_at text not null
  );
  create table project_commands (
    machine text not null,
    project text not null,
    commands text not null,
    origin text not null,
    updated_at text not null,
    primary key (machine, project)
  );
  `,
  // Plan 9: attachments. One row per uploaded file (the file is <dataDir>/uploads/<id>); sent once a message carried it.
  // A task's pending attachments go with its pending prompt (JSON AttachmentRecord[]).
  `
  create table uploads (
    id text primary key,
    thread_id text not null,
    name text not null,
    mime text not null,
    size integer not null,
    created_at text not null,
    sent integer not null default 0
  );
  create index uploads_thread on uploads(thread_id);
  alter table tasks add column pending_attachments text;
  `,
  // The task's Switchboard MCP server (rename_task, rename_thread): sha256 of its current process's token.
  `
  alter table tasks add column token_hash text;
  create index tasks_token on tasks(token_hash);
  `,
  // What the person using Switchboard did is now source 'user' (and a router queue item of theirs kind 'user'): every
  // source that is not the router's, in tasks, the audit log, the events that carry one and the routers' queues.
  `
  update tasks set source = 'user' where source <> 'router';
  update audit set source = 'user' where source <> 'router';
  update events set body = json_set(body, '$.source', 'user')
    where json_extract(body, '$.type') in ('user_message', 'mode', 'task_created')
      and json_extract(body, '$.source') not in ('router', 'user');
  update routers set queue = (
    select json_group_array(case when json_extract(q.value, '$.kind') = 'notice' then json(q.value) else json_set(q.value, '$.kind', 'user') end)
    from json_each(routers.queue) q
  ) where queue <> '[]';
  `,
  // Thread groups and manual order: the groups the user made (so an empty one stays, and they can be put in order; a
  // thread's group stays its name), and a thread's place in its list (null: never placed).
  `
  create table thread_groups (name text primary key, position integer not null);
  alter table threads add column position integer;
  insert into thread_groups (name, position)
    select g, row_number() over (order by g collate nocase) - 1 from (select distinct "group" as g from threads where "group" is not null);
  `,
  // Files a task shared (the share_file tool): the unguessable id in the link, the runner's own id for the file, and when
  // the link stops working. The file itself stays on its machine.
  `
  create table shared_files (
    id text primary key,
    task_id text not null,
    thread_id text not null,
    machine text not null,
    project text not null,
    runner_id text not null,
    name text not null,
    mime text not null,
    size integer not null,
    created_at text not null,
    expires_at text not null
  );
  create index shared_files_task on shared_files(task_id);
  create index shared_files_thread on shared_files(thread_id);
  `,
  // Imported sessions (the Import screen): where the task came from (JSON ImportedFrom), and the history a Codex session
  // gives Claude with the first message (then cleared).
  `
  alter table tasks add column imported_from text;
  alter table tasks add column import_context text;
  `,
  // Who made a thread: null for the user (the web app), 'script' for a REST call without the web app's client header.
  `
  alter table threads add column started_by text;
  `,
  // Which CLI runs a task: claude (every task before), or codex (GPT through the Codex CLI).
  `
  alter table tasks add column agent text not null default 'claude';
  `,
  // The user's own word on a thread's work (issue #11): active, parked or done, and a parked thread's note (its next
  // step and the day to look at it again, YYYY-MM-DD). Additions only, with defaults.
  `
  alter table threads add column work_status text not null default 'active';
  alter table threads add column next_step text;
  alter table threads add column review_on text;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec('pragma journal_mode = wal');
  db.exec('pragma foreign_keys = on');
  db.exec('pragma busy_timeout = 5000');
  const { user_version: version } = db.prepare('pragma user_version').get() as { user_version: number };
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec('begin');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`pragma user_version = ${v + 1}`);
      db.exec('commit');
    } catch (e) {
      db.exec('rollback');
      throw e;
    }
  }
  return db;
}
