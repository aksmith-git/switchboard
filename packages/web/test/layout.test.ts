import { describe, expect, it } from 'vitest';
import { chooseLayout, companionPlace } from '../src/layout.ts';

describe('the layout chooser', () => {
  it('picks the layout for each kind of device from the window size alone', () => {
    const cases: Array<[string, number, number, string, boolean]> = [
      ['iPhone mini', 375, 812, 'compact', false],
      ['Duo closed', 382, 618, 'compact', false],
      ['Duo closed, landscape', 594, 406, 'compact', true],
      ['Duo open, portrait', 669, 902, 'medium', false],
      ['Duo open, landscape', 951, 620, 'wide', false],
      ['iPad portrait', 820, 1180, 'medium', false],
      ['iPad landscape', 1180, 820, 'wide', false],
      ['desktop', 1440, 900, 'desktop', false],
      ['iPad landscape, full screen', 1366, 1024, 'desktop', false],
    ];
    for (const [name, w, h, kind, short] of cases) {
      expect({ name, ...chooseLayout(w, h) }).toEqual({ name, kind, short, fold: null, stacked: null });
    }
  });

  it('switches exactly at 600, 900 and 1200 wide and under 450 high', () => {
    expect([599, 600, 899, 900, 1199, 1200].map(w => chooseLayout(w, 800).kind))
      .toEqual(['compact', 'medium', 'medium', 'wide', 'wide', 'desktop']);
    expect(chooseLayout(700, 449).short).toBe(true);
    expect(chooseLayout(700, 450).short).toBe(false);
  });

  it('puts the Wide divider on a reported fold (book pose)', () => {
    const segments = [{ x: 0, y: 0, width: 470, height: 620 }, { x: 481, y: 0, width: 470, height: 620 }];
    expect(chooseLayout(951, 620, segments)).toMatchObject({ kind: 'wide', fold: { divider: 470, gap: 11 }, stacked: null });
    // Order does not matter.
    expect(chooseLayout(951, 620, [...segments].reverse()).fold).toEqual({ divider: 470, gap: 11 });
  });

  it('stacks the conversation over the composer for two segments one above the other (laptop pose)', () => {
    const segments = [{ x: 0, y: 0, width: 951, height: 300 }, { x: 0, y: 320, width: 951, height: 300 }];
    expect(chooseLayout(951, 620, segments)).toMatchObject({ kind: 'wide', fold: null, stacked: { top: 300 } });
  });

  it('ignores one segment or a side-by-side fold outside Wide', () => {
    expect(chooseLayout(951, 620, [{ x: 0, y: 0, width: 951, height: 620 }]).fold).toBeNull();
    expect(chooseLayout(700, 900, [{ x: 0, y: 0, width: 345, height: 900 }, { x: 355, y: 0, width: 345, height: 900 }]).fold).toBeNull();
  });
});

describe('where the companion cat goes (D12)', () => {
  it('in the sidebar view on Desktop and the empty task group on Wide; never on Compact or Medium', () => {
    expect(companionPlace(chooseLayout(1440, 900))).toBe('view');
    expect(companionPlace(chooseLayout(951, 620))).toBe('group');
    expect(companionPlace(chooseLayout(1180, 820))).toBe('group');
    expect(companionPlace(chooseLayout(375, 812))).toBeNull();
    expect(companionPlace(chooseLayout(669, 902))).toBeNull();
  });

  it('never when the window is Short: an iPhone in landscape downloads no three.js or model', () => {
    expect(chooseLayout(932, 430)).toMatchObject({ kind: 'wide', short: true });
    expect(companionPlace(chooseLayout(932, 430))).toBeNull();
    expect(companionPlace(chooseLayout(1440, 430))).toBeNull();
  });
});
