import type { MachineStatus } from '@switchboard/protocol';
import { machineStateLabel, timeAgo } from './format.ts';

// The help for a machine that is not working (issue #7, stage 1): what its state means in plain words, what the hub
// knows, what to check and the steps to fix it on that machine, with the commands for its OS. Built only from what the
// hub already reports (MachineStatus) and the README's Troubleshooting: no new requests, and nothing here acts on a
// machine. An offline runner cannot report anything, so its help names no cause, only what to check. Never shows a
// token or a folder of the user's; the commands use only the standard ~/.switchboard and log locations.
// Pure (machineHelp.test.ts); Settings → Machines shows it (MachineHelpView in pages/Settings.tsx).

export type HelpOs = 'mac' | 'linux' | 'windows';

export interface HelpCommand {
  /** Which machines it is for, when that depends on the OS; null for any. */
  os: HelpOs | null;
  command: string;
}

export interface HelpStep {
  text: string;
  commands: HelpCommand[];
}

export interface MachineHelp {
  /** A short heading: the state in plain words. */
  title: string;
  /** What the state means. */
  meaning: string;
  /** What the hub knows about the machine, label and value. */
  known: { label: string; value: string }[];
  /** The cause when the hub knows it; null when it does not (it never guesses). */
  cause: string | null;
  /** Things to look at, most likely first. */
  checks: string[];
  /** What to do, in order. */
  steps: HelpStep[];
}

const OS_NAMES: Record<HelpOs, string> = { mac: 'macOS', linux: 'Linux', windows: 'Windows' };
export const osName = (os: HelpOs): string => OS_NAMES[os];

/** The runner's process.platform as one of the OSes the help knows, or null when unknown or another. */
export function helpOs(platform: string | null): HelpOs | null {
  switch (platform) {
    case 'darwin': return 'mac';
    case 'linux': return 'linux';
    case 'win32': return 'windows';
    default: return null;
  }
}

/** Whether a machine needs help: any state but online, and every machine while the app cannot reach the hub. */
export const needsHelp = (m: Pick<MachineStatus, 'state'>, appOnline: boolean): boolean => !appOnline || m.state !== 'online';

const DOCTOR = 'npm run setup -- doctor';
const SERVICE = 'npm run setup -- service install';

/** Commands for the machine's OS, or for each OS when it is not known. */
function forOs(os: HelpOs | null, by: Record<HelpOs, string>): HelpCommand[] {
  const list: HelpOs[] = os ? [os] : ['mac', 'linux', 'windows'];
  return list.map(o => ({ os: o, command: by[o] }));
}

const RUNNER_RUNNING: Record<HelpOs, string> = {
  mac: 'launchctl list | grep switchboard',
  linux: 'systemctl --user status switchboard-runner',
  windows: 'Get-Process node',
};
const RUNNER_LOG: Record<HelpOs, string> = {
  mac: 'tail -n 30 ~/Library/Logs/Switchboard/runner.log',
  linux: 'journalctl --user -u switchboard-runner -n 30',
  windows: 'Get-Content $env:USERPROFILE\\.switchboard\\logs\\runner.log -Tail 30',
};

const seen = (lastSeen: string | null, now: number): string => {
  if (!lastSeen) return 'Not since the hub last started';
  const ago = timeAgo(lastSeen, now);
  return ago === 'now' ? 'Just now' : `${ago} ago`;
};

/** Incompatible because the address answered as another machine (link.ts), not because of a version. */
const wrongMachine = (m: MachineStatus): boolean => m.state === 'incompatible' && m.detail !== null && /says it is "/.test(m.detail);

function known(m: MachineStatus, now: number, appOnline: boolean): MachineHelp['known'] {
  const os = helpOs(m.os);
  const state = wrongMachine(m) ? 'Another machine answered' : machineStateLabel(m.state);
  const rows = [{ label: appOnline ? 'State' : 'Last known state', value: state }];
  if (m.state !== 'online') rows.push({ label: 'Last heard from', value: seen(m.lastSeen, now) });
  if (os) rows.push({ label: 'System', value: osName(os) });
  if (m.runnerVersion) rows.push({ label: 'Runner version', value: m.runnerVersion });
  return rows;
}

/** The steps for a runner the hub cannot reach: is it running, start it, check it. */
function reachSteps(m: MachineStatus, os: HelpOs | null): HelpStep[] {
  return [
    { text: `On the ${m.name}, check that the runner is running, and look at the end of its log.`, commands: [...forOs(os, RUNNER_RUNNING), ...forOs(os, RUNNER_LOG)] },
    { text: 'Check that Tailscale is connected there, and on the hub.', commands: [{ os: null, command: 'tailscale status' }] },
    { text: `In the Switchboard folder on the ${m.name}, start (or restart) the runner. It starts again at every login.`, commands: [{ os: null, command: SERVICE }] },
    { text: 'Still offline? Run the checks there: they say what to fix.', commands: [{ os: null, command: DOCTOR }] },
  ];
}

