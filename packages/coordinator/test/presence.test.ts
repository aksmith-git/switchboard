import { describe, expect, it } from 'vitest';
import { ACTIVE_MS, Presence, pushRecipients, type ClientState } from '../src/presence.ts';

const PHONE = 'https://push.example/phone';
const PC = 'https://push.example/pc';
const IPAD = 'https://push.example/ipad';
const subs = [{ endpoint: PHONE }, { endpoint: PC }];
const NOW = 1_000_000;
const ends = (list: Array<{ endpoint: string }>) => list.map(s => s.endpoint);

describe('pushRecipients', () => {
  it('sends to every device when no client is in use', () => {
    expect(ends(pushRecipients(subs, [], NOW))).toEqual([PHONE, PC]);
    // Connected but not used, or used too long ago: it does not count.
    const idleDesktop: ClientState = { device: 'desktop', endpoint: PC, activeAt: null };
    const oldPhone: ClientState = { device: 'phone', endpoint: PHONE, activeAt: NOW - ACTIVE_MS };
    expect(ends(pushRecipients(subs, [idleDesktop, oldPhone], NOW))).toEqual([PHONE, PC]);
  });

  it('sends to nobody while the phone is in use, its own subscription included', () => {
    const phone: ClientState = { device: 'phone', endpoint: PHONE, activeAt: NOW - 1000 };
    expect(ends(pushRecipients(subs, [phone], NOW))).toEqual([]);
    expect(ends(pushRecipients(subs, [phone, { device: 'desktop', endpoint: PC, activeAt: null }], NOW))).toEqual([]);
  });

  it('sends to nobody while a desktop is in use, its own subscription included', () => {
    expect(ends(pushRecipients(subs, [{ device: 'desktop', endpoint: null, activeAt: NOW - 5000 }], NOW))).toEqual([]);
    expect(ends(pushRecipients(subs, [{ device: 'desktop', endpoint: PC, activeAt: NOW }], NOW))).toEqual([]);
  });

  it('sends to nobody while a tablet is in use', () => {
    const all = [...subs, { endpoint: IPAD }];
    const tablet: ClientState = { device: 'tablet', endpoint: IPAD, activeAt: NOW - 1000 };
    expect(ends(pushRecipients(all, [tablet, { device: 'phone', endpoint: PHONE, activeAt: null }], NOW))).toEqual([]);
    // A tablet left alone for ACTIVE_MS stops counting.
    expect(ends(pushRecipients(all, [{ ...tablet, activeAt: NOW - ACTIVE_MS }], NOW))).toEqual([PHONE, PC, IPAD]);
  });

  it('sends to everyone again once the last client in use has gone unused for ACTIVE_MS', () => {
    const clients: ClientState[] = [
      { device: 'desktop', endpoint: PC, activeAt: NOW - ACTIVE_MS + 1 },
      { device: 'phone', endpoint: PHONE, activeAt: NOW - ACTIVE_MS - 1 },
    ];
    expect(ends(pushRecipients(subs, clients, NOW))).toEqual([]);
    expect(ends(pushRecipients(subs, clients, NOW + 1))).toEqual([PHONE, PC]);
  });

  it('counts any one of several desktop tabs', () => {
    const clients: ClientState[] = [
      { device: 'desktop', endpoint: PC, activeAt: null },
      { device: 'desktop', endpoint: PC, activeAt: NOW - 1000 },
    ];
    expect(ends(pushRecipients(subs, clients, NOW))).toEqual([]);
  });
});

describe('Presence', () => {
  it('tracks reports per connection: activity sticks until it expires, and a disconnect forgets the client', () => {
    let now = NOW;
    const p = new Presence(() => now);
    const desk = p.connect();
    expect(ends(p.recipients(subs))).toEqual([PHONE, PC]);
    // Connected but not used yet (e.g. reconnecting in the background): it does not count.
    p.report(desk, { kind: 'presence', device: 'desktop', endpoint: null, active: false });
    expect(ends(p.recipients(subs))).toEqual([PHONE, PC]);
    p.report(desk, { kind: 'presence', device: 'desktop', endpoint: null, active: true });
    expect(ends(p.recipients(subs))).toEqual([]);
    // A later report without activity (the page hidden, then shown on a reconnect) keeps the last use.
    now += 60_000;
    p.report(desk, { kind: 'presence', device: 'desktop', endpoint: null, active: false });
    expect(ends(p.recipients(subs))).toEqual([]);
    now += 60_000;
    expect(ends(p.recipients(subs))).toEqual([PHONE, PC]);
    p.report(desk, { kind: 'presence', device: 'desktop', endpoint: null, active: true });
    expect(ends(p.recipients(subs))).toEqual([]);
    p.disconnect(desk);
    expect(ends(p.recipients(subs))).toEqual([PHONE, PC]);
  });

  it('stops counting a phone or tablet at once when its app goes to the background, and again on its next use', () => {
    for (const [device, endpoint] of [['phone', PHONE], ['tablet', IPAD]] as const) {
      let now = NOW;
      const p = new Presence(() => now);
      const id = p.connect();
      p.report(id, { kind: 'presence', device, endpoint, active: true });
      expect(ends(p.recipients(subs))).toEqual([]);
      now += 1000;
      p.report(id, { kind: 'presence', device, endpoint, active: false, away: true });
      expect(ends(p.recipients(subs))).toEqual([PHONE, PC]);
      // Shown again: no report until the user uses it (bringing it to the front counts as a use).
      p.report(id, { kind: 'presence', device, endpoint, active: false });
      expect(ends(p.recipients(subs))).toEqual([PHONE, PC]);
      p.report(id, { kind: 'presence', device, endpoint, active: true });
      expect(ends(p.recipients(subs))).toEqual([]);
    }
  });
});
