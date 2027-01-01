import type { PrinterModel } from '@tamal/escpos';
import type { HeldReason, JobState } from './jobQueue';

/**
 * What people read on the printers screen (#167), in Mexican Spanish.
 *
 * DECISION (proposed, 2026-12-14, #167): the words below. "Cuenta y recibos" is the printer of
 * the bill, the receipt and the corte ("cuenta" in the issue); "Probar impresión" is the test
 * button; a reprint is "Reimprimir como copia" and its paper says REIMPRESIÓN.
 */
export const P = {
  title: 'Impresoras de esta tablet',
  lead: 'Las impresoras se guardan en esta tablet: cada dispositivo puede usar las suyas.',
  notHere:
    'Las impresoras se configuran en cada tablet. Abre esta pantalla desde la tablet vinculada.',
  empty: 'Aún no hay impresoras en esta tablet.',
  noTransport:
    'Este dispositivo todavía no puede enviar a impresoras de red. Puedes guardar las impresoras y asignarlas; la prueba funciona en la app de la tablet.',
  add: 'Agregar impresora',
  addLabel: 'Agregar impresora',
  editLabel: (name: string) => `Editar ${name}`,
  name: 'Nombre',
  namePlaceholder: 'Cocina',
  host: 'Dirección (IP o nombre en la red)',
  hostPlaceholder: '192.168.1.50',
  hostHelp: 'Búscala en la hoja de configuración de la impresora o en tu router.',
  port: 'Puerto',
  brand: 'Marca',
  brands: {
    epson: 'Epson',
    'star-escpos': 'Star (modo ESC/POS)',
    'star-line': 'Star (modo propio)',
    generic: 'Otra marca',
  } satisfies Record<PrinterModel, string>,
  paper: 'Papel',
  papers: { 80: '80 mm', 58: '58 mm' } as const,
  save: 'Guardar impresora',
  saveChanges: 'Guardar cambios',
  cancel: 'Cancelar',
  edit: 'Editar',
  remove: 'Quitar',
  removeAsk: (name: string) => `¿Quitar la impresora ${name}?`,
  removeYes: 'Sí, quitar',
  nameError: 'Ponle un nombre a la impresora.',
  hostError: 'Escribe una dirección válida, como 192.168.1.50 o cocina.local.',
  portError: 'El puerto es un número entre 1 y 65535. Casi siempre es 9100.',
  test: 'Probar impresión',
  testing: 'Imprimiendo…',
  testOk: (name: string) =>
    `La prueba salió en ${name}. Revisa que se lean bien las ñ y los acentos.`,
  testFail: (name: string, why: string) => `La prueba no salió en ${name}: ${why}`,
  assignTitle: 'Qué imprime cada una',
  assignHelp: 'Elige la impresora de cada estación y la de la cuenta y los recibos.',
  receipts: 'Cuenta y recibos',
  none: 'Sin impresora',
  // TM-2116 (proposed, recommended default "recibe-en-pantalla"): set in Menú, Estaciones.
  onScreen:
    'Recibe en pantalla: sin impresora, la comanda llega a la pantalla de Cocina. Se cambia en Menú, Estaciones.',
  noStations:
    'Esta tablet aún no tiene estaciones. Conéctala a internet una vez para descargarlas.',
  browser: {
    title: 'Imprimir desde el navegador',
    help: 'Esta computadora imprime las comandas y la cuenta con la ventana de impresión del navegador, en cualquier impresora que tenga.',
    enabled: 'Imprimir en esta computadora',
    // DECISION (proposed, recommended default, 2026-12-23, #1428): the steps are on the screen,
    // not a path in the repo; one send opens one window, a page per station.
    silent: 'Imprimir directo, sin ventana (Chrome con impresión directa)',
    silentHelp:
      'Sin esta opción, al enviar a cocina sale una ventana de impresión, una sola con una hoja por estación: elige la impresora y toca Imprimir. Para que salga directo: cierra Chrome, ábrelo con la opción --kiosk-printing (en Windows, agrégala al final del acceso directo), pon la impresora de tickets como predeterminada y marca esta casilla.',
    stations: 'Comandas que salen aquí',
    bill: 'Cuenta y recibos',
    test: 'Probar impresión',
    testing: 'Imprimiendo…',
    testName: 'Navegador',
  },
  jobsTitle: 'Impresiones',
  jobsEmpty: 'No hay impresiones guardadas.',
  jobStates: {
    waiting: 'En espera',
    printing: 'Imprimiendo…',
    printed: 'Impreso',
    failed: 'No se imprimió',
    uncertain: 'Revisa el papel',
  } satisfies Record<JobState, string>,
  copyMark: 'Copia',
  retry: 'Reintentar',
  retryAll: 'Reintentar todas',
  itCameOut: 'Sí salió bien',
  reprint: 'Reimprimir como copia',
  discard: 'Descartar',
  reasons: {
    paper_out: 'Se acabó el papel.',
    offline: 'La impresora no respondió. Revisa que esté encendida y conectada a la red.',
    cover_open: 'La tapa de la impresora está abierta.',
    timeout: 'La impresora tardó demasiado: puede haber salido incompleto.',
    no_printer: 'No hay una impresora asignada en este dispositivo.',
    stale: 'Pasó mucho tiempo: ya no se imprime sola.',
    restarted: 'La app se cerró mientras se imprimía: puede haber salido.',
  } satisfies Record<HeldReason, string>,
  shiftReport: {
    button: 'Imprimir corte',
    again: 'Imprimir otra copia',
    waiting: 'La impresora no responde. El corte espera y se vuelve a intentar solo.',
    printing: 'Imprimiendo el corte…',
    printed: 'El corte salió.',
    uncertain: 'Revisa el papel: el corte puede haber salido.',
    failed: (why: string) => `No salió el corte: ${why}`,
    retry: 'Reintentar el corte',
  },
} as const;
