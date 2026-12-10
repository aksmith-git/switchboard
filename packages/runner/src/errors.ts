import type { ErrorCode } from '@switchboard/protocol';

/** A failure the runner reports to the caller with a protocol error code. */
export class RunnerError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'RunnerError';
    this.code = code;
  }
}
