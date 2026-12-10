import { describe, expect, it } from 'vitest';
import {
  addedLines, blockedPaths, formatHits, parseDenylist, parsePrePush, pushRange, scanBytes, scanDiff, scanText, scanValue,
} from '../src/releaseCheck.ts';

describe('parseDenylist', () => {
  it('reads one case-insensitive regex per line, skipping blanks and comments, keeping line numbers', () => {
    const rules = parseDenylist('# private names\n\nsecret-host\n  100\\.64\\.0\\.9  \r\n#another\nACME');
    expect(rules.map(r => r.line)).toEqual([3, 4, 6]);
    expect(rules[0].re.test('SECRET-HOST.example')).toBe(true);
    expect(rules[1].re.test('100.64.0.9')).toBe(true);
    expect(rules[1].re.test('100.64.0.90')).toBe(true);
    expect(rules[2].re.test('acme corp')).toBe(true);
  });

  it('is empty for an empty file', () => {
    expect(parseDenylist('')).toEqual([]);
    expect(parseDenylist('# only a comment\n')).toEqual([]);
  });

  it('names the line of a bad regex without echoing it', () => {
    expect(() => parseDenylist('ok\nsecret(')).toThrow('denylist line 2 is not a valid regular expression');
    try {
      parseDenylist('ok\nsecret(');
    } catch (e) {
      expect(String(e)).not.toContain('secret');
    }
  });
});

describe('scanning', () => {
  const rules = parseDenylist('secret-host\n\\bsam\\b');

  it('finds every matching rule on every line of a text', () => {
    expect(scanText('nothing\nssh secret-host as Sam\nsample', rules, 'a.md')).toEqual([
      { where: 'a.md', line: 2, rule: 1 },
      { where: 'a.md', line: 2, rule: 2 },
    ]);
  });

  it('finds nothing with no rules', () => {
    expect(scanText('secret-host', [], 'a.md')).toEqual([]);
    expect(scanDiff('+++ b/a\n@@ -0,0 +1 @@\n+secret-host', [])).toEqual([]);
  });

  it('scans single values such as an author email or a path', () => {
    expect(scanValue('sam@example.com', rules, 'commit abc author')).toEqual([{ where: 'commit abc author', rule: 2 }]);
    expect(scanValue('docs/readme.md', rules, 'path')).toEqual([]);
  });

  it('finds ASCII identifiers inside binary files, without a line', () => {
    const bytes = new Uint8Array([0x89, 0x50, 0, 1, ...Buffer.from('tEXt host=secret-host'), 0, 0xff]);
    expect(scanBytes(bytes, rules, 'icon.png')).toEqual([{ where: 'icon.png', rule: 1 }]);
    expect(scanBytes(Buffer.from('a\nsecret-host'), rules, 'x.txt')).toEqual([{ where: 'x.txt', line: 2, rule: 1 }]);
  });
});

describe('addedLines and scanDiff', () => {
  const diff = [
    'diff --git a/docs/a.md b/docs/a.md',
    'index 1111111..2222222 100644',
    '--- a/docs/a.md',
    '+++ b/docs/a.md',
    '@@ -10,3 +10,4 @@ heading',
    ' kept',
    '-removed secret-host',
    '+added line',
    '+now on secret-host',
    ' kept too',
    'diff --git a/old.md b/old.md',
    'deleted file mode 100644',
    '--- a/old.md',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-secret-host',
    'diff --git a/new.md b/new.md',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/new.md',
    '@@ -0,0 +1,2 @@',
    '+first',
    '+++ not a header: secret-host',
  ].join('\n');

  it('lists only added lines, with their new line numbers, including ones that start with ++', () => {
    expect(addedLines(diff)).toEqual([
      { file: 'docs/a.md', line: 11, text: 'added line' },
      { file: 'docs/a.md', line: 12, text: 'now on secret-host' },
      { file: 'new.md', line: 1, text: 'first' },
      { file: 'new.md', line: 2, text: '++ not a header: secret-host' },
    ]);
  });

  it('reports hits in added lines only, never removed ones', () => {
    const hits = scanDiff(diff, parseDenylist('secret-host'));
    expect(hits).toEqual([{ where: 'docs/a.md', line: 12, rule: 1 }, { where: 'new.md', line: 2, rule: 1 }]);
  });
});

describe('parsePrePush and pushRange', () => {
  const sha = (c: string): string => c.repeat(40);

  it('reads the refs git hands the hook', () => {
    const updates = parsePrePush(`refs/heads/main ${sha('a')} refs/heads/main ${sha('b')}\n\n`);
    expect(updates).toEqual([{ localRef: 'refs/heads/main', localSha: sha('a'), remoteRef: 'refs/heads/main', remoteSha: sha('b') }]);
  });

  it('is remote..local for an existing branch, everything off the remotes for a new one, nothing for a delete', () => {
    expect(pushRange({ localRef: 'm', localSha: sha('a'), remoteRef: 'm', remoteSha: sha('b') })).toEqual([`${sha('b')}..${sha('a')}`]);
    expect(pushRange({ localRef: 'm', localSha: sha('a'), remoteRef: 'm', remoteSha: sha('0') })).toEqual([sha('a'), '--not', '--remotes']);
    expect(pushRange({ localRef: '(delete)', localSha: sha('0'), remoteRef: 'm', remoteSha: sha('b') })).toBeNull();
  });
});

describe('formatHits', () => {
  it('says where and which rule, never the matched text', () => {
    expect(formatHits([{ where: 'a.md', line: 3, rule: 2 }, { where: 'commit abc author', rule: 5 }])).toEqual([
      '  a.md:3 matches denylist line 2',
      '  commit abc author matches denylist line 5',
    ]);
  });
});

describe('blockedPaths', () => {
  it('blocks 3D models and private overlay paths, nothing else', () => {
    expect(blockedPaths([
      'packages/web/public/companion/cat.glb', 'x/Model.GLB', 'a/b.gltf', 'private/overlay/companion/cat.glb',
      'overlay/companion/x.bin', 'packages/web/public/sw.js', 'docs/notes/deploy.md', 'packages/web/src/companion/CatScene.tsx',
    ])).toEqual(['packages/web/public/companion/cat.glb', 'x/Model.GLB', 'a/b.gltf', 'private/overlay/companion/cat.glb', 'overlay/companion/x.bin']);
  });
  it('understands Windows separators', () => {
    expect(blockedPaths(['packages\\web\\public\\companion\\cat.glb'])).toHaveLength(1);
  });
});
