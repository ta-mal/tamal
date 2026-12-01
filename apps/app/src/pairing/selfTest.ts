import { encodeTicket, resolveProfile, text, type Ticket } from '@tamal/escpos';
import type { PrinterAddress, PrinterTransport, SecretStore } from '../platform';

/**
 * The self-test of the platform's protected store, for the verification builds only
 * (`VITE_SELFTEST_PRINTER`; `scripts/desktop-smoke.mjs` and `scripts/ios-smoke.mjs` run it in
 * CI). It is how the Keychain of a Mac, the Credential Manager of Windows and the Keychain of
 * an iPhone simulator are proven from inside the real app: through the same `platform.secrets`
 * the device credential goes through (#141), native code included.
 *
 * It saves a value, reads it back, and says whether a value saved by an earlier run of the
 * app was still there (the scripts run the app twice). Like the conversation with the
 * printer (`printing/selfTest.ts`), the verdict leaves as a page a script can read:
 * "ALMACEN SEGURO (keychain): ok, kept across a restart".
 *
 * The value is a time, not a secret. It is kept under a name of its own and never removed, so
 * the second run can find it.
 */

const KEY = 'selfTest';

const page = (line: string): Ticket => ({
  kind: 'test',
  title: 'Autoprueba',
  blocks: [text(line)],
  copyLabel: '',
});

export async function selfTestSecureStore(
  secrets: SecretStore,
  transport: PrinterTransport,
  address: PrinterAddress,
): Promise<string> {
  let verdict: string;
  try {
    const before = await secrets.get(KEY);
    const value = `probe ${Date.now()}`;
    await secrets.set(KEY, value);
    const after = await secrets.get(KEY);
    verdict =
      after !== value
        ? 'failed: what was read is not what was saved'
        : before === null
          ? 'ok, first run'
          : 'ok, kept across a restart';
  } catch (error) {
    // The system's own words about its store. Never a value: there is none worth hiding here.
    verdict = `failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  const result = `ALMACEN SEGURO (${secrets.storage}): ${verdict}`;
  const profile = resolveProfile({ model: 'epson', paper: 80 });
  await transport.send(address, encodeTicket(page(result), profile), 5000);
  return result;
}
