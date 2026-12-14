import { describe, expect, it } from 'vitest';
import type { Settings } from '@switchboard/protocol';
import { inEffect, machineDefaultsOf, validModelName } from '../src/machineDefaults.ts';

const base = { taskModel: null, taskEffort: null, machineDefaults: {} } as unknown as Settings;

describe('machine defaults', () => {
  it('validates names like the task API', () => {
    for (const ok of ['sonnet', 'claude-opus-5-5', 'opus[1m]']) expect(validModelName(ok)).toBe(true);
    for (const no of ['', 'Opus', 'a b', '-x', 'x'.repeat(41)]) expect(validModelName(no)).toBe(false);
  });
  it('reads a machine with none as null/null', () => {
    expect(machineDefaultsOf(base, 'pc')).toEqual({ model: null, effort: null });
    expect(machineDefaultsOf(null, 'pc')).toEqual({ model: null, effort: null });
  });
  it('says where each value comes from', () => {
    const s = { ...base, taskEffort: 'high', machineDefaults: { pc: { model: 'fable', effort: null } } } as Settings;
    expect(inEffect(s, 'pc', { model: 'opus', effort: 'medium' })).toBe('Model: Fable (set for this machine). Effort: high (the all-machines default).');
    expect(inEffect(base, 'mac', { model: 'claude-opus-5-5', effort: 'medium' })).toBe("Model: Opus (Claude's own default here). Effort: medium (Claude's own default here).");
    expect(inEffect(base, 'mac', { model: null, effort: null })).toContain("Claude's own default (the account's)");
    expect(inEffect(base, 'mac', undefined)).toContain('update this machine');
  });
});
