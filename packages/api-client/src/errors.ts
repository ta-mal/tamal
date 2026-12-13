import type { OperationName } from './generated/operations';
import type { ErrorBody, ErrorCode, ErrorDetail } from './generated/schemas';

/** What can go wrong before the API gives its own answer. */
export type ClientErrorCode =
  /** No answer: the device is offline or the server is down. */
  | 'network_error'
  /** No answer in time. */
  | 'timeout'
  /** The caller cancelled the request with its `signal`. */
  | 'aborted'
  /** An answer that is not the contract's: a proxy's HTML page, broken JSON. */
  | 'bad_response';

export type ApiErrorCode = ErrorCode | ClientErrorCode;

const CLIENT_MESSAGES: Record<ClientErrorCode, { message: string; messageEs: string }> = {
  network_error: {
    message: 'The server could not be reached.',
    messageEs: 'No hay conexión con el servidor.',
  },
  timeout: {
    message: 'The server took too long to answer.',
    messageEs: 'El servidor tardó demasiado en responder.',
  },
  aborted: {
    message: 'The request was cancelled.',
    messageEs: 'La solicitud se canceló.',
  },
  bad_response: {
    message: 'The server answered something that is not in the contract.',
    messageEs: 'El servidor respondió algo inesperado.',
  },
};

interface ApiErrorInit {
  operation: OperationName;
  code: ApiErrorCode;
  status: number;
  message: string;
  messageEs: string;
  details?: readonly ErrorDetail[];
  requestId?: string | null;
  retryAfterSeconds?: number | null;
  cause?: unknown;
}

/**
 * The one error every call of the client throws.
 *
 * When the API answered, the fields are the contract's error body. When it did not, `status`
 * is 0 and `code` is one of the client's own, with the same two messages.
 */
export class ApiError extends Error {
  /** The operation that failed, as named in `OPERATION_ACCESS`. */
  readonly operation: OperationName;
  readonly code: ApiErrorCode;
  /** The HTTP status, or 0 when no answer arrived. */
  readonly status: number;
  /** For the person using the app, in Mexican Spanish. `message` is for developers. */
  readonly messageEs: string;
  readonly details: readonly ErrorDetail[];
  readonly requestId: string | null;
  /**
   * How many seconds the API asked to wait before trying again (its `Retry-After` header, sent
   * with `429 rate_limited` and `503 unavailable`), or null when it gave none in seconds.
   */
  readonly retryAfterSeconds: number | null;

  constructor(init: ApiErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'ApiError';
    this.operation = init.operation;
    this.code = init.code;
    this.status = init.status;
    this.messageEs = init.messageEs;
    this.details = init.details ?? [];
    this.requestId = init.requestId ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }

  /**
   * True when the server gave no answer (offline, down or too slow). The request may or may
   * not have arrived: retry a create with the same `idempotencyKey`.
   */
  get unreachable(): boolean {
    return this.code === 'network_error' || this.code === 'timeout';
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

/** An error the client raises itself. `status` is given when the server did answer. */
export function clientError(
  operation: OperationName,
  code: ClientErrorCode,
  options: { status?: number; cause?: unknown } = {},
): ApiError {
  return new ApiError({
    operation,
    code,
    status: options.status ?? 0,
    ...CLIENT_MESSAGES[code],
    cause: options.cause,
  });
}

/**
 * A `Retry-After` header in seconds (the form the API sends), or null when it is missing or
 * not a whole number of seconds.
 */
export function readRetryAfter(value: string | null): number | null {
  if (value === null || !/^\d{1,6}$/.test(value.trim())) return null;
  return Number(value.trim());
}

/** The contract's error body inside a non-2xx answer, or null when the answer is something else. */
export function readErrorBody(payload: unknown): ErrorBody | null {
  if (typeof payload !== 'object' || payload === null || !('error' in payload)) return null;
  const error = payload.error;
  if (typeof error !== 'object' || error === null) return null;
  if (!('code' in error) || !('message' in error) || !('message_es' in error)) return null;
  if (typeof error.code !== 'string' || typeof error.message !== 'string') return null;
  if (typeof error.message_es !== 'string') return null;
  // The rest of the body is trusted to follow the contract, as every answer is.
  return error as ErrorBody;
}
