import type { ApprovalInfo, RouterState, TaskInfo, TaskState, ThreadInfo } from '@switchboard/protocol';
import { describe, expect, it } from 'vitest';
import {
  BLINK_ENTRY_LEVEL, BLINK_MAX_LID, BLINK_RETRY_MS, blinkFits, blinksAllowed, CHANGE_BLINK_MS, companionState,
  deriveCompanionInputs, DOUBLE_BLINK_CHANCE, DOUBLE_BLINK_GAP_MS, driftAmount, easeInOut, EMOTE_GAP_MS,
  EMOTE_JITTER_MS, EMOTES, emotesAllowed, FADES, fadeSeconds, HAPPY_MS, headDrift, holdClipFor, IDLE_BEFORE_SLEEP_MS,
  initialMemory, lowestLidEdge, nextBlinkMs, nextChangeAt, pickEmote, planBlink, planEmote, remember, SAD_MS,
  stillTime, toolKind, type CompanionInputs, type CompanionMemory,
} from '../src/companion/companionState.ts';
import { initialState, type AppState } from '../src/store.ts';
import type { SubagentInfo } from '@switchboard/protocol';

const agent = (id: string, status: SubagentInfo['status'] = 'running'): SubagentInfo => ({
  id, description: `Agent ${id}`, agentType: null, status, action: null, background: true, toolUses: 0,
  startedAt: '2026-12-08T10:00:00.000Z', endedAt: null,
});

const NOW = 1_000_000;

const inputs = (over: Partial<CompanionInputs> = {}): CompanionInputs => ({
  needs: 0, working: 0, routers: 0, turnDone: null, failed: null, currentTool: null, lastBusyAt: null, now: NOW, ...over,
});

const task = (id: string, state: TaskState, over: Partial<TaskInfo> = {}): TaskInfo => ({
  id, threadId: 'th1', machine: 'pc', project: 'switchboard', title: `Task ${id}`, mode: 'auto', model: null, effort: null, state,
  detail: null, sessionId: null, procId: null, pausedUntil: null, lastAction: null, costUsd: 0, source: 'router',
  parentTaskId: null, commandsVersion: 0, createdAt: '2026-12-08T10:00:00.000Z', updatedAt: '2026-12-08T10:00:00.000Z', lastSeq: 0, ...over,
});

const tasks = (...list: TaskInfo[]): Record<string, TaskInfo> => Object.fromEntries(list.map(t => [t.id, t]));

const thread = (id: string, routerState: RouterState): ThreadInfo => ({
  id, title: `Thread ${id}`, createdAt: '2026-12-08T10:00:00.000Z', updatedAt: '2026-12-08T10:00:00.000Z', lastSeq: 0,
  routerState, routerDetail: null, routerQueued: 0, pinned: false, group: null, archivedAt: null, workStatus: 'active', nextStep: null, reviewOn: null, taskModel: null, taskEffort: null,
});

/** remember() with tasks only. */
const rememberTasks = (m: CompanionMemory, t: Record<string, TaskInfo>, now: number) => remember(m, { tasks: t, threads: [] }, now);

const approval = (id: string, state: ApprovalInfo['state'] = 'pending'): ApprovalInfo => ({
  id, taskId: 't1', threadId: 'th1', requestId: `r${id}`, kind: 'permission', toolName: 'Bash', input: {},
  summary: 'npm test', reason: null, state, note: null, createdAt: '2026-12-08T10:00:00.000Z', decidedAt: null,
});

