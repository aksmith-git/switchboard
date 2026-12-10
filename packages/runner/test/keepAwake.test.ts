import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { KeepAwake, type SpawnFn } from '../src/keepAwake.ts';

/** A spawn that records its calls and returns children that can be killed. */
function fakeSpawn() {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  const children: Array<EventEmitter & { killed: boolean }> = [];
  const spawn: SpawnFn = (command, args) => {
    calls.push({ command, args });
    const child = Object.assign(new EventEmitter(), {
      killed: false,
      kill() { child.killed = true; child.emit('exit', null, 'SIGTERM'); return true; },
    });
    children.push(child);
    return child;
  };
  return { spawn, calls, children };
}

describe('KeepAwake', () => {
  it('holds caffeinate -i while any process runs on macOS, tied to the runner pid', () => {
    const f = fakeSpawn();
    const awake = new KeepAwake({ platform: 'darwin', spawn: f.spawn, pid: 4242 });
    awake.update(1);
    awake.update(2);
    expect(f.calls).toEqual([{ command: '/usr/bin/caffeinate', args: ['-i', '-w', '4242'] }]);
    expect(awake.holding).toBe(true);
    awake.update(0);
    expect(f.children[0].killed).toBe(true);
    expect(awake.holding).toBe(false);
  });

  it('starts it again for the next busy spell, and again if caffeinate dies on its own', () => {
    const f = fakeSpawn();
    const awake = new KeepAwake({ platform: 'darwin', spawn: f.spawn, pid: 1 });
    awake.update(1);
    awake.update(0);
    awake.update(1);
    expect(f.calls).toHaveLength(2);
    f.children[1].emit('exit', 1, null);
    expect(awake.holding).toBe(false);
    awake.update(1);
    expect(f.calls).toHaveLength(3);
  });

  it('does nothing on Windows', () => {
    const f = fakeSpawn();
    const awake = new KeepAwake({ platform: 'win32', spawn: f.spawn, pid: 1 });
    awake.update(3);
    expect(f.calls).toEqual([]);
    expect(awake.holding).toBe(false);
  });
});
