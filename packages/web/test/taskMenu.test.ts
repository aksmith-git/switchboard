import { describe, expect, it } from 'vitest';
import type { MachineStatus, StoredEvent, TaskEventBody } from '@switchboard/protocol';
import { ApiError } from '../src/api.ts';
import {
  browserOs, choiceLabel, deleteFailure, DELETING_TEXT, EFFORTS, inlineCode, MODELS, opensLocally, projectPath, resumable, threadBusy,
  threadLink, transcriptMarkdown, vscodeUrl,
} from '../src/taskMenu.ts';

const ev = (seq: number, body: TaskEventBody): StoredEvent<TaskEventBody> => ({ seq, at: '2026-12-09T00:00:00.000Z', body });

describe('model and effort choices', () => {
  it('offers the default first, then the aliases and levels', () => {
    expect(MODELS.map(([v]) => v)).toEqual([null, 'fable', 'opus', 'sonnet', 'haiku']);
    expect(EFFORTS.map(([v]) => v)).toEqual([null, 'low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('labels a value, and shows an unknown one as it is', () => {
    expect(choiceLabel(MODELS, null)).toBe('Default');
    expect(choiceLabel(MODELS, undefined)).toBe('Default');
    expect(choiceLabel(MODELS, 'sonnet')).toBe('Sonnet');
    expect(choiceLabel(MODELS, 'claude-sonnet-9')).toBe('claude-sonnet-9');
    expect(choiceLabel(EFFORTS, 'xhigh')).toBe('Extra high');
  });
});

describe('Resume', () => {
  it('applies to resting tasks with a session', () => {
    for (const state of ['asleep', 'stopped', 'interrupted', 'failed', 'expired'] as const) expect(resumable({ state, sessionId: 's' })).toBe(true);
    for (const state of ['queued', 'held', 'starting', 'working', 'waiting', 'idle', 'paused'] as const) expect(resumable({ state, sessionId: 's' })).toBe(false);
    expect(resumable({ state: 'stopped', sessionId: null })).toBe(false);
  });
});

describe('the transcript as markdown', () => {
  const task = { title: 'Fix the tests', machine: 'pc', project: 'demo', model: 'sonnet' };

  it('gives the title, where it ran, messages, replies and one line per tool call', () => {
    const md = transcriptMarkdown(task, [
      ev(1, { type: 'user_message', text: 'Run the tests', source: 'user' }),
      ev(2, { type: 'assistant_text', text: 'Running them now.' }),
      ev(3, { type: 'tool_use', toolUseId: 't1', name: 'Bash', summary: 'Bash: npm test', input: {} }),
      ev(4, { type: 'tool_result', toolUseId: 't1', isError: true, text: 'boom' }),
      ev(5, { type: 'tool_use', toolUseId: 't2', name: 'Read', summary: 'Read: src/a.ts', input: {} }),
      ev(6, { type: 'tool_result', toolUseId: 't2', isError: false, text: 'long output' }),
      ev(7, { type: 'assistant_text', text: 'One test **failed**.' }),
      ev(8, { type: 'turn_done', result: 'One test failed.', isError: false, costUsd: 0.01, durationMs: 2000 }),
      ev(9, { type: 'user_message', text: 'Fix it', source: 'router' }),
      ev(10, { type: 'state', state: 'stopped', detail: null }),
    ]);
    expect(md).toBe([
      '# Fix the tests', '', 'pc · demo · sonnet', '',
      '## You', '', 'Run the tests', '',
      '## Claude', '', 'Running them now.', '',
      '- **Bash** `npm test` (failed)',
      '- **Read** `src/a.ts`', '',
      'One test **failed**.', '',
      '## The router', '', 'Fix it', '',
      '_Stopped_', '',
    ].join('\n'));
    expect(md).not.toContain('long output');
  });

  it('marks questions with their answers, failed turns and blocked calls', () => {
    const approval = {
      id: 'a', taskId: 't', threadId: 'h', requestId: 'r', kind: 'permission' as const, toolName: 'Bash', input: {}, summary: 'Run rm -rf dist',
      reason: null, state: 'pending' as const, note: null, createdAt: '', decidedAt: null,
    };
    const md = transcriptMarkdown({ ...task, model: null }, [
      ev(1, { type: 'approval_requested', approval }),
      ev(2, { type: 'approval_decided', approvalId: 'a', state: 'denied', note: 'not now' }),
      ev(3, { type: 'auto_blocked', toolName: 'Bash', toolUseId: null, summary: 'curl x', input: {} }),
      ev(4, { type: 'turn_done', result: 'Limit reached', isError: true, costUsd: 0, durationMs: null }),
    ]);
    expect(md).toBe(['# Fix the tests', '', 'pc · demo', '', '> Run rm -rf dist: denied (not now)', '', '> Blocked in Auto: curl x', '',
      '_Turn failed: Limit reached_', ''].join('\n'));
  });

  it('names messages another task or a script sent', () => {
    const md = transcriptMarkdown(task, [
      ev(1, { type: 'user_message', text: 'Child work', source: 'task' }),
      ev(2, { type: 'user_message', text: 'Nightly', source: 'script' }),
    ]);
    expect(md).toContain('## A task\n\nChild work');
    expect(md).toContain('## A script\n\nNightly');
  });

  it('fences code that holds backticks', () => {
    expect(inlineCode('npm test')).toBe('`npm test`');
    expect(inlineCode('echo `date`')).toBe('`` echo `date` ``');
    expect(inlineCode('a``b')).toBe('```a``b```');
  });
});

describe('Open folder in VS Code', () => {
  it('links Windows and Mac folders', () => {
    expect(vscodeUrl('C:\\code\\_work\\api-server')).toBe('vscode://file/C:/code/_work/api-server');
    expect(vscodeUrl('/Users/user/code')).toBe('vscode://file/Users/user/code');
    expect(vscodeUrl('D:\\code\\My.App - Web')).toBe('vscode://file/D:/code/My.App%20-%20Web');
  });

  it('encodes each folder name, so # ? % and spaces stay part of the path; the drive colon stays', () => {
    expect(vscodeUrl('C:\\dev\\C# tools')).toBe('vscode://file/C:/dev/C%23%20tools');
    expect(vscodeUrl('C:\\dev\\what?')).toBe('vscode://file/C:/dev/what%3F');
    expect(vscodeUrl('/Users/user/100% done')).toBe('vscode://file/Users/user/100%25%20done');
    expect(vscodeUrl('/Users/user/a#b?c=d')).toBe('vscode://file/Users/user/a%23b%3Fc%3Dd');
    expect(new URL(vscodeUrl('C:\\dev\\C# tools')).hash).toBe('');
  });

  it('knows Windows and a Mac from the user agent, never phones or iPads', () => {
    expect(browserOs('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')).toBe('win32');
    expect(browserOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15')).toBe('darwin');
    expect(browserOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 5)).toBeNull();
    expect(browserOs('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15')).toBeNull();
    expect(browserOs('Mozilla/5.0 (X11; Linux x86_64)')).toBeNull();
  });

  it('offers it for a machine on the same OS as the browser, whatever the machine is called', () => {
    const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
    expect(opensLocally({ os: 'win32' }, windows)).toBe(true);
    expect(opensLocally({ os: 'darwin' }, mac)).toBe(true);
    expect(opensLocally({ os: 'darwin' }, windows)).toBe(false);
    expect(opensLocally({ os: 'win32' }, mac)).toBe(false);
    expect(opensLocally({ os: 'darwin' }, mac, 5)).toBe(false);
    expect(opensLocally({ os: 'linux' }, 'Mozilla/5.0 (X11; Linux x86_64)')).toBe(false);
    expect(opensLocally({ os: null }, windows)).toBe(false);
    expect(opensLocally(undefined, windows)).toBe(false);
  });

  it("finds the project's folder in its machine's projectDetails", () => {
    const pc: Pick<MachineStatus, 'projectDetails'> = {
      projectDetails: [{ name: 'demo', path: 'C:\\dev\\demo', root: 'c' }, { name: 'site', path: '', root: null }],
    };
    expect(projectPath(pc, 'demo')).toBe('C:\\dev\\demo');
    expect(projectPath(pc, 'other')).toBeNull();
    expect(projectPath(pc, 'site')).toBeNull();
    expect(projectPath(undefined, 'demo')).toBeNull();
  });
});

describe('Copy link', () => {
  it("is the thread's router tab", () => {
    expect(threadLink('https://sb.example', 'abc')).toBe('https://sb.example/thread/abc/router');
  });
});

describe('Delete', () => {
  it('offers Stop all for a busy thread, says so when a delete is already under way, and shows other errors', () => {
    expect(deleteFailure(new ApiError(409, 'conflict', 'busy'), false)).toBe('busy');
    expect(deleteFailure(new ApiError(409, 'deleting', 'x'), false)).toBe('deleting');
    expect(deleteFailure(new ApiError(409, 'deleting', 'x'), true)).toBe('deleting');
    // After Stop all, a conflict (a task still starting) is an error to show, not the same dialog again.
    expect(deleteFailure(new ApiError(409, 'conflict', 'still starting'), true)).toBe('error');
    expect(deleteFailure(new ApiError(409, 'offline', 'away'), false)).toBe('error');
    expect(deleteFailure(new Error('network'), false)).toBe('error');
    expect(DELETING_TEXT).toBe('This thread is already being deleted');
  });

  it('knows a busy thread as the coordinator does: a task starting, working or waiting, or the router at work', () => {
    const idle = { id: 'a', routerState: 'idle' as const };
    expect(threadBusy(idle, [])).toBe(false);
    expect(threadBusy(idle, [{ threadId: 'a', state: 'idle' }, { threadId: 'a', state: 'stopped' }, { threadId: 'b', state: 'working' }])).toBe(false);
    for (const state of ['starting', 'working', 'waiting'] as const) expect(threadBusy(idle, [{ threadId: 'a', state }])).toBe(true);
    expect(threadBusy({ id: 'a', routerState: 'working' }, [])).toBe(true);
    expect(threadBusy({ id: 'a', routerState: 'starting' }, [])).toBe(true);
    expect(threadBusy({ id: 'a', routerState: 'asleep' }, [])).toBe(false);
  });
});
