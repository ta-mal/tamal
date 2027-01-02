/**
 * What people read on the Cocina screen (TM-1407), in Mexican Spanish.
 *
 * DECISION (proposed, recommended default, 2026-12-22): "Listo" clears a ticket; the time since
 * it was sent reads "hace 6 min"; an addition to a table already cooking says "Adición"; a dish
 * cancelled after it was sent says "NO PREPARAR".
 */
/**
 * TM-2350 (proposed, recommended default, blind loop r179): the station's own name in a sentence,
 * from the station data ("Barra" reads "barra"); a station with no name reads "cocina".
 */
export function stationWord(name: string): string {
  const word = name.trim().toLowerCase();
  return word === '' ? 'cocina' : word;
}

export const K = {
  title: 'Cocina',
  stations: 'Estación',
  empty: 'No hay comandas pendientes.',
  emptyHint: 'Cuando alguien envíe un pedido a esta estación, aparece aquí.',
  // DECISION (proposed, recommended default, waiter loop r129, TM-2148): each station chip shows
  // its pending tickets ("Barra 2", no number at 0); an empty station adds "Hay 2 comandas en
  // Barra." and one tap on it opens that station.
  stationChip: (name: string, count: number) => (count > 0 ? `${name} ${String(count)}` : name),
  otherStation: (count: number, name: string) =>
    count === 1 ? `Hay 1 comanda en ${name}.` : `Hay ${String(count)} comandas en ${name}.`,
  noStations:
    'Esta tablet aún no tiene estaciones. Conéctala a internet una vez para descargarlas.',
  loading: 'Cargando las comandas…',
  readFailed: 'No se pudieron leer las comandas de esta tablet.',
  ready: 'Listo',
  readyFor: (title: string) => `Listo: ${title}`,
  // DECISION (proposed, recommended default, 2026-12-23, #1425): "Listo" waits 5 seconds before
  // it is saved; "Deshacer" in that time brings the ticket back.
  readyDone: (title: string) => `${title} lista`,
  // DECISION (proposed, recommended default, waiter loop r84, TM-1960): on a ticket whose dishes
  // are all voided the button reads "Quitar" and the notice "Mesa 3: anulada, no se prepara.";
  // Listas keeps it, struck, reading "anulada" in place of "lista ahora".
  dismiss: 'Quitar',
  dismissFor: (title: string) => `Quitar anulada: ${title}`,
  dismissDone: (title: string) => `${title}: anulada, no se prepara.`,
  voidedAgo: 'anulada',
  undo: 'Deshacer',
  ago: (minutes: number) => (minutes < 1 ? 'ahora' : `hace ${String(minutes)} min`),
  addition: 'Adición',
  // DECISION (proposed, recommended default "nota-de-mesa", #1883): the table's note at the top of
  // its ticket. Text: "Nota de mesa: Silla para bebé".
  tableNote: (note: string) => `Nota de mesa: ${note}`,
  // DECISION (proposed, recommended default (waiter loop r132), TM-2156): a table note saved after
  // Enviar shows on the open ticket tagged "Nota nueva" until the cook taps it or marks Listo;
  // the station's chip carries a dot meanwhile. Text: "Nota nueva", "Cocina: hay una nota nueva".
  noteNew: 'Nota nueva',
  noteNewFor: (title: string, note: string) =>
    `${title}: nota nueva: ${note}. Toca para marcarla vista.`,
  stationFreshNote: (name: string) => `${name}: hay una nota nueva`,
  doNotMake: 'NO PREPARAR',
  // DECISION (proposed, recommended default "platillo-libre", #1930): a dish the menu does not
  // have: the cook sees why its name is the waiter's.
  offMenu: 'Fuera de menú',
  // DECISION (proposed, recommended default "avisar-meseros", waiter loop r68, #1903; was #1626's
  // "AGOTADO: avisa al mesero" for a dish sent after it ran out): any dish sent and not done that
  // is agotado now reads "AGOTADO" with "Avisar al mesero", which says whose table it is and that
  // the waiter's tablet already shows it (the mark is derived on every tablet; nothing is sent).
  soldOut: 'AGOTADO',
  tell: 'Avisar al mesero',
  tellFor: (dish: string, title: string) => `Avisar al mesero: ${dish}, ${title}`,
  told: (waiter: string | null, title: string, dish: string) =>
    waiter === null
      ? `Las tablets ya muestran “Agotado: ${dish}” en ${title}.`
      : `${waiter} ya ve “Agotado: ${dish}” en ${title}, en su tablet.`,
  seat: (n: number) => `Asiento ${String(n)}`,
  count: (n: number) => (n === 1 ? '1 comanda' : `${String(n)} comandas`),
  // DECISION (proposed, recommended default, waiter loop r72, #1915): the header says how many
  // tickets are "atrasadas" (10 minutes or more, as the amber on the tickets); a tap shows only
  // those, a second tap shows them all.
  late: (n: number) => (n === 1 ? '1 atrasada' : `${String(n)} atrasadas`),
  lateOnlyHint: 'Mostrando solo las atrasadas',
  lateNone: 'Ninguna comanda atrasada.',
  failed: 'No se pudo marcar Listo. Intenta otra vez.',
  // DECISION (proposed, recommended default "listo-al-tocar", 2026-12-27, #1762): "Listo" is
  // saved at the tap and "Deshacer" sends it back like "Volver a cocina"; if that fails the
  // ticket is in Listas, where "Volver a cocina" takes it back.
  undoFailed: (station: string) =>
    `No se pudo deshacer. Búscala en Listas y toca Volver a ${stationWord(station)}.`,
  // DECISION (proposed, recommended default "para-cuando", 2026-12-26, #1649): a take-out for
  // later waits under "Programados" until 15 minutes before the guest comes; "Mandar ya" brings
  // it to the screen at once. A ticket of one says "Recoge 13:40" in place of its age.
  held: 'Programados',
  pickup: (clock: string) => `Recoge ${clock}`,
  fires: (clock: string) => `Sale ${clock}`,
  firesOnSync: 'Sale al sincronizar',
  dishes: (n: number) => (n === 1 ? '1 platillo' : `${String(n)} platillos`),
  fireNow: 'Mandar ya',
  fireNowFor: (title: string) => `Mandar ya a cocina: ${title}`,
  fireFailed: 'No se pudo mandar a cocina. Intenta otra vez.',
  // DECISION (proposed, recommended default, waiter loop r20 design addition, 2026-12-26, #1658):
  // "Listas" beside the stations lists the tickets marked Listo in the last 15 minutes, newest
  // first; "Volver a cocina" puts one back among the pending ones in its place by age.
  listas: 'Listas',
  listasFor: (n: number) =>
    n === 1
      ? 'Listas: 1 comanda lista en los últimos 15 minutos'
      : `Listas: ${String(n)} comandas listas en los últimos 15 minutos`,
  listasTitle: 'Listas de los últimos 15 minutos',
  listasEmpty: 'Nada marcado Listo en los últimos 15 minutos.',
  seePending: 'Ver pendientes',
  readyAgo: (minutes: number) =>
    minutes < 1 ? 'lista ahora' : `lista hace ${String(minutes)} min`,
  // TM-2350: worded by the station's own name: "Volver a barra" on Barra.
  recall: (station: string) => `Volver a ${stationWord(station)}`,
  recallFor: (title: string, station: string) => `Volver a ${stationWord(station)}: ${title}`,
  recalled: (title: string, station: string) => `${title}: vuelve a ${stationWord(station)}.`,
  recallFailed: (station: string) =>
    `No se pudo volver a ${stationWord(station)}. Intenta otra vez.`,
  // DECISION (proposed, recommended default "listo-por-platillo", waiter loop r28, 2026-12-27,
  // #1712): one tap on a dish marks it done (check, struck, grey; "Deshacer" on it takes it back);
  // the last dish sends the ticket to Listas like "Listo", which then reads "Listo lo que falta
  // (1)"; on Listas one dish goes back to Cocina on its own.
  dishDoneFor: (dish: string, title: string) => `Hecho: ${dish}, ${title}`,
  dishUndoFor: (dish: string, title: string) => `Deshacer: ${dish}, ${title}`,
  readyRest: (plates: number) => `Listo lo que falta (${String(plates)})`,
  // DECISION (proposed, recommended default "cocina-agrupa", waiter loop r102, 2026-12-28,
  // #2004): the same dish across seats is one row "9 × Gringa"; its seats show under it as small
  // buttons, each marking that seat's plate alone ("Mesa" for a dish with no seat).
  seats: 'Asientos',
  tableSeat: 'Mesa',
  seatDoneFor: (seat: string, dish: string, title: string) => `Hecho: ${seat}, ${dish}, ${title}`,
  seatUndoFor: (seat: string, dish: string, title: string) =>
    `Deshacer: ${seat}, ${dish}, ${title}`,
  dishFailed: 'No se pudo marcar el platillo. Intenta otra vez.',
  dishUndoFailed: 'No se pudo deshacer el platillo. Intenta otra vez.',
  dishBack: 'Volver',
  recallDishFor: (dish: string, title: string, station: string) =>
    `Volver a ${stationWord(station)} solo ${dish}: ${title}`,
  dishRecalled: (dish: string, title: string, station: string) =>
    `${title}: ${dish} vuelve a ${stationWord(station)}.`,
  // DECISION (proposed, recommended default, design addition ERMO to confirm, 2026-12-25, #1547):
  // a ticket with a dish marked "Alergia" says "ALERGIA" in red at the top and under the dish;
  // one tap on "Revisado" tells the waiter's tablet the kitchen saw it.
  // DECISION (proposed, recommended default "rehacer-libre", 2026-12-26, #1597): a dish sent again
  // with "Rehacer" shows "REHACER" in place of "Adición", then what changes and why.
  remakeTag: 'REHACER',
  // DECISION (proposed, recommended default "cambiar-extras", waiter loop r53, 2026-12-27, #1831):
  // a dish whose extras the waiter changed after it was sent reads "CAMBIO: sin aguacate" under
  // its name on the same ticket, its first sent time kept.
  lineChange: (what: string) => `CAMBIO: ${what}`,
  remakeChange: (what: string) => `Cambio: ${what}`,
  remakeReason: (why: string) => `Motivo: ${why}`,
  // DECISION (proposed, recommended default, waiter loop r22, 2026-12-26, #1673): a "Rehacer" on a
  // dish still open in Cocina replaces it: the old dish is struck with "REEMPLAZADO · ver REHACER"
  // (on "Listas" once nothing else of its ticket is left to cook) and the REHACER says
  // "REEMPLAZA al anterior", as its paper does.
  replacedTag: 'REEMPLAZADO · ver REHACER',
  remakeReplaces: 'REEMPLAZA al anterior',
  // DECISION (proposed, recommended default "pasar-a-estacion", waiter loop r47, 2026-12-27, #1811):
  // a long press on a dish not done yet opens "Pasar a…" with one button per other station; one tap
  // moves it there (2 taps) and says "Cerveza Victoria pasó a Barra." with "Deshacer" for 5 seconds.
  // The other station shows it as its own ticket, "Pasó de Cocina", aged from when it was sent.
  moveTitle: 'Pasar a…',
  moveFor: (dish: string, station: string) => `Pasar ${dish} a ${station}`,
  moveAsk: (dish: string) => `Pasar a otra estación: ${dish}`,
  // TM-2335 (proposed, recommended default, blind loop r172): the visible button on the dish's row
  // that opens the same "Pasar a…" as the long press.
  moveOpenFor: (dish: string) => `Pasar a…: ${dish}`,
  moveCancel: 'Cancelar',
  moved: (dish: string, station: string) => `${dish} pasó a ${station}.`,
  movedFrom: (station: string) => (station === '' ? 'De otra estación' : `Pasó de ${station}`),
  moveDone: 'Ya está hecho, no se puede pasar. Toca Deshacer en el platillo y luego pásalo.',
  moveNoStation: 'No hay otra estación para pasarlo.',
  moveFailed: 'No se pudo pasar el platillo. Intenta otra vez.',
  moveUndoFailed: 'No se pudo deshacer el cambio de estación. Intenta otra vez.',
  moveUndoDone: (station: string) => `Ya lo marcaron hecho en ${station}: se queda allá.`,
  allergyTag: 'ALERGIA',
  allergy: (what: string) => `ALERGIA: ${what}`,
  check: 'Revisado',
  checkFor: (title: string) => `Alergia revisada: ${title}`,
  checked: 'Alergia revisada',
  checkFailed: 'No se pudo marcar Revisado. Intenta otra vez.',
  // DECISION (proposed, recommended default, 2026-12-26, #1580): a "Listo" or "Revisado" the
  // server could not prove says so on its ticket ("Listo de Chuy sin comprobar"); "Confirmar"
  // asks a manager's PIN (every time, as for "Marcar agotado") and the last digit confirms it.
  // The cook can also just tap "Listo" or "Revisado" again.
  doubt: (what: string, name: string) => `${what} de ${name} sin comprobar`,
  someone: 'alguien',
  vouch: 'Confirmar',
  vouchFor: (what: string, name: string) => `Confirmar el ${what} de ${name}`,
  vouchSub: 'Confírmalo solo si sabes que sí lo marcó. Se guarda con tu nombre.',
} as const;
