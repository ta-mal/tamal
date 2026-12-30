/** Every text of Inventario (Mexican Spanish, tú), as approved with its design (TM-184).
 * Quantities and money arrive already formatted ("2.5 kg", "$98.00"). */
const num = new Intl.NumberFormat('es-MX');
const pl = (n: number, one: string, many: string) => `${num.format(n)} ${n === 1 ? one : many}`;
/** Cuts a long name inside a visible sentence. In `a11y` it always goes whole. */
const short = (name: string) =>
  Array.from(name).length > 40 ? Array.from(name).slice(0, 39).join('').trimEnd() + '…' : name;

/** A quantity stays in one line: "16 kg". */
const whole = (qty: string) => qty.replace(' ', '\u00a0');

const names = new Intl.ListFormat('es');

/** "8 insumos y 2 recetas"; empty when there is nothing. */
const imported = (ingredients: number, recipes: number) =>
  [
    ingredients === 0 ? '' : pl(ingredients, 'insumo', 'insumos'),
    recipes === 0 ? '' : pl(recipes, 'receta', 'recetas'),
  ]
    .filter((part) => part !== '')
    .join(' y ');

export const INVENTORY_ES = {
  shell: {
    insumos: 'Insumos',
    recetas: 'Recetas',
    cancelar: 'Cancelar',
    deshacer: 'Deshacer',
    reintentar: 'Intentar de nuevo',
    guardando: 'Guardando…',
    cargando: 'Cargando…',
    sinSucursal: 'Tu cuenta no tiene sucursales. Pídele al dueño que te asigne una.',
  },

  insumos: {
    buscar: 'Buscar insumo',
    pedir: 'Pedir',
    agregar: 'Agregar',
    merma: 'Merma',
    contar: 'Contar',
    nuevo: 'Nuevo insumo',
    colNombre: 'Insumo',
    colExistencia: 'Existencia',
    colMinimo: 'Mínimo',
    colMaximo: 'Máximo',
    filtros: { all: 'Todo', low: 'Por terminarse', under: 'Bajo mínimo', count: 'Por contar' },
    filtro: (name: string, n: number) => `${name} (${num.format(n)})`,
    costoPor: (money: string, unit: string) => `${money} por ${unit}`,
    sinCosto: 'Sin costo',
    seAcabo: 'Se acabó',
  },

  insumo: {
    tituloNuevo: 'Nuevo insumo',
    nombre: 'Nombre',
    nombreEjemplo: 'Jitomate',
    unidad: 'Se mide en',
    unidades: { g: 'Kilos', ml: 'Litros', pza: 'Piezas' },
    costo: (unit: string) => `Costo por ${unit}, sin IVA`,
    aprovecha: 'Se aprovecha ya limpio',
    aprovechaAyuda: 'Si de 1 kg usas 700 g, escribe 70.',
    guardar: 'Guardar insumo',
    contado: 'Cantidad contada',
    presentacion: 'Unidad',
    medidas: 'Medida',
    presentaciones: 'Presentación',
    cantidad: 'Cantidad',
    trae: (pack: string) => `Cada ${pack} trae`,
    traeUnidad: (pack: string) => `Medida de lo que trae cada ${pack}`,
    sucursal: 'Sucursal',
    almacen: { nombre: 'Almacén', ninguno: 'Sin almacén', nuevo: 'Nuevo almacén' },
    proveedor: { nombre: 'Proveedor', ninguno: 'Sin proveedor', nuevo: 'Nuevo proveedor' },
    usar: (name: string) => `Usar “${short(name)}”`,
    elegir: (label: string) => `Elegir ${label.toLowerCase()} de la lista`,
    datos: 'Nombre y costo',
    costoSinIva: 'Costo sin IVA',
    precios: 'Historial de precio',
    guardarPanel: 'Guardar',
    movimientos: 'Últimos movimientos',
    movimiento: {
      llego: 'Llegó mercancía',
      venta: 'Venta',
      merma: 'Merma',
      inicial: 'Cantidad inicial',
      conteo: 'Conteo',
    },
    hoy: 'Hoy',
    ayer: 'Ayer',
  },

  llego: {
    yaEntro: (qty: string) =>
      `Ya ${qty.startsWith('1 ') ? 'entró' : 'entraron'} ${qty} con una factura`,
    yaEntroTexto: (invoice: string, supplier: string | null, day: string) =>
      `${invoice}${supplier === null ? '' : ` de ${supplier}`}, ${day}. Anótalo solo si llegó más.`,
    insumo: '¿Qué llegó?',
    buscar: 'Buscar insumo',
    cantidad: '¿Cuánto llegó?',
    total: '¿Cuánto pagaste?',
    iva: 'Incluye 16% de IVA',
    ivaAyuda: 'Márcalo solo si tu factura trae IVA. Sin factura, déjalo sin marcar.',
    saleA: (money: string, unit: string) => `Te sale a ${money} por ${unit}`,
    antes: (money: string, unit: string) => `Antes: ${money} por ${unit}`,
  },

  merma: {
    titulo: 'Merma',
    insumo: '¿Qué se perdió?',
    buscar: 'Buscar insumo',
    cantidad: '¿Cuánto se perdió?',
    motivo: '¿Qué pasó?',
    /** By the reason's code on the wire. */
    motivos: {
      expired: 'Caducó',
      dropped: 'Se cayó',
      prep_error: 'Error de preparación',
      other: 'Otro',
    },
    guardar: 'Guardar merma',
  },

  contar: {
    titulo: 'Contar',
    ayuda: 'Escribe cuánto hay. Lo que dejes vacío no cambia.',
    buscar: 'Buscar insumo',
    contados: (n: number, total: number) =>
      n === 0
        ? 'Nada contado todavía'
        : `${num.format(n)} de ${pl(total, 'insumo contado', 'insumos contados')}`,
    revisar: 'Revisar conteo',
    revisionTitulo: 'Revisa tu conteo',
    cambian: (n: number) =>
      n === 0
        ? 'Todo coincide, ninguna cantidad cambia'
        : `${n === 1 ? 'Cambia' : 'Cambian'} ${pl(n, 'insumo', 'insumos')}`,
    iguales: (n: number) => (n === 0 ? '' : pl(n, 'insumo coincide', 'insumos coinciden')),
    debiaHaber: 'Debía haber',
    contaste: 'Contaste',
    deMenos: (qty: string) => `${qty} menos`,
    deMas: (qty: string) => `${qty} más`,
    seguir: 'Seguir contando',
    guardar: 'Guardar conteo',
  },

  conteos: {
    titulo: 'Conteos',
    falto: 'Faltó',
    detalle: (expected: string, counted: string) =>
      `Debía haber ${whole(expected)}. Contaste ${whole(counted)}.`,
    ver: 'Ver el conteo del',
    chicas: (n: number) => pl(n, 'diferencia pequeña', 'diferencias pequeñas'),
    chicasAyuda: (pct: string) => `Son de ${pct}% o menos. No se suman.`,
    nada: 'No faltó nada importante',
    vacio: 'Todavía no has contado',
    vacioTexto: 'Cuenta lo que hay y aquí vas a ver qué faltó y cuánto dinero es.',
  },

  recetas: {
    buscar: 'Buscar platillo o preparación',
    nueva: 'Nueva preparación',
    preparacion: 'Preparación',
    colNombre: 'Receta',
    colCosto: 'Costo',
    colMargen: 'Margen',
    sinReceta: 'Sin receta',
    faltaCosto: 'Falta un costo',
    meta: (pct: string) => `meta ${pct}`,
  },

  receta: {
    tituloNueva: 'Nueva preparación',
    nombre: 'Nombre',
    nombreEjemplo: 'Salsa verde',
    precio: 'Precio sin IVA',
    ingredientes: 'Ingredientes',
    agregar: 'Agregar ingrediente',
    agregarEjemplo: '60 g jitomate',
    crear: (name: string) => `Crear insumo “${short(name)}”`,
    cantidadAyuda: 'Escribe cuánto usas de cada uno, ya limpio.',
    rinde: '¿Cuánto rinde?',
    rindeAyuda: 'Lo que sale al hacer la receta completa.',
    preparacionAyuda: 'Al vender un platillo que la lleva, se descuentan estos ingredientes.',
    costoTotal: 'Costo total',
    costoPor: (unit: string) => `Costo por ${unit}`,
    margen: 'Margen',
    faltanCostos: (n: number) =>
      n === 0
        ? ''
        : `Falta el costo de ${pl(n, 'ingrediente', 'ingredientes')}, el total está incompleto`,
    guardar: 'Guardar receta',
  },

  importar: {
    boton: 'Importar',
    titulo: 'Importar insumos',
    paso1: 'Descarga la plantilla',
    paso1Texto: 'Se abre en Excel. Trae tres ejemplos.',
    descargar: 'Descargar plantilla',
    paso2: 'Llénala y súbela',
    paso2Texto: 'Antes de guardar vas a ver si algo está mal.',
    elegir: 'Elegir archivo',
    vacio: 'El archivo no trae insumos. Llena la plantilla y súbela otra vez.',
    nadaGuardado: 'Todavía no se guarda nada.',
    porCorregir: (n: number) =>
      n === 0 ? 'Todo listo para guardar' : `Falta corregir ${pl(n, 'fila', 'filas')}`,
    listas: (n: number) => `${pl(n, 'fila está lista', 'filas están listas')}.`,
    sinCambios: 'No hay cambios que guardar',
    /** Up to three by name; of more, how many. */
    seCambian: (dishes: readonly string[]) =>
      dishes.length > 3
        ? `Se cambian ${num.format(dishes.length)} recetas que ya tienes.`
        : `Se ${dishes.length === 1 ? 'cambia la receta' : 'cambian las recetas'} de ${names.format(dishes.map(short))}.`,
    fila: (n: number) => `Fila ${n}`,
    filaReceta: (n: number) => `Recetas, fila ${n}`,
    sinNombre: 'Sin nombre',
    guardar: (ingredients: number, recipes: number) =>
      `Guardar ${imported(ingredients, recipes)}`.trimEnd(),
    guardado: (ingredients: number, recipes: number) => {
      const word = ingredients === 0 ? 'guardada' : 'guardado';
      return `${imported(ingredients, recipes)} ${word}${ingredients + recipes === 1 ? '' : 's'}`;
    },
    deshecho: 'Importación deshecha',
    quitar: 'Quitar fila',
    regresar: 'Regresar fila',
    quitada: 'No se va a importar',
    corregida: 'Corregida',
    yaExiste: 'Ya lo tienes',
    dejar: (money: string) => `Dejar en ${money}`,
    dejarIgual: 'Dejar como está',
    cambiar: (money: string) => `Cambiar a ${money}`,
    por: (unit: string) => `por ${unit}`,
    /** By the field of the row, as the wire names it. */
    campos: {
      name: 'Insumo',
      unit: 'Se mide en',
      cost: 'Costo sin IVA',
      min_qty: 'Queda poco si hay menos de',
      yield_pct: 'Se aprovecha ya limpio',
      dish: 'Platillo',
      ingredient: 'Insumo',
      qty: 'Cantidad',
    },
    buscarPlatillo: 'Buscar platillo',
  },

  avisos: {
    insumoGuardado: (name: string) => `Insumo guardado: ${short(name)}`,
    llegadaGuardada: (qty: string, name: string) => `Llegada guardada: ${qty} de ${short(name)}`,
    llegadaDeshecha: 'Llegada deshecha',
    mermaGuardada: (qty: string, name: string) => `Merma guardada: ${qty} de ${short(name)}`,
    mermaDeshecha: 'Merma deshecha',
    conteoGuardado: (n: number) =>
      n === 0 ? 'Conteo guardado, sin cambios' : `Conteo guardado: ${pl(n, 'cambio', 'cambios')}`,
    conteoDeUno: (qty: string, name: string) => `Conteo guardado: ${qty} de ${short(name)}`,
    conteoDeshecho: 'Conteo deshecho',
    recetaGuardada: (name: string) => `Receta guardada: ${short(name)}`,
    salirTitulo: '¿Salir sin guardar?',
    salirTexto: 'Se perderá lo que escribiste.',
    salirConteo: (n: number) =>
      n === 1
        ? 'Se perderá la cantidad que escribiste.'
        : `Se perderán las ${num.format(n)} cantidades que escribiste.`,
    salir: 'Salir sin guardar',
    quedarse: 'Seguir aquí',
  },

  errores: {
    nombre: 'Escribe el nombre.',
    nombreRepetido: (name: string) => `Ya tienes “${short(name)}”. Escribe otro nombre.`,
    yaExiste: (name: string) => `Ya tienes “${short(name)}”.`,
    trae: (pack: string) => `Escribe cuánto trae cada ${pack}.`,
    noCabe: 'Esa cantidad no se puede guardar. Revísala.',
    costo: 'Escribe el costo, por ejemplo 32.50.',
    aprovecha: 'Escribe un número del 1 al 100.',
    insumo: 'Elige un insumo de la lista.',
    cantidad: 'Escribe una cantidad mayor que 0.',
    contado: 'Escribe la cantidad con números.',
    minimo: 'El mínimo no puede ser mayor que el máximo.',
    total: 'Escribe cuánto pagaste. Si fue gratis, escribe 0.',
    motivo: 'Elige qué pasó.',
    /** Only warns: what is missing may be goods nobody wrote down. */
    mermaMayor: (qty: string) => `Es más de lo que hay anotado (${qty}). Revisa la cantidad.`,
    recetaVacia: 'Agrega al menos un ingrediente.',
    ingredienteRepetido: (name: string) =>
      `${short(name)} ya está en la receta. Cambia su cantidad.`,
    rinde: 'Escribe cuánto rinde, por ejemplo 2 L.',
    guardar: 'No se pudo guardar. Revisa tu conexión e intenta de nuevo.',
    sinRespuesta: 'No sabemos si se guardó. Revisa tu conexión e intenta de nuevo.',
    cancelarSinRespuesta: 'No sabemos si se canceló. Revisa tu conexión e intenta de nuevo.',
    yaDeshecho: 'Ya se había deshecho.',
    deshacerSinRespuesta: 'No sabemos si se deshizo. Revisa tu conexión e intenta de nuevo.',
    cantidadSinRespuesta:
      'El insumo se guardó. No sabemos si su cantidad también. Revisa tu conexión e intenta de nuevo.',
    sinCantidad: (name: string, why: string) => `${short(name)} se guardó sin su cantidad. ${why}`,
    revisar: 'No se pudo revisar. Revisa tu conexión e intenta de nuevo.',
    cargar: 'No se pudo cargar. Revisa tu conexión e intenta de nuevo.',
  },

  vacios: {
    insumos: 'Todavía no hay insumos',
    insumosTexto: 'Agrega lo que compras para tu cocina.',
    recetas: 'Todavía no hay platillos',
    recetasTexto: 'Agrega platillos en tu menú y aquí les pones su receta.',
    movimientos: 'Todavía no hay movimientos',
    precios: 'Todavía no hay precios',
    filtro: 'No hay insumos en este filtro',
    sinResultados: (text: string) => `No hay resultados para “${short(text)}”`,
    borrarBusqueda: 'Borrar búsqueda',
  },

  a11y: {
    secciones: 'Secciones de Inventario',
    acciones: 'Registrar en el inventario',
    filtros: 'Filtrar insumos',
    listaInsumos: 'Insumos',
    listaRecetas: 'Recetas',
    listaIngredientes: 'Ingredientes de la receta',
    listaMovimientos: 'Últimos movimientos',
    listaCambios: 'Cambios del conteo',
    listaFaltantes: 'Lo que faltó, primero lo que más dinero es',
    listaFilas: 'Filas por corregir',
    quitarFila: (row: string) => `Quitar ${row}`,
    celda: (field: string, row: string) => `${field}, ${row}`,
    cantidadContada: (name: string, unit: string) => `¿Cuánto hay de ${name}? En ${unit}`,
    cantidadIngrediente: (name: string, unit: string) => `Cantidad de ${name}, en ${unit}`,
    quitarIngrediente: (name: string) => `Quitar ${name}`,
    cambiarInsumo: (name: string) => `Cambiar ${name} por otro insumo`,
    resultados: (n: number) => (n === 0 ? 'Sin resultados' : pl(n, 'resultado', 'resultados')),
    entro: (qty: string) => `Entrada de ${qty}`,
    salio: (qty: string) => `Salida de ${qty}`,
    margen: (pct: string, goal: string, reaches: boolean) =>
      `Margen ${pct}, ${reaches ? 'llega a' : 'abajo de'} su meta de ${goal}`,
  },
};
