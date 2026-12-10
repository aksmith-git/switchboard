import { describe, expect, it } from 'vitest';
import { parseMessage } from '../src/router/prefix.ts';

const machines = ['pc', 'mac'];

describe('parseMessage', () => {
  it('sends a message without a prefix to the router', () => {
    expect(parseMessage('  fix the tests  ', machines)).toEqual({ target: 'router', text: 'fix the tests' });
  });

  it('sends @pc and @mac messages to that machine', () => {
    expect(parseMessage('@pc run the build', machines)).toEqual({ target: 'machine', machine: 'pc', bypass: false, project: null, text: 'run the build' });
    expect(parseMessage('@MAC\npull and test', machines)).toEqual({ target: 'machine', machine: 'mac', bypass: false, project: null, text: 'pull and test' });
  });

  it('reads ! after the prefix as Bypass', () => {
    expect(parseMessage('@pc! clean up', machines)).toEqual({ target: 'machine', machine: 'pc', bypass: true, project: null, text: 'clean up' });
  });

  it('leaves unknown names, mid-text mentions and glued words to the router', () => {
    expect(parseMessage('@nas back up', machines)).toEqual({ target: 'router', text: '@nas back up' });
    expect(parseMessage('ask @pc later', machines)).toEqual({ target: 'router', text: 'ask @pc later' });
    expect(parseMessage('@pcs hello', machines)).toEqual({ target: 'router', text: '@pcs hello' });
  });

  it('refuses a prefix with nothing after it', () => {
    expect(() => parseMessage('@pc!', machines)).toThrow(expect.objectContaining({ status: 400, code: 'bad_request' }));
    expect(() => parseMessage('@pc/demo  ', machines)).toThrow(expect.objectContaining({ status: 400, message: 'write a message after @pc/demo' }));
    // A message with attachments may be only the prefix.
    expect(parseMessage('@pc/demo', machines, true)).toEqual({ target: 'machine', machine: 'pc', bypass: false, project: 'demo', text: '' });
  });

  it('reads @pc/<project> and @pc!/<project>, lower-casing the project', () => {
    expect(parseMessage('@pc/my-app-web fix the totals', machines))
      .toEqual({ target: 'machine', machine: 'pc', bypass: false, project: 'my-app-web', text: 'fix the totals' });
    expect(parseMessage('@Mac!/IOS-App\nship it', machines))
      .toEqual({ target: 'machine', machine: 'mac', bypass: true, project: 'ios-app', text: 'ship it' });
  });

  it('refuses a project that cannot be a project name', () => {
    for (const text of ['@pc/../etc go', '@pc/My.App go', '@pc/ go', '@pc/a_b go', `@pc/${'a'.repeat(65)} go`]) {
      expect(() => parseMessage(text, machines), text).toThrow(expect.objectContaining({ status: 400, code: 'unknown_project' }));
    }
  });

  it('leaves @<unknown>/<project> and a glued ! after the project to the router', () => {
    expect(parseMessage('@nas/demo back up', machines)).toEqual({ target: 'router', text: '@nas/demo back up' });
    expect(() => parseMessage('@pc/demo! go', machines)).toThrow(expect.objectContaining({ code: 'unknown_project' }));
  });
});
