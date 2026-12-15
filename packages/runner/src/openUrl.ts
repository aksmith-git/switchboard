// Opens an http(s) address in this machine's default browser (the 'openUrl' op). The web app installed from Chrome on a
// Windows PC asks for it (through the coordinator), so its links open in the browser the user chose rather than Chrome.
//
// Never through a shell: the address is parsed and checked again here, then passed as a single argument to a program
// that hands it to the OS's URL handler (rundll32 url.dll,FileProtocolHandler on Windows, `open` on macOS, `xdg-open`
// elsewhere). A checked href has no spaces or quotes, so Windows' argument quoting cannot split or change it.

import { spawn } from 'node:child_process';
import { OPEN_URL_MAX, OpenableUrl } from '@switchboard/protocol';
import { RunnerError } from './errors.ts';

/** The address as the OS will be given it, or a bad_request RunnerError: only http and https, no user name or password. */
export function checkOpenUrl(raw: string): string {
  if (!OpenableUrl.safeParse(raw).success) throw new RunnerError('bad_request', 'openUrl takes an http or https address');
  let url: URL;
  try { url = new URL(raw); } catch { throw new RunnerError('bad_request', 'openUrl takes an http or https address'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new RunnerError('bad_request', 'openUrl takes an http or https address');
  if (url.username || url.password) throw new RunnerError('bad_request', 'openUrl does not take an address with a user name or password');
  const href = url.href;
  // The serialised form must pass the same check (URL parsing can only escape more, but be sure).
  if (href.length > OPEN_URL_MAX || !OpenableUrl.safeParse(href).success) throw new RunnerError('bad_request', 'openUrl takes an http or https address');
  return href;
}

/** The program and arguments that open a checked address in the default browser on this platform. */
export function openCommand(platform: NodeJS.Platform, href: string, systemRoot = process.env.SystemRoot ?? 'C:\\Windows'): { file: string; args: string[] } {
  if (platform === 'win32') return { file: `${systemRoot}\\System32\\rundll32.exe`, args: ['url.dll,FileProtocolHandler', href] };
  if (platform === 'darwin') return { file: '/usr/bin/open', args: [href] };
  return { file: 'xdg-open', args: [href] };
}

export type Launch = (file: string, args: string[]) => Promise<void>;

/** Starts the program detached, with no shell and no window; resolves once it has started. */
export const launchDetached: Launch = (file, args) => new Promise((resolve, reject) => {
  const child = spawn(file, args, { shell: false, detached: true, stdio: 'ignore', windowsHide: true });
  child.once('error', e => reject(new RunnerError('internal', `could not open the address: ${e.message}`)));
  child.once('spawn', () => { child.unref(); resolve(); });
});

/** The openUrl op: checks the address, then opens it. */
export function urlOpener(platform: NodeJS.Platform, launch: Launch = launchDetached): (raw: string) => Promise<Record<string, never>> {
  return async raw => {
    const href = checkOpenUrl(raw);
    const { file, args } = openCommand(platform, href);
    await launch(file, args);
    return {};
  };
}
