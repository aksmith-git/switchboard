import { describe, expect, it } from 'vitest';
import { alwaysGrants, alwaysUpdates, permissionSuggestions } from '../src/permissions.ts';

// As real Claude Code 2.1.337 sent them for `npm --version` (recorded with scripts/probe-claude.ts).
const npm = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm --version' }], behavior: 'allow', destination: 'localSettings' };
const setMode = { type: 'setMode', mode: 'acceptEdits', destination: 'session' };
const deny = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm -rf /' }], behavior: 'deny', destination: 'localSettings' };
const replace = { type: 'replaceRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'localSettings' };
const remove = { type: 'removeRules', rules: [{ toolName: 'Bash', ruleContent: 'git push' }], behavior: 'allow', destination: 'localSettings' };
const dirs = { type: 'addDirectories', directories: ['C:\\code\\shared'], destination: 'session' };

describe('permission suggestions', () => {
  it('keeps a non-empty array of objects as sent, and nothing else', () => {
    const odd = { type: 'somethingNew', anything: [1, { x: 2 }] };
    expect(permissionSuggestions([npm, odd])).toEqual([npm, odd]);
    for (const v of [undefined, null, [], 'addRules', npm, [npm, null], [npm, 'x'], [[npm]]]) expect(permissionSuggestions(v)).toBeNull();
  });
});

describe('what "Always" sends', () => {
  it('keeps only the allow addRules and the addDirectories entries, unchanged and in order', () => {
    expect(alwaysUpdates([setMode, npm, deny, replace, remove, dirs])).toEqual([npm, dirs]);
    expect(alwaysUpdates([npm])![0]).toBe(npm);
  });

  it('is null when nothing is left: no suggestions, or only a mode change, deny, replace or remove', () => {
    for (const s of [null, undefined, [], [setMode], [deny], [replace], [remove], [setMode, deny]]) expect(alwaysUpdates(s)).toBeNull();
  });

  it('skips an entry it could not describe in full, or whose destination it cannot name', () => {
    const broken = [
      { type: 'addRules', rules: 'not a list', behavior: 'allow', destination: 'localSettings' },
      { type: 'addRules', rules: [], behavior: 'allow', destination: 'localSettings' },
      { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls' }, null], behavior: 'allow', destination: 'localSettings' },
      { type: 'addRules', rules: [{ toolName: '  ' }], behavior: 'allow', destination: 'localSettings' },
      { type: 'addRules', rules: [{ toolName: 'Bash' }], destination: 'localSettings' },
      { type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'cliArg' },
      { type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow' },
      { type: 'addDirectories', directories: ['C:\\x', ''], destination: 'session' },
      { type: 'addDirectories', directories: [], destination: 'session' },
    ];
    expect(alwaysUpdates(broken)).toBeNull();
  });
});

describe('what the card says "Always" grants', () => {
  it('names each rule, or the tool of a rule without content, with where it is saved', () => {
    expect(alwaysGrants([npm], 'demo')).toEqual([{ rules: ['npm --version'], where: 'in demo' }]);
    const web = { type: 'addRules', rules: [{ toolName: 'WebSearch' }], behavior: 'allow', destination: 'projectSettings' };
    expect(alwaysGrants([web], 'demo')).toEqual([{ rules: ['WebSearch'], where: 'in demo’s shared settings' }]);
    const user = { ...npm, destination: 'userSettings' };
    expect(alwaysGrants([user], 'demo')).toEqual([{ rules: ['npm --version'], where: 'in every project' }]);
    expect(alwaysGrants([dirs], 'demo')).toEqual([{ rules: ['C:\\code\\shared'], where: 'for the rest of this task' }]);
  });

  it('groups by destination in first-seen order, lists each rule once, and leaves out what "Always" does not send', () => {
    const git = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm --version' }, { toolName: 'Bash', ruleContent: 'git status' }], behavior: 'allow', destination: 'localSettings' };
    expect(alwaysGrants([setMode, npm, deny, dirs, git], 'demo')).toEqual([
      { rules: ['npm --version', 'git status'], where: 'in demo' },
      { rules: ['C:\\code\\shared'], where: 'for the rest of this task' },
    ]);
  });

  it('says "this project" when the project is not known, and has nothing to show without updates', () => {
    expect(alwaysGrants([npm], undefined)).toEqual([{ rules: ['npm --version'], where: 'in this project' }]);
    expect(alwaysGrants([setMode], 'demo')).toEqual([]);
    expect(alwaysGrants(null, 'demo')).toEqual([]);
  });
});
