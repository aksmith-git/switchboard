import { describe, expect, it } from 'vitest';
import { buildBrief, extractRefs } from '../src/router/brief.ts';

describe('extractRefs', () => {
  it('finds commits, branches and file paths', () => {
    const refs = extractRefs(
      'Fixed it in src/My.App/Tests/OrderTests.cs and docs\\notes.md, committed 3f9a2c1 on branch fix/order-total, '
      + 'pushed to origin/fix/order-total. See https://dev.azure.com/x/y/commit/abcdef1234 for CI.',
    );
    expect(refs.commits).toEqual(['3f9a2c1']);
    expect(refs.branches).toEqual(['fix/order-total']);
    expect(refs.files).toEqual(['src/My.App/Tests/OrderTests.cs', 'docs\\notes.md']);
  });

  it('ignores words and numbers that only look like hashes', () => {
    expect(extractRefs('added 1234567 rows to the cafebabe table').commits).toEqual([]);
  });
});

describe('buildBrief', () => {
  it('carries the instructions, the result and the references', () => {
    const brief = buildBrief({
      instructions: 'pull abc1234 and run the iOS build',
      from: { machine: 'pc', project: 'my-app', title: 'Fix the test', result: 'Pushed abc1234 to branch main.' },
    });
    expect(brief).toBe([
      'Handoff from the pc (project my-app, task "Fix the test").',
      '',
      'Instructions:',
      'pull abc1234 and run the iOS build',
      '',
      'What the pc task reported:',
      'Pushed abc1234 to branch main.',
      '',
      'References it mentioned:',
      '- Commits: abc1234',
      '- Branches: main',
      '',
      'Files are not copied between machines: get the code through the repository (pull the commits or branch above).',
    ].join('\n'));
  });

  it('says so when the source task has no result yet', () => {
    const brief = buildBrief({ instructions: 'carry on', from: { machine: 'mac', project: 'ios', title: 't', result: null } });
    expect(brief).toContain('(it has not reported a result yet)');
    expect(brief).not.toContain('References it mentioned');
  });
});
