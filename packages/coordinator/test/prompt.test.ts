import { describe, expect, it } from 'vitest';
import type { MachineStatus } from '@switchboard/protocol';
import { makeOwner } from '../src/owner.ts';
import { buildRouterPrompt } from '../src/router/prompt.ts';
import { routerInstructions } from '../src/router/tools.ts';
import { taskInstructions } from '../src/tasks/tools.ts';

const machine = (name: string, state: MachineStatus['state'], projects: string[], os: string | null = null): MachineStatus => ({
  name, state, detail: null, hostname: null, os, runnerVersion: null, claudeVersion: null, projects, busy: 0,
  routerCapable: false, lastSeen: null, projectDetails: projects.map(p => ({ name: p, path: '', root: null })), stats: null,
});

describe('buildRouterPrompt', () => {
  const machines = [machine('pc', 'online', ['my-app', 'api-server'], 'win32'), machine('mac', 'needs_login', [])];
  const prompt = buildRouterPrompt({ machines, maxAutoHandoffs: 5, maxTasksPerMachine: 4 });

  it('lists the machines with their state and projects', () => {
    expect(prompt).toContain('- pc (online, win32): my-app, api-server');
    expect(prompt).toContain('- mac (needs login): no projects');
  });

  it('states the prefix rules and the limits', () => {
    expect(prompt).toContain('Messages that start with @pc or @mac go straight to that machine');
    expect(prompt).toContain('At most 5 task starts, handoffs or resumed sessions per message from the user');
    expect(prompt).toContain('Each machine runs at most 4 tasks at once');
  });

  it('tells the router to ask about ambiguous projects and not to dodge the usage limit', () => {
    expect(prompt).toContain('If a project exists on more than one machine, or on none, ask the user');
    expect(prompt).toContain('do not move the work to another machine');
  });

  it('calls the user "the user" by default, capitalised at the start of a sentence', () => {
    expect(prompt).toContain('the app the user uses on their phone');
    expect(prompt).toContain('The user reads your replies on a phone');
  });

  it('names the owner from the config', () => {
    const named = buildRouterPrompt({ machines, maxAutoHandoffs: 5, maxTasksPerMachine: 4, owner: makeOwner('Sam') });
    expect(named).toContain('the app Sam uses on their phone');
    expect(named).toContain('Sam reads your replies');
    expect(named).toContain('do not move the work to another machine unless Sam asks');
    expect(named).not.toMatch(/the user/i);
  });
});

describe('buildRouterPrompt: brevity and asking the task', () => {
  const machines = [machine('pc', 'online', ['my-app'], 'win32')];
  const prompt = buildRouterPrompt({ machines, maxAutoHandoffs: 5, maxTasksPerMachine: 4, owner: makeOwner('Sam') });

  it('asks for short replies: a few plain sentences, no long lists, no repeated task output', () => {
    expect(prompt).toContain('## How to reply');
    expect(prompt).toContain('1 to 4 short sentences of plain language');
    expect(prompt).toContain('No long bullet lists');
    expect(prompt).toContain("Never repeat or rewrite a task's report");
    expect(prompt).toContain('the one thing Sam must decide or do next');
  });

  it('asks for decisions as short dot points: bold question, one consequence, a recommendation, no recap', () => {
    expect(prompt).toContain('When you need something from Sam (a decision, an approval or information)');
    expect(prompt).toContain('short dot points\n  of only what you need, one per decision');
    expect(prompt).toContain('the question in bold, the one consequence that matters, and your\n  recommendation');
    expect(prompt).toContain('at most one closing line on what needs nothing from Sam yet');
    expect(prompt).toContain('No recap of findings.');
  });

  it('offers long detail instead of dumping it', () => {
    expect(prompt).toContain('Offer long detail instead of dumping it');
    expect(prompt).toContain('Want the details?');
  });

  it('sends questions a task would know to that task first, resuming it if stopped, then answers briefly', () => {
    expect(prompt).toContain('## Ask the task that knows');
    expect(prompt).toContain('do not answer from your own knowledge');
    expect(prompt).toContain('check list_tasks');
    expect(prompt).toContain('task_status or task_result');
    expect(prompt).toContain('message_task');
    expect(prompt).toContain('message_task resumes it');
    expect(prompt).toContain('then answer Sam briefly');
  });

  it('limits answering alone to routing, machines, projects and trivia, and offers a task when none has the context', () => {
    expect(prompt).toContain('only for questions about routing, machines and projects (use the app index)');
    expect(prompt).toContain('If no task in this thread has the context, say so');
    expect(prompt).toContain('offer to start one');
  });

  it('tells the router to share files with its own tool, and to ask a task for what it cannot reach', () => {
    expect(prompt).toContain('## Files and links');
    expect(prompt).toContain('share_file');
    expect(prompt).toContain('do not say you cannot send files');
    expect(prompt).toContain('call share_file');
    expect(prompt).toContain('yourself');
    expect(prompt).toContain('ask a task on that machine');
    expect(prompt).toContain('~/.switchboard/share');
    expect(prompt).toContain('%USERPROFILE%\\.switchboard\\share');
    expect(prompt.indexOf('## Files and links')).toBeLessThan(prompt.indexOf('## Rules'));
  });

  it('keeps the new sections generic: no names or paths beyond the configured owner', () => {
    const generic = buildRouterPrompt({ machines, maxAutoHandoffs: 5, maxTasksPerMachine: 4 });
    expect(generic).toContain('The user reads your replies on a phone');
    expect(generic).not.toMatch(/\/Users\/|C:\\/);
  });

  it('puts the reply guidance before the machines and the task guidance before the rules', () => {
    expect(prompt.indexOf('## How to reply')).toBeLessThan(prompt.indexOf('## Machines and projects'));
    expect(prompt.indexOf('## Ask the task that knows')).toBeLessThan(prompt.indexOf('## Rules'));
  });
});

describe('makeOwner', () => {
  it('falls back to "the user" for a missing or blank name', () => {
    expect(makeOwner(null)).toEqual({ name: 'the user', Name: 'The user' });
    expect(makeOwner('  ')).toEqual({ name: 'the user', Name: 'The user' });
    expect(makeOwner(' Sam ')).toEqual({ name: 'Sam', Name: 'Sam' });
  });
});

describe('MCP server instructions', () => {
  it('name the owner', () => {
    expect(routerInstructions()).toContain("on the user's machines");
    expect(routerInstructions(makeOwner('Sam'))).toContain("on Sam's machines");
    expect(taskInstructions(makeOwner('Sam'))).toContain('only when Sam asks for it');
    expect(taskInstructions(makeOwner('Sam'))).toContain('Offer it without being asked');
    expect(taskInstructions(makeOwner('Sam'))).toContain('whenever Sam');
  });
});
