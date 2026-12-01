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

export interface TamalPrinterPlugin {
  /**
   * Opens a TCP connection, writes the bytes and closes it.
   *
   * It resolves when the operating system has accepted every byte. A raw socket cannot tell
   * whether paper came out: a printer that is out of paper still accepts the job.
   */
  sendTcp(options: SendTcpOptions): Promise<{ bytesSent: number }>;
}

/** Native on iOS and Android. In a browser every call rejects: a web page cannot open sockets. */
export const TamalPrinter = registerPlugin<TamalPrinterPlugin>('TamalPrinter');
