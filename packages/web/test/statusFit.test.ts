import { describe, expect, it } from 'vitest';
import { fitStatus, formKey, parseStatusItems, sameFit, statusPlan, STATUS_ITEM_IDS, type StatusSlot } from '../src/statusFit.ts';

const none = new Set<never>();

/** Widths of every form, as a desktop status bar measures them with two machines. */
const W: Record<string, number> = {
  [formKey('connection', 'icon')]: 28, [formKey('connection', 'ms')]: 64, [formKey('connection', 'offline')]: 110,
  [formKey('machines', 'dots')]: 40, [formKey('machines', 'named')]: 130, [formKey('machines', 'stats')]: 300,
  [formKey('counts', 'full')]: 90, [formKey('spend', 'full')]: 50, [formKey('bell', 'full')]: 36,
  [formKey('fiveHour', 'full')]: 100, [formKey('weekly', 'full')]: 50, [formKey('fable', 'full')]: 70,
};
const total = (fit: Map<StatusSlot, string>) => [...fit].reduce((n, [s, f]) => n + W[formKey(s, f)], 0);
const obj = (fit: Map<StatusSlot, string>) => Object.fromEntries(fit);

describe('status bar fitting', () => {
  it('shows every item in its largest form when there is room', () => {
    const fit = fitStatus(statusPlan('desktop', 'all', none, true), W, 2000);
    expect(obj(fit)).toEqual({
      connection: 'ms', machines: 'stats', counts: 'full', spend: 'full', bell: 'full', fiveHour: 'full', weekly: 'full', fable: 'full',
    });
  });

  it('drops the least important forms first as the bar narrows, shrinking the machines before they go', () => {
    const plan = statusPlan('medium', 'all', none, true);
    const at = (w: number) => obj(fitStatus(plan, W, w));
    // All: 64 + 300 + 90 + 50 + 36 + 100 + 50 + 70 = 760.
    expect(at(760).fable).toBe('full');
    expect(at(759).fable).toBeUndefined();
    expect(at(690).machines).toBe('stats');
    expect(at(690).fable).toBeUndefined();
    // Without the meters the machines keep their names: fable (70) can come back once 170 is freed.
    expect(at(689)).toEqual({ connection: 'ms', machines: 'named', counts: 'full', spend: 'full', bell: 'full', fiveHour: 'full', weekly: 'full', fable: 'full' });
    expect(at(300)).toEqual({ connection: 'ms', machines: 'dots', counts: 'full', bell: 'full', weekly: 'full' });
    expect(at(160)).toEqual({ connection: 'icon', machines: 'dots', bell: 'full', weekly: 'full' });
    expect(at(30)).toEqual({ connection: 'icon' });
    expect(at(0)).toEqual({});
  });

  it('never uses more than the room it has', () => {
    const plan = statusPlan('desktop', 'all', none, true);
    for (let w = 0; w <= 900; w += 7) expect(total(fitStatus(plan, W, w))).toBeLessThanOrEqual(w);
  });

  it('keeps the phone to the connection, machines as dots, the bell and weekly', () => {
    const plan = statusPlan('compact', 'all', none, true);
    expect(plan.map(p => p.slot)).toEqual(['connection', 'machines', 'bell', 'weekly']);
    expect(plan.find(p => p.slot === 'machines')!.forms.map(f => f.form)).toEqual(['dots']);
    expect(obj(fitStatus(plan, W, 375))).toEqual({ connection: 'ms', machines: 'dots', bell: 'full', weekly: 'full' });
  });

  it('splits the items between the halves on Wide', () => {
    expect(statusPlan('wide', 'left', none, true).map(p => p.slot)).toEqual(['connection', 'machines', 'counts']);
    expect(statusPlan('wide', 'right', none, true).map(p => p.slot)).toEqual(['spend', 'bell', 'fiveHour', 'weekly', 'fable']);
  });

  it('hides toggled items; CPU and memory off keeps the machines named', () => {
    const plan = statusPlan('desktop', 'all', new Set(['spend', 'fable', 'machineStats'] as const), true);
    expect(plan.map(p => p.slot)).toEqual(['connection', 'machines', 'counts', 'bell', 'fiveHour', 'weekly']);
    expect(obj(fitStatus(plan, W, 2000)).machines).toBe('named');
  });

  it('always shows the connection while offline, first of all, whatever the toggles say', () => {
    const plan = statusPlan('compact', 'all', new Set(['connection'] as const), false);
    expect(plan[0]).toEqual({ slot: 'connection', forms: [{ form: 'offline', priority: 0 }] });
    expect(obj(fitStatus(plan, W, 150))).toEqual({ connection: 'offline', bell: 'full' });
    expect(statusPlan('wide', 'right', none, false).some(p => p.slot === 'connection')).toBe(false);
  });

  it('estimates forms it has not measured yet', () => {
    const fit = fitStatus(statusPlan('desktop', 'right', none, true), {}, 100, () => 30);
    expect(obj(fit)).toEqual({ bell: 'full', fiveHour: 'full', weekly: 'full' });
  });

  it('compares fits', () => {
    expect(sameFit(new Map([['bell', 'full']]), new Map([['bell', 'full']]))).toBe(true);
    expect(sameFit(new Map([['bell', 'full']]), new Map([['machines', 'dots']]))).toBe(false);
    expect(sameFit(new Map([['machines', 'named']]), new Map([['machines', 'dots']]))).toBe(false);
  });

  it('reads the stored toggles: false hides, a list names what shows, anything else shows all', () => {
    expect([...parseStatusItems({ spend: false, bell: true, nonsense: false, fable: 'no' })]).toEqual(['spend']);
    expect([...parseStatusItems(['connection', 'bell'])].sort()).toEqual(STATUS_ITEM_IDS.filter(id => id !== 'connection' && id !== 'bell').sort());
    expect(parseStatusItems(undefined).size).toBe(0);
    expect(parseStatusItems('x').size).toBe(0);
  });
});