describe('companionState: the priority table', () => {
  it('asleep when nothing has run', () => {
    expect(companionState(inputs())).toEqual({ mood: 'asleep', clip: 'Sleep', once: false, caption: ['Asleep', 'Nothing running'] });
  });

  it('alert beats everything, counted in the caption', () => {
    const all = inputs({
      needs: 1, working: 3, turnDone: { taskId: 't', title: 'Done one', at: NOW }, failed: { taskId: 'f', title: 'Bad', at: NOW },
    });
    expect(companionState(all)).toEqual({ mood: 'alert', clip: 'Alert', once: true, caption: ['Ears up', '1 thing needs you'] });
    expect(companionState(inputs({ needs: 3 })).caption).toEqual(['Ears up', '3 things need you']);
  });

  it('Happy with the task title for about 4 s after a turn finishes, even while others work', () => {
    const turnDone = { taskId: 't1', title: 'Run the test suite', at: NOW - 1_000 };
    expect(companionState(inputs({ turnDone, working: 2 }))).toEqual({
      mood: 'done', clip: 'Happy', once: true, caption: ['Turn done', 'Run the test suite'],
    });
    expect(companionState(inputs({ turnDone, working: 2, now: turnDone.at + HAPPY_MS })).mood).toBe('working');
    expect(HAPPY_MS).toBeGreaterThanOrEqual(3_500);
    expect(HAPPY_MS).toBeLessThanOrEqual(5_000);
  });

  it('Sad once for a fresh failure; the more recent of a failure and a finished turn shows', () => {
    const failed = { taskId: 't2', title: 'Deploy check', at: NOW - 500 };
    expect(companionState(inputs({ failed }))).toEqual({ mood: 'failed', clip: 'Sad', once: true, caption: ['Task failed', 'Deploy check'] });
    expect(companionState(inputs({ failed, turnDone: { taskId: 't1', title: 'Later', at: NOW - 100 } })).mood).toBe('done');
    expect(companionState(inputs({ failed, turnDone: { taskId: 't1', title: 'Earlier', at: NOW - 2_000 } })).mood).toBe('failed');
    expect(companionState(inputs({ failed, now: failed.at + SAD_MS })).mood).toBe('asleep');
  });

  it('Think while tasks work, singular for one; Read or Draft while the current tool reads or edits', () => {
    expect(companionState(inputs({ working: 1 }))).toEqual({
      mood: 'working', clip: 'Think', once: false, caption: ['Thinking along', '1 task working'],
    });
    expect(companionState(inputs({ working: 2 })).caption[1]).toBe('2 tasks working');
    expect(companionState(inputs({ working: 1, currentTool: 'read' })).clip).toBe('Read');
    expect(companionState(inputs({ working: 1, currentTool: 'edit' })).clip).toBe('Draft');
  });

  it('Think while only a router works: "Router working", tasks win the caption when both run', () => {
    expect(companionState(inputs({ routers: 1 }))).toEqual({
      mood: 'working', clip: 'Think', once: false, caption: ['Thinking along', 'Router working'],
    });
    expect(companionState(inputs({ routers: 2 })).caption[1]).toBe('2 routers working');
    expect(companionState(inputs({ routers: 1, working: 1 })).caption[1]).toBe('1 task working');
    expect(companionState(inputs({ routers: 1, needs: 1 })).mood).toBe('alert');
  });

  it('awake (Idle, blinking) for a while after work, then asleep', () => {
    expect(companionState(inputs({ lastBusyAt: NOW - 10_000 }))).toEqual({
      mood: 'idle', clip: 'Idle', once: false, caption: ['Resting', 'Nothing running'],
    });
    expect(companionState(inputs({ lastBusyAt: NOW - IDLE_BEFORE_SLEEP_MS })).clip).toBe('Sleep');
  });
});

describe('nextChangeAt', () => {
  it('is the earliest future moment the table changes by time alone', () => {
    const i = inputs({ turnDone: { taskId: 't', title: 'x', at: NOW - 1_000 }, lastBusyAt: NOW - 1_000 });
    expect(nextChangeAt(i)).toBe(NOW - 1_000 + HAPPY_MS);
    expect(nextChangeAt(inputs({ lastBusyAt: NOW - 1_000 }))).toBe(NOW - 1_000 + IDLE_BEFORE_SLEEP_MS);
    expect(nextChangeAt(inputs({ failed: { taskId: 'f', title: 'x', at: NOW } }))).toBe(NOW + SAD_MS);
  });

  it('is null when nothing is pending, and ignores dozing off while tasks work', () => {
    expect(nextChangeAt(inputs())).toBeNull();
    expect(nextChangeAt(inputs({ turnDone: { taskId: 't', title: 'x', at: NOW - HAPPY_MS } }))).toBeNull();
    expect(nextChangeAt(inputs({ working: 1, lastBusyAt: NOW }))).toBeNull();
  });
});

