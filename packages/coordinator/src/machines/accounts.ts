import type { AccountInfo, AccountLoginStarted, MachineStatus } from '@switchboard/protocol';
import { ApiError } from '../errors.ts';
import { LinkError } from './link.ts';
import type { Machines } from './registry.ts';

/** One machine's Claude account, as the app sees it: sign it in again (address, then the code the page shows) or out. */
export interface MachineAccountControl {
  loginStart(o: { email?: string; sso?: boolean }): Promise<AccountLoginStarted>;
  /** Gives Claude the code; answers the machine's status once it has signed in. */
  loginCode(code: string): Promise<MachineStatus>;
  cancel(): Promise<Record<string, never>>;
  logout(): Promise<MachineStatus>;
}

/** The account requests to each machine's runner (the 'account' op), with the errors as API errors. */
export class MachineAccounts {
  readonly #machines: Machines;

  constructor(machines: Machines) {
    this.#machines = machines;
  }

  forMachine(name: string): MachineAccountControl {
    const machines = this.#machines;
    const link = machines.link(name); // 400 unknown_machine
    const call = async <T>(body: { action: 'status' | 'login_start' | 'login_code' | 'login_cancel' | 'logout'; email?: string; sso?: boolean; code?: string }): Promise<T> => {
      if (!link.features().includes('account')) {
        throw new ApiError(409, 'conflict', `the runner on the ${name} cannot manage its Claude account yet: update it and restart it`);
      }
      try {
        return await link.request<T>({ op: 'account', ...body });
      } catch (e) {
        if (!(e instanceof LinkError)) throw e;
        if (e.code === 'offline' || e.code === 'timeout') throw new ApiError(409, 'offline', e.message);
        if (e.code === 'account_error' || e.code === 'claude_not_found') throw new ApiError(409, 'conflict', e.message);
        throw new ApiError(502, 'runner_failed', e.message);
      }
    };
    const status = async (): Promise<MachineStatus> => {
      await machines.refresh(name);
      return machines.status(name);
    };
    return {
      loginStart: o => call<AccountLoginStarted>({ action: 'login_start', ...o }),
      loginCode: async code => { await call<AccountInfo>({ action: 'login_code', code }); return status(); },
      cancel: () => call<Record<string, never>>({ action: 'login_cancel' }),
      logout: async () => { await call<AccountInfo>({ action: 'logout' }); return status(); },
    };
  }
}
