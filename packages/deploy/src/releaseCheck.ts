// The release check's pure parts (scripts/release-check.ts runs it, and .githooks/pre-push runs that before a push).
// Besides gitleaks, it scans what is about to leave the machine against a private denylist: one regular expression per
// line, kept outside the repo (by default ~/.switchboard/private/denylist.txt), for identifiers that only the owner
// knows are private (host and network names, user names, work names). The denylist is optional: without it the check
// says so and carries on. A hit never prints the matched text, only where it is and which denylist line matched, so the
// report is safe to paste into an issue or a chat.

export interface DenyRule {
  /** 1-based line in the denylist file. */
  line: number;
  re: RegExp;
}

export interface Hit {
  /** A file path, `commit <sha> message`, `commit <sha> author` and so on. */
  where: string;
  /** 1-based line within it, when it has lines. */
  line?: number;
  /** The denylist line that matched. */
  rule: number;
}

/**
 * Parses a denylist: one regex per line, matched case-insensitively. Blank lines and lines starting with # are
 * skipped; surrounding whitespace is trimmed. A bad regex throws, naming its line (never its text).
 */
export function parseDenylist(text: string): DenyRule[] {
  const rules: DenyRule[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const s = raw.trim();
    if (s === '' || s.startsWith('#')) return;
    try {
      rules.push({ line: i + 1, re: new RegExp(s, 'i') });
    } catch {
      throw new Error(`denylist line ${i + 1} is not a valid regular expression`);
    }
  });
  return rules;
}

/** Every rule that matches each line of a text. */
export function scanText(text: string, rules: readonly DenyRule[], where: string): Hit[] {
  const hits: Hit[] = [];
  if (rules.length === 0) return hits;
  text.split(/\r?\n/).forEach((l, i) => {
    for (const r of rules) if (r.re.test(l)) hits.push({ where, line: i + 1, rule: r.line });
  });
  return hits;
}

/** A single-line value (a file name, an author email): every rule that matches it. */
export function scanValue(value: string, rules: readonly DenyRule[], where: string): Hit[] {
  return rules.filter(r => r.re.test(value)).map(r => ({ where, rule: r.line }));
}

/**
 * Scans a file's bytes. Text and binary alike are read as latin1, so an ASCII identifier inside an image's metadata
 * or a model file is still found; a hit in a binary file is reported without a line.
 */
export function scanBytes(bytes: Uint8Array, rules: readonly DenyRule[], where: string): Hit[] {
  const text = Buffer.from(bytes).toString('latin1');
  if (bytes.includes(0)) return scanValue(text, rules, where);
  return scanText(Buffer.from(bytes).toString('utf8'), rules, where);
}

export interface AddedLine {
  file: string;
  line: number;
  text: string;
}

/**
 * The lines a unified diff (`git diff` / `git log -p`) adds, with their file and new line number. The `---`/`+++` file
 * lines count only between `diff --git` and the first hunk, so an added line that itself starts with `++` is still
 * content.
 */
export function addedLines(diff: string): AddedLine[] {
  const out: AddedLine[] = [];
  let file = '';
  let line = 0;
  let header = false;
  for (const l of diff.split(/\r?\n/)) {
    if (l.startsWith('diff --git ')) {
      header = true;
      file = '';
      continue;
    }
    if (header) {
      if (l.startsWith('+++ ')) {
        const p = l.slice(4);
        file = p === '/dev/null' ? '' : p.replace(/^b\//, '');
        continue;
      }
      if (!l.startsWith('@@')) continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (hunk) {
      header = false;
      line = Number(hunk[1]);
      continue;
    }
    if (!file) continue;
    if (l.startsWith('+')) out.push({ file, line: line++, text: l.slice(1) });
    else if (l.startsWith(' ')) line++;
  }
  return out;
}

/** Scans what a diff adds. */
export function scanDiff(diff: string, rules: readonly DenyRule[]): Hit[] {
  if (rules.length === 0) return [];
  return addedLines(diff).flatMap(a => scanValue(a.text, rules, a.file).map(h => ({ ...h, line: a.line })));
}

const ZERO = /^0+$/;

export interface PushUpdate {
  localRef: string;
  localSha: string;
  remoteRef: string;
  remoteSha: string;
}

/** What git hands a pre-push hook on stdin: one line per ref being pushed. */
export function parsePrePush(stdin: string): PushUpdate[] {
  return stdin
    .split(/\r?\n/)
    .map(l => l.trim().split(/\s+/))
    .filter(p => p.length === 4)
    .map(([localRef, localSha, remoteRef, remoteSha]) => ({ localRef, localSha, remoteRef, remoteSha }));
}

/**
 * The `git log` arguments for the commits a push sends: `remote..local` for an existing branch, or everything not
 * already on a remote for a new one. A deletion sends nothing (null).
 */
export function pushRange(u: PushUpdate): string[] | null {
  if (ZERO.test(u.localSha)) return null;
  if (ZERO.test(u.remoteSha)) return [u.localSha, '--not', '--remotes'];
  return [`${u.remoteSha}..${u.localSha}`];
}

/** One line per hit, with no matched text. */
export function formatHits(hits: readonly Hit[]): string[] {
  return hits.map(h => `  ${h.where}${h.line ? `:${h.line}` : ''} ${h.rule === 0 ? 'must not be committed (private assets stay outside the repo)' : `matches denylist line ${h.rule}`}`);
}

/**
 * Paths that must never be committed: 3D models (.glb, .gltf), which are private assets here (a custom companion
 * model), and anything in a private assets overlay folder (`private/overlay/`, `overlay/companion/`; docs/notes/deploy.md).
 * A deleted file is not a problem, so pass added or changed paths. Hits use rule 0 (formatHits words it).
 */
const BLOCKED_PATH = /(^|\/)(private\/overlay\/|overlay\/companion\/)|\.(glb|gltf)$/i;
export function blockedPaths(paths: readonly string[]): string[] {
  return paths.filter(p => BLOCKED_PATH.test(p.replace(/\\/g, '/')));
}