describe('toolKind', () => {
  it('reads the tool from lastAction', () => {
    expect(toolKind('Read: src/layout.ts')).toBe('read');
    expect(toolKind('Grep: TODO')).toBe('read');
    expect(toolKind('Edit: CHANGELOG.md')).toBe('edit');
    expect(toolKind('Write: x.ts')).toBe('edit');
    expect(toolKind('Bash: npm test')).toBeNull();
    expect(toolKind('Readme fixed, all good')).toBeNull();
    expect(toolKind(null)).toBeNull();
  });
});

describe('rememberTasks', () => {
  it('a task going from working to idle is a finished turn, with its title and the time', () => {
    let m = rememberTasks(initialMemory, tasks(task('t1', 'working')), NOW);
    m = rememberTasks(m, tasks(task('t1', 'idle')), NOW + 5);
    expect(m.turnDone).toEqual({ taskId: 't1', title: 'Task t1', at: NOW + 5 });
    expect(m.lastBusyAt).toBe(NOW + 5);
  });

  it('waiting or starting to idle also counts; idle to asleep does not', () => {
    const m1 = rememberTasks(rememberTasks(initialMemory, tasks(task('a', 'waiting')), NOW), tasks(task('a', 'idle')), NOW + 1);
    expect(m1.turnDone?.taskId).toBe('a');
    const m2 = rememberTasks(rememberTasks(initialMemory, tasks(task('b', 'idle')), NOW), tasks(task('b', 'asleep')), NOW + 1);
    expect(m2.turnDone).toBeNull();
  });

  it('tasks seen for the first time are not news, whatever their state', () => {
    const m = rememberTasks(initialMemory, tasks(task('a', 'idle'), task('b', 'failed')), NOW);
    expect(m.turnDone).toBeNull();
    expect(m.failed).toBeNull();
    expect(m.lastBusyAt).toBeNull();
  });

  it('a turn that ends with background subagents running is not done yet; the next one is', () => {
    let m = rememberTasks(initialMemory, tasks(task('t1', 'working')), NOW);
    m = rememberTasks(m, tasks(task('t1', 'idle', { subagents: [agent('a')] })), NOW + 5);
    expect(m.turnDone).toBeNull();
    expect(m.lastBusyAt).toBe(NOW + 5);
    m = rememberTasks(m, tasks(task('t1', 'working', { subagents: [agent('a', 'completed')] })), NOW + 9);
    m = rememberTasks(m, tasks(task('t1', 'idle', { subagents: [agent('a', 'completed')] })), NOW + 12);
    expect(m.turnDone).toEqual({ taskId: 't1', title: 'Task t1', at: NOW + 12 });
  });

  it('a task going to failed is a failure', () => {
    let m = rememberTasks(initialMemory, tasks(task('t1', 'working')), NOW);
    m = rememberTasks(m, tasks(task('t1', 'failed')), NOW + 2);
    expect(m.failed).toEqual({ taskId: 't1', title: 'Task t1', at: NOW + 2 });
    expect(m.turnDone).toBeNull();
  });

  it('keeps the same object when nothing it tracks changed', () => {
    const m = rememberTasks(initialMemory, tasks(task('a', 'idle')), NOW);
    expect(rememberTasks(m, tasks(task('a', 'idle', { title: 'renamed' })), NOW + 1)).toBe(m);
  });

  it('notes when tasks were last busy', () => {
    const m = rememberTasks(initialMemory, tasks(task('a', 'working')), NOW);
    expect(m.lastBusyAt).toBe(NOW);
  });

  it('a router finishing counts as work just ended, so he stays awake for a while', () => {
    let m = remember(initialMemory, { tasks: {}, threads: [thread('a', 'working')] }, NOW);
    expect(m).toMatchObject({ routersBusy: true, lastBusyAt: NOW });
    m = remember(m, { tasks: {}, threads: [thread('a', 'idle')] }, NOW + 50);
    expect(m).toMatchObject({ routersBusy: false, lastBusyAt: NOW + 50, turnDone: null });
    const later = deriveCompanionInputs({ tasks: {}, approvals: {}, threads: [thread('a', 'idle')] }, m, NOW + 1_000);
    expect(companionState(later).mood).toBe('idle');
    expect(remember(m, { tasks: {}, threads: [thread('a', 'idle')] }, NOW + 2_000)).toBe(m);
  });
});

