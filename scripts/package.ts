// Builds the downloadable release package from the committed code (npm run package):
//   node scripts/package.ts [--out <folder>] [--tag v<version>] [--allow-dirty]
// It writes, to --out (default release/, gitignored):
//   switchboard-<version>.tar.gz and switchboard-<version>.zip   the same files: the committed tree (git archive HEAD),
//       the built web app and the runtime packages (npm ci --omit=dev), so nobody needs to build from source. There is
//       no native code (SQLite is Node's own), so one package serves macOS, Linux and Windows.
//   SHA256SUMS.txt     the checksums
//   release-notes.md   the changes since the previous tag, and how to install and check it
// The web app is built inside the package's own folder from the committed files only: the private assets overlay and
// anything uncommitted in this checkout never reach it. Every file is then checked (releasePackage.ts
// packagePathProblem, and the private denylist when there is one, as in npm run release:check); any hit stops it.
// --tag checks the tag matches the version in package.json (the release workflow passes it). Nothing is published:
// .github/workflows/release.yml does that from a tag. scripts/package-test.ts installs and starts what this builds.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { formatHits, parseDenylist, scanBytes, scanValue, type DenyRule, type Hit } from '../packages/deploy/src/releaseCheck.ts';
import { checksumsText, packageName, packagePathProblem, portableName, releaseNotes, versionProblems } from '../packages/deploy/src/releasePackage.ts';
import { changesFromGitLog, GIT_LOG_ARGS } from '../packages/web/src/changes.ts';

const repo = resolve(import.meta.dirname, '..');
const { values } = parseArgs({ options: { out: { type: 'string' }, tag: { type: 'string' }, 'allow-dirty': { type: 'boolean', default: false } } });
const out = resolve(values.out ?? join(repo, 'release'));
const windows = process.platform === 'win32';

const run = (cmd: string, args: string[], cwd = repo, env: NodeJS.ProcessEnv = process.env): void => {
  execFileSync(cmd, args, { cwd, stdio: 'inherit', env, shell: windows && cmd === 'npm' });
};
const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const readJson = (file: string): { version: string; name: string } => JSON.parse(readFileSync(file, 'utf8')) as { version: string; name: string };

// ---- the version ----
const version = readJson(join(repo, 'package.json')).version;
const packageVersions: Record<string, string> = {};
for (const p of readdirSync(join(repo, 'packages'))) {
  const f = join(repo, 'packages', p, 'package.json');
  if (existsSync(f)) packageVersions[readJson(f).name] = readJson(f).version;
}
const problems = versionProblems(values.tag ?? null, version, packageVersions);
if (problems.length) throw new Error(problems.join('\n'));
if (git('status', '--porcelain') && !values['allow-dirty']) {
  throw new Error('commit or stash your changes first: the package is built from the committed code (--allow-dirty builds HEAD anyway)');
}
const commit = git('rev-parse', '--short', 'HEAD');
const name = packageName(version);
console.log(`packaging ${name} from ${commit}`);

