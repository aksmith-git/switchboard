// The entry point of `npm run setup` and `npm start`: makes sure this folder can run Switchboard, then hands over to
// scripts/setup.ts. Plain JavaScript on purpose (the one exception to the repo's TypeScript-only rule), so that an
// older Node prints "install Node 24" here rather than failing on a .ts file with a cryptic error.
//   1. Node 24 or newer.
//   2. The packages: a clone gets `npm ci` when it has none or package-lock.json changed; a release package has them.
//   3. The links to this repo's own packages (node_modules/@switchboard/*). npm makes them in a clone; a release package
//      leaves them out (a zip cannot hold symbolic links), so they are made here: symbolic links, or junctions on
//      Windows (which need no special rights).
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, statSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..');
const major = Number(process.versions.node.split('.')[0]);
if (major < 24) {
  console.error(`Switchboard needs Node 24 or newer; this is Node ${process.versions.node}.`);
  console.error('Install the current Node from https://nodejs.org (or with your package manager), then run this again.');
  process.exit(1);
}

// A clone after `git pull` with a changed package-lock.json is stale too: npm writes node_modules/.package-lock.json at
// each install, so a newer package-lock.json means the packages changed since.
const lock = join(repo, 'package-lock.json');
const installed = join(repo, 'node_modules', '.package-lock.json');
const clone = existsSync(join(repo, '.git'));
const stale = clone && existsSync(lock) && existsSync(installed) && statSync(lock).mtimeMs > statSync(installed).mtimeMs;
if (stale || !existsSync(join(repo, 'node_modules', 'zod', 'package.json'))) {
  if (!existsSync(lock)) {
    console.error(`${join(repo, 'node_modules')} is missing: download the release package again, or use a clone and npm ci.`);
    process.exit(1);
  }
  console.log('Installing packages (npm ci)…');
  const npm = spawnSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: repo, stdio: 'inherit', shell: process.platform === 'win32' });
  if (npm.status !== 0) {
    console.error('npm ci failed (see above).');
    process.exit(1);
  }
}

const scope = join(repo, 'node_modules', '@switchboard');
mkdirSync(scope, { recursive: true });
for (const name of readdirSync(join(repo, 'packages'))) {
  if (!existsSync(join(repo, 'packages', name, 'package.json'))) continue;
  const link = join(scope, name);
  let present = false;
  try { lstatSync(link); present = true; } catch { /* missing */ }
  if (!present) {
    symlinkSync(process.platform === 'win32' ? join(repo, 'packages', name) : join('..', '..', 'packages', name), link,
      process.platform === 'win32' ? 'junction' : 'dir');
  }
}

await import('./setup.ts');
