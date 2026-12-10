// Linux: Switchboard as systemd user services (`systemctl --user`), the counterpart of the Mac's LaunchAgents
// (launchd.ts) and the Windows start-up task (pcStartup.ts). On the hub the coordinator and the runner, elsewhere just
// the runner, run from a clone of the repo (or a release folder) with Node, restarted if they exit. They start at boot
// only with lingering on (`loginctl enable-linger <user>`); otherwise at login. Pure (systemd.test.ts);
// scripts/setup.ts writes them to ~/.config/systemd/user and enables them.

import type { Role } from './launchd.ts';

export interface Unit {
  name: string;
  file: string;
  text: string;
}

/** A value in a unit file's Exec line: quoted, with backslashes, quotes and % escaped. */
const arg = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
/** An Environment= assignment, quoted the same way. */
const envLine = (k: string, v: string): string => `Environment=${arg(`${k}=${v}`)}`;

export function systemdUnit(o: { description: string; node: string; script: string; workingDirectory: string; env: Record<string, string> }): string {
  return [
    '[Unit]',
    `Description=${o.description}`,
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${arg(o.node)} ${arg(o.script)}`,
    `WorkingDirectory=${o.workingDirectory}`,
    ...Object.entries(o.env).map(([k, v]) => envLine(k, v)),
    'Restart=always',
    'RestartSec=10',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

export function switchboardUnits(o: { home: string; node: string; root: string; env: Record<string, string>; roles?: Role[] }): Unit[] {
  return (o.roles ?? ['coordinator', 'runner']).map(role => {
    const name = `switchboard-${role}.service`;
    return {
      name,
      file: `${o.home}/.config/systemd/user/${name}`,
      text: systemdUnit({
        description: `Switchboard ${role}`,
        node: o.node,
        script: `${o.root}/packages/${role}/src/main.ts`,
        workingDirectory: o.home,
        env: o.env,
      }),
    };
  });
}