// ---- the files ----
const stage = mkdtempSync(join(tmpdir(), 'sb-package-'));
const dir = join(stage, name);
try {
  mkdirSync(dir);
  const tarball = join(stage, 'source.tar');
  execFileSync('git', ['archive', '--format=tar', `--output=${tarball}`, 'HEAD'], { cwd: repo });
  run('tar', ['-xf', tarball, '-C', dir]);
  rmSync(tarball);

  // Build the web app here, from the committed files only (`build -w`, not build:web: no private overlay).
  console.log('\ninstalling the build tools and building the web app');
  run('npm', ['ci', '--no-audit', '--no-fund', '--loglevel=error'], dir);
  // This folder has no commit history, so the build is handed the app's Recent changes list (packages/web/src/changes.ts).
  const changesFile = join(stage, 'changes.json');
  writeFileSync(changesFile, JSON.stringify(changesFromGitLog(git(...GIT_LOG_ARGS))));
  run('npm', ['run', 'build', '-w', '@switchboard/web'], dir, { ...process.env, SWITCHBOARD_CHANGES_FILE: changesFile });
  if (!existsSync(join(dir, 'packages', 'web', 'dist', 'index.html'))) throw new Error('the web build made no index.html');

  // Then only what runs: the coordinator, runner, protocol and deploy packages' dependencies, no dev tools, no web libraries.
  console.log('\ninstalling the runtime packages');
  rmSync(join(dir, 'node_modules'), { recursive: true, force: true });
  run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error',
    '-w', '@switchboard/coordinator', '-w', '@switchboard/runner', '-w', '@switchboard/protocol', '-w', '@switchboard/deploy'], dir);
  // The links to the repo's own packages and the .bin links: setup.mjs makes the first; nothing uses the second.
  rmSync(join(dir, 'node_modules', '@switchboard'), { recursive: true, force: true });
  rmSync(join(dir, 'node_modules', '.bin'), { recursive: true, force: true });
  for (const p of readdirSync(join(dir, 'packages'))) rmSync(join(dir, 'packages', p, 'node_modules'), { recursive: true, force: true });
  // Names that are not plain ASCII (a dependency's test fixture, `@fastify/send/test/fixtures/snow ☃/`): Windows' tar
  // cannot unpack them from the zip (releasePackage.ts portableName). Nothing runs them; our own files stay checked below.
  const dropUnportable = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (!portableName(e)) { console.log(`leaving out ${relative(dir, p).replace(/\\/g, '/')} (not a plain ASCII name)`); rmSync(p, { recursive: true, force: true }); }
      else if (lstatSync(p).isDirectory()) dropUnportable(p);
    }
  };
  dropUnportable(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'RELEASE.json'), JSON.stringify({ version, commit }, null, 2) + '\n');

  // ---- the leak check ----
  const files: string[] = [];
  const links: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      const s = lstatSync(p);
      if (s.isSymbolicLink()) links.push(relative(dir, p));
      else if (s.isDirectory()) walk(p);
      else files.push(relative(dir, p).replace(/\\/g, '/'));
    }
  };
  walk(dir);
  const hits: Hit[] = [];
  for (const l of links) hits.push({ where: `symbolic link ${l} (a zip cannot hold it)`, rule: 0 });
  for (const f of files) {
    const why = packagePathProblem(f);
    if (why) hits.push({ where: `${f}: ${why}`, rule: 0 });
  }
  const denylistFile = process.env.SWITCHBOARD_DENYLIST || join(homedir(), '.switchboard', 'private', 'denylist.txt');
  const rules: DenyRule[] = existsSync(denylistFile) ? parseDenylist(readFileSync(denylistFile, 'utf8')) : [];
  console.log(`\nchecking ${files.length} files: private paths${rules.length ? `, and the denylist (${rules.length} patterns)` : ' (no denylist here)'}`);
  for (const f of files) {
    if (!rules.length) break;
    hits.push(...scanValue(f, rules, `path ${f}`));
    // Third-party packages are scanned for paths only: their text is not ours, and the lockfile pins exactly what they are.
    if (!f.startsWith('node_modules/')) hits.push(...scanBytes(readFileSync(join(dir, f)), rules, f));
  }
  if (hits.length) {
    console.error(`\nthe package is NOT clean (${hits.length}):`);
    for (const line of formatHits(hits)) console.error(line);
    throw new Error('the package was not written');
  }

  // ---- the archives ----
  mkdirSync(out, { recursive: true });
  const tgz = `${name}.tar.gz`;
  const zip = `${name}.zip`;
  for (const f of [tgz, zip, 'SHA256SUMS.txt', 'release-notes.md']) rmSync(join(out, f), { force: true });
  run('tar', ['-czf', join(out, tgz), '-C', stage, name]);
  if (windows) run('tar', ['-a', '-cf', join(out, zip), '-C', stage, name]);
  else run('zip', ['-qrX', join(out, zip), name], stage);

  const sums = [tgz, zip].map(f => ({ name: f, sha256: createHash('sha256').update(readFileSync(join(out, f))).digest('hex') }));
  writeFileSync(join(out, 'SHA256SUMS.txt'), checksumsText(sums));
  const previousTag = (() => { try { return git('describe', '--tags', '--abbrev=0', '--match', 'v*', 'HEAD^'); } catch { return null; } })();
  // The first release has no list: everything is new.
  const changes = previousTag ? git('log', '--no-merges', '--format=%s', `${previousTag}..HEAD`).split('\n').filter(Boolean) : [];
  writeFileSync(join(out, 'release-notes.md'), releaseNotes({ version, commit, previousTag, changes, files: [tgz, zip, 'SHA256SUMS.txt'] }));
  console.log(`\npackaged ${files.length} files:`);
  for (const s of sums) console.log(`  ${join(out, s.name)}  sha256 ${s.sha256}`);
  console.log(`  ${join(out, 'SHA256SUMS.txt')}\n  ${join(out, 'release-notes.md')}`);
  console.log('\nTry it: npm run package:test');
} finally {
  rmSync(stage, { recursive: true, force: true });
}
