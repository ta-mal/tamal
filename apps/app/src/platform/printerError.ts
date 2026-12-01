/**
 * Why a printer could not be talked to, the same on every shell.
 *
 * - `unavailable`: this shell cannot open a connection to a printer at all (a browser).
 * - `invalid`: the address is not one (an impossible port, no host).
 * - `refused`: something is at that address and said no. It is on, and it is not a printer
 *   port: a wrong address or a wrong port.
 * - `unreachable`: there is no way to that address from here. This device is off the Wi-Fi,
 *   or on another network, or the name does not exist.
 * - `timeout`: nothing answered in time. The printer is off, or the address is nobody's.
 * - `closed`: the connection was open and the printer ended it.
 * - `failed`: anything else; the message says what the system said.
 */
export type PrinterErrorCode =
  'unavailable' | 'invalid' | 'refused' | 'unreachable' | 'timeout' | 'closed' | 'failed';

export class PrinterError extends Error {
  readonly code: PrinterErrorCode;

  constructor(code: PrinterErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PrinterError';
    this.code = code;
  }
}

/** Thrown where printing cannot work at all, as opposed to a printer that did not answer. */
export class PrintUnavailableError extends PrinterError {
  constructor(message: string) {
    super('unavailable', message);
    this.name = 'PrintUnavailableError';
  }
}

/** The codes the native side of every shell uses (Swift, Java and Rust agree on them). */
const NATIVE_CODES: Readonly<Record<string, PrinterErrorCode>> = {
  REFUSED: 'refused',
  UNREACHABLE: 'unreachable',
  TIMEOUT: 'timeout',
  CLOSED: 'closed',
  INVALID_PORT: 'invalid',
  INVALID_ARGUMENT: 'invalid',
  FAILED: 'failed',
};

/**
 * Whatever a shell's bridge rejected with, as a `PrinterError`. Capacitor gives an `Error`
 * with a `code`; Tauri gives the `{ code, message }` object the Rust side returned.
 */
export function toPrinterError(error: unknown): PrinterError {
  if (error instanceof PrinterError) return error;
  const source =
    typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {};
  const code = typeof source.code === 'string' ? NATIVE_CODES[source.code] : undefined;
  const message =
    typeof source.message === 'string' && source.message !== ''
      ? source.message
      : typeof error === 'string'
        ? error
        : 'The printer could not be reached.';
  return new PrinterError(code ?? 'failed', message, { cause: error });
}
