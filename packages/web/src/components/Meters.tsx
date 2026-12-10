import type { MachineStatus } from '@switchboard/protocol';
import { machineStateLabel } from '../format.ts';
import { gbText, memPercent, meterTone, percentText, uptimeText } from '../metrics.ts';
import type { Sample } from '../monitor.ts';
import { MachineGlyph } from './Glyphs.tsx';

// The small system-monitor pieces of the status bar and Home (plan 7, P6 and P7): a sparkline of a machine's last CPU
// or memory readings, drawn as bars on a faint baseline (newest on the right, older ones lighter, warn from 80 % and err
// from 95 %), and the list of a machine's stats that its status bar popover and its Home card share.

export type SparkKind = 'cpu' | 'mem';

/** The last `bars` values (0–100, null for no reading) as bars. `fill` stretches it to its box (Home's cards). */
export function Spark({ values, bars, kind, fill = false }: { values: readonly (number | null)[]; bars: number; kind: SparkKind; fill?: boolean }) {
  const shown = values.slice(-bars);
  const pad = bars - shown.length;
  const h = 12;
  const last = shown.length ? shown[shown.length - 1] : null;
  return (
    <svg className={`spark spark-${kind} spark-${meterTone(last)}${fill ? ' spark-fill' : ''}`} viewBox={`0 0 ${bars * 3 - 1} ${h}`}
      width={fill ? undefined : bars * 3 - 1} height={fill ? undefined : h} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {/* The baseline runs only under the samples there are, so a new meter grows from the right instead of reading as
          an empty underline beside the number. */}
      {shown.length > 0 && <rect className="spark-base" x={pad * 3} y={h - 1} width={shown.length * 3 - 1} height={1} />}
      {Array.from({ length: bars }, (_, i) => {
        const v = i < pad ? null : shown[i - pad];
        const bh = v === null ? 0 : Math.max(1, Math.round((Math.min(100, Math.max(0, v)) / 100) * (h - 1)));
        return bh > 0 && <rect key={i} className={`spark-bar${i === bars - 1 ? ' newest' : ''}`} x={i * 3} y={h - 1 - bh} width={2} height={bh} />;
      })}
    </svg>
  );
}

/** A percent in its meter tone. */
export function Pct({ value, className = '' }: { value: number | null; className?: string }) {
  return <span className={`mono pct tone-${meterTone(value)}${className ? ` ${className}` : ''}`}>{percentText(value)}</span>;
}

/** A machine's stats: CPU and memory with their sparklines, uptime, slots, OS, versions and projects. */
export function MachineStatsList({ machine, history, bars = 20 }: { machine: MachineStatus; history: readonly Sample[]; bars?: number }) {
  const s = machine.stats;
  return (
    <dl className="mstats">
      {s ? (
        <>
          <dt>CPU</dt>
          <dd className="mstats-meter"><Spark values={history.map(x => x.cpu)} bars={bars} kind="cpu" fill /><Pct value={s.cpu} /></dd>
          <dt>Memory</dt>
          <dd className="mstats-meter">
            <Spark values={history.map(x => x.mem)} bars={bars} kind="mem" fill /><Pct value={memPercent(s)} />
          </dd>
          <dt>In use</dt>
          <dd className="mono">{gbText(s.memUsed)} of {gbText(s.memTotal)}</dd>
          <dt>Slots</dt>
          <dd><span className="mono">{s.busy}/{s.slots}</span> busy</dd>
          <dt>Uptime</dt>
          <dd className="mono">{uptimeText(s.uptime)}</dd>
        </>
      ) : (
        <>
          <dt>State</dt>
          <dd>{machineStateLabel(machine.state)}{machine.detail ? `: ${machine.detail}` : ''}</dd>
        </>
      )}
      <dt>OS</dt>
      <dd className="mono">{[machine.os, machine.hostname].filter(Boolean).join(' · ') || '–'}</dd>
      <dt>Claude</dt>
      <dd className="mono">{machine.claudeVersion ?? '–'}</dd>
      <dt>Runner</dt>
      <dd className="mono">{machine.runnerVersion ?? '–'}</dd>
      <dt>Projects</dt>
      <dd className="mono">{machine.projects.length}</dd>
    </dl>
  );
}

/** A machine's glyph, name and state, for a popover or a card header. */
export function MachineHead({ machine, online }: { machine: MachineStatus; online: boolean }) {
  return (
    <span className="mhead">
      <MachineGlyph state={machine.state} online={online} />
      <span className="mono mhead-name">{machine.name}</span>
      <span className="mhead-state">{online ? machineStateLabel(machine.state) : 'Last known'}</span>
    </span>
  );
}

/** The machine's status bar tooltip: every number with its name. */
export function machineTitle(m: MachineStatus, online: boolean): string {
  const lines = [`${m.name} · ${online ? machineStateLabel(m.state) : `${machineStateLabel(m.state)} (last known)`}`];
  const s = m.stats;
  if (s) {
    lines.push(`Slots: ${s.busy} of ${s.slots} busy`);
    lines.push(`CPU: ${percentText(s.cpu)}`);
    lines.push(`Memory: ${memPercent(s)}% (${gbText(s.memUsed)} of ${gbText(s.memTotal)})`);
    lines.push(`Uptime: ${uptimeText(s.uptime)}`);
  } else if (m.detail) {
    lines.push(m.detail);
  }
  return lines.join('\n');
}
