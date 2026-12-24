/**
 * What people read on the Cocina screen (TM-1407), in Mexican Spanish.
 *
 * DECISION (proposed, recommended default, 2026-12-22): "Listo" clears a ticket; the time since
 * it was sent reads "hace 6 min"; an addition to a table already cooking says "Adición"; a dish
 * cancelled after it was sent says "NO PREPARAR".
 */
export const K = {
  title: 'Cocina',
  stations: 'Estación',
  empty: 'No hay comandas pendientes.',
  emptyHint: 'Cuando alguien envíe un pedido a esta estación, aparece aquí.',
  noStations:
    'Esta tablet aún no tiene estaciones. Conéctala a internet una vez para descargarlas.',
  loading: 'Cargando las comandas…',
  readFailed: 'No se pudieron leer las comandas de esta tablet.',
  ready: 'Listo',
  readyFor: (title: string) => `Listo: ${title}`,
  // DECISION (proposed, recommended default, 2026-12-23, #1425): "Listo" waits 5 seconds before
  // it is saved; "Deshacer" in that time brings the ticket back.
  readyDone: (title: string) => `${title} lista`,
  undo: 'Deshacer',
  ago: (minutes: number) => (minutes < 1 ? 'ahora' : `hace ${String(minutes)} min`),
  addition: 'Adición',
  doNotMake: 'NO PREPARAR',
  seat: (n: number) => `Asiento ${String(n)}`,
  count: (n: number) => (n === 1 ? '1 comanda' : `${String(n)} comandas`),
  failed: 'No se pudo marcar Listo. Intenta otra vez.',
} as const;
