import { describe, expect, it } from 'vitest';
import { CreateTaskBody, DecisionBody, EventsQuery, PatchThreadBody, PushSubscribeBody, RenameThreadBody, SettingsBody, TaskMessageBody, ThreadMessageBody } from '../src/index.ts';

describe('client request bodies', () => {
  it('fills in the task defaults and rejects unknown fields', () => {
    expect(CreateTaskBody.parse({ machine: 'pc', project: 'my-app', prompt: 'fix it' }))
      .toEqual({ machine: 'pc', project: 'my-app', prompt: 'fix it', mode: 'auto', ifOffline: 'refuse' });
    expect(() => CreateTaskBody.parse({ machine: 'pc', project: 'my-app', prompt: 'x', args: ['--x'] })).toThrow();
    expect(() => CreateTaskBody.parse({ machine: 'pc', project: '../etc', prompt: 'x' })).toThrow();
    expect(() => CreateTaskBody.parse({ machine: 'PC', project: 'a', prompt: 'x' })).toThrow();
  });

  it('accepts a decision with answers and nothing else', () => {
    expect(DecisionBody.parse({ decision: 'allow', answers: { 'Tea or coffee?': 'Tea' } }).answers).toEqual({ 'Tea or coffee?': 'Tea' });
    expect(() => DecisionBody.parse({ decision: 'maybe' })).toThrow();
    expect(DecisionBody.parse({ decision: 'always' })).toEqual({ decision: 'always' });
    expect(() => DecisionBody.parse({ decision: 'always', updatedPermissions: [] })).toThrow();
  });

  it('renames a thread to 1 to 200 characters, without surrounding spaces', () => {
    expect(RenameThreadBody.parse({ title: '  Fix the order total ' })).toEqual({ title: 'Fix the order total' });
    expect(RenameThreadBody.parse({ title: 'x'.repeat(200) }).title).toHaveLength(200);
    expect(() => RenameThreadBody.parse({ title: 'x'.repeat(201) })).toThrow();
    expect(() => RenameThreadBody.parse({ title: '   ' })).toThrow();
    expect(() => RenameThreadBody.parse({})).toThrow();
    expect(() => RenameThreadBody.parse({ title: 'a', pinned: true })).toThrow();
  });

  it('takes a thread\'s work status and parking note: a trimmed next step and a real calendar day', () => {
    expect(PatchThreadBody.parse({ workStatus: 'parked', nextStep: '  Send the quote ', reviewOn: '2028-02-29' }))
      .toEqual({ workStatus: 'parked', nextStep: 'Send the quote', reviewOn: '2028-02-29' });
    expect(PatchThreadBody.parse({ reviewOn: null })).toEqual({ reviewOn: null });
    expect(PatchThreadBody.parse({ nextStep: 'x'.repeat(500) }).nextStep).toHaveLength(500);
    for (const bad of [
      { workStatus: 'paused' }, { nextStep: '' }, { nextStep: '  ' }, { nextStep: 'x'.repeat(501) }, { nextStep: null },
      { reviewOn: '2027-02-29' }, { reviewOn: '2027-13-01' }, { reviewOn: '2027-1-5' }, { reviewOn: '2027-01-12T00:00:00Z' }, { reviewOn: '' },
    ]) expect(() => PatchThreadBody.parse(bad), JSON.stringify(bad)).toThrow();
  });

  it('coerces paging numbers from the query string', () => {
    expect(EventsQuery.parse({ after: '12' })).toEqual({ after: 12, limit: 500 });
    expect(EventsQuery.parse({})).toEqual({ after: 0, limit: 500 });
    expect(() => EventsQuery.parse({ after: '-1' })).toThrow();
  });

  it('takes a browser push subscription as PushSubscription.toJSON() gives it', () => {
    const sub = { endpoint: 'https://web.push.apple.com/abc', expirationTime: null, keys: { p256dh: 'p', auth: 'a' } };
    expect(PushSubscribeBody.parse(sub).endpoint).toBe('https://web.push.apple.com/abc');
    expect(() => SettingsBody.parse({ usageAlerts: 'yes' })).toThrow();
  });
});

describe('message bodies with attachments', () => {
  const id = 'up_' + 'a1'.repeat(8);
  it('accept empty text with an attachment, refuse empty text without', () => {
    expect(TaskMessageBody.parse({ text: '', attachments: [id] }).attachments).toEqual([id]);
    expect(ThreadMessageBody.parse({ text: '', attachments: [id] }).attachments).toEqual([id]);
    expect(CreateTaskBody.parse({ machine: 'pc', project: 'a', prompt: '', attachments: [id] }).attachments).toEqual([id]);
    expect(() => TaskMessageBody.parse({ text: '  ' })).toThrow();
    expect(() => ThreadMessageBody.parse({ text: '', attachments: [] })).toThrow();
  });
  it('refuse a bad id and more than 10', () => {
    expect(() => TaskMessageBody.parse({ text: 'x', attachments: ['nope'] })).toThrow();
    expect(() => TaskMessageBody.parse({ text: 'x', attachments: Array(11).fill(id) })).toThrow();
  });
});