describe('deriveCompanionInputs', () => {
  const state = (over: Partial<AppState>): AppState => ({ ...initialState(), ...over });

  it('counts working and starting tasks, and the pending approvals', () => {
    const s = state({
      tasks: tasks(task('a', 'working'), task('b', 'starting'), task('c', 'waiting'), task('d', 'idle'), task('e', 'queued')),
      approvals: { x: approval('x'), y: approval('y', 'allowed'), z: approval('z') },
    });
    const i = deriveCompanionInputs(s, initialMemory, NOW);
    expect(i).toMatchObject({ needs: 2, working: 2, now: NOW, lastBusyAt: NOW });
    expect(companionState(i).caption).toEqual(['Ears up', '2 things need you']);
  });

  it('takes the current tool from the most recently updated working task', () => {
    const s = state({
      tasks: tasks(
        task('a', 'working', { lastAction: 'Edit: a.ts', updatedAt: '2026-12-08T10:00:01.000Z' }),
        task('b', 'working', { lastAction: 'Read: b.ts', updatedAt: '2026-12-08T10:00:05.000Z' }),
        task('c', 'idle', { lastAction: 'Edit: c.ts', updatedAt: '2026-12-08T10:00:09.000Z' }),
      ),
    });
    expect(deriveCompanionInputs(s, initialMemory, NOW).currentTool).toBe('read');
    expect(companionState(deriveCompanionInputs(s, initialMemory, NOW)).clip).toBe('Read');
  });

  it('counts a task whose background subagents still run after its turn as working', () => {
    const s = state({ tasks: tasks(task('a', 'idle', { subagents: [agent('x')], lastAction: 'Edit: a.ts' }), task('b', 'idle', { subagents: [agent('y', 'completed')] })) });
    const i = deriveCompanionInputs(s, initialMemory, NOW);
    expect(i).toMatchObject({ working: 1, currentTool: null, lastBusyAt: NOW });
    expect(companionState(i)).toMatchObject({ clip: 'Think', caption: ['Thinking along', '1 task working'] });
  });

  it('counts routers that are working or starting', () => {
    const s = state({ threads: [thread('a', 'working'), thread('b', 'starting'), thread('c', 'idle'), thread('d', 'failed')] });
    const i = deriveCompanionInputs(s, initialMemory, NOW);
    expect(i).toMatchObject({ routers: 2, working: 0, lastBusyAt: NOW });
    expect(companionState(i).caption).toEqual(['Thinking along', '2 routers working']);
  });

  it('carries the finished turn and failure from memory', () => {
    const m: CompanionMemory = {
      states: {}, routersBusy: false, turnDone: { taskId: 'a', title: 'Run the test suite', at: NOW - 100 }, failed: null, lastBusyAt: NOW - 100,
    };
    const i = deriveCompanionInputs(state({}), m, NOW);
    expect(companionState(i)).toMatchObject({ clip: 'Happy', caption: ['Turn done', 'Run the test suite'] });
  });

  it('from an empty store: asleep', () => {
    expect(companionState(deriveCompanionInputs(initialState(), initialMemory, NOW)).clip).toBe('Sleep');
  });
});

describe('emotes', () => {
  it('only in the calm rows', () => {
    expect(emotesAllowed('idle')).toBe(true);
    expect(emotesAllowed('working')).toBe(true);
    for (const m of ['alert', 'failed', 'done', 'asleep'] as const) expect(emotesAllowed(m)).toBe(false);
  });

  it('never sooner than the gap after the last one, with jitter on top', () => {
    const zero = () => 0;
    expect(planEmote(NOW, NOW, zero).delayMs).toBe(EMOTE_GAP_MS);
    expect(planEmote(NOW - 60_000, NOW, zero).delayMs).toBe(EMOTE_GAP_MS - 60_000);
    expect(planEmote(NOW - 10 * EMOTE_GAP_MS, NOW, zero).delayMs).toBe(0);
    expect(planEmote(NOW, NOW, () => 0.999).delayMs).toBeCloseTo(EMOTE_GAP_MS + 0.999 * EMOTE_JITTER_MS);
    expect(EMOTE_GAP_MS).toBeGreaterThanOrEqual(2 * 60_000);
  });

  it('picks by weight from the injected random number, covering every emote', () => {
    expect(pickEmote(0)).toBe('Smug');
    expect(pickEmote(1)).toBe('Blep');
    const seen = new Set(Array.from({ length: 100 }, (_, k) => pickEmote(k / 100)));
    expect([...seen].sort()).toEqual([...EMOTES].sort());
    const draws = [0.2, 0.95];
    expect(planEmote(NOW, NOW, () => draws.shift() ?? 0).emote).toBe('Blep');
  });
});

