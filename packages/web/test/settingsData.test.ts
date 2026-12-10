import { describe, expect, it } from 'vitest';
import { parseShowArchived } from '../src/prefs.ts';
import {
  keysToClear, memoryText, parseStatusItems, rootCounts, shortcuts, statusItemOn, STATUS_ITEMS, swVersion, uptimeText, withStatusItem,
} from '../src/settingsData.ts';

describe('status bar items', () => {
  it('every item shows unless it is switched off', () => {
    expect(statusItemOn({}, 'fable')).toBe(true);
    expect(statusItemOn({ fable: false }, 'fable')).toBe(false);
    expect(statusItemOn({ fable: true }, 'fable')).toBe(true);
  });

  it('stores only the items that are off', () => {
    const off = withStatusItem({}, 'spend', false);
    expect(off).toEqual({ spend: false });
    expect(withStatusItem(off, 'spend', true)).toEqual({});
    expect(withStatusItem(off, 'spend', false)).toBe(off);
  });

  it('reads only known items with boolean values', () => {
    expect(parseStatusItems({ bell: false, weekly: 'no', other: false })).toEqual({ bell: false });
    expect(parseStatusItems(null)).toEqual({});
    expect(parseStatusItems([false])).toEqual({});
  });

  it('lists the nine items in the bar order', () => {
    expect(STATUS_ITEMS.map(i => i.id)).toEqual(['connection', 'machines', 'machineStats', 'counts', 'spend', 'bell', 'fiveHour', 'weekly', 'fable']);
  });
});

describe('clearing the offline cache', () => {
  it("removes this app's keys but the theme, the drafts and decisions queued offline", () => {
    expect(keysToClear(['switchboard.theme', 'switchboard.views', 'switchboard.drafts', 'switchboard.pendingDecisions', 'switchboard.lastSync', 'other.key']))
      .toEqual(['switchboard.views', 'switchboard.lastSync']);
  });
});

describe('About and Machines', () => {
  it("reads the build's version from sw.js", () => {
    expect(swVersion("const VERSION = 'a1b2c3d4e5f6';\nconst PRECACHE = [];")).toBe('a1b2c3d4e5f6');
    expect(swVersion('nothing here')).toBeNull();
  });

  it('writes uptimes and memory in short words', () => {
    expect(uptimeText(40)).toBe('40 s');
    expect(uptimeText(8 * 60 + 5)).toBe('8 min');
    expect(uptimeText(5 * 3600 + 12 * 60)).toBe('5 h 12 min');
    expect(uptimeText(3 * 86400 + 4 * 3600 + 59)).toBe('3 d 4 h');
    expect(memoryText(8 * 1024 ** 3, 16 * 1024 ** 3)).toBe('8.0 of 16.0 GB (50%)');
    expect(memoryText(0, 0)).toBe('0.0 of 0.0 GB (0%)');
  });

  it('counts projects per root, the listed ones last', () => {
    expect(rootCounts({ projectDetails: [
      { name: 'a', path: '', root: 'local' }, { name: 'b', path: '', root: 'd' }, { name: 'c', path: '', root: null }, { name: 'e', path: '', root: 'd' },
    ] })).toEqual([{ root: 'd', count: 2 }, { root: 'local', count: 1 }, { root: null, count: 1 }]);
  });
});

describe('tree prefs (shared with WP2)', () => {
  it('reads the sort and grouping, with their defaults', () => {
    expect(parseShowArchived(undefined)).toBe(true);
    expect(parseShowArchived(false)).toBe(false);
  });
});

describe('keyboard shortcuts', () => {
  const row = (rows: { keys: string; does: string }[], does: string) => rows.find(r => r.does.startsWith(does));
  it('names the configured machines, whatever they are called, and uses the first in the examples', () => {
    const rows = shortcuts(['laptop', 'build-box']);
    expect(row(rows, 'At the start of a message')?.keys).toBe('@laptop, @build-box');
    expect(row(rows, 'Send to a project')?.keys).toBe('@laptop/<project>');
    expect(row(rows, 'After the machine')?.does).toBe('After the machine (@laptop!): Bypass mode, asked first');
  });
  it('says @machine before any machine is known', () => {
    const rows = shortcuts([]);
    expect(row(rows, 'At the start of a message')?.keys).toBe('@machine');
    expect(row(rows, 'Send to a project')?.keys).toBe('@machine/<project>');
    expect(new Set(rows.map(r => r.keys)).size).toBe(rows.length);
  });
});
