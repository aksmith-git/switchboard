import { useState } from 'react';
import type { Effort, MachineStatus, Settings } from '@switchboard/protocol';
import { EFFORTS, MODELS } from '../../modelEffort.ts';
import { inEffect, machineDefaultsOf, validModelName } from '../../machineDefaults.ts';
import { Select, SetRow } from './SettingsControls.tsx';

const NONE = '';
const OTHER = '\u0000other';
const aliases = MODELS.map(m => m.id as string);

/** One machine's default model and effort for new tasks, with the value actually in effect spelled out. */
export function MachineDefaultRows({ machine, settings, save }: {
  machine: MachineStatus; settings: Settings | null; save: (patch: Partial<Settings>) => Promise<void>;
}) {
  const name = machine.name;
  const own = machineDefaultsOf(settings, name);
  const custom = own.model !== null && !aliases.includes(own.model);
  const [other, setOther] = useState(false);
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const off = !settings;
  const set = (patch: Partial<{ model: string | null; effort: Effort | null }>) => save({ machineDefaults: { [name]: { ...own, ...patch } } });
  const modelValue = other ? OTHER : custom ? own.model! : (own.model ?? NONE);
  const options: [string, string][] = [
    [NONE, "Machine / Claude default"], ...MODELS.map(m => [m.id, m.label] as [string, string]),
    ...(custom ? [[own.model!, own.model!] as [string, string]] : []), [OTHER, 'Other model name…'],
  ];
  const commit = () => {
    const v = text.trim();
    if (!validModelName(v)) { setBad(true); return; }
    setBad(false); setOther(false); setText('');
    void set({ model: v });
  };
  return (
    <>
      <SetRow label={`${name}: model`} note={inEffect(settings, name, machine.claudeDefaults)}>
        <Select label={`${name} default model`} value={modelValue} options={options} disabled={off}
          onChange={v => { if (v === OTHER) { setOther(true); return; } setOther(false); setBad(false); void set({ model: v === NONE ? null : v }); }} />
        {other && (
          <input className="input" aria-label={`${name} model name`} aria-invalid={bad} placeholder="claude-…" value={text} autoFocus
            onChange={e => { setText(e.target.value); setBad(false); }} onBlur={() => text.trim() && commit()}
            onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setOther(false); setText(''); } }} />
        )}
        {bad && <span className="set-note" role="alert">Use letters, digits, dots and dashes (up to 40).</span>}
      </SetRow>
      <SetRow label={`${name}: effort`}>
        <Select label={`${name} default effort`} value={own.effort ?? NONE} disabled={off}
          options={[[NONE, 'Machine / Claude default'], ...EFFORTS.map(e => [e, e] as [string, string])]}
          onChange={v => void set({ effort: v === NONE ? null : v as Effort })} />
      </SetRow>
    </>
  );
}