/** LidExpr's morph targets in the model's order, as three.js's morphTargetDictionary has them. */
const LID_NAMES = [
  ...['L', 'R'].flatMap(s => Array.from({ length: 8 }, (_, k) => `${s}${k + 1}`)),
  ...['L', 'R'].flatMap(s => Array.from({ length: 4 }, (_, k) => [`angry${s}${k + 1}`, `sad${s}${k + 1}`]).flat()),
];
const LID_INDEX = Object.fromEntries(LID_NAMES.map((n, i) => [n, i]));
const lidWeights = (set: Record<string, number>) => LID_NAMES.map(n => set[n] ?? 0);

describe('motion helpers', () => {
  it('blinks every 1.8 to 6.5 s, mostly on the short side', () => {
    expect(nextBlinkMs(0)).toBe(1_800);
    expect(nextBlinkMs(1)).toBe(6_500);
    expect(nextBlinkMs(0.5)).toBeLessThan((1_800 + 6_500) / 2);
    const mean = Array.from({ length: 1000 }, (_, k) => nextBlinkMs(k / 999)).reduce((a, b) => a + b) / 1000;
    expect(mean).toBeGreaterThan(3_000);
    expect(mean).toBeLessThan(3_800);
    expect(nextBlinkMs(-1)).toBe(1_800);
    expect(nextBlinkMs(2)).toBe(6_500);
  });

  it('now and then a double blink, its second blink after the first has finished', () => {
    expect(planBlink(0, 0)).toEqual({ delayMs: 1_800, double: true });
    expect(planBlink(0, DOUBLE_BLINK_CHANCE)).toEqual({ delayMs: 1_800, double: false });
    expect(DOUBLE_BLINK_CHANCE).toBeLessThan(0.25);
    expect(DOUBLE_BLINK_GAP_MS).toBeGreaterThan(300); // Blink is 0.3 s
    expect(CHANGE_BLINK_MS).toBeLessThan(FADES.normal * 1000);
  });

  it('no blinks over the clips that do their own eye work', () => {
    for (const c of ['Sleep', 'EyeRoll', 'Wink', 'Yawn', 'Blep', 'Laugh']) expect(blinksAllowed(c)).toBe(false);
    for (const c of ['Idle', 'Think', 'Read', 'Draft', 'Alert', 'AlertHold', 'Sad', 'SadHold', 'Grumpy', 'Smug', 'Happy']) {
      expect(blinksAllowed(c)).toBe(true);
    }
  });

  it('reads how low the lids reach, straight or slanted, at either corner of either eye', () => {
    expect(lowestLidEdge(lidWeights({}), LID_INDEX)).toBe(0);
    // Idle's half-lidded look: between levels 4 and 5 of 8
    expect(lowestLidEdge(lidWeights({ L4: 0.5, L5: 0.5, R4: 0.5, R5: 0.5 }), LID_INDEX)).toBeCloseTo(0.5625);
    expect(lowestLidEdge(lidWeights({ L8: 1, R8: 1 }), LID_INDEX)).toBe(1);
    // one eye shut (a wink) counts
    expect(lowestLidEdge(lidWeights({ L2: 1, R8: 1 }), LID_INDEX)).toBe(1);
    // a full sad slant reaches 0.6 at the outer corner, a full scowl 0.62 at the inner one
    expect(lowestLidEdge(lidWeights({ sadL4: 1, sadR4: 1 }), LID_INDEX)).toBeCloseTo(0.6);
    expect(lowestLidEdge(lidWeights({ angryL4: 1, angryR4: 1 }), LID_INDEX)).toBeCloseTo(0.62);
    // sad and half shut together: the edges add up
    expect(lowestLidEdge(lidWeights({ L8: 0.5, sadL4: 0.5 }), LID_INDEX)).toBeCloseTo(0.8);
    // targets the mesh lacks read as 0
    expect(lowestLidEdge([0.5], { L8: 0 })).toBeCloseTo(0.5);
  });

  it('a blink waits while the lids already reach past where the blink lid comes in', () => {
    expect(BLINK_MAX_LID).toBeLessThan(BLINK_ENTRY_LEVEL);
    expect(blinkFits(0)).toBe(true);
    expect(blinkFits(0.5625)).toBe(true); // Idle
    expect(blinkFits(0.62)).toBe(true); // a full scowl or sad slant still blinks
    expect(blinkFits(0.71)).toBe(false); // Idle's slow drowsy close
    expect(blinkFits(1)).toBe(false);
    expect(BLINK_RETRY_MS).toBeLessThan(1_000);
  });

  it('eases crossfades in and out', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.5)).toBeCloseTo(0.5);
    expect(easeInOut(-1)).toBe(0);
    expect(easeInOut(2)).toBe(1);
    expect(easeInOut(0.05)).toBeLessThan(0.05); // slow to start
    expect(easeInOut(0.95)).toBeGreaterThan(0.95); // and to land
    for (let k = 0; k < 20; k++) expect(easeInOut((k + 1) / 20)).toBeGreaterThan(easeInOut(k / 20));
  });

  it('crossfades from one table: the first pose at once, startles quick, sleep slow, hand-overs short', () => {
    expect(fadeSeconds(null, 'Sleep')).toBe(0);
    expect(fadeSeconds('Happy', 'Happy')).toBe(0);
    expect(fadeSeconds('Think', 'Read')).toBe(FADES.normal);
    expect(fadeSeconds('Idle', 'Alert')).toBe(FADES.startle);
    expect(fadeSeconds('Sleep', 'Alert')).toBe(FADES.startle);
    expect(fadeSeconds('Alert', 'AlertHold')).toBe(FADES.hold);
    expect(fadeSeconds('Sad', 'SadHold')).toBe(FADES.hold);
    expect(fadeSeconds('Idle', 'Sleep')).toBe(FADES.toSleep);
    expect(fadeSeconds('Sleep', 'Think')).toBe(FADES.fromSleep);
    expect(fadeSeconds('Think', 'Grumpy')).toBe(FADES.oneShot);
    expect(fadeSeconds('Eat', 'Happy')).toBe(FADES.oneShot);
    expect(FADES.startle).toBeLessThan(FADES.normal);
    expect(FADES.toSleep).toBeGreaterThan(FADES.normal);
    for (const s of Object.values(FADES)) expect(s).toBeLessThanOrEqual(1);
  });

  it('the head drifts a little and smoothly, less while asleep or ears up', () => {
    const deg = Math.PI / 180;
    let last = headDrift(0);
    for (let t = 0; t < 120; t += 1 / 30) {
      const d = headDrift(t);
      for (let k = 0; k < 3; k++) {
        expect(Math.abs(d[k])).toBeLessThanOrEqual(1.6 * deg + 1e-9);
        expect(Math.abs(d[k] - last[k])).toBeLessThan(0.05 * deg); // per frame at 30 fps
      }
      last = d;
    }
    expect(headDrift(3).some(v => v !== 0)).toBe(true);
    expect(driftAmount('Idle')).toBe(1);
    expect(driftAmount('Sleep')).toBeLessThan(0.5);
    expect(driftAmount('AlertHold')).toBeLessThan(0.5);
  });

  it('Alert and Sad hand over to their Hold loops', () => {
    expect(holdClipFor('Alert')).toBe('AlertHold');
    expect(holdClipFor('Sad')).toBe('SadHold');
    expect(holdClipFor('Happy')).toBeNull();
  });

  it('still poses: a once-clip holds its last frame, a loop its first, Eat with the plate up', () => {
    expect(stillTime('Alert', true, 1.5)).toBe(1.5);
    expect(stillTime('Think', false, 7)).toBe(0);
    expect(stillTime('Eat', true, 5.8)).toBeCloseTo(2.61);
  });
});
