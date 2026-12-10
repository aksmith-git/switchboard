import { describe, expect, it } from 'vitest';
import { ContinueSessionBody, SessionPreviewQuery, SessionsQuery, ThreadMessageBody } from '../src/index.ts';

describe('client request bodies: router and sessions', () => {
  it('takes a thread message, refusing offline machines unless asked to hold', () => {
    expect(ThreadMessageBody.parse({ text: '@pc go' })).toEqual({ text: '@pc go', ifOffline: 'refuse' });
    expect(ThreadMessageBody.parse({ text: 'x', ifOffline: 'hold' }).ifOffline).toBe('hold');
    expect(() => ThreadMessageBody.parse({ text: '' })).toThrow();
    expect(() => ThreadMessageBody.parse({ text: 'x', machine: 'pc' })).toThrow();
  });

  it('continues a session as a fork in auto mode by default', () => {
    const id = '0b6f3f9e-2a4c-4f1e-9b7d-3c2a1e0f9d8c';
    expect(ContinueSessionBody.parse({ machine: 'pc', project: 'demo' })).toEqual({ machine: 'pc', project: 'demo', fork: true, mode: 'auto' });
    expect(ContinueSessionBody.parse({ machine: 'pc', project: 'demo', fork: false, threadId: id, prompt: 'go' }).threadId).toBe(id);
    expect(() => ContinueSessionBody.parse({ machine: 'pc', project: 'demo', threadId: 'nope' })).toThrow();
  });

  it('reads session queries from the query string', () => {
    expect(SessionsQuery.parse({ machine: 'pc', project: 'demo' })).toEqual({ machine: 'pc', project: 'demo' });
    expect(SessionPreviewQuery.parse({ machine: 'pc', project: 'demo', limit: '20' }).limit).toBe(20);
    expect(SessionPreviewQuery.parse({ machine: 'pc', project: 'demo' }).limit).toBe(50);
    expect(() => SessionsQuery.parse({ machine: 'pc' })).toThrow();
  });
});
