import { getPlatform, type PrinterAddress } from '../platform';

export { PrintUnavailableError, type PrinterAddress } from '../platform';

/** `"192.168.1.50"` or `"192.168.1.50:9100"`. Port 9100 when none is given. */
export function parsePrinterAddress(value: string): PrinterAddress | null {
  const match = /^\s*([A-Za-z0-9.-]+)(?::(\d{1,5}))?\s*$/.exec(value);
  if (!match?.[1]) return null;
  const port = match[2] === undefined ? 9100 : Number(match[2]);
  if (port < 1 || port > 65535) return null;
  return { host: match[1], port };
}

/**
 * Sends the bytes of a print job to a network printer (raw TCP, port 9100).
 *
 * Each shell has its own way to open a socket (`platform/shells/`): our Capacitor plugin on
 * iOS and Android, a native command on desktop. A browser has none, by design of the web
 * platform, and rejects with `PrintUnavailableError`.
 */
export function sendToPrinter(
  address: PrinterAddress,
  bytes: Uint8Array,
  timeoutMs = 5000,
): Promise<number> {
  return getPlatform().printer.send(address, bytes, timeoutMs);
}
