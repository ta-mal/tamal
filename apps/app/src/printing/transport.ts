import { getPlatform } from '../platform';

export interface PrinterAddress {
  host: string;
  port: number;
}

/** Thrown where printing cannot work at all, as opposed to a printer that did not answer. */
export class PrintUnavailableError extends Error {}

/** `"192.168.1.50"` or `"192.168.1.50:9100"`. Port 9100 when none is given. */
export function parsePrinterAddress(value: string): PrinterAddress | null {
  const match = /^\s*([A-Za-z0-9.-]+)(?::(\d{1,5}))?\s*$/.exec(value);
  if (!match?.[1]) return null;
  const port = match[2] === undefined ? 9100 : Number(match[2]);
  if (port < 1 || port > 65535) return null;
  return { host: match[1], port };
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Sends the bytes of a print job to a network printer (raw TCP, port 9100).
 *
 * Each shell has its own way to open a socket: our Capacitor plugin on iOS and Android, a Rust
 * command on desktop. A browser has none, by design of the web platform.
 */
export async function sendToPrinter(
  address: PrinterAddress,
  bytes: Uint8Array,
  timeoutMs = 5000,
): Promise<number> {
  const platform = getPlatform();

  if (platform === 'ios' || platform === 'android') {
    const { TamalPrinter } = await import('@tamal/capacitor-printer');
    // The Capacitor bridge carries JSON, so the bytes travel as base64.
    const data = toBase64(bytes);
    const result = await TamalPrinter.sendTcp({ ...address, data, timeoutMs });
    return result.bytesSent;
  }
  if (platform === 'desktop') {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<number>('print_tcp', { ...address, data: Array.from(bytes), timeoutMs });
  }
  throw new PrintUnavailableError('A browser cannot open a connection to a printer.');
}
