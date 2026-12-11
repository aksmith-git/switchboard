import { describe, expect, it } from 'vitest';
import type { LiveMessage } from '@switchboard/protocol';
import { LiveConnection, liveUrl, type SocketLike } from '../src/live.ts';

class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  open() { this.readyState = 1; this.onopen?.(); }
  sent: string[] = [];
  deliver(m: LiveMessage) { this.onmessage?.({ data: JSON.stringify(m) }); }
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; this.readyState = 3; this.onclose?.(); }
}

function setup() {
  const sockets: FakeSocket[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const messages: LiveMessage[] = [];
  const statuses: string[] = [];
  const live = new LiveConnection({
    url: 'ws://x/ws',
    open: () => { const s = new FakeSocket(); sockets.push(s); return s; },
    onMessage: m => messages.push(m),
    onStatus: s => statuses.push(s),
    delays: [100, 200, 400],
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
  });
  const fire = () => timers.shift()!.fn();
  return { live, sockets, timers, messages, statuses, fire };
}

const hello: LiveMessage = { kind: 'hello', serverTime: '2026-12-08T00:00:00.000Z' };

describe('the live connection', () => {
  it('reports online on hello and passes every message on', () => {
    const { live, sockets, messages, statuses } = setup();
    live.start();
    sockets[0].open();
    sockets[0].deliver(hello);
    sockets[0].deliver({ kind: 'usage', usage: { limits: [], readAt: null, machine: 'pc' } });
    expect(statuses).toEqual(['online']);
    expect(messages.map(m => m.kind)).toEqual(['hello', 'usage']);
  });

  it('reconnects with growing waits that reset after a hello', () => {
    const { live, sockets, timers, statuses, fire } = setup();
    live.start();
    sockets[0].close();
    expect(timers.map(t => t.ms)).toEqual([100]);
    fire();
    sockets[1].close();
    fire();
    sockets[2].close();
    fire();
    sockets[3].close();
    expect(timers.map(t => t.ms)).toEqual([400]);
    fire();
    sockets[4].open();
    sockets[4].deliver(hello);
    sockets[4].close();
    expect(timers.map(t => t.ms)).toEqual([100]);
    expect(statuses.filter(s => s === 'reconnecting').length).toBe(5);
  });

  it('reconnects at once on wake when the socket is not open, and stays down after stop', () => {
    const { live, sockets, timers } = setup();
    live.start();
    sockets[0].close();
    live.wake();
    expect(sockets.length).toBe(2);
    sockets[1].open();
    live.wake();
    expect(sockets.length).toBe(2);
    live.stop();
    expect(sockets[1].closed).toBe(true);
    timers.length = 0;
    live.wake();
    expect(sockets.length).toBe(2);
  });

  it('sends presence only while the socket is open', () => {
    const { live, sockets } = setup();
    const p = { kind: 'presence', device: 'desktop', endpoint: null, active: true } as const;
    expect(live.send(p)).toBe(false);
    live.start();
    expect(live.send(p)).toBe(false);
    sockets[0].open();
    expect(live.send(p)).toBe(true);
    expect(sockets[0].sent.map(d => JSON.parse(d) as unknown)).toEqual([p]);
    sockets[0].close();
    expect(live.send(p)).toBe(false);
  });

  it('ignores messages that are not JSON', () => {
    const { live, sockets, messages } = setup();
    live.start();
    sockets[0].onmessage?.({ data: 'not json' });
    expect(messages).toEqual([]);
  });

  it('builds the address from the page', () => {
    expect(liveUrl({ protocol: 'https:', host: 'mac.tail.ts.net' })).toBe('wss://mac.tail.ts.net/ws');
    expect(liveUrl({ protocol: 'http:', host: '127.0.0.1:7700' })).toBe('ws://127.0.0.1:7700/ws');
  });
});
