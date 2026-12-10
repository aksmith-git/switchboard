import { describe, expect, it } from 'vitest';
import { defaultOptionLabel, isEffort, modelChoices, modelName, pillLabels, sameModel } from '../src/modelEffort.ts';

describe('modelName', () => {
  it('names the aliases, the family of a full name, and anything else as given', () => {
    expect(modelName('sonnet')).toBe('Sonnet');
    expect(modelName('FABLE')).toBe('Fable');
    expect(modelName('claude-opus-4-5')).toBe('Opus');
    expect(modelName('custom-x')).toBe('custom-x');
  });
});

describe('pillLabels: a task (no fallback)', () => {
  it('shows "Default" when nothing is set', () => {
    expect(pillLabels({ model: null, effort: null })).toMatchObject({ full: 'Default', medium: 'Default', short: 'Default' });
  });

  it('shows the model and the effort, and the initial letter when short', () => {
    expect(pillLabels({ model: 'sonnet', effort: 'high' })).toMatchObject({ full: 'Sonnet · high', medium: 'Sonnet · high', short: 'S · high' });
    expect(pillLabels({ model: 'haiku', effort: null })).toMatchObject({ full: 'Haiku', medium: 'Haiku', short: 'Haiku' });
    expect(pillLabels({ model: null, effort: 'max' })).toMatchObject({ full: 'Default · max', medium: 'Default · max', short: 'Default · max' });
  });

  it('spells everything out in the title', () => {
    expect(pillLabels({ model: 'opus', effort: null }, null, 'Task model and effort').title).toBe('Task model and effort: Opus, effort default');
    expect(pillLabels({ model: null, effort: null }).title).toBe("Model and effort: Claude's default, effort default");
  });
});

describe('pillLabels: the Router tab (Settings as the fallback)', () => {
  it('falls back visibly: "Default (Sonnet)"', () => {
    const l = pillLabels({ model: null, effort: null }, { model: 'sonnet', effort: null });
    expect(l).toMatchObject({ full: 'Default (Sonnet)', medium: 'Sonnet', short: 'Sonnet' });
    expect(l.title).toBe("Model and effort: Sonnet (from Settings), effort default");
  });

  it('puts both inherited values inside the brackets', () => {
    expect(pillLabels({ model: null, effort: null }, { model: 'opus', effort: 'high' })).toMatchObject({
      full: 'Default (Opus · high)', medium: 'Opus · high', short: 'O · high',
    });
  });

  it("the thread's own values win, an inherited model still shows as Default ( )", () => {
    expect(pillLabels({ model: 'haiku', effort: null }, { model: 'opus', effort: 'low' })).toMatchObject({ full: 'Haiku · low', medium: 'Haiku · low' });
    expect(pillLabels({ model: null, effort: 'max' }, { model: 'opus', effort: 'low' })).toMatchObject({ full: 'Default (Opus) · max', medium: 'Opus · max' });
  });

  it('with no Settings defaults, it is just "Default"', () => {
    expect(pillLabels({ model: null, effort: null }, { model: null, effort: null }).full).toBe('Default');
  });
});

describe('the menu', () => {
  it('labels Default with its fallback', () => {
    expect(defaultOptionLabel(null, 'model')).toBe('Default');
    expect(defaultOptionLabel('sonnet', 'model')).toBe('Default (Sonnet)');
    expect(defaultOptionLabel('high', 'effort')).toBe('Default (high)');
  });

  it('lists Default and the aliases, plus a full name in use', () => {
    expect(modelChoices(null).map(c => c.label)).toEqual(['Default', 'Fable', 'Opus', 'Sonnet', 'Haiku']);
    expect(modelChoices('Sonnet').map(c => c.label)).toHaveLength(5);
    expect(modelChoices('claude-opus-4-5').map(c => c.id)).toEqual([null, 'fable', 'opus', 'sonnet', 'haiku', 'claude-opus-4-5']);
  });

  it('compares models without case, and knows the effort levels', () => {
    expect(sameModel('Opus', 'opus')).toBe(true);
    expect(sameModel(null, null)).toBe(true);
    expect(sameModel(null, 'opus')).toBe(false);
    expect(isEffort('xhigh')).toBe(true);
    expect(isEffort('ultra')).toBe(false);
  });
});
