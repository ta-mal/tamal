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
  pedir: {
    titulo: 'Pedir',
    guardar: 'Hacer pedido',
    hecho: (who: string | null) => `Pedido guardado${who === null ? '' : `: ${short(who)}`}`,
    sinProveedor: 'Sin proveedor',
    /** `have` is null below zero: nobody knows. */
    detalle: (have: string | null, max: string | null, coming: string | null) =>
      [
        have === null ? 'Por contar' : `Existencia ${have}`,
        ...(max === null ? [] : [`máximo ${max}`]),
        ...(coming === null ? [] : [`por recibir ${coming}`]),
      ].join(', '),
    otro: 'Agregar otro insumo',
    total: 'Aproximado, sin IVA',
    compartir: 'Compartir',
    compartido: 'Compartido hoy',
    saludo: 'Hola, te hago un pedido:',
    sePidioAhora: (what: readonly string[]) => `Mientras tanto se pidió: ${what.join(', ')}.`,
    yaNoVieneAhora: (what: readonly string[]) =>
      `Mientras tanto llegó o se canceló: ${what.join(', ')}.`,
  },
  agregar: {
    titulo: 'Agregar',
    guardar: 'Agregar al inventario',
    sinPedido: 'Sin pedido',
    varios: (n: number) => `Llegada guardada: ${pl(n, 'insumo', 'insumos')}`,
    nada: 'Escribe cuánto llegó de al menos un insumo.',
    pagaste: 'Pagaste',
    iva: 'Incluye 16% de IVA',
  },
  pedidos: {
    titulo: 'Pedidos',
    estados: { pending: 'Por recibir', received: 'Recibido', cancelled: 'Cancelado' },
    insumos: (n: number) => pl(n, 'insumo', 'insumos'),
    fecha: 'Fecha',
    estado: 'Estado',
    linea: (asked: string, came: string | null) =>
      `Pedido ${asked}${came === null ? '' : `, recibido ${came}`}`,
    vacio: 'Todavía no hay pedidos',
    cancelar: 'Cancelar pedido',
    cancelarTitulo: '¿Cancelar este pedido?',
    cancelarTexto: 'Lo que ya llegó se queda en tu inventario.',
    si: 'Sí, cancelar pedido',
    no: 'Conservar pedido',
    cancelado: 'Pedido cancelado',
    llegoAhora: (what: readonly string[]) => `Mientras tanto llegó: ${what.join(', ')}.`,
    seQuitoAhora: (what: readonly string[]) => `Mientras tanto se quitó: ${what.join(', ')}.`,
    pagoDelResto: 'Escribe cuánto pagaste por el resto.',
    canceladoAhora: 'Mientras tanto se canceló este pedido.',
  },
  titulo: 'Compras',
  subir: 'Subir factura',
  otroArchivo: 'Elegir otro archivo',
  buscar: 'Buscar compra',
  aMano: 'Escrita a mano',
  factura: (folio: string | null | undefined) => (folio ? `Factura ${folio}` : 'Factura'),
  vacio: 'Todavía no hay compras',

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
  faltan: (products: number, payment: boolean, order: boolean) => {
    if (products === 0) {
      const left = [...(order ? ['su pedido'] : []), ...(payment ? ['cómo la pagaste'] : [])];
      return left.length === 0 ? 'Todo aclarado' : `Falta elegir ${left.join(' y ')}`;
    }
    const left = pl(products, 'producto', 'productos');
    return `Falta aclarar ${left}${payment ? ' y cómo la pagaste' : ''}`;
  },
  errorAclara: 'Responde esta pregunta para guardar.',
  errorCada: (unit: string) =>
    `Escribe cuánto trae cada ${unit === 'pza' ? 'pieza' : unitName(unit)}.`,

  mismo: {
    pregunta: '¿Es lo mismo que ya anotaste a mano?',
    texto: (day: string, qty: string, name: string, more: number, money: string) =>
      `${/^\d/.test(day) ? `El ${day}` : day} anotaste ${qty} de ${short(name)}${more === 0 ? '' : ` y ${pl(more, 'insumo', 'insumos')} más`} por ${money}.`,
    si: 'Sí, es lo mismo',
    no: 'No, llegó aparte',
    seCancela: 'Se cancela lo que anotaste a mano',
    seSuma: 'Se suma a lo que anotaste a mano',
    /** What the invoice does not bring. A name is missing when the ingredient is not listed. */
    seQueda: (names: readonly (string | undefined)[]) => {
      const [name] = names;
      return `${names.length === 1 && name !== undefined ? short(name) : 'Lo demás'} se queda igual`;
    },
    nueva: 'Mientras revisabas se anotó a mano uno de estos productos. Contesta para guardar.',
    sigue: (names: readonly string[]) =>
      `Lo que se anotó a mano de ${new Intl.ListFormat('es-MX').format(names.map(short))} sigue igual, y la factura se sumó. Revísalo en Compras.`,
    entendido: 'Entendido',
    contar: (names: readonly string[]) =>
      `Vuelve a contar ${new Intl.ListFormat('es-MX').format(names.map(short))}, porque la factura se sumó a tu último conteo.`,
  },

  suPedido: {
    pregunta: '¿Es de este pedido?',
    uno: (day: string, goods: readonly string[]) => `${day}: ${goods.join(', ')}`,
    de: (qty: string, name: string, came: string | null) =>
      `${qty} de ${short(name)}${came === null ? '' : ` (recibido ${came})`}`,
    ademas: (goods: readonly string[]) => {
      const more = goods.length - 2;
      return `. Además ${goods.slice(0, 2).join(', ')}${more > 0 ? ` y ${num.format(more)} más` : ''}`;
    },
    ninguno: 'No es de un pedido',
    cambio: 'Mientras revisabas cambiaron tus pedidos. Revisa y guarda otra vez.',
  },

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
    inventarioContado: 'Tu inventario no cambia porque lo contaste después de esta compra.',
    contado: (names: readonly string[]) =>
      names.length > 3
        ? `${num.format(names.length)} insumos no cambian porque se contaron después.`
        : `${new Intl.ListFormat('es-MX').format(names.map(short))} no ${names.length === 1 ? 'cambia porque se contó' : 'cambian porque se contaron'} después.`,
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
    proveedores: 'Proveedor',
    maneras: 'Qué agregar',
    pedidos: 'Pedidos',
    insumos: 'Insumos del pedido',
    cantidad: (name: string, unit: string) => `Cantidad de ${name}, en ${unit}`,
    unidad: (name: string) => `Unidad de ${name}`,
    pagaste: (name: string) => `Pagaste por ${name}`,
    lista: 'Compras',
    productos: 'Productos de la compra',
    cambiar: (line: string) => `Cambiar ${line}`,
  },
};
