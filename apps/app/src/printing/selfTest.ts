import { encodeTicket, resolveProfile, text, type Ticket } from '@tamal/escpos';
import type { PrinterAddress, PrinterTransport } from '../platform';
import { runPrintJob } from './driver';

/**
 * The self-test of the conversation with a printer, for the verification builds only
 * (`VITE_SELFTEST_PRINTER`; `scripts/desktop-smoke.mjs` runs it in CI on macOS and Windows).
 *
 * The diagnostics screen's own ticket only proves that bytes leave the app. This proves the
 * way back: it prints a page through the real driver, which asks the printer for its state,
 * sends the job and waits for the printer to confirm it, all through the shell's native
 * code. Then it tells the printer what it concluded, in a second page a script can read:
 * "CONVERSACION: printed" only comes out when the app read every answer.
 */

const page = (line: string): Ticket => ({
  kind: 'test',
  title: 'Autoprueba',
  blocks: [text(line)],
  copyLabel: '',
});

export async function selfTestConversation(
  transport: PrinterTransport,
  address: PrinterAddress,
): Promise<string> {
  const profile = resolveProfile({ model: 'epson', paper: 80 });
  const outcome = await runPrintJob(
    transport,
    { transport: 'tcp', ...address },
    profile.dialect,
    encodeTicket(page('AUTOPRUEBA'), profile),
  );
  const result = `CONVERSACION: ${outcome.result}`;
  // The verdict goes out the one-way road, so a broken way back cannot keep it from arriving.
  await transport.send(address, encodeTicket(page(result), profile), 5000);
  return result;
}
