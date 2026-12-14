import { useEffect, useRef, useState } from 'react';
import type { MachineStatus } from '@switchboard/protocol';
import { useApp, useServices } from '../../app.ts';
import { errorText } from '../../api.ts';
import { accountView, cleanAccountError } from '../../accounts.ts';
import { withMachine } from '../../store.ts';
import { Confirm } from '../Confirm.tsx';
import { MachineGlyph } from '../Glyphs.tsx';
import { Switch } from './SettingsControls.tsx';

// Settings → Claude accounts: for each machine, the account Claude really uses there (what its runner gives every task,
// the router and the title maker, not just what ~/.claude.json says) and a way to switch it from here: the machine
// starts `claude auth login`, this shows the sign-in address, the user signs in on this device and pastes the code the
// page shows. Sign out is the other button. Tokens are never shown.

type Flow =
  | { step: 'idle' }
  | { step: 'starting' }
  | { step: 'code'; url: string }
  | { step: 'checking'; url: string }
  | { step: 'done'; message: string };

export function AccountsSection() {
  const machines = useApp(s => s.machines);
  const conn = useApp(s => s.conn);
  if (machines.length === 0) return <p className="page-section-body muted">No machines yet.</p>;
  return (
    <div className="accounts">
      <p className="accounts-intro muted">
        The Claude account each machine uses for the router, tasks and thread titles. New work starts on the account chosen here;
        work already running keeps the one it began with. Everything is billed to the account&rsquo;s Claude subscription.
      </p>
      {machines.map(m => <AccountCard key={m.name} m={m} online={conn === 'online'} />)}
    </div>
  );
}

