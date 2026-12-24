/** Every text of Inventario (Mexican Spanish, tú), as approved with its design (TM-184).
 * Quantities and money arrive already formatted ("2.5 kg", "$98.00"). */
const num = new Intl.NumberFormat('es-MX');
const pl = (n: number, one: string, many: string) => `${num.format(n)} ${n === 1 ? one : many}`;
/** Cuts a long name inside a visible sentence. In `a11y` it always goes whole. */
const short = (name: string) =>
  Array.from(name).length > 40 ? Array.from(name).slice(0, 39).join('').trimEnd() + '…' : name;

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
    llego: 'Llegó mercancía',
    merma: 'Merma',
    contar: 'Contar',
    nuevo: 'Nuevo insumo',
    colNombre: 'Insumo',
    colQueda: 'Queda',
    colCosto: 'Costo',
    costoPor: (money: string, unit: string) => `${money} por ${unit}`,
    sinCosto: 'Sin costo',
    quedaPoco: 'Queda poco',
    seAcabo: 'Se acabó',
    negativo: 'Para revisar',
  },

  insumo: {
    tituloNuevo: 'Nuevo insumo',
    nombre: 'Nombre',
    nombreEjemplo: 'Jitomate',
    unidad: 'Se mide en',
    unidades: { g: 'Kilos', ml: 'Litros', pza: 'Piezas' },
    costo: (unit: string) => `Costo por ${unit}, sin IVA`,
    minimo: 'Queda poco si hay menos de',
    aprovecha: 'Se aprovecha ya limpio',
    aprovechaAyuda: 'Si de 1 kg usas 700 g, escribe 70.',
    queda: 'Queda',
    guardar: 'Guardar insumo',
    negativoTitulo: 'Se usó más de lo que hay anotado',
    negativoAyuda: 'Si llegó mercancía y no la anotaste, regístrala. Si no, cuenta lo que hay.',
    movimientos: 'Últimos movimientos',
    movimiento: { llego: 'Llegó mercancía', venta: 'Venta', merma: 'Merma', conteo: 'Conteo' },
    hoy: 'Hoy',
    ayer: 'Ayer',
  },

  llego: {
    titulo: 'Llegó mercancía',
    insumo: '¿Qué llegó?',
    buscar: 'Buscar insumo',
    cantidad: '¿Cuánto llegó?',
    total: '¿Cuánto pagaste?',
    iva: 'Incluye 16% de IVA',
    ivaAyuda: 'Márcalo solo si tu factura trae IVA. Sin factura, déjalo sin marcar.',
    saleA: (money: string, unit: string) => `Te sale a ${money} por ${unit}`,
    antes: (money: string, unit: string) => `Antes: ${money} por ${unit}`,
    guardar: 'Guardar llegada',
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

  avisos: {
    insumoGuardado: (name: string) => `Insumo guardado: ${short(name)}`,
    llegadaGuardada: (qty: string, name: string) => `Llegada guardada: ${qty} de ${short(name)}`,
    llegadaDeshecha: 'Llegada deshecha',
    mermaGuardada: (qty: string, name: string) => `Merma guardada: ${qty} de ${short(name)}`,
    mermaDeshecha: 'Merma deshecha',
    conteoGuardado: (n: number) =>
      n === 0 ? 'Conteo guardado, sin cambios' : `Conteo guardado: ${pl(n, 'cambio', 'cambios')}`,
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
    costo: 'Escribe el costo, por ejemplo 32.50.',
    aprovecha: 'Escribe un número del 1 al 100.',
    insumo: 'Elige un insumo de la lista.',
    cantidad: 'Escribe una cantidad mayor que 0.',
    total: 'Escribe cuánto pagaste. Si fue gratis, escribe 0.',
    motivo: 'Elige qué pasó.',
    /** Only warns: what is missing may be goods nobody wrote down. */
    mermaMayor: (qty: string) => `Es más de lo que hay anotado (${qty}). Revisa la cantidad.`,
    recetaVacia: 'Agrega al menos un ingrediente.',
    ingredienteRepetido: (name: string) =>
      `${short(name)} ya está en la receta. Cambia su cantidad.`,
    rinde: 'Escribe cuánto rinde, por ejemplo 2 L.',
    guardar: 'No se pudo guardar. Revisa tu conexión e intenta de nuevo.',
    cargar: 'No se pudo cargar. Revisa tu conexión e intenta de nuevo.',
  },

  vacios: {
    insumos: 'Todavía no hay insumos',
    insumosTexto: 'Agrega lo que compras para tu cocina.',
    recetas: 'Todavía no hay platillos',
    recetasTexto: 'Agrega platillos en tu menú y aquí les pones su receta.',
    movimientos: 'Todavía no hay movimientos',
    sinResultados: (text: string) => `No hay resultados para “${short(text)}”`,
    borrarBusqueda: 'Borrar búsqueda',
  },

  a11y: {
    secciones: 'Secciones de Inventario',
    acciones: 'Registrar en el inventario',
    listaInsumos: 'Insumos',
    listaRecetas: 'Recetas',
    listaIngredientes: 'Ingredientes de la receta',
    listaMovimientos: 'Últimos movimientos',
    listaCambios: 'Cambios del conteo',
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
