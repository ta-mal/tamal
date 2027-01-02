/** The words of Alertas (#212), as the approved mockup has them. */
const names = new Intl.ListFormat('es-MX');
const short = (name: string) => (name.length > 40 ? `${name.slice(0, 39).trimEnd()}…` : name);

export const ALERTS_ES = {
  titulo: 'Alertas',
  tipo: {
    low_stock: 'Queda poco',
    price_increase: 'Subió de precio',
    inventory_variance: 'Faltó en el conteo',
    margin_breach: 'Margen bajo',
    cash_difference: 'Diferencia de caja',
  },
  /** #1998 (proposed, "falta-motivo"): "Caja de Mariana: falta $50.00 · Cambio mal dado". */
  cajaDe: (nombre: string) => `Caja de ${nombre}`,
  cajaDiferencia: (dinero: string, sobra: boolean, motivo: string | null) =>
    `${sobra ? 'sobra' : 'falta'} ${dinero} · ${motivo ?? 'Sin motivo'}`,
  /** Alerts that open a section of Inventario say where; a cash difference has nothing to open. */
  abrir: {
    low_stock: 'Abrir insumo',
    price_increase: 'Abrir insumo',
    inventory_variance: 'Ver conteo',
    margin_breach: 'Abrir platillo',
  },
  poco: (hay: string, minimo: string) => `Hay ${hay}. Tu mínimo es ${minimo}.`,
  precio: (antes: string, ahora: string, unidad: string, pct: string) =>
    `De ${antes} a ${ahora} por ${unidad}, ${pct}% más.`,
  /** "Lo llevan Birria, Consomé, Quesabirria y 2 más." */
  platillos: (all: readonly string[]) => {
    const plain = all.map((x) => x.replace(/ \(.*\)$/, ''));
    const list = plain.length > 4 ? [...plain.slice(0, 3), `${plain.length - 3} más`] : plain;
    return `${all.length === 1 ? 'Lo lleva' : 'Lo llevan'} ${names.format(list)}.`;
  },
  platillosTitulo: 'Platillos que lo llevan',
  conteo: (fecha: string) => `Conteo del ${fecha}`,
  faltaron: (dinero: string, nombre: string) => `Faltaron ${dinero}, sobre todo ${short(nombre)}.`,
  faltantes: 'Lo que faltó',
  margen: (pct: string, meta: string) => `Deja ${pct}. Tu meta es ${meta}.`,
  conPrecio: (dinero: string) => `Con un precio de ${dinero} llega a su meta.`,
  vista: 'Marcar como vista',
  verVista: (nombre: string) => `Marcar como vista: ${nombre}`,
  visto: 'Alerta marcada como vista',
  empeoro: 'Empeoró hace un momento. Sigue pendiente.',
  noVisto: 'Alerta pendiente otra vez',
  lista: 'Alertas pendientes',
  vacio: 'No hay alertas pendientes',
  vacioTexto:
    'Aquí te avisamos si algo se acaba, sube 20% o más de precio, falta en un conteo o deja poco margen.',
  vistas: (n: number) => `Ya vistas (${n})`,
  vistasAyuda: 'Solo vuelven a avisarte si el problema empeora.',
  pendientes: (n: number) => (n === 1 ? '1 pendiente' : `${n} pendientes`),
  /** TM-2289 (proposed): the button of a "Queda poco" window; it opens Agotar with its dishes ticked. */
  agotarCon: (insumo: string) => `Agotar platillos con ${insumo}`,
  agotadosAhora: 'Agotados ahora',
  agotadosNinguno: 'Nada está agotado.',
  // TM-2153 (proposed): a tablet whose hour is wrong, for the manager to fix.
  horaMalTitulo: 'Hora de las tablets',
  horaMalDe: (who: string, way: string, amount: string) =>
    `La tablet de ${who} tiene la hora mal (${amount} ${way}).`,
  horaMalTablet: (device: string, way: string, amount: string) =>
    `La tablet ${device} tiene la hora mal (${amount} ${way}).`,
  horaMalAyuda:
    'Sus ventas se guardan en el día de hoy. Corrijan la hora en Ajustes > Fecha y hora de esa tablet.',
  // DECISION (proposed, recommended default "recuento-marcado", TM-2264, blind loop r152): the
  // cortes of the last 7 days a manager counted again with her own PIN, no second manager there
  recontados: 'Recontados sin segundo gerente',
  recontado: (name: string) => `Recontado sin segundo gerente · ${name}`,
  recontadoDetalle: (cashier: string, day: string, first: string, again: string) =>
    `Turno de ${cashier} · ${day} · Primer conteo ${first} · Nuevo conteo ${again}`,
  sinNombre: 'Sin nombre',
  noCargo: 'No pudimos cargar las alertas. Revisa tu conexión.',
};
