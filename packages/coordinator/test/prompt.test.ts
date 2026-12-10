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
    expect(named).toContain("all machines share Sam's");
    expect(named).not.toMatch(/the user/i);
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
  });
});