/**
 * The help for one machine, or null when it is online and the app can reach the hub. now: for "last heard from".
 * appOnline false: this device cannot reach the hub, so every state shown is stale and the help is about that link.
 */
export function machineHelp(m: MachineStatus, now: number, appOnline = true): MachineHelp | null {
  if (!needsHelp(m, appOnline)) return null;
  const os = helpOs(m.os);
  const facts = known(m, now, appOnline);

  if (!appOnline) {
    return {
      title: 'Switchboard cannot reach the hub',
      meaning: `This device has lost its connection to the hub, so the ${m.name}'s state is the last one it heard. The ${m.name} itself may be fine.`,
      known: facts,
      cause: null,
      checks: [
        'This device is online and Tailscale is connected on it.',
        'The hub computer is on and awake, and Tailscale is connected there.',
        'Switchboard is running on the hub.',
      ],
      steps: [
        { text: 'Turn Tailscale on for this device, then come back. The app reconnects by itself.', commands: [] },
        { text: 'If it does not, on the hub, in its Switchboard folder, run the checks, then restart Switchboard.', commands: [{ os: null, command: DOCTOR }, { os: null, command: SERVICE }] },
      ],
    };
  }

  switch (m.state) {
    case 'needs_login':
      return {
        title: 'Claude Code is signed out',
        meaning: `The runner on the ${m.name} is working, but Claude Code there is not signed in, so no task can start on it.`,
        known: facts,
        cause: m.detail ?? 'Claude Code is not signed in on this machine.',
        checks: ['Claude Code is signed in on that machine, with the account you want it to use.'],
        steps: m.canManageAccount
          ? [
            { text: 'Sign in from here: Settings → Claude accounts, then Sign in for this machine.', commands: [] },
            { text: `Or, on the ${m.name}, run Claude Code once and sign in.`, commands: [{ os: null, command: 'claude' }] },
          ]
          : [{ text: `On the ${m.name}, run Claude Code once and sign in. The hub checks again within a minute.`, commands: [{ os: null, command: 'claude' }] }],
      };

    case 'incompatible': {
      const wrongName = wrongMachine(m);
      return {
        title: wrongName ? 'A different runner answered' : 'The runner needs an update',
        meaning: wrongName
          ? `The address the hub has for the ${m.name} answered, but as another machine. The hub will not use it.`
          : `The runner on the ${m.name} and the hub run versions that cannot talk to each other. Tasks cannot run there until they match.`,
        known: facts,
        cause: m.detail,
        checks: wrongName
          ? [`The address for the ${m.name} in the hub's coordinator.json is that machine's current Tailscale address.`, `The machine name in runner.json on the ${m.name}.`]
          : ['The hub and every runner run the same Switchboard version.'],
        steps: wrongName
          ? [
            { text: `Fix the address in the hub's coordinator.json, or the machine name in runner.json on the ${m.name}, then restart the one you changed.`, commands: [{ os: null, command: SERVICE }] },
          ]
          : [
            { text: `On the ${m.name}, update Switchboard to the hub's version. From a clone: pull, then run the setup. From a release package: unpack the new version and run the setup in it.`, commands: [{ os: null, command: 'git pull' }, { os: null, command: 'npm run setup' }] },
            { text: 'Restart the runner. The hub tries again every 30 seconds.', commands: [{ os: null, command: SERVICE }] },
          ],
      };
    }

    case 'unauthorized':
      return {
        title: 'The runner refused the hub',
        meaning: `The runner on the ${m.name} is running and answered, but would not let the hub in.`,
        known: facts,
        cause: m.detail ?? 'The runner refused the hub\'s token or address.',
        checks: [
          `The token for the ${m.name} in the hub's coordinator.json is the same as the token in runner.json on the ${m.name}.`,
          `allowedCaller in runner.json on the ${m.name} names the hub.`,
        ],
        steps: [
          { text: 'Make the token and allowedCaller match (do not paste the token anywhere else), then restart the runner you changed.', commands: [{ os: null, command: SERVICE }] },
          { text: `If the ${m.name} was set up again, join it to the hub again from a new join file (README: Add a machine).`, commands: [] },
        ],
      };

    case 'connecting':
      return {
        title: 'Connecting',
        meaning: `The hub is connecting to the runner on the ${m.name}. This usually takes a few seconds.`,
        known: facts,
        cause: null,
        checks: ['If it stays like this for more than a minute, check the same things as for an offline machine.'],
        steps: reachSteps(m, os),
      };

    default:
      return {
        title: 'The hub cannot reach this machine',
        meaning: `The hub has no connection to the runner on the ${m.name}, so tasks cannot start there. An offline runner cannot report anything, so the cause is not known. The hub keeps trying by itself.`,
        known: facts,
        cause: null,
        checks: [
          `The ${m.name} is on and awake (not asleep or shut down).`,
          'The Switchboard runner is running on it.',
          'Tailscale is connected on it and on the hub.',
          `The hub's coordinator.json has the ${m.name}'s current Tailscale address.`,
        ],
        steps: reachSteps(m, os),
      };
  }
}
