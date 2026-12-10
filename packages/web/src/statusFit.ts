import type { LayoutKind } from './layout.ts';

// Which status bar items show (plan 7, P6). Each item has one or more forms, smallest first (the machines: dots, then
// names with busy/slots, then the CPU and memory meters), and each form a priority. Walking the forms by priority, a
// form is taken when the room left fits what it adds over the item's current form; so as the bar narrows, the
// least important forms drop first and an item shrinks before it goes. Settings → Status bar (WP3) hides items through
// the `switchboard.statusItems` pref. Pure (statusFit.test.ts); StatusBar measures the widths with a ResizeObserver.

/** The toggles in Settings → Status bar, in their order. `machineStats` keeps the machines from their meters form. */
export const STATUS_ITEM_IDS = ['connection', 'machines', 'machineStats', 'counts', 'spend', 'bell', 'fiveHour', 'weekly', 'fable'] as const;
export type StatusItemId = (typeof STATUS_ITEM_IDS)[number];

export const STATUS_ITEM_LABELS: Record<StatusItemId, string> = {
  connection: 'Connection and ping',
  machines: 'Machines',
  machineStats: 'CPU and memory',
  counts: 'Task counts',
  spend: 'Spend today',
  bell: 'Needs you bell',
  fiveHour: '5-hour usage',
  weekly: 'Weekly usage',
  fable: 'Fable and per-model usage',
};

/** What the bar draws: every toggle but machineStats, which is a form of `machines`. */
export type StatusSlot = Exclude<StatusItemId, 'machineStats'>;

export type StatusPart = 'all' | 'left' | 'right';

/** On Wide each half of the screen has its half of the bar (HANDOFF-B §4): these on the left, the rest on the right. */
const LEFT: readonly StatusSlot[] = ['connection', 'machines', 'counts'];
const RIGHT: readonly StatusSlot[] = ['spend', 'bell', 'fiveHour', 'weekly', 'fable'];

/** Each slot's forms, smallest first, with their priority (lower shows first). */
const FORMS: Record<StatusSlot, readonly (readonly [form: string, priority: number])[]> = {
  connection: [['icon', 1], ['ms', 7]],
  bell: [['full', 2]],
  machines: [['dots', 3], ['named', 6], ['stats', 10]],
  weekly: [['full', 4]],
  counts: [['full', 5]],
  fiveHour: [['full', 8]],
  spend: [['full', 9]],
  fable: [['full', 11]],
};

/** The phone keeps the connection, the machines as dots, the bell and weekly (P6). */
const PHONE: Partial<Record<StatusSlot, readonly string[]>> = {
  connection: ['icon', 'ms'], machines: ['dots'], bell: ['full'], weekly: ['full'],
};

export interface PlanForm { form: string; priority: number }
export interface PlanSlot { slot: StatusSlot; forms: readonly PlanForm[] }

/**
 * The slots one bar can show, in their order on screen, with the forms allowed. Hidden toggles drop out, except that
 * while the app is not online the connection item always shows ("Reconnecting…", first of all).
 */
export function statusPlan(kind: LayoutKind, part: StatusPart, hidden: ReadonlySet<StatusItemId>, online: boolean): PlanSlot[] {
  const slots = part === 'left' ? LEFT : part === 'right' ? RIGHT : [...LEFT, ...RIGHT];
  const out: PlanSlot[] = [];
  for (const slot of slots) {
    if (slot === 'connection' && !online) { out.push({ slot, forms: [{ form: 'offline', priority: 0 }] }); continue; }
    if (hidden.has(slot)) continue;
    const phone = kind === 'compact' ? PHONE[slot] : undefined;
    if (kind === 'compact' && !phone) continue;
    const forms = FORMS[slot]
      .filter(([form]) => !phone || phone.includes(form))
      .filter(([form]) => !(slot === 'machines' && form === 'stats' && hidden.has('machineStats')))
      .map(([form, priority]) => ({ form, priority }));
    out.push({ slot, forms });
  }
  return out;
}

/** The width each form takes, by `slot:form`; a missing one falls back to `estimate`. */
export type FormWidths = Readonly<Record<string, number>>;

export const formKey = (slot: StatusSlot, form: string): string => `${slot}:${form}`;

/**
 * The form each slot shows in `available` pixels (a slot left out is hidden). Forms are taken by priority (ties keep
 * the plan's order) when what they add fits; a larger form of a slot replaces its smaller one.
 */
export function fitStatus(plan: readonly PlanSlot[], widths: FormWidths, available: number,
  estimate: (slot: StatusSlot, form: string) => number = () => 0): Map<StatusSlot, string> {
  const width = (slot: StatusSlot, form: string) => widths[formKey(slot, form)] ?? estimate(slot, form);
  const steps = plan.flatMap((p, order) => p.forms.map((f, index) => ({ slot: p.slot, form: f.form, index, priority: f.priority, order })))
    .sort((a, b) => a.priority - b.priority || a.order - b.order || a.index - b.index);
  const chosen = new Map<StatusSlot, { form: string; index: number }>();
  let used = 0;
  for (const s of steps) {
    const cur = chosen.get(s.slot);
    if (cur && cur.index >= s.index) continue;
    const extra = width(s.slot, s.form) - (cur ? width(s.slot, cur.form) : 0);
    if (used + extra > available) continue;
    used += extra;
    chosen.set(s.slot, { form: s.form, index: s.index });
  }
  return new Map([...chosen].map(([slot, c]) => [slot, c.form]));
}

/** Same choices (to skip a re-render when a measurement changed nothing). */
export function sameFit(a: ReadonlyMap<StatusSlot, string>, b: ReadonlyMap<StatusSlot, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

/**
 * The stored toggles (`switchboard.statusItems`): an object of booleans, false hiding an item, or a list of the items
 * shown. Anything else, or nothing stored, shows every item.
 */
export function parseStatusItems(raw: unknown): ReadonlySet<StatusItemId> {
  const known = (k: unknown): k is StatusItemId => (STATUS_ITEM_IDS as readonly unknown[]).includes(k);
  if (Array.isArray(raw)) return new Set(STATUS_ITEM_IDS.filter(id => !raw.includes(id)));
  if (!raw || typeof raw !== 'object') return new Set();
  return new Set(Object.entries(raw).filter(([k, v]) => known(k) && v === false).map(([k]) => k as StatusItemId));
}
