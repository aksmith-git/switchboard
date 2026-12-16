import { describe, expect, it } from 'vitest';
import {
  completeProject, gptFor, inlineProjectQuery, joinPrefix, messageFor, orList, routerPlaceholder, sendsOnKey, splitPrefix, toggleBypass, toggleMachine, withTarget,
} from '../src/composer.ts';

const machines = ['pc', 'mac'];
const key = (k: string, extra: Partial<{ shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; isComposing: boolean }> = {}) =>
  ({ key: k, shiftKey: false, ctrlKey: false, metaKey: false, isComposing: false, ...extra });

describe('composer prefixes', () => {
  it('reads a known machine prefix and leaves anything else as text', () => {
    expect(splitPrefix('@pc! deploy it', machines)).toEqual({ prefix: { machine: 'pc', bypass: true, project: null }, body: 'deploy it' });
    expect(splitPrefix('@PC run', machines).prefix).toEqual({ machine: 'pc', bypass: false, project: null });
    expect(splitPrefix('@someone hi', machines)).toEqual({ prefix: { machine: null, bypass: false, project: null }, body: '@someone hi' });
    expect(splitPrefix('email@pc x', machines).prefix.machine).toBeNull();
  });

  it('names the machines in the placeholder in the order it is given', () => {
    expect(routerPlaceholder(['mac', 'pc'])).toBe('Ask the router, or start with @mac or @pc');
    expect(routerPlaceholder(['mac'])).toBe('Ask the router, or start with @mac');
    expect(routerPlaceholder(['a', 'b', 'c'])).toBe('Ask the router, or start with @a, @b or @c');
    expect(routerPlaceholder([])).toBe('Ask the router');
    expect(orList([1, 2])).toEqual([1, ' or ', 2]);
  });

  it('writes the prefix back in the coordinator\'s form', () => {
    expect(joinPrefix({ machine: 'mac', bypass: true }, 'build')).toBe('@mac! build');
    expect(joinPrefix({ machine: null, bypass: true }, 'build')).toBe('build');
  });

  it('switches machines with the chips, and clears the prefix on a second tap', () => {
    expect(toggleMachine('fix it', machines, 'pc')).toBe('@pc fix it');
    expect(toggleMachine('@pc! fix it', machines, 'mac')).toBe('@mac! fix it');
    expect(toggleMachine('@pc! fix it', machines, 'pc')).toBe('fix it');
  });

  it('toggles Bypass only on a message with a machine', () => {
    expect(toggleBypass('@pc fix it', machines)).toBe('@pc! fix it');
    expect(toggleBypass('@pc! fix it', machines)).toBe('@pc fix it');
    expect(toggleBypass('fix it', machines)).toBe('fix it');
    expect(toggleBypass('@pc/demo fix it', machines)).toBe('@pc!/demo fix it');
  });
});

describe('composer projects (@pc/<project>)', () => {
  it('reads a project after the machine, with or without Bypass', () => {
    expect(splitPrefix('@pc/plum-line-app fix it', machines)).toEqual({ prefix: { machine: 'pc', bypass: false, project: 'plum-line-app' }, body: 'fix it' });
    expect(splitPrefix('@PC!/Demo go', machines).prefix).toEqual({ machine: 'pc', bypass: true, project: 'demo' });
    expect(splitPrefix('@pc/ go', machines).prefix.machine).toBeNull();
    expect(joinPrefix({ machine: 'mac', bypass: true, project: 'ios' }, 'build')).toBe('@mac!/ios build');
  });

  it('sets the target from the picker: a project, the router choosing, or no machine; Bypass stays', () => {
    expect(withTarget('fix it', machines, 'pc', 'demo')).toBe('@pc/demo fix it');
    expect(withTarget('@pc!/demo fix it', machines, 'mac', 'ios')).toBe('@mac!/ios fix it');
    expect(withTarget('@pc/demo fix it', machines, 'pc', null)).toBe('@pc fix it');
    expect(withTarget('@pc!/demo fix it', machines, null, null)).toBe('fix it');
    expect(toggleMachine('@pc/demo fix it', machines, 'pc')).toBe('fix it');
  });

  it('sends a picked project in the body and keeps @pc in the text', () => {
    expect(messageFor('@pc/demo fix it', machines)).toEqual({ text: '@pc fix it', project: 'demo' });
    expect(messageFor('@pc!/demo fix it', machines)).toEqual({ text: '@pc! fix it', project: 'demo' });
    expect(messageFor('@pc fix it', machines)).toEqual({ text: '@pc fix it' });
    expect(messageFor('just ask', machines)).toEqual({ text: 'just ask' });
  });

  it('offers the inline list while only "@pc/<letters>" is typed, and completes it', () => {
    expect(inlineProjectQuery('@pc/', machines)).toEqual({ machine: 'pc', query: '' });
    expect(inlineProjectQuery('@pc!/Pl', machines)).toEqual({ machine: 'pc', query: 'pl' });
    expect(inlineProjectQuery('@pc/demo fix', machines)).toBeNull();
    expect(inlineProjectQuery('@nas/x', machines)).toBeNull();
    expect(completeProject('@pc!/pl', machines, 'plum-line-app')).toBe('@pc!/plum-line-app ');
    expect(completeProject('@pc/', machines, 'demo')).toBe('@pc/demo ');
    expect(completeProject('hello', machines, 'demo')).toBe('hello');
  });
});

describe('composer keys', () => {
  it('sends on Enter with a keyboard, makes a new line with Shift+Enter', () => {
    expect(sendsOnKey(key('Enter'), true)).toBe(true);
    expect(sendsOnKey(key('Enter', { shiftKey: true }), true)).toBe(false);
    expect(sendsOnKey(key('a'), true)).toBe(false);
  });

  it('makes a new line on Enter on a touch screen alone; Ctrl/Cmd+Enter always sends; never mid-composition', () => {
    expect(sendsOnKey(key('Enter'), false)).toBe(false);
    expect(sendsOnKey(key('Enter', { metaKey: true }), false)).toBe(true);
    expect(sendsOnKey(key('Enter', { isComposing: true }), true)).toBe(false);
  });
});

describe('the AI chip: GPT where the machine can run it', () => {
  it("follows the machine's GPT status, and offers no GPT without one", () => {
    expect(gptFor({ name: 'pc', gpt: { ready: true, problem: null } })).toEqual({ ready: true, problem: null });
    const out = { ready: false, problem: 'Codex is signed out on the mac: run `codex login` there (with ChatGPT), then try again.' };
    expect(gptFor({ name: 'mac', gpt: out })).toBe(out);
    expect(gptFor({ name: 'pc' })).toMatchObject({ ready: false, problem: expect.stringContaining('older Switchboard') });
    expect(gptFor(undefined)).toEqual({ ready: false, problem: 'Pick a machine first.' });
  });
});
