import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readClaudeDefaults } from '../src/claudeDefaults.ts';

describe('readClaudeDefaults', () => {
  it('reads only the model and effort level', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cd-'));
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ model: 'opus', effortLevel: 'high', env: { K: 'secret' } }));
    expect(readClaudeDefaults(dir)).toEqual({ model: 'opus', effort: 'high' });
  });
  it('gives null model/effort when unset, and null when there is no file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cd-'));
    writeFileSync(join(dir, 'settings.json'), '{}');
    expect(readClaudeDefaults(dir)).toEqual({ model: null, effort: null });
    expect(readClaudeDefaults(join(dir, 'missing'))).toBeNull();
  });
});
