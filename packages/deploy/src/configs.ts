import { ProjectName } from '@switchboard/protocol';

// The config files Switchboard needs (spec sections 4 and 5), for any number of machines. One machine is the hub: it
// runs the coordinator (behind `tailscale serve`) and a runner that also hosts the routers. Every other machine runs a
// runner that listens on its Tailscale address and lets in only the hub. Pure (configs.test.ts); scripts/setup.ts adds
// the random tokens, the VAPID keys and the facts from `tailscale status --json`, and writes the files.

export const RUNNER_PORT = 7710;
export const COORDINATOR_LISTEN = '127.0.0.1:7700';
/** Machine names: lower-case letters, digits and dashes (the runner's rule). */
export const MACHINE_NAME = /^[a-z0-9-]{1,32}$/;

export interface ProjectRoot { path: string; tag: string }

export interface HubInput {
  /** How Claude is told about the user ("Sam"); null: "the user". */
  owner: string | null;
  /** The Tailscale logins the coordinator lets in (normally just the hub's own). */
  logins: string[];
  /** The hub's name in Switchboard (for example "hub" or "mac"). */
  name: string;
  /** The hub's Tailscale machine name: the caller the runners let in. */
  hubHost: string;
  /** The app's address (tailscale serve on the hub): the VAPID subject. */
  serveUrl: string;
  /** The hub user's home folder, for the routers' folder. */
  home: string;
  /** The hub runner's token. */
  token: string;
  vapid: { publicKey: string; privateKey: string };
  projects: Record<string, string>;
  projectRoots: ProjectRoot[];
  /** macOS: a Keychain item holding a `claude setup-token` token (runner claudeToken.ts); null: none. */
  claudeTokenKeychainItem?: string | null;
  logFile?: string | null;
}

export interface MachineInput {
  name: string;
  /** The machine's Tailscale IPv4 address: its runner listens there and the coordinator connects to it. */
  address: string;
  token: string;
  /** The hub's Tailscale machine name: the only caller this runner lets in. */
  hubHost: string;
  projects: Record<string, string>;
  projectRoots: ProjectRoot[];
  logFile?: string | null;
}

function needName(name: string): void {
  if (!MACHINE_NAME.test(name)) throw new Error(`bad machine name "${name}": use 1–32 lower-case letters, digits and dashes`);
}

/** The hub's two configs: the coordinator's and its own runner's (on loopback, hosting the routers). */
export function hubConfigs(i: HubInput): { coordinator: Record<string, unknown>; runner: Record<string, unknown> } {
  needName(i.name);
  if (i.logins.length === 0) throw new Error('the coordinator needs at least one Tailscale login to let in');
  return {
    coordinator: {
      ...(i.owner ? { owner: { name: i.owner } } : {}),
      listen: COORDINATOR_LISTEN,
      allowedLogins: i.logins,
      machines: { [i.name]: { url: `ws://127.0.0.1:${RUNNER_PORT}`, token: i.token } },
      vapid: { publicKey: i.vapid.publicKey, privateKey: i.vapid.privateKey, subject: i.serveUrl },
      router: { machine: i.name },
    },
    runner: {
      machine: i.name,
      listen: [`127.0.0.1:${RUNNER_PORT}`],
      token: i.token,
      allowedCaller: i.hubHost,
      allowLocalhost: true,
      projects: i.projects,
      projectRoots: i.projectRoots,
      routerDir: `${i.home}/.switchboard/routers`,
      ...(i.claudeTokenKeychainItem ? { claudeTokenKeychainItem: i.claudeTokenKeychainItem } : {}),
      ...(i.logFile ? { logFile: i.logFile } : {}),
    },
  };
}

/** Another machine's runner config: on its Tailscale address, letting in only the hub. */
export function machineRunnerConfig(i: MachineInput): Record<string, unknown> {
  needName(i.name);
  return {
    machine: i.name,
    listen: [`${i.address}:${RUNNER_PORT}`],
    token: i.token,
    allowedCaller: i.hubHost,
    allowLocalhost: false,
    projects: i.projects,
    projectRoots: i.projectRoots,
    ...(i.logFile ? { logFile: i.logFile } : {}),
  };
}

/** The coordinator config with one more machine (refused when the name is taken, unless replace). */
export function withMachine(
  coordinator: Record<string, unknown>, m: { name: string; address: string; token: string }, replace = false,
): Record<string, unknown> {
  needName(m.name);
  const machines = { ...(coordinator.machines as Record<string, unknown> | undefined) };
  if (m.name in machines && !replace) throw new Error(`there is already a machine called ${m.name} (use --force to replace it)`);
  machines[m.name] = { url: `ws://${m.address}:${RUNNER_PORT}`, token: m.token };
  return { ...coordinator, machines };
}

