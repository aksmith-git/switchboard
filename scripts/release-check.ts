// The release check: run before anything leaves this machine for a public remote.
//   node scripts/release-check.ts               as the pre-push hook (.githooks/pre-push): the commits being pushed,
//                                               read from the hook's stdin; run by hand, the commits on this branch
//                                               that no remote has yet
//   node scripts/release-check.ts --range <rev> the commits `git rev-list <rev>` lists (e.g. main, or a..b)
//   node scripts/release-check.ts --tree        every tracked file as it is now, binaries included
// Options: --with-tests also runs typecheck, lint and the unit tests; --no-gitleaks skips gitleaks (so does
// SWITCHBOARD_SKIP_GITLEAKS=1).
//
// Two scans, and any hit blocks:
//   1. gitleaks (https://github.com/gitleaks/gitleaks) with .gitleaks.toml, for secrets. It must be installed (e.g.
//      `brew install gitleaks`); if it is missing the check fails rather than pass silently.
//   2. The private denylist, for personal identifiers gitleaks cannot know: one regex per line in
//      ~/.switchboard/private/denylist.txt (or SWITCHBOARD_DENYLIST), never committed. It is checked against added
//      lines, binary files, file names, commit messages and author/committer names and emails. Without the file the
//      check says so and goes on. Hits name the place and the denylist line, never the matched text.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  blockedPaths, formatHits, parseDenylist, parsePrePush, pushRange, scanBytes, scanDiff, scanText, scanValue,
  type DenyRule, type Hit,
} from '../packages/deploy/src/releaseCheck.ts';

const repo = resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = (f: string): boolean => argv.includes(f);
const rangeAt = argv.indexOf('--range');
const tree = flag('--tree');
const withTests = flag('--with-tests');
const skipGitleaks = flag('--no-gitleaks') || process.env.SWITCHBOARD_SKIP_GITLEAKS === '1';

const git = (args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 30 });
const gitBytes = (args: string[]): Buffer => execFileSync('git', args, { cwd: repo, maxBuffer: 1 << 30 });

function loadDenylist(): DenyRule[] {
  const file = process.env.SWITCHBOARD_DENYLIST || join(homedir(), '.switchboard', 'private', 'denylist.txt');
  if (!existsSync(file)) {
    console.log('denylist: none found (~/.switchboard/private/denylist.txt), skipped');
    return [];
  }
  const rules = parseDenylist(readFileSync(file, 'utf8'));
  console.log(`denylist: ${rules.length} pattern${rules.length === 1 ? '' : 's'}`);
  return rules;
}

/** The rev-list arguments for each set of commits to check. */
function ranges(): string[][] {
  if (rangeAt >= 0) {
    const r = argv[rangeAt + 1];
    if (!r) throw new Error('--range needs a revision, e.g. --range main or --range origin/main..main');
    return [[r]];
  }
  if (!process.stdin.isTTY) {
    const updates = parsePrePush(readFileSync(0, 'utf8'));
    if (updates.length > 0) return updates.map(pushRange).filter((r): r is string[] => r !== null);
  }
  return [['HEAD', '--not', '--remotes']];
}

function scanCommits(rules: readonly DenyRule[], revs: string[]): { hits: Hit[]; count: number } {
  const shas = git(['rev-list', ...revs]).split('\n').filter(Boolean);
  const hits: Hit[] = [];
  for (const sha of shas) {
    const short = sha.slice(0, 10);
    hits.push(...scanText(git(['log', '-1', '--format=%B', sha]), rules, `commit ${short} message`));
    const who = git(['log', '-1', '--format=%an%n%ae%n%cn%n%ce', sha]);
    hits.push(...scanText(who, rules, `commit ${short} author/committer`).map(h => ({ where: h.where, rule: h.rule })));
    hits.push(...scanDiff(git(['show', '--format=', '-p', '--no-color', '--no-ext-diff', '--first-parent', sha]), rules)
      .map(h => ({ ...h, where: `${h.where} (commit ${short})` })));
    // Paths, and binary files (a diff only says "Binary files differ").
    const added = new Set(git(['show', '--format=', '--name-only', '--diff-filter=AMCR', '--no-renames', '--first-parent', sha]).split('\n').filter(Boolean));
    for (const p of blockedPaths([...added])) hits.push({ where: `private asset path ${p} (commit ${short})`, rule: 0 });
    for (const l of git(['show', '--format=', '--numstat', '--no-renames', '--first-parent', sha]).split('\n')) {
      const m = /^(-|\d+)\t(-|\d+)\t(.+)$/.exec(l);
      if (!m) continue;
      const path = m[3];
      hits.push(...scanValue(path, rules, `path ${path} (commit ${short})`));
      if (m[1] === '-' && m[2] === '-') {
        const blob = spawnSync('git', ['cat-file', 'blob', `${sha}:${path}`], { cwd: repo, maxBuffer: 1 << 30 });
        if (blob.status === 0) hits.push(...scanBytes(blob.stdout, rules, `${path} (commit ${short})`));
      }
    }
  }
  return { hits, count: shas.length };
}

