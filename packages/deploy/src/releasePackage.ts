// The downloadable release package (scripts/package.ts builds it, scripts/package-test.ts installs and starts it, and
// .github/workflows/release.yml publishes it): its name, what must never be in it, the checksums file and the release
// notes. Pure; tested in releasePackage.test.ts.
import { blockedPaths } from './releaseCheck.ts';

/** The package's folder and file base name: switchboard-<version>. */
export const packageName = (version: string): string => `switchboard-${version}`;

/** A release version: semver, optionally with a pre-release part (0.1.0, 1.2.3-rc.1). */
export const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/**
 * Checks a tag against the version in package.json (the tag is v<version>), and that every package has that version.
 * Returns the problems; none means release.
 */
export function versionProblems(tag: string | null, rootVersion: string, packageVersions: Record<string, string>): string[] {
  const problems: string[] = [];
  if (!VERSION.test(rootVersion)) problems.push(`package.json version "${rootVersion}" is not a release version (x.y.z)`);
  if (tag !== null && tag !== `v${rootVersion}`) problems.push(`the tag ${tag} does not match package.json's version ${rootVersion} (expected v${rootVersion})`);
  for (const [name, v] of Object.entries(packageVersions)) {
    if (v !== rootVersion) problems.push(`${name} has version ${v}, not ${rootVersion}`);
  }
  return problems;
}

/** Files that are someone's own setup or private, by name (paths relative to the package folder, / separated). */
const PRIVATE = [
  /(^|\/)\.switchboard\//, /(^|\/)\.private\//, /(^|\/)\.claude\//, /(^|\/)CLAUDE\.local\.md$/, /(^|\/)\.env(\.|$)/,
  /\.(db|db-wal|db-shm|pem|key|log)$/i,
  /(^|\/)(coordinator|runner|deploy|account|shares)\.json$/, /(^|\/)join-[^/]*\.json$/,
];

/**
 * Whether a file or folder name is plain printable ASCII. Windows' own tar (bsdtar) stops with "Archive entry has empty
 * or unreadable filename" on a zip entry such as a dependency's `test/fixtures/snow ☃/`, even with the zip's UTF-8 flag
 * set, so the package holds only these (scripts/package.ts drops the others from node_modules).
 */
export function portableName(name: string): boolean {
  return /^[\x20-\x7e]*$/.test(name);
}

/**
 * Why a path must not be in the package: private assets (releaseCheck.ts blockedPaths), someone's configs, data or
 * secrets, this repo's own package links (made at setup by scripts/setup.mjs, so that a zip needs no symbolic links), or
 * a name that is not plain ASCII. null: fine.
 */
export function packagePathProblem(path: string): string | null {
  const p = path.replace(/\\/g, '/');
  if (!portableName(p)) return "a name that is not plain ASCII (Windows' tar cannot unpack it from the zip)";
  if (blockedPaths([p]).length) return 'a private asset';
  if (p.startsWith('config/') && p.endsWith('.example.json')) return null;
  if (PRIVATE.some(r => r.test(p))) return 'private (a config, data, a log or a secret)';
  if (/^node_modules\/@switchboard(\/|$)/.test(p)) return "a link to this repo's own packages (setup makes them)";
  if (/^node_modules\/\.bin(\/|$)/.test(p)) return 'node_modules/.bin (symbolic links)';
  return null;
}

/** SHA256SUMS.txt: one `<sha256>  <file>` line per file, as `sha256sum -c` and `shasum -a 256 -c` read it. */
export function checksumsText(files: Array<{ name: string; sha256: string }>): string {
  return files.map(f => `${f.sha256}  ${f.name}`).join('\n') + '\n';
}

/** The release notes: the changes (commit subjects since the previous release), then how to install and check it. */
export function releaseNotes(o: { version: string; commit: string; previousTag: string | null; changes: string[]; files: string[] }): string {
  const name = packageName(o.version);
  const lines = [
    `Switchboard ${o.version} (commit ${o.commit}).`,
    '',
    `## Changes${o.previousTag ? ` since ${o.previousTag}` : ''}`,
    '',
    ...(o.changes.length ? o.changes.map(c => `- ${c}`) : ['- First release.']),
    '',
    '## Install',
    '',
    `Needs Node 24 or newer and Claude Code, signed in. The package is the same for macOS, Linux and Windows: download`,
    `\`${name}.tar.gz\` (or \`${name}.zip\`), unpack it, and in its folder run:`,
    '',
    '```sh',
    'npm run setup',
    '```',
    '',
    'That checks what you have, writes a setup for this computer only and starts Switchboard: open the address it prints.',
    'To use it from your phone and other machines, see the README ("Use it from your phone").',
    '',
    '**Upgrading:** unpack the new version in a new folder, stop the old one, then run `npm run setup` (and',
    '`npm run setup -- service install` if you installed the service) in the new folder. Your configs and data in',
    '`~/.switchboard` are kept. Update every machine: the hub and the runners talk a versioned protocol.',
    '',
    '## Check the download',
    '',
    '```sh',
    'shasum -a 256 -c SHA256SUMS.txt --ignore-missing     # macOS',
    'sha256sum -c SHA256SUMS.txt --ignore-missing         # Linux',
    `Get-FileHash ${name}.zip -Algorithm SHA256           # Windows PowerShell: compare with SHA256SUMS.txt`,
    '```',
    '',
    `Files: ${o.files.map(f => `\`${f}\``).join(', ')}.`,
    '',
  ];
  return lines.join('\n');
}
