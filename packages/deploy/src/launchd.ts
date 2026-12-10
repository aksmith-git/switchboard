// The LaunchAgents of a Mac (spec section 12): on the hub the coordinator and the runner, on any other Mac just the
// runner. Started at login, restarted if they exit, run with Homebrew's Node from the home folder (so no release folder
// is held open), logging to ~/Library/Logs/Switchboard. They run from `root`: on a hub that deploys releases, the
// current release (~/Switchboard/current, a symlink scripts/mac/install-release.sh moves); otherwise a clone of the
// repo. Their labels are <prefix>.coordinator and <prefix>.runner, the prefix being DEFAULT_LABEL_PREFIX unless the
// install chose another (kept in ~/Switchboard/label-prefix). Pure (launchd.test.ts); scripts/mac/install-agents.ts and
// scripts/setup.ts write and load them.

export interface AgentInput {
  label: string;
  programArguments: string[];
  workingDirectory: string;
  logFile: string;
  env: Record<string, string>;
}

export interface Agent {
  label: string;
  file: string;
  plist: string;
}

export const DEFAULT_LABEL_PREFIX = 'dev.switchboard';

/** A launchd label prefix: reverse-DNS style, letters, digits, dots, dashes and underscores. */
export function checkLabelPrefix(prefix: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(prefix) || prefix.endsWith('.')) throw new Error(`bad launchd label prefix "${prefix}"`);
  return prefix;
}

const xml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const str = (s: string): string => `<string>${xml(s)}</string>`;

export function launchAgentPlist(a: AgentInput): string {
  const env = Object.entries(a.env).map(([k, v]) => `<key>${xml(k)}</key>${str(v)}`).join('');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key>${str(a.label)}`,
    `  <key>ProgramArguments</key><array>${a.programArguments.map(str).join('')}</array>`,
    `  <key>WorkingDirectory</key>${str(a.workingDirectory)}`,
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    '  <key>ThrottleInterval</key><integer>10</integer>',
    '  <key>ProcessType</key><string>Standard</string>',
    `  <key>StandardOutPath</key>${str(a.logFile)}`,
    `  <key>StandardErrorPath</key>${str(a.logFile)}`,
    `  <key>EnvironmentVariables</key><dict>${env}</dict>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export type Role = 'coordinator' | 'runner';

export function switchboardAgents(o: {
  home: string; node: string; env: Record<string, string>;
  /** Default <home>/Switchboard/current. */
  root?: string;
  /** Default DEFAULT_LABEL_PREFIX. */
  labelPrefix?: string;
  /** Default both (a hub); a machine that is not the hub runs only the runner. */
  roles?: Role[];
}): Agent[] {
  const root = o.root ?? `${o.home}/Switchboard/current`;
  const prefix = checkLabelPrefix(o.labelPrefix ?? DEFAULT_LABEL_PREFIX);
  return (o.roles ?? ['coordinator', 'runner']).map(name => {
    const label = `${prefix}.${name}`;
    return {
      label,
      file: `${o.home}/Library/LaunchAgents/${label}.plist`,
      plist: launchAgentPlist({
        label,
        programArguments: [o.node, `${root}/packages/${name}/src/main.ts`],
        workingDirectory: o.home,
        logFile: `${o.home}/Library/Logs/Switchboard/${name}.log`,
        env: o.env,
      }),
    };
  });
}

/**
 * The PATH the agents run with: the user's login shell PATH (so Claude's tools find what they find in Terminal),
 * plus the folders Claude Code, Homebrew and the system tools live in.
 */
export function agentPath(shellPath: string, home: string): string {
  const parts = shellPath.split(':').filter(Boolean);
  for (const p of [`${home}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
    if (!parts.includes(p)) parts.push(p);
  }
  return parts.join(':');
}
