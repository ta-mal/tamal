import { micro } from '../inventory/rules';

/** Every text of Compras (Mexican Spanish, tú), as approved with its design (TM-202).
 * Quantities and money arrive already formatted ("2.5 kg", "$98.00"). */
const num = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 3 });
const pl = (n: number, one: string, many: string) => `${num.format(n)} ${n === 1 ? one : many}`;
const short = (name: string) =>
  Array.from(name).length > 40 ? Array.from(name).slice(0, 39).join('').trimEnd() + '…' : name;

const MEASURES: Readonly<Record<string, string>> = { l: 'L' };
/** The unit of an invoice as people read it. "pza" is spelled out only in a question. */
const unitName = (unit: string) => MEASURES[unit] ?? unit;
const many = (unit: string) =>
  /^\p{L}{4,}$/u.test(unit) ? `${unit}${/[aeiouáéíóú]$/i.test(unit) ? 's' : 'es'}` : unit;

export const PURCHASING_ES = {
  titulo: 'Compras',
  subir: 'Subir factura',
  llego: 'Llegó mercancía',
  otroArchivo: 'Elegir otro archivo',
  buscar: 'Buscar compra',
  colCompra: 'Compra',
  colFecha: 'Fecha',
  colTotal: 'Pagado',
  aMano: 'Escrita a mano',
  factura: (folio: string | null | undefined) => (folio ? `Factura ${folio}` : 'Factura'),
  vacio: 'Todavía no hay compras',
  vacioTexto: 'Sube la factura de tu proveedor o anota lo que llegó.',

  repetida: 'Esta factura ya está registrada',
  repetidaTexto: (date: string, money: string) =>
    `La guardaste el ${date}, por ${money}. No se guardó otra vez.`,
  verCompra: 'Ver esa compra',

  alInventario: 'Entra al inventario',
  noInsumos: 'No es insumo',
  iva: 'IVA',
  ivaAparte: 'No se suma al costo',
  ajuste: 'Retenciones y otros ajustes',
  totalPagado: 'Total pagado',
  porUnidad: (money: string, unit: string) => `${money} por ${unit}`,

  unidad: (qty: string, unit: string) =>
    `${num.format(Number(qty))} ${micro(qty) === 1_000_000n ? unitName(unit) : many(unitName(unit))}`,
  porAclarar: 'Por aclarar',
  listos: 'Listos',
  pregunta: (name: string) => `¿Es ${short(name)}?`,
  queEs: '¿Qué insumo es?',
  buscarInsumo: 'Buscar insumo',
  si: (name: string) => `Sí, es ${short(name)}`,
  otro: 'Es otro',
  noEs: 'No es insumo',
  cadaUnidad: (unit: string) => `¿Cuánto trae cada ${unit === 'pza' ? 'pieza' : unitName(unit)}?`,
  listo: 'Listo',
  cambiar: 'Cambiar',
  entra: (qty: string, money: string, unit: string) => `${qty} a ${money} por ${unit}`,
  antes: (money: string) => `antes ${money}`,
  guardar: 'Guardar compra',
  guardada: 'Compra guardada',
  deshecha: 'Compra deshecha',
  faltan: (products: number, payment: boolean) => {
    if (products === 0) return payment ? 'Falta elegir cómo la pagaste' : 'Todo aclarado';
    const left = pl(products, 'producto', 'productos');
    return `Falta aclarar ${left}${payment ? ' y cómo la pagaste' : ''}`;
  },
  errorAclara: 'Responde esta pregunta para guardar.',
  errorCada: (unit: string) =>
    `Escribe cuánto trae cada ${unit === 'pza' ? 'pieza' : unitName(unit)}.`,

  gasto: {
    pregunta: '¿Lo guardas como gasto?',
    monto: (money: string, tax: boolean) => (tax ? `${money} sin IVA` : money),
    categoria: 'Categoría del gasto',
    mas: 'Más categorías',
    si: 'Sí, es gasto',
    no: 'No guardarlo',
    esInsumo: 'Es insumo',
    error: 'Elige una categoría.',
    de: (category: string) => `Gasto de ${category}`,
    va: (category: string, money: string) => `Se guarda como gasto de ${category}, ${money}`,
    // a manager may not read the name of the category
    fue: (category: string) => `Se guardó como gasto${category === '' ? '' : ` de ${category}`}`,
    borrado: (category: string) => `Se borró el gasto${category === '' ? '' : ` de ${category}`}`,
    yaNo: 'Su gasto ya no está en Finanzas',
    varios: 'Gastos',
    fuera: 'No entra al inventario ni a tus gastos',
    ivaAparte: 'No se suma al costo ni al gasto',
  },

  pago: {
    pregunta: '¿Cómo la pagaste?',
    error: 'Elige cómo la pagaste.',
  },

  cancelar: {
    boton: 'Cancelar compra',
    titulo: '¿Cancelar esta compra?',
    inventario: 'Lo que entró se resta de tu inventario.',
    costo: (name: string, money: string, unit: string) =>
      `El costo de ${short(name)} regresa a ${money} por ${unit}.`,
    sinCosto: (name: string) => `${short(name)} se queda sin costo.`,
    costos: (n: number) => `El costo de ${num.format(n)} insumos regresa al que tenían antes.`,
    gasto: (category: string, money: string) => `Se borra el gasto de ${category} por ${money}.`,
    susGastos: 'Se borran los gastos que guardó esta factura.',
    gastos: (n: number) => `Se borran los ${num.format(n)} gastos que hizo esta compra.`,
    negativo: (names: readonly string[]) =>
      `Ya usaste parte de ${new Intl.ListFormat('es-MX').format(names.map(short))}. Vas a ver una cantidad negativa hasta que cuentes.`,
    queda: 'La compra se queda en la lista como cancelada y ya no cuenta.',
    otraVez: 'Puedes volver a subir su factura.',
    si: 'Sí, cancelar compra',
    no: 'Conservar compra',
    hecha: 'Compra cancelada',
    marca: 'Cancelada',
    nota: 'Compra cancelada',
    notaTexto: 'No cuenta en tu inventario, tus costos ni tus gastos.',
    total: 'Total de la compra',
  },

  a11y: {
    acciones: 'Registrar una compra',
    lista: 'Compras',
    productos: 'Productos de la compra',
    cambiar: (line: string) => `Cambiar ${line}`,
  },
};
