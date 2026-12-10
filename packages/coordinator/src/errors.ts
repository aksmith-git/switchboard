export type ApiErrorCode =
  | 'bad_request' | 'not_found' | 'unknown_machine' | 'unknown_project' | 'offline' | 'conflict' | 'deleting'
  | 'not_signed_in' | 'forbidden' | 'too_large' | 'runner_failed' | 'internal';

/** A failure the client API reports with an HTTP status and a code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;

  constructor(status: number, code: ApiErrorCode, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}
