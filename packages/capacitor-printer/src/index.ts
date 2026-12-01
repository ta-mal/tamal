import { registerPlugin } from '@capacitor/core';

export interface SendTcpOptions {
  /** The printer's address on the local network: an IP or a host name. */
  host: string;
  /** Raw printing port. 9100 on every network thermal printer we know. */
  port: number;
  /** The bytes to send, base64-encoded (the Capacitor bridge carries JSON, not binary). */
  data: string;
  /** Give up after this long, connecting or sending. Default 5000. */
  timeoutMs?: number;
}

export interface OpenOptions {
  host: string;
  port: number;
  /** Give up connecting after this long. Default 5000. */
  timeoutMs?: number;
}

/**
 * Why a call was rejected, in the `code` of the error: `REFUSED` (something is at that address
 * and it is not a printer port), `UNREACHABLE` (no way to that address: no Wi-Fi, another
 * network), `TIMEOUT` (no answer), `CLOSED` (the connection was open and ended, or its id is
 * not known), `INVALID_PORT`, `INVALID_ARGUMENT`, `FAILED`.
 */
export type TamalPrinterErrorCode =
  'REFUSED' | 'UNREACHABLE' | 'TIMEOUT' | 'CLOSED' | 'INVALID_PORT' | 'INVALID_ARGUMENT' | 'FAILED';

export interface TamalPrinterPlugin {
  /**
   * Opens a TCP connection, writes the bytes and closes it.
   *
   * It resolves when the operating system has accepted every byte. A raw socket cannot tell
   * whether paper came out: a printer that is out of paper still accepts the job. To know,
   * hold a conversation instead: `open`, `write`, `read`, `close`.
   */
  sendTcp(options: SendTcpOptions): Promise<{ bytesSent: number }>;

  /** Opens a connection that stays open. `write`, `read` and `close` take the id it gives. */
  open(options: OpenOptions): Promise<{ id: string }>;

  /** Writes every byte (base64) on an open connection. */
  write(options: { id: string; data: string; timeoutMs?: number }): Promise<{ bytesSent: number }>;

  /**
   * What the printer has sent, base64, up to `maxBytes` (default 256). Waits up to `timeoutMs`
   * (default 1000) for the first byte and resolves with an empty string when none came:
   * silence is an answer, not an error. Rejects with `CLOSED` when the printer hung up.
   */
  read(options: { id: string; maxBytes?: number; timeoutMs?: number }): Promise<{ data: string }>;

  /** Closes a connection. Closing one that is not open is not an error. */
  close(options: { id: string }): Promise<void>;
}

/** Native on iOS and Android. In a browser every call rejects: a web page cannot open sockets. */
export const TamalPrinter = registerPlugin<TamalPrinterPlugin>('TamalPrinter');