function AccountCard({ m, online }: { m: MachineStatus; online: boolean }) {
  const { api, store } = useServices();
  const view = accountView(m);
  const [flow, setFlow] = useState<Flow>({ step: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [sso, setSso] = useState(false);
  const [code, setCode] = useState('');
  const [confirmOut, setConfirmOut] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);
  const reachable = online && (m.state === 'online' || m.state === 'needs_login');
  const busy = flow.step === 'starting' || flow.step === 'checking';
  const apply = (status: MachineStatus) => store.set(s => withMachine(s, status));

  useEffect(() => { if (flow.step === 'code') codeInput.current?.focus(); }, [flow.step]);

  const start = async () => {
    setError(null);
    setFlow({ step: 'starting' });
    try {
      const { url } = await api.accountLogin(m.name, { ...(email.trim() ? { email: email.trim() } : {}), ...(sso ? { sso: true } : {}) });
      setCode('');
      setFlow({ step: 'code', url });
    } catch (e) {
      setFlow({ step: 'idle' });
      setError(cleanAccountError(errorText(e)));
    }
  };
  const submit = async () => {
    if (flow.step !== 'code' || !code.trim()) return;
    setError(null);
    setFlow({ step: 'checking', url: flow.url });
    try {
      const status = await api.accountCode(m.name, code.trim());
      apply(status);
      setCode('');
      setFlow({ step: 'done', message: `${m.name} is now signed in${status.account?.email ? ` as ${status.account.email}` : ''}.` });
    } catch (e) {
      // A refused code ends that sign-in on the machine: back to the start for a new address.
      setFlow({ step: 'idle' });
      setCode('');
      setError(cleanAccountError(errorText(e)));
    }
  };
  const cancel = () => {
    api.accountCancel(m.name).catch(() => {});
    setFlow({ step: 'idle' });
    setError(null);
    setCode('');
  };
  const signOut = async () => {
    setConfirmOut(false);
    setError(null);
    try {
      apply(await api.accountLogout(m.name));
      setFlow({ step: 'done', message: `${m.name} is signed out.` });
    } catch (e) {
      setError(cleanAccountError(errorText(e)));
    }
  };

  return (
    <div className="account-card" data-account-machine={m.name}>
      <div className="account-head">
        <MachineGlyph state={m.state} online={online} />
        <span className="machine-name mono">{m.name}</span>
        {m.os && <span className="muted account-os">{m.os}</span>}
      </div>
      <div className={`account-line tone-${view.tone}`}>
        <span className="account-title" data-testid="account-title">{view.title}</span>
        {view.detail && <span className="account-detail">{view.detail}</span>}
        {view.stored && <span className="account-detail">{view.stored}</span>}
        {view.notSubscription && <span className="account-detail">This machine is not using a Claude subscription: tasks may be billed to an API account.</span>}
      </div>

      {m.canManageAccount && flow.step === 'idle' && (
        <div className="account-actions">
          <button type="button" className="btn btn-sm btn-primary" disabled={!reachable} onClick={() => void start()}>
            {view.needsSignIn ? 'Sign in…' : 'Switch account…'}
          </button>
          {m.account?.credential === 'login' && (
            <button type="button" className="btn btn-sm" disabled={!reachable} onClick={() => setConfirmOut(true)}>Sign out</button>
          )}
        </div>
      )}
      {!reachable && m.canManageAccount && <p className="account-note muted">The {m.name} is not reachable, so its account cannot be changed now.</p>}

      {flow.step === 'idle' && m.canManageAccount && reachable && (
        <details className="account-options">
          <summary>Options</summary>
          <label className="account-field">
            <span>Email to fill in on the sign-in page</span>
            <input className="input" type="email" inputMode="email" autoComplete="off" autoCapitalize="none" value={email} maxLength={254}
              placeholder="optional" onChange={e => setEmail(e.target.value)} />
          </label>
          <div className="account-field account-sso"><span>Single sign-on</span><Switch label="Single sign-on" on={sso} onChange={setSso} /></div>
        </details>
      )}

      {(flow.step === 'starting') && <p className="account-note" role="status">Starting the sign-in on the {m.name}…</p>}
      {(flow.step === 'code' || flow.step === 'checking') && (
        <ol className="account-steps">
          <li>
            <span>Open the sign-in page and sign in to the account you want the {m.name} to use.</span>
            <span className="account-link-row">
              <a className="btn btn-sm btn-primary" href={flow.url} target="_blank" rel="noopener noreferrer">Open sign-in page</a>
              <button type="button" className="btn btn-sm" onClick={() => { void navigator.clipboard?.writeText(flow.url).catch(() => {}); }}>Copy link</button>
            </span>
            <span className="muted account-hint">Already signed in to another Claude account in this browser? Use a private window, or sign out of claude.ai first, or the page will pick that one.</span>
          </li>
          <li>
            <label className="account-field">
              <span>Paste the code the page shows</span>
              <input ref={codeInput} className="input mono" value={code} spellCheck={false} autoComplete="off" autoCapitalize="none" autoCorrect="off"
                aria-label="Sign-in code" disabled={busy} onChange={e => setCode(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void submit(); } }} />
            </label>
            <span className="account-link-row">
              <button type="button" className="btn btn-sm btn-primary" disabled={busy || !code.trim()} onClick={() => void submit()}>
                {flow.step === 'checking' ? 'Checking…' : 'Sign in'}
              </button>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={cancel}>Cancel</button>
            </span>
          </li>
        </ol>
      )}
      {flow.step === 'done' && (
        <p className="account-note" role="status">
          {flow.message} <button type="button" className="link-btn" onClick={() => setFlow({ step: 'idle' })}>OK</button>
        </p>
      )}
      {error && <p className="account-error" role="alert">{error}</p>}
      {confirmOut && (
        <Confirm title={`Sign out of Claude on the ${m.name}?`} confirmLabel="Sign out" danger
          body="Tasks and the router cannot run on this machine until you sign in again. Work that is running keeps going until it ends." onConfirm={() => void signOut()} onCancel={() => setConfirmOut(false)} />
      )}
    </div>
  );
}
