import { describe, expect, it } from 'vitest';
import { flushPending, offlineText, parsePending, syncTimeText, withoutPending, withPending, type PendingDecision } from '../src/offline.ts';

const d = (approvalId: string, decision: 'allow' | 'deny' | 'always' = 'allow', note?: string): PendingDecision =>
  ({ approvalId, body: note ? { decision, note } : { decision }, at: '2026-12-08T08:00:00.000Z' });

describe('queued decisions', () => {
  it('keeps one decision per approval, the latest', () => {
    const list = withPending(withPending(withPending([], d('a')), d('b')), d('a', 'deny', 'no'));
    expect(list.map(p => [p.approvalId, p.body.decision])).toEqual([['b', 'allow'], ['a', 'deny']]);
    expect(withoutPending(list, ['a']).map(p => p.approvalId)).toEqual(['b']);
    expect(withoutPending(list, ['zzz'])).toBe(list);
  });

  it('reads what was stored, dropping anything malformed', () => {
    expect(parsePending([
      d('a', 'always'),
      { approvalId: 'b', body: { decision: 'allow', answers: { 'Q?': 'yes' }, extra: 1 }, at: 'x' },
      { approvalId: 'c', body: { decision: 'maybe' } },
      { body: { decision: 'allow' } },
      { approvalId: 'e', body: { decision: 'allow', answers: { q: 1 } } },
      null,
    ])).toEqual([
      d('a', 'always'),
      { approvalId: 'b', body: { decision: 'allow', answers: { 'Q?': 'yes' } }, at: 'x' },
      { approvalId: 'e', body: { decision: 'allow' }, at: '' },
    ]);
    expect(parsePending({ nope: true })).toEqual([]);
  });

  it('sends in order; refused ones are done too; a network failure stops and keeps the rest', async () => {
    const sent: string[] = [];
    const refused = new Error('already decided');
    const offline = new Error('Failed to fetch');
    const r = await flushPending([d('a'), d('b'), d('c'), d('e')], async p => {
      if (p.approvalId === 'b') throw refused;
      if (p.approvalId === 'c') throw offline;
      sent.push(p.approvalId);
    }, e => e === refused);
    expect(sent).toEqual(['a']);
    expect(r).toEqual({ done: ['a', 'b'], error: offline });
    expect(await flushPending([d('a')], async () => {}, () => false)).toEqual({ done: ['a'], error: null });
  });
});

describe('the offline banner', () => {
  const now = new Date(2026, 11, 8, 18, 30).getTime();

  it('names the last sync time: today, this week, or a date', () => {
    expect(syncTimeText(new Date(2026, 11, 8, 18, 2).toISOString(), now)).toBe('6:02 pm');
    expect(syncTimeText(new Date(2026, 11, 7, 9, 5).toISOString(), now)).toMatch(/^Mon 9:05 am$/);
    expect(syncTimeText(new Date(2026, 10, 20, 9, 5).toISOString(), now)).toBe('20 Nov, 9:05 am');
  });

  it('falls back when there was never a sync', () => {
    expect(offlineText(new Date(2026, 11, 8, 18, 2).toISOString(), now)).toEqual({
      data: 'Offline. Showing what was here at 6:02 pm.', approvals: 'Approvals send when you’re back.',
    });
    expect(offlineText(null, now).data).toBe('Offline. Showing the last known data.');
    expect(offlineText('garbage', now).data).toBe('Offline. Showing the last known data.');
  });
});
