/**
 * #1904 (proposed, "nota-factura"): the words of "Pide factura" (the waiter's form) and of
 * "Facturas pendientes" (Caja's list), exactly as the design quotes them
 * (`docs/tamal/08-pos-design.md` §5.4).
 */
export const FACTURA_ES = {
  ask: 'Pide factura',
  asked: 'Factura pedida',
  title: 'Datos para la factura',
  intro: 'Se guardan en la cuenta. Un gerente hace la factura después.',
  rfc: 'RFC',
  email: 'Correo',
  name: 'Nombre o razón social (opcional)',
  postal: 'Código postal (opcional)',
  regime: 'Régimen fiscal (opcional)',
  noRegime: 'Sin elegir',
  save: 'Guardar',
  saving: 'Guardando…',
  close: 'Cerrar',
  saved: 'Quedó anotado. Un gerente la verá en Caja.',
  saveFailed: 'No se pudo guardar. Intenta otra vez.',
  rfcProblem: 'El RFC debe tener 12 o 13 letras y números.',
  emailProblem: 'Revisa el correo.',
  postalProblem: 'El código postal tiene 5 números.',
  genericRfc: 'Es el RFC genérico de público en general: la factura no le sirve para deducir.',
  pendingTitle: 'Facturas pendientes',
  pendingRow: (count: number) => `Facturas pendientes: ${String(count)}`,
  done: 'Hecha',
  none: 'No hay facturas pendientes.',
  readFailed: 'No se pudo leer la lista. Revisa la conexión.',
  doneFailed: 'No se pudo marcar. Revisa la conexión e intenta otra vez.',
  review: 'RFC por revisar',
  table: (label: string) => `Mesa ${label}`,
  askedBy: (name: string, when: string) => `Pidió ${name} · ${when}`,
  askedAt: (when: string) => `Pidió ${when}`,
  unknownOrder: 'Cuenta por confirmar',
  /** TM-2325: one row per check; how many requests with its data it stands for (Hecha closes them). */
  repeated: (times: number) => `Pedida ${String(times)} veces`,
  /** TM-2325: another request of the check gave other data; it is listed once this one is done. */
  differs: 'Datos distintos, revisa',
  /** TM-2325: under "Factura pedida": take the data again (a repeat folds into the same row). */
  askAgain: 'Pedir de nuevo',
} as const;

/** The SAT regime codes the form offers (`TAX_REGIMES` of `tamal_contracts.factura`). */
export const TAX_REGIMES: readonly (readonly [code: string, label: string])[] = [
  ['601', 'General de Ley Personas Morales'],
  ['603', 'Personas Morales con Fines no Lucrativos'],
  ['605', 'Sueldos y Salarios'],
  ['606', 'Arrendamiento'],
  ['612', 'Personas Físicas con Actividades Empresariales y Profesionales'],
  ['616', 'Sin obligaciones fiscales'],
  ['621', 'Incorporación Fiscal'],
  ['625', 'Plataformas Tecnológicas'],
  ['626', 'Régimen Simplificado de Confianza'],
];
