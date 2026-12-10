import { describe, expect, it } from 'vitest';
import { agentPath, checkLabelPrefix, launchAgentPlist, switchboardAgents } from '../src/launchd.ts';

describe('launchAgentPlist', () => {
  it('writes a LaunchAgent that starts at login, is kept alive and logs to a file', () => {
    const xml = launchAgentPlist({
      label: 'com.example.job', programArguments: ['/opt/homebrew/bin/node', '/Users/a/app/main.ts'],
      workingDirectory: '/Users/a', logFile: '/Users/a/Library/Logs/job.log', env: { PATH: '/usr/bin:/bin' },
    });
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<!DOCTYPE plist/);
    expect(xml).toContain('<key>Label</key><string>com.example.job</string>');
    expect(xml).toContain('<array><string>/opt/homebrew/bin/node</string><string>/Users/a/app/main.ts</string></array>');
    expect(xml).toContain('<key>RunAtLoad</key><true/>');
    expect(xml).toContain('<key>KeepAlive</key><true/>');
    expect(xml).toContain('<key>ThrottleInterval</key><integer>10</integer>');
    expect(xml).toContain('<key>ProcessType</key><string>Standard</string>');
    expect(xml).toContain('<key>StandardOutPath</key><string>/Users/a/Library/Logs/job.log</string>');
    expect(xml).toContain('<key>StandardErrorPath</key><string>/Users/a/Library/Logs/job.log</string>');
    expect(xml).toContain('<key>EnvironmentVariables</key><dict><key>PATH</key><string>/usr/bin:/bin</string></dict>');
  });

  it('escapes XML in every string', () => {
    const xml = launchAgentPlist({ label: 'a&b', programArguments: ['<x>'], workingDirectory: '/"q"', logFile: "/it's", env: {} });
    expect(xml).toContain('<string>a&amp;b</string>');
    expect(xml).toContain('<string>&lt;x&gt;</string>');
    expect(xml).toContain('<string>/&quot;q&quot;</string>');
    expect(xml).toContain('<string>/it&apos;s</string>');
  });
});

describe('switchboardAgents', () => {
  it('runs the coordinator and the runner from the current release with Node, from the home folder', () => {
    const agents = switchboardAgents({ home: '/Users/a', node: '/opt/homebrew/bin/node', env: { PATH: '/p' } });
    expect(agents.map(a => a.label)).toEqual(['dev.switchboard.coordinator', 'dev.switchboard.runner']);
    expect(agents[0].file).toBe('/Users/a/Library/LaunchAgents/dev.switchboard.coordinator.plist');
    expect(agents[0].plist).toContain('<string>/opt/homebrew/bin/node</string><string>/Users/a/Switchboard/current/packages/coordinator/src/main.ts</string>');
    expect(agents[1].plist).toContain('<string>/Users/a/Switchboard/current/packages/runner/src/main.ts</string>');
    expect(agents[1].plist).toContain('<key>WorkingDirectory</key><string>/Users/a</string>');
    expect(agents[1].plist).toContain('<key>StandardOutPath</key><string>/Users/a/Library/Logs/Switchboard/runner.log</string>');
  });
});

describe('switchboardAgents options', () => {
  it('takes another label prefix (an existing install keeps its own), a root and the roles of a machine', () => {
    const agents = switchboardAgents({
      home: '/Users/a', node: '/n', env: {}, labelPrefix: 'com.example.switchboard', root: '/Users/a/code/switchboard', roles: ['runner'],
    });
    expect(agents.map(a => a.label)).toEqual(['com.example.switchboard.runner']);
    expect(agents[0].plist).toContain('<string>/Users/a/code/switchboard/packages/runner/src/main.ts</string>');
  });

  it('refuses a label prefix launchd would not take', () => {
    expect(() => switchboardAgents({ home: '/h', node: '/n', env: {}, labelPrefix: 'bad prefix' })).toThrow(/label prefix/);
    expect(checkLabelPrefix('com.example.sb')).toBe('com.example.sb');
  });
});

describe('agentPath', () => {
  it('keeps the login shell PATH and adds what Claude and Node need, without repeats', () => {
    expect(agentPath('/Users/a/.cargo/bin:/usr/bin:/bin', '/Users/a')).toBe(
      '/Users/a/.cargo/bin:/usr/bin:/bin:/Users/a/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/sbin:/sbin');
    expect(agentPath('', '/Users/a')).toBe('/Users/a/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin');
  });
});
