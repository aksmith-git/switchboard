import { useState } from 'react';
import type { MachineStatus } from '@switchboard/protocol';
import { useServices } from '../app.ts';
import { errorText } from '../api.ts';
import { copyText } from '../clipboard.ts';
import { machineHelp, osName, type HelpCommand } from '../machineHelp.ts';

// A machine's help (issue #7, stage 1), in its Settings → Machines row while it is not online: what the state means,
// what the hub knows, what to check and the steps, each command with a Copy button. Check again reads the hub's latest
// state for every machine (GET /api/machines); it does not ask the hub or the runner to do anything. machineHelp.ts
// holds the words.

export function MachineHelpView({ m, now, online }: { m: MachineStatus; now: number; online: boolean }) {
  const { api, store } = useServices();
  const [check, setCheck] = useState<{ busy: boolean; note: string | null }>({ busy: false, note: null });
  const help = machineHelp(m, now, online);
  if (!help) return null;
  const id = `machine-help-${m.name}`;

  const checkAgain = async () => {
    setCheck({ busy: true, note: null });
    try {
      const machines = await api.machines();
      store.set(s => ({ ...s, machines: [...machines].sort((a, b) => a.name.localeCompare(b.name)) }));
      const fresh = machines.find(x => x.name === m.name);
      setCheck({ busy: false, note: fresh?.state === 'online' ? `The ${m.name} is online.` : 'Checked just now.' });
    } catch (e) {
      setCheck({ busy: false, note: `Could not reach the hub: ${errorText(e)}` });
    }
  };

  return (
    <section className="machine-help" aria-labelledby={`${id}-title`} data-machine-help={m.name}>
      <h3 className="machine-help-title" id={`${id}-title`}>{help.title}</h3>
      <p>{help.meaning}</p>
      <dl className="machine-facts">
        {help.known.map(k => <FactRow key={k.label} label={k.label} value={k.value} />)}
        {help.cause && <FactRow label="The hub says" value={help.cause} />}
      </dl>
      <h4>What to check</h4>
      <ul className="machine-help-checks">{help.checks.map(c => <li key={c}>{c}</li>)}</ul>
      <h4>How to fix it</h4>
      <ol className="machine-help-steps">
        {help.steps.map(s => (
          <li key={s.text}>
            <p>{s.text}</p>
            {s.commands.map(c => <CommandLine key={`${c.os}:${c.command}`} c={c} />)}
          </li>
        ))}
      </ol>
      <div className="machine-help-foot">
        <button type="button" className="btn btn-sm" disabled={check.busy} onClick={() => void checkAgain()}>
          {check.busy ? 'Checking…' : 'Check again'}
        </button>
        <span className="muted" role="status">{check.note}</span>
      </div>
    </section>
  );
}

const FactRow = ({ label, value }: { label: string; value: string }) => <><dt>{label}</dt><dd>{value}</dd></>;

function CommandLine({ c }: { c: HelpCommand }) {
  const [copied, setCopied] = useState<'Copied' | 'Copy failed' | null>(null);
  const copy = () => { copyText(c.command).then(() => setCopied('Copied'), () => setCopied('Copy failed')); };
  return (
    <div className="machine-help-cmd">
      {c.os && <span className="machine-help-os">{osName(c.os)}</span>}
      <code className="mono">{c.command}</code>
      <button type="button" className="btn btn-sm" aria-label={`Copy: ${c.command}`} onClick={copy}>{copied ?? 'Copy'}</button>
    </div>
  );
}
