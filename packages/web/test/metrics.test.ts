import { describe, expect, it } from 'vitest';
import {
  countdown, countdownTo, elapsedText, gbText, memPercent, meterTone, modelEffort, percentText, pingText, runningTasks, shortLimit,
  spendText, startOfDay, taskCounts, todayCounts, uptimeText,
} from '../src/metrics.ts';

describe('status bar and Home numbers', () => {
  it('writes the round trip in ms, and in seconds from 1000', () => {
    expect([pingText(0), pingText(41.6), pingText(999), pingText(1234), pingText(null), pingText(NaN)])
      .toEqual(['0 ms', '42 ms', '999 ms', '1.2 s', '–', '–']);
  });

  it('writes percents, with a dash before the first reading', () => {
    expect([percentText(0), percentText(37.4), percentText(100), percentText(null)]).toEqual(['0%', '37%', '100%', '–']);
  });

  it('writes spend as $x.xx', () => {
    expect([spendText(0), spendText(0.004), spendText(0.42), spendText(12.3), spendText(-1), spendText(NaN)])
      .toEqual(['$0.00', '$0.00', '$0.42', '$12.30', '$0.00', '$0.00']);
  });

  it('counts down to a reset', () => {
    const min = 60_000;
    expect([countdown(0), countdown(-5), countdown(30_000), countdown(45 * min), countdown(128 * min), countdown(60 * min)])
      .toEqual(['now', 'now', '1m', '45m', '2h 08m', '1h 00m']);
    expect(countdown((3 * 24 + 4) * 60 * min)).toBe('3d 04h');
    const now = Date.parse('2026-12-09T10:00:00Z');
    expect(countdownTo('2026-12-09T12:08:00Z', now)).toBe('2h 08m');
    expect(countdownTo(null, now)).toBe('');
  });

  it('writes uptimes', () => {
    expect([uptimeText(45), uptimeText(12 * 60 + 5), uptimeText(5 * 3600 + 12 * 60), uptimeText(3 * 86_400 + 4 * 3600 + 59)])
      .toEqual(['45s', '12m', '5h 12m', '3d 4h']);
    expect(uptimeText(-3)).toBe('0s');
  });

  it('writes how long a task has run', () => {
    expect([elapsedText(8_400), elapsedText(192_000), elapsedText(3_840_000), elapsedText(-5)]).toEqual(['8s', '3m 12s', '1h 04m', '0s']);
  });

  it('writes memory in gigabytes and as a percent', () => {
    expect(gbText(9.8 * 1024 ** 3)).toBe('9.8 GB');
    expect(gbText(128 * 1024 ** 3)).toBe('128 GB');
    expect(memPercent({ memUsed: 61, memTotal: 100 })).toBe(61);
    expect(memPercent({ memUsed: 5, memTotal: 0 })).toBe(0);
  });

  it('turns warn from 80 % and err from 95 %', () => {
    expect([meterTone(null), meterTone(79), meterTone(80), meterTone(94), meterTone(95)]).toEqual(['normal', 'normal', 'warn', 'warn', 'err']);
  });

  it('names the model and effort, and shortens per-model limits', () => {
    expect([modelEffort('sonnet', 'high'), modelEffort('haiku', null), modelEffort(null, 'max'), modelEffort(null, null)])
      .toEqual(['sonnet · high', 'haiku', 'default · max', 'default']);
    expect([shortLimit('Fable limit'), shortLimit('Opus'), shortLimit(' limit')]).toEqual(['Fable', 'Opus', ' limit']);
  });

  it('counts running, queued and waiting tasks as /api/stats does', () => {
    const states = ['starting', 'working', 'queued', 'held', 'waiting', 'waiting', 'idle', 'failed'] as const;
    expect(taskCounts(states.map(state => ({ state })))).toEqual({ running: 2, queued: 2, waiting: 2 });
  });

  it('lists running tasks, the latest to start first', () => {
    const tasks = [
      { id: 'a', state: 'working', at: 1 }, { id: 'b', state: 'idle', at: 5 }, { id: 'c', state: 'waiting', at: 3 }, { id: 'd', state: 'starting', at: 2 },
    ] as const;
    expect(runningTasks(tasks, t => t.at).map(t => t.id)).toEqual(['c', 'd', 'a']);
  });

  it("counts today's finished tasks and touched threads from local midnight", () => {
    const now = new Date(2026, 11, 9, 15, 0).getTime();
    const midnight = startOfDay(now);
    expect(midnight).toBe(new Date(2026, 11, 9).getTime());
    const at = (ms: number) => new Date(ms).toISOString();
    const tasks = [
      { state: 'idle', updatedAt: at(midnight + 1000) }, { state: 'asleep', updatedAt: at(midnight + 2000) },
      { state: 'idle', updatedAt: at(midnight - 1000) }, { state: 'working', updatedAt: at(midnight + 3000) },
    ] as const;
    const threads = [{ updatedAt: at(midnight + 5) }, { updatedAt: at(midnight - 5) }];
    expect(todayCounts(tasks, threads, now)).toEqual({ finished: 2, touched: 1 });
  });
});