/** `name=folder` arguments → the runner's project allowlist. */
export function parseProjects(pairs: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of pairs) {
    const i = pair.indexOf('=');
    const name = i < 0 ? pair : pair.slice(0, i);
    const folder = i < 0 ? '' : pair.slice(i + 1);
    if (!ProjectName.safeParse(name).success) throw new Error(`bad project name "${name}": use lower-case letters, digits and dashes`);
    if (!folder) throw new Error(`project ${name} has no folder (use name=folder)`);
    if (name in out) throw new Error(`project ${name} is listed twice`);
    out[name] = folder;
  }
  return out;
}

const tagOf = (path: string): string => {
  const base = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
  return base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16).replace(/-+$/, '') || 'root';
};

/**
 * `folder[=tag]` arguments → project roots (every subfolder of a root is a project). The tag defaults to the folder's
 * name; a clash gets a number.
 */
export function parseProjectRoots(args: string[]): ProjectRoot[] {
  const out: ProjectRoot[] = [];
  for (const arg of args) {
    const i = arg.lastIndexOf('=');
    const path = i < 0 ? arg : arg.slice(0, i);
    let tag = i < 0 ? tagOf(path) : arg.slice(i + 1);
    if (!path) throw new Error(`project root "${arg}" has no folder`);
    if (!/^[a-z0-9][a-z0-9-]{0,15}$/.test(tag)) throw new Error(`bad tag "${tag}" for ${path}: 1–16 lower-case letters, digits and dashes`);
    if (i < 0) for (let n = 2; out.some(r => r.tag === tag); n++) tag = `${tagOf(path).slice(0, 13)}-${n}`;
    if (out.some(r => r.tag === tag)) throw new Error(`two project roots have the tag ${tag}`);
    out.push({ path, tag });
  }
  return out;
}

interface TailscaleStatus {
  MagicDNSSuffix?: string;
  Self: { UserID: number; DNSName: string; TailscaleIPs: string[] };
  User?: Record<string, { LoginName: string }>;
  Peer?: Record<string, { DNSName: string; TailscaleIPs: string[] }>;
}

const ipv4 = (ips: string[]): string | undefined => ips.find(ip => /^\d+\.\d+\.\d+\.\d+$/.test(ip));
const hostOf = (dnsName: string): string => dnsName.split('.')[0];

export interface TailnetSelf {
  /** This machine's Tailscale login. */
  login: string;
  /** This machine's Tailscale machine name (the first label of its MagicDNS name). */
  host: string;
  address: string;
  /** https://<host>.<tailnet>.ts.net: where `tailscale serve` puts the app on this machine. */
  serveUrl: string;
}

/** This machine's facts, from `tailscale status --json`. */
export function tailnetSelf(status: unknown): TailnetSelf {
  const s = status as TailscaleStatus;
  const login = s.User?.[String(s.Self?.UserID)]?.LoginName;
  const address = ipv4(s.Self?.TailscaleIPs ?? []);
  const dns = s.Self?.DNSName?.replace(/\.$/, '');
  if (!login || !address || !dns) throw new Error('tailscale status has no login, IPv4 address or MagicDNS name for this machine (is Tailscale up?)');
  return { login, host: hostOf(dns), address, serveUrl: `https://${dns}` };
}

/** Another machine in the tailnet by its Tailscale machine name, from `tailscale status --json`. */
export function tailnetPeer(status: unknown, host: string): { host: string; address: string } {
  const s = status as TailscaleStatus;
  const peer = Object.values(s.Peer ?? {}).find(p => hostOf(p.DNSName).toLowerCase() === host.toLowerCase());
  if (!peer) throw new Error(`no machine named ${host} in this tailnet (tailscale status)`);
  const address = ipv4(peer.TailscaleIPs);
  if (!address) throw new Error(`${host} has no Tailscale IPv4 address`);
  return { host: hostOf(peer.DNSName), address };
}

/** What `setup.ts add-machine` hands to `setup.ts join` on the new machine (a file, so the token is never printed). */
export interface JoinInfo { name: string; token: string; hubHost: string }

export function parseJoinInfo(json: unknown): JoinInfo {
  const j = json as Partial<JoinInfo> | null;
  if (!j || typeof j.name !== 'string' || typeof j.token !== 'string' || typeof j.hubHost !== 'string' || j.token.length < 32) {
    throw new Error('not a Switchboard join file');
  }
  needName(j.name);
  return { name: j.name, token: j.token, hubHost: j.hubHost };
}
