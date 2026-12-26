import { offlineNow } from '../../local/offlineNow';

/**
 * TM-1568: a printer that did not answer while the device has no network at all is out of reach
 * for the same reason the internet is, not the printer's fault: the words say "Sin internet" and
 * never "Revisa la impresora". With a Wi-Fi that only lacks the server the printers are still on
 * it, so a printer that does not answer is the printer's (as Enviar's note, TM-1563).
 */
export function printerCutOff(reason: string): boolean {
  return reason === 'offline' && offlineNow() === 'network';
}
