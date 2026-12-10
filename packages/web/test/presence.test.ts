import { describe, expect, it } from 'vitest';
import type { ClientPresence, DeviceKind } from '@switchboard/protocol';
import { deviceKind, IN_FRONT_EVERY_MS, PresenceReporter, REPORT_EVERY_MS, TABLET_MIN_SIDE } from '../src/presence.ts';

function setup(device: DeviceKind = 'desktop') {
  let now = 1_000_000;
  let open = true;
  const sent: ClientPresence[] = [];
  const reporter = new PresenceReporter({ device, now: () => now, send: p => { if (open) sent.push(p); return open; } });
  return {
    reporter, sent,
    advance: (ms: number) => { now += ms; },
    setOpen: (v: boolean) => { open = v; },
  };
}

describe('deviceKind', () => {
  it('calls a small touch-only screen a phone, a big one a tablet, and anything with a hovering pointer a desktop', () => {
    expect(deviceKind(true, 390)).toBe('phone');
    expect(deviceKind(true, 440)).toBe('phone');
    expect(deviceKind(true, TABLET_MIN_SIDE)).toBe('tablet');
    expect(deviceKind(true, 744)).toBe('tablet'); // iPad mini
    expect(deviceKind(true, 1024)).toBe('tablet'); // iPad Pro 12.9"
    expect(deviceKind(false, 1024)).toBe('desktop'); // an iPad with a trackpad
    expect(deviceKind(false, 900)).toBe('desktop');
  });
});

describe('PresenceReporter', () => {
  it('reports on connect as not in use until the user uses the app', () => {
    const { reporter, sent } = setup('phone');
    reporter.connected();
    expect(sent).toEqual([{ kind: 'presence', device: 'phone', endpoint: null, active: false }]);
  });

  it('reports use at once, then at most every REPORT_EVERY_MS', () => {
    const { reporter, sent, advance } = setup();
    reporter.used();
    advance(1000);
    reporter.used();
    advance(REPORT_EVERY_MS - 1001);
    reporter.used();
    expect(sent.map(p => p.active)).toEqual([true]);
    advance(1);
    reporter.used();
    expect(sent.map(p => p.active)).toEqual([true, true]);
  });

  it('retries a use report that could not be sent, and says "in use" on a reconnect right after use', () => {
    const { reporter, sent, advance, setOpen } = setup();
    setOpen(false);
    reporter.used();
    expect(sent).toEqual([]);
    setOpen(true);
    advance(5000);
    reporter.connected();
    expect(sent.map(p => p.active)).toEqual([true]);
    // A reconnect long after the last use says "not in use".
    advance(REPORT_EVERY_MS);
    reporter.connected();
    expect(sent.map(p => p.active)).toEqual([true, false]);
  });

  it('says "away" when a tablet or phone app goes to the background, then reports the next use at once', () => {
    for (const device of ['tablet', 'phone'] as const) {
      const { reporter, sent, advance } = setup(device);
      reporter.setEndpoint('https://push.example/ipad');
      reporter.used();
      advance(1000);
      reporter.hidden();
      expect(sent.slice(1)).toEqual([
        { kind: 'presence', device, endpoint: 'https://push.example/ipad', active: true },
        { kind: 'presence', device, endpoint: 'https://push.example/ipad', active: false, away: true },
      ]);
      // Back in front within REPORT_EVERY_MS: the use still goes out at once.
      advance(1000);
      reporter.used();
      expect(sent.at(-1)).toMatchObject({ active: true });
      expect(sent.at(-1)).not.toHaveProperty('away');
      // A reconnect while it was away says "not in use".
      reporter.hidden();
      reporter.connected();
      expect(sent.at(-1)).toEqual({ kind: 'presence', device, endpoint: 'https://push.example/ipad', active: false });
    }
  });

  it('counts a phone or tablet with the app in front as in use, untouched, at most every REPORT_EVERY_MS', () => {
    for (const device of ['phone', 'tablet'] as const) {
      const { reporter, sent, advance } = setup(device);
      reporter.inFront();
      advance(IN_FRONT_EVERY_MS);
      reporter.inFront();
      advance(REPORT_EVERY_MS - IN_FRONT_EVERY_MS);
      reporter.inFront();
      expect(sent.map(p => p.active)).toEqual([true, true]);
    }
  });

  it('says "in use" on the first connect when the phone app opened in front before the socket was up', () => {
    const { reporter, sent, setOpen } = setup('phone');
    setOpen(false);
    reporter.inFront();
    setOpen(true);
    reporter.connected();
    expect(sent).toEqual([{ kind: 'presence', device: 'phone', endpoint: null, active: true }]);
  });

  it('does not count a desktop tab merely in front', () => {
    const { reporter, sent } = setup('desktop');
    reporter.inFront();
    expect(sent).toEqual([]);
  });

  it('changes nothing when a desktop tab is hidden', () => {
    const { reporter, sent } = setup('desktop');
    reporter.used();
    reporter.hidden();
    reporter.used();
    expect(sent.map(p => p.active)).toEqual([true]);
  });

  it('sends the push endpoint, and reports again when it changes', () => {
    const { reporter, sent } = setup();
    reporter.setEndpoint('https://push.example/pc');
    reporter.setEndpoint('https://push.example/pc');
    reporter.used();
    reporter.setEndpoint(null);
    expect(sent).toEqual([
      { kind: 'presence', device: 'desktop', endpoint: 'https://push.example/pc', active: false },
      { kind: 'presence', device: 'desktop', endpoint: 'https://push.example/pc', active: true },
      { kind: 'presence', device: 'desktop', endpoint: null, active: false },
    ]);
  });
});
