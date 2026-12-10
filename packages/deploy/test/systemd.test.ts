import { describe, expect, it } from 'vitest';
import { switchboardUnits, systemdUnit } from '../src/systemd.ts';

describe('systemdUnit', () => {
  it('writes a user service that restarts on exit and starts with the user session', () => {
    const text = systemdUnit({ description: 'Job', node: '/usr/bin/node', script: '/home/sam/app/main.ts', workingDirectory: '/home/sam', env: { PATH: '/usr/bin:/bin' } });
    expect(text).toContain('ExecStart="/usr/bin/node" "/home/sam/app/main.ts"');
    expect(text).toContain('WorkingDirectory=/home/sam');
    expect(text).toContain('Environment="PATH=/usr/bin:/bin"');
    expect(text).toContain('Restart=always');
    expect(text).toContain('WantedBy=default.target');
  });

  it('escapes quotes, backslashes and % in values', () => {
    const text = systemdUnit({ description: 'J', node: '/n', script: '/a "b"\\c%d', workingDirectory: '/h', env: {} });
    expect(text).toContain('ExecStart="/n" "/a \\"b\\"\\\\c%%d"');
  });
});

describe('switchboardUnits', () => {
  it('runs the coordinator and the runner on the hub, and only the runner on other machines', () => {
    const hub = switchboardUnits({ home: '/home/sam', node: '/usr/bin/node', root: '/home/sam/switchboard', env: {} });
    expect(hub.map(u => u.name)).toEqual(['switchboard-coordinator.service', 'switchboard-runner.service']);
    expect(hub[1].file).toBe('/home/sam/.config/systemd/user/switchboard-runner.service');
    expect(hub[1].text).toContain('"/home/sam/switchboard/packages/runner/src/main.ts"');
    const machine = switchboardUnits({ home: '/home/sam', node: '/usr/bin/node', root: '/r', env: {}, roles: ['runner'] });
    expect(machine.map(u => u.name)).toEqual(['switchboard-runner.service']);
  });
});
