import { describe, expect, it } from 'vitest';
import { diffStats, foldContext, lineDiff, toolDiff, type DiffLine } from '../src/diff.ts';

const show = (lines: readonly DiffLine[]) => lines.map(l => (l.kind === 'skip' ? `…${l.count}` : l.kind === 'gap' ? '~' : `${{ add: '+', del: '-', same: ' ' }[l.kind]}${l.text}`));

describe('line diff', () => {
  it('keeps common lines and marks the changed ones, removed before added', () => {
    expect(show(lineDiff('a\nb\nc\nd', 'a\nB\nc\nd\ne'))).toEqual([' a', '-b', '+B', ' c', ' d', '+e']);
  });

  it('handles empty sides, a trailing newline and CRLF', () => {
    expect(show(lineDiff('', 'x\ny\n'))).toEqual(['+x', '+y']);
    expect(show(lineDiff('x\r\ny', ''))).toEqual(['-x', '-y']);
    expect(show(lineDiff('same\n', 'same'))).toEqual([' same']);
  });

  it('finds the longest common run inside a changed middle', () => {
    expect(show(lineDiff('1\n2\n3\n4\n5', '1\nx\n3\n4\ny'))).toEqual([' 1', '-2', '+x', ' 3', ' 4', '-5', '+y']);
  });

  it('gives up on line matching for huge inputs but still shows every line', () => {
    const a = Array.from({ length: 600 }, (_, i) => `a${i}`).join('\n');
    const b = Array.from({ length: 600 }, (_, i) => `b${i}`).join('\n');
    const d = lineDiff(a, b);
    expect(diffStats(d)).toEqual({ added: 600, removed: 600 });
    expect(d[0]).toEqual({ kind: 'del', text: 'a0' });
  });
});

describe('folding unchanged lines', () => {
  it('keeps three lines of context around each change and folds the rest', () => {
    const a = Array.from({ length: 20 }, (_, i) => `l${i}`);
    const b = [...a];
    b[10] = 'changed';
    expect(show(foldContext(lineDiff(a.join('\n'), b.join('\n'))))).toEqual(['…7', ' l7', ' l8', ' l9', '-l10', '+changed', ' l11', ' l12', ' l13', '…6']);
  });

  it('leaves a diff with no change alone', () => {
    expect(show(foldContext(lineDiff('a\nb', 'a\nb')))).toEqual([' a', ' b']);
  });
});

describe('tool diffs', () => {
  it('diffs an Edit', () => {
    expect(show(toolDiff('Edit', { file_path: 'x.ts', old_string: 'let a = 1;', new_string: 'const a = 1;\nexport { a };' })!))
      .toEqual(['-let a = 1;', '+const a = 1;', '+export { a };']);
  });

  it('joins the edits of a MultiEdit with a gap', () => {
    const d = toolDiff('MultiEdit', { file_path: 'x', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: '' }] });
    expect(show(d!)).toEqual(['-a', '+b', '~', '-c']);
  });

  it('shows Write content as all new', () => {
    const d = toolDiff('Write', { file_path: 'CHANGELOG.md', content: '# Changelog\n- one\n' })!;
    expect(show(d)).toEqual(['+# Changelog', '+- one']);
    expect(diffStats(d)).toEqual({ added: 2, removed: 0 });
  });

  it('is null for other tools and for inputs without the fields (or cut short by the coordinator)', () => {
    expect(toolDiff('Bash', { command: 'ls' })).toBeNull();
    expect(toolDiff('Edit', { truncated: true, preview: '{' })).toBeNull();
    expect(toolDiff('MultiEdit', { edits: [{ old_string: 'a' }] })).toBeNull();
    expect(toolDiff('Write', null)).toBeNull();
  });
});
