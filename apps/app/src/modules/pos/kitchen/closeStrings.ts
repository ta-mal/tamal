import type { KitchenStatus } from '@tamal/api-client';
import { kitchenNow } from '../../../local/kitchenClose';
import { clockOf } from '../order/clock';
import { atHour } from './soldOutStrings';

/**
 * What the kitchen's last call and close say (#1837), in Mexican Spanish: Cocina's chip, banner
 * and sheet, the bar on every tablet's Mesas, and the waiter's Enviar while the kitchen is closed.
 *
 * DECISION (proposed, recommended default "ultima-llamada", waiter loop r54, 2026-12-27, #1837):
 * Cocina's "Última llamada" (1 tap, 15 minutes) with "Deshacer" for 5 seconds; then "Cerrar
 * cocina", "Cambiar hora" (5, 10, 15, 20, 30 min) and "Reabrir cocina". Every Mesas shows an
 * amber bar during the last call and a red one once closed. Enviar of a kitchen dish after the
 * close asks a manager's PIN ("La cocina cerró"); a bar's drink goes as before.
 */

/** The minutes "Cambiar hora" offers; the chip's 1 tap is the default 15. */
export const LAST_CALL_MINUTES = [5, 10, 15, 20, 30] as const;
export const LAST_CALL_DEFAULT = 15;

export const KC = {
  lastCall: 'Última llamada',
  lastCallLabel: 'Dar la última llamada: la cocina cierra en 15 minutos',
  lastCallDone: (time: string) => `Última llamada: la cocina cierra ${atHour(time)}.`,
  barLastCall: (time: string) => `Última llamada · cocina cierra ${time}`,
  barClosed: 'Cocina cerrada',
  close: 'Cerrar cocina',
  changeTime: 'Cambiar hora',
  reopen: 'Reabrir cocina',
  undo: 'Deshacer',
  minutesTitle: '¿En cuántos minutos cierra?',
  minutes: (n: number) => `${String(n)} min`,
  minutesLabel: (n: number) => `La cocina cierra en ${String(n)} minutos`,
  offline: {
    last_call: 'Sin conexión: no se pudo dar la última llamada. Inténtalo de nuevo.',
    closed: 'Sin conexión: no se pudo cerrar la cocina. Inténtalo de nuevo.',
    open: 'Sin conexión: no se pudo reabrir la cocina. Inténtalo de nuevo.',
  },
  failed: {
    last_call: 'No se pudo dar la última llamada. Inténtalo de nuevo.',
    closed: 'No se pudo cerrar la cocina. Inténtalo de nuevo.',
    open: 'No se pudo reabrir la cocina. Inténtalo de nuevo.',
  },
  forbidden: 'No tienes permiso para cerrar la cocina.',
  ok: 'Entendido',
  // The waiter's Enviar after the close.
  sendTitle: 'La cocina cerró',
  sendLead: 'Estos platillos necesitan el PIN de un gerente para salir:',
  askPin: 'Pedir PIN de gerente',
  barOnly: (n: number) => `Enviar solo barra (${String(n)})`,
  cancel: 'Cancelar',
  /** #1837: the kitchen closed between the tap and the send: these dishes did not go. */
  heldByClose: (n: number) =>
    n === 1
      ? 'La cocina cerró: 1 platillo espera el PIN de un gerente.'
      : `La cocina cerró: ${String(n)} platillos esperan el PIN de un gerente.`,
  pinTitle: 'PIN de gerente para enviar a cocina',
  // Cocina's ticket (the server's `kitchen_closed_sent`).
  closedSent: 'Llegó con la cocina cerrada',
} as const;

/** The bar's look: amber during the last call, red once closed. */
export type KitchenTone = 'last_call' | 'closed';

/**
 * The bar Mesas and Cocina show at `serverNowMs` (this tablet's estimate of the server's clock):
 * "Última llamada · cocina cierra 22:45" (the time in the location's zone), "Cocina cerrada",
 * or nothing while the kitchen is open.
 */
export function kitchenBar(
  doc: KitchenStatus | null | undefined,
  serverNowMs: number,
  timeZone: string | null,
): { tone: KitchenTone; text: string } | null {
  const now = kitchenNow(doc, serverNowMs);
  if (now.state === 'open') return null;
  if (now.state === 'closed') return { tone: 'closed', text: KC.barClosed };
  const time = clockOf(new Date(now.closesAt ?? serverNowMs).toISOString(), timeZone);
  return { tone: 'last_call', text: KC.barLastCall(time) };
}
