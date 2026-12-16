// Small pure helpers for the one-command setup (scripts/setup.ts): the default machine name, the app's address, and
// whether a clone's web build is out of date. Tested in quickstart.test.ts.

/** A machine name (MACHINE_NAME's rule) from the computer's host name: "Sams-MacBook-Pro.local" → "sams-macbook-pro". */
export function machineNameFrom(hostname: string): string {
  const name = hostname.split('.')[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
  return name || 'hub';
}

/**
 * Where to open the app, from the coordinator's config: http://127.0.0.1:<port> for a local-only setup, else its
 * tailnet address (publicUrl, else the https push subject that setup writes). null: not known.
 */
export function appAddress(coordinator: Record<string, unknown>): string | null {
  const listen = typeof coordinator.listen === 'string' ? coordinator.listen : '127.0.0.1:7700';
  if (coordinator.access === 'local') return `http://${listen}`;
  if (typeof coordinator.publicUrl === 'string') return coordinator.publicUrl;
  const subject = (coordinator.vapid as { subject?: unknown } | null | undefined)?.subject;
  return typeof subject === 'string' && subject.startsWith('https://') ? subject : null;
}

/** The web app needs (re)building when there is no build, or a source file changed after it (times in ms). */
export function webBuildStale(builtAt: number | null, newestSource: number): boolean {
  return builtAt === null || newestSource > builtAt;
}

/** A free name for a backup of `file` ("<file>.bak", then ".bak-2", …), given which names exist. */
export function backupName(file: string, exists: (path: string) => boolean): string {
  if (!exists(`${file}.bak`)) return `${file}.bak`;
  for (let n = 2; ; n++) if (!exists(`${file}.bak-${n}`)) return `${file}.bak-${n}`;
}
