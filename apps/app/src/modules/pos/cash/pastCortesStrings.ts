/**
 * #2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores"): the words of
 * Caja's "Cortes anteriores" and of a past corte opened from it.
 */
export const PAST_ES = {
  // DECISION (proposed, #2000): the way in, on Caja with or without an open shift
  open: 'Ver cortes anteriores',
  title: 'Cortes anteriores',
  sub: 'Los turnos cerrados de los últimos 7 días. Toca uno para verlo o reimprimirlo.',
  subOwn: 'Tus turnos cerrados de los últimos 7 días. Toca uno para verlo o reimprimirlo.',
  back: 'Volver a Caja',
  backToList: 'Volver a la lista',
  loading: 'Leyendo los cortes…',
  empty: 'No hay turnos cerrados en los últimos 7 días.',
  failed: 'No se pudieron leer los cortes. Revisa la conexión e intenta de nuevo.',
  refused: 'No tienes permiso para ver los cortes anteriores.',
  noServer: 'Los cortes anteriores se leen de Tamal: aparecen cuando la tablet se conecte.',
  retry: 'Intentar de nuevo',
  today: 'Hoy',
  span: (date: string, from: string, to: string) => `${date} · ${from} a ${to}`,
  figures: (expected: string, counted: string) => `Debía haber ${expected} · Contó ${counted}`,
  noCount: 'Sin conteo',
  corteTitle: (cashier: string) => `Corte de ${cashier}`,
  // DECISION (proposed, #2000): a past corte prints with the existing print path
  reprint: 'Reimprimir corte',
  noteLabel: 'Nota del cierre',
  readFailed: 'No se pudo leer este corte. Revisa la conexión e intenta de nuevo.',
} as const;