function scanTree(rules: readonly DenyRule[]): { hits: Hit[]; count: number } {
  const files = gitBytes(['ls-files', '-z']).toString('utf8').split('\0').filter(Boolean);
  const hits: Hit[] = [];
  for (const p of blockedPaths(files)) hits.push({ where: `private asset path ${p}`, rule: 0 });
  for (const f of files) {
    hits.push(...scanValue(f, rules, `path ${f}`));
    const p = join(repo, f);
    if (existsSync(p)) hits.push(...scanBytes(readFileSync(p), rules, f));
  }
  return { hits, count: files.length };
}

/** gitleaks over the given commits (or all of HEAD's history for --tree). True when it found nothing. */
function gitleaks(revs: string[] | null): boolean {
  if (skipGitleaks) {
    console.log('gitleaks: skipped (--no-gitleaks)');
    return true;
  }
  const v = spawnSync('gitleaks', ['version'], { encoding: 'utf8' });
  if (v.error || v.status !== 0) {
    console.error('gitleaks: not installed. Install it (https://github.com/gitleaks/gitleaks, e.g. `brew install gitleaks`), or pass --no-gitleaks to skip it knowingly.');
    return false;
  }
  const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(v.stdout) ?? []).slice(1).map(Number);
  const modern = major > 8 || (major === 8 && minor >= 19); // `gitleaks git` replaced `gitleaks detect` in 8.19
  const logOpts = revs ? `--log-opts=${revs.join(' ')}` : '--log-opts=HEAD';
  const args = [
    ...(modern ? ['git', repo] : ['detect', '--source', repo]),
    logOpts, '--config', join(repo, '.gitleaks.toml'), '--redact', '--no-banner', '--exit-code', '1',
  ];
  const r = spawnSync('gitleaks', args, { cwd: repo, stdio: 'inherit' });
  return r.status === 0;
}

let ok = true;
const rules = loadDenylist();
if (tree) {
  const { hits, count } = scanTree(rules);
  console.log(`tree: ${count} tracked files scanned`);
  if (hits.length > 0) {
    ok = false;
    console.error(`denylist: ${hits.length} hit${hits.length === 1 ? '' : 's'}:`, '\n' + formatHits(hits).join('\n'));
  }
  if (!gitleaks(null)) ok = false;
} else {
  for (const revs of ranges()) {
    const { hits, count } = scanCommits(rules, revs);
    console.log(`commits: ${count} to check (${revs.join(' ').replace(/\b([0-9a-f]{10})[0-9a-f]{30}\b/g, '$1')})`);
    if (count === 0) continue;
    if (hits.length > 0) {
      ok = false;
      console.error(`denylist: ${hits.length} hit${hits.length === 1 ? '' : 's'}:`, '\n' + formatHits(hits).join('\n'));
    }
    if (!gitleaks(revs)) ok = false;
  }
}

if (ok && withTests) {
  for (const script of ['typecheck', 'lint', 'test']) {
    const r = spawnSync('npm', ['run', script], { cwd: repo, stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status !== 0) {
      ok = false;
      break;
    }
  }
}

if (!ok) {
  console.error('release check: FAILED. Nothing should be pushed until this passes.');
  process.exit(1);
}
console.log('release check: passed');
