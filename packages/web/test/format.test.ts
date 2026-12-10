import { describe, expect, it } from 'vitest';
import { highestLimit, money, plainText, resetText, showsDetailBanner, statusUsage, taskBusy, taskStateLabel, taskStateTone, timeAgo, toolDetail, usageTone } from '../src/format.ts';

const now = Date.parse('2026-12-08T10:00:00.000Z');
const ago = (s: number) => new Date(now - s * 1000).toISOString();
const ahead = (min: number) => new Date(now + min * 60_000).toISOString();

describe('formatting', () => {
  it('names task states and marks the busy ones', () => {
    expect([taskStateLabel('waiting'), taskStateTone('waiting')]).toEqual(['Needs you', 'needs']);
    expect([taskStateLabel('idle'), taskStateTone('failed')]).toEqual(['Done', 'danger']);
    expect(['starting', 'working', 'waiting', 'idle'].map(s => taskBusy(s as never))).toEqual([true, true, true, false]);
  });

  it('says how long ago', () => {
    expect([ago(10), ago(300), ago(7200), ago(3 * 86_400)].map(t => timeAgo(t, now))).toEqual(['now', '5 min', '2 h', '3 d']);
  });

  it('says when a limit resets', () => {
    expect(resetText(ahead(25), now)).toBe('resets in 25 min');
    expect(resetText(ahead(130), now)).toBe('resets in 2 h 10 min');
    expect(resetText(ahead(-1), now)).toBe('reset');
    expect(resetText(null, now)).toBe('');
    expect(resetText(ahead(3 * 24 * 60), now)).toMatch(/^resets \w{3}/);
  });

  it('shows money and the highest limit with its tone', () => {
    expect([money(0), money(0.0123), money(1.5)]).toEqual(['$0', '$0.012', '$1.50']);
    const limits = [
      { limit: 'five_hour', label: 'Session (5hr)', percent: 40, resetsAt: null, status: 'allowed' },
      { limit: 'seven_day', label: 'Weekly (7 day)', percent: 82, resetsAt: null, status: 'allowed_warning' },
    ];
    expect(highestLimit(limits)?.limit).toBe('seven_day');
    expect(highestLimit([])).toBeNull();
    expect([usageTone(50), usageTone(80), usageTone(95)]).toEqual(['ok', 'warn', 'danger']);
  });

  it('shows the weekly limit in the status bar, or the highest when there is no weekly one', () => {
    const five = { limit: 'five_hour', label: 'Session (5hr)', percent: 90, resetsAt: null, status: 'allowed' };
    const week = { limit: 'seven_day', label: 'Weekly (7 day)', percent: 72, resetsAt: null, status: 'allowed' };
    expect(statusUsage([five, week])?.limit).toBe('seven_day');
    expect(statusUsage([five])?.limit).toBe('five_hour');
    expect(statusUsage([])).toBeNull();
  });
});

describe('plainText', () => {
  it('drops markdown markers from a one-line summary of a reply', () => {
    expect(plainText('Both files are pure functions. `layoutKind(width)` picks the size class. - **Size classes**: compact, medium'))
      .toBe('Both files are pure functions. layoutKind(width) picks the size class. · Size classes: compact, medium');
  });
  it('keeps link text, drops headings, fences, quotes and emphasis', () => {
    expect(plainText('## Plan ```ts const x = 1 ``` see [the spec](docs/spec.md) and *this* > quoted __bold__'))
      .toBe('Plan const x = 1 see the spec and this quoted bold');
  });
  it('leaves snake_case, a*b maths and a lone dash in a word alone', () => {
    expect(plainText('rename user_id to owner_id, 2*3*4 = 24, re-run')).toBe('rename user_id to owner_id, 2*3*4 = 24, re-run');
  });
  it('starts cleanly when the reply starts with a list item', () => {
    expect(plainText('- first item - second item')).toBe('first item · second item');
  });
});

describe('toolDetail', () => {
  it('drops the tool name the summary starts with, since the name is shown beside it', () => {
    expect(toolDetail('Bash', 'Bash: npm test -- --coverage')).toBe('npm test -- --coverage');
    expect(toolDetail('AskUserQuestion', 'AskUserQuestion: Which database?')).toBe('Which database?');
  });
  it('is empty when the summary is only the name, and unchanged when it does not start with it', () => {
    expect(toolDetail('TodoWrite', 'TodoWrite')).toBe('');
    expect(toolDetail('Bash', 'npm test')).toBe('npm test');
  });
});

describe('showsDetailBanner', () => {
  it('shows the banner where the detail explains the state, not for a finished turn that repeats the reply', () => {
    expect((['paused', 'failed', 'interrupted', 'expired', 'held'] as const).every(showsDetailBanner)).toBe(true);
    expect((['idle', 'working', 'starting', 'waiting', 'queued', 'asleep', 'stopped'] as const).some(showsDetailBanner)).toBe(false);
  });
});
