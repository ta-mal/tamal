import type { Permission, Role } from '@tamal/api-client';
import type { ModuleGroup, ModuleId } from './modules/types';
import type { PlatformKind } from './platform';

/**
 * Everything a person reads, in Mexican Spanish, in one place. Screens never hold text of
 * their own, so wording is reviewed (and one day translated) in this file only.
 */

interface ModuleText {
  /** Its name in the navigation and at the top of its screens. */
  label: string;
  /** One line: what this area is for. */
  description: string;
  /** By section id (`modules/registry.ts`). `description` says what the screen will do. */
  sections: Readonly<Record<string, { label: string; description: string }>>;
}

const modules: Readonly<Record<ModuleId, ModuleText>> = {
  pos: {
    label: 'Punto de venta',
    description: 'Tomar pedidos, mandarlos a cocina y cobrar.',
    sections: {
      floor: {
        label: 'Mesas',
        description:
          'Las mesas por área y su estado: libre, ocupada o con la cuenta pedida. Desde aquí se abre un pedido para una mesa, para llevar o como venta rápida, se manda a cocina y se cobra.',
      },
      cash: {
        label: 'Caja',
        description:
          'Abrir y cerrar el turno de caja, registrar las entradas y salidas de efectivo y hacer el corte.',
      },
    },
  },
  reports: {
    label: 'Reportes',
    description: 'Lo que se vendió, pedido por pedido y turno por turno.',
    sections: {
      sales: {
        label: 'Ventas',
        description:
          'Las ventas del periodo, agrupadas por día, por platillo, por mesero o por forma de pago.',
      },
      orders: {
        label: 'Pedidos',
        description:
          'Cada pedido con su historial completo: qué se agregó, qué se canceló y quién lo autorizó.',
      },
      shifts: {
        label: 'Turnos de caja',
        description: 'El corte de cada turno: lo que debía haber contra lo que se contó.',
      },
    },
  },
  inventory: {
    label: 'Inventario',
    description: 'Lo que hay en el almacén y cómo se movió.',
    sections: {
      stock: {
        label: 'Existencias',
        description:
          'Lo que debería haber de cada insumo, por almacén, y cada movimiento que lo explica.',
      },
      ingredients: {
        label: 'Insumos y recetas',
        description: 'Los insumos que compras y la receta de cada platillo.',
      },
      counts: {
        label: 'Conteos',
        description:
          'El conteo físico del almacén. Se captura aunque falle el internet y al cerrar compara lo que debía haber contra lo que hay.',
      },
      waste: {
        label: 'Merma',
        description: 'Lo que se tiró o se echó a perder, con su motivo.',
      },
      production: {
        label: 'Producción',
        description: 'Lo que se prepara por adelantado: salsas, guisos y bases.',
      },
    },
  },
  purchasing: {
    label: 'Compras',
    description: 'Lo que compras, a quién y a qué precio.',
    sections: {
      purchases: {
        label: 'Compras recibidas',
        description:
          'Las compras del restaurante. Se capturan a mano, con la factura (CFDI) o con una foto de la nota.',
      },
      suppliers: {
        label: 'Proveedores',
        description: 'Tus proveedores y lo que le compras a cada uno.',
      },
      reorder: {
        label: 'Qué pedir',
        description: 'La sugerencia de pedido para cada proveedor, según lo que queda.',
      },
    },
  },
  costing: {
    label: 'Costos',
    description: 'Cuánto cuesta cada platillo y cuánto deja.',
    sections: {
      dishes: {
        label: 'Costo por platillo',
        description:
          'El costo, el porcentaje de costo y el margen de cada platillo, y de dónde sale cada número.',
      },
      prices: {
        label: 'Precios de insumos',
        description: 'Cómo ha cambiado el precio de cada insumo.',
      },
    },
  },
  finance: {
    label: 'Finanzas',
    description: 'Los gastos, la nómina y la utilidad real del negocio.',
    sections: {
      summary: {
        label: 'Resumen',
        description: 'El negocio de un vistazo: ventas, costos y utilidad.',
      },
      income: {
        label: 'Estado de resultados',
        description: 'La utilidad real del periodo: ventas menos costo, gastos y nómina.',
      },
      expenses: {
        label: 'Gastos',
        description: 'Los gastos del negocio por categoría, y los que se repiten cada mes.',
      },
      payroll: {
        label: 'Nómina',
        description: 'Lo que se paga al personal en cada periodo.',
      },
    },
  },
  alerts: {
    label: 'Alertas',
    description: 'Los avisos del negocio.',
    sections: {
      inbox: {
        label: 'Avisos',
        description: 'Los avisos del negocio, con lo que hay que revisar primero.',
      },
    },
  },
  catalog: {
    label: 'Menú',
    description: 'El menú, el salón y las estaciones que usa el punto de venta.',
    sections: {
      menu: {
        label: 'Platillos y modificadores',
        description: 'Las categorías, los platillos con su precio y sus modificadores.',
      },
      floor: {
        label: 'Salón y mesas',
        description: 'Las áreas del restaurante y sus mesas.',
      },
      stations: {
        label: 'Estaciones',
        description: 'Dónde se prepara cada cosa: cocina, barra.',
      },
    },
  },
  staff: {
    label: 'Personal',
    description: 'Quién trabaja aquí, con qué rol y con qué PIN.',
    sections: {
      people: {
        label: 'Equipo',
        description: 'Las personas del equipo, su rol y su PIN para el punto de venta.',
      },
    },
  },
  devices: {
    label: 'Dispositivos',
    description: 'Las tablets, los teléfonos y las impresoras del restaurante.',
    sections: {
      paired: {
        label: 'Dispositivos vinculados',
        description:
          'Los dispositivos que pueden vender en cada sucursal. Aquí se vincula uno nuevo con un código y se desvincula uno perdido.',
      },
      printers: {
        label: 'Impresoras',
        description:
          'Las impresoras de este dispositivo, la estación a la que sirve cada una y la prueba de impresión.',
      },
    },
  },
  settings: {
    label: 'Ajustes',
    description: 'Los datos del restaurante y de sus sucursales.',
    sections: {
      restaurant: {
        label: 'Restaurante',
        description: 'Los datos del negocio y sus reglas generales.',
      },
      locations: {
        label: 'Sucursales',
        description: 'Cada sucursal, su horario y los días que cierra.',
      },
    },
  },
};

/** What each permission of the contract lets a person do. A new permission must be named here. */
const permissions: Readonly<Record<Permission, string>> = {
  'pos.sell': 'Tomar pedidos y mandarlos a cocina',
  'pos.pay': 'Cobrar y cerrar cuentas',
  'pos.void': 'Cancelar platillos, pedidos y pagos',
  'pos.discount': 'Dar descuentos y cortesías',
  'pos.reopen': 'Reabrir un pedido cerrado',
  'pos.shift': 'Abrir y cerrar el turno de caja',
  'pos.cash_movement': 'Registrar entradas y salidas de efectivo',
  'catalog.read': 'Ver el menú',
  'catalog.write': 'Cambiar el menú, el salón y las estaciones',
  'staff.manage': 'Administrar al personal',
  'devices.manage': 'Vincular y desvincular dispositivos',
  'settings.manage': 'Cambiar los ajustes del restaurante',
  'inventory.read': 'Ver el inventario',
  'inventory.write': 'Cambiar insumos, recetas y existencias',
  'inventory.count': 'Hacer conteos',
  'inventory.waste': 'Registrar merma',
  'purchasing.read': 'Ver las compras',
  'purchasing.write': 'Capturar compras y proveedores',
  'costing.read': 'Ver los costos',
  'finance.read': 'Ver gastos, nómina y utilidad',
  'finance.write': 'Capturar gastos y nómina',
  'reports.read': 'Ver los reportes de ventas',
  'alerts.read': 'Ver las alertas',
};

const roles: Readonly<Record<Role, string>> = {
  owner: 'Dueño',
  admin: 'Administrador',
  manager: 'Gerente',
  cashier: 'Cajero',
  waiter: 'Mesero',
  kitchen: 'Cocina',
  support: 'Soporte',
};

const groups: Readonly<Record<ModuleGroup, string>> = {
  pos: 'Punto de venta',
  erp: 'Negocio',
  admin: 'Administración',
};

const platforms: Readonly<Record<PlatformKind, string>> = {
  ios: 'iOS',
  android: 'Android',
  desktop: 'Escritorio',
  web: 'Navegador',
};

// ---- The POS screens: the floor (#164) and the order (#165) --------------------------------
// A block of its own, so other work on this file never meets it in a merge.

/** "1 mesa", "3 mesas". */
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const listEs = new Intl.ListFormat('es-MX', { style: 'long', type: 'conjunction' });
const clockEs = new Intl.DateTimeFormat('es-MX', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const pos = {
  /** What an order is called, by where it is served. */
  orderTitle: {
    table: (label: string) => `Mesa ${label}`,
    noTable: 'Sin mesa',
    takeout: 'Para llevar',
    counter: 'Venta rápida',
    delivery: 'A domicilio',
  },
  /** Time since an order was opened: "25 min", "2 h 05". */
  elapsed: (minutes: number) =>
    minutes < 60
      ? `${minutes} min`
      : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`,
  /** The same, said whole for a screen reader. */
  elapsedSpoken: (minutes: number) =>
    minutes < 60
      ? count(minutes, 'minuto', 'minutos')
      : `${count(Math.floor(minutes / 60), 'hora', 'horas')} ${count(minutes % 60, 'minuto', 'minutos')}`,
  guests: (n: number) => `${n} pers.`,
  guestsSpoken: (n: number) => count(n, 'persona', 'personas'),
  unsent: (n: number) => `${n} sin enviar`,
  /** In place of the waiter's name, on the orders of the person at the screen. */
  you: 'Tú',
  stage: {
    free: 'Libre',
    open: 'Abierta',
    bill: 'Cuenta pedida',
    paying: 'Pago parcial',
  },
  /** Facts side by side: "Ana · 3 pers. · 25 min". */
  dots: (parts: readonly string[]) => parts.join(' · '),
  /** Between how many and what: "2 × Taco al pastor". */
  times: '×',
  /** A note as the waiter wrote it. */
  quoted: (text: string) => `“${text}”`,
  /** An amount that is taken off: "−$25.00". */
  minus: (amount: string) => `−${amount}`,
  /** The time of day something happened: "13:42". */
  clock: (iso: string) => clockEs.format(new Date(iso)),
  /** What a command of the local store refused, in words for the person at the screen. */
  errors: {
    device_not_ready: 'Este dispositivo todavía no tiene el menú. Conéctalo una vez a internet.',
    order_not_open: 'Esta cuenta ya está cerrada.',
    not_found: 'Eso ya no está en este dispositivo.',
    item_unavailable: 'Ese platillo está agotado.',
    modifiers_required: 'Falta elegir una opción obligatoria.',
    modifiers_too_many: 'Elegiste más opciones de las que se permiten.',
    modifier_unavailable: 'Una de las opciones ya no se ofrece. Revisa el platillo.',
    line_sent: 'Ese artículo ya se envió. Para quitarlo hay que cancelarlo.',
    line_voided: 'Ese artículo ya no está en la cuenta.',
    other: 'No se pudo guardar. Intenta de nuevo.',
  },

  floor: {
    areas: 'Áreas',
    allAreas: 'Todas',
    /** Shows only the orders of the person at the screen. */
    mine: 'Mis cuentas',
    occupied: (occupied: number, tables: number) => ({
      value: String(occupied),
      rest: `de ${count(tables, 'mesa ocupada', 'mesas ocupadas')}`,
    }),
    due: 'por cobrar',
    bills: (n: number) => ({ value: String(n), rest: 'con cuenta pedida' }),
    free: (free: number, tables: number) => `${count(free, 'libre', 'libres')} de ${tables}`,
    seats: (n: number) => count(n, 'lugar', 'lugares'),
    orders: (n: number) => count(n, 'cuenta', 'cuentas'),
    /** Read before a table's label by a screen reader: "Mesa 4". */
    tableWord: 'Mesa',
    noTables: 'Esta área no tiene mesas.',
    noAreasTitle: 'Todavía no hay mesas',
    noAreasBody:
      'Las mesas se dan de alta en el menú del restaurante. Mientras, puedes vender para llevar o como venta rápida.',
    noDataTitle: 'Aún no hay datos en este dispositivo',
    noDataBody: 'Conéctalo una vez a internet para descargar el menú y las mesas.',
    nothingMineTitle: 'No tienes cuentas abiertas',
    nothingMineBody: 'Quita el filtro para ver todas las mesas.',
    showAll: 'Ver todas',
    elsewhere: 'Sin mesa',
    elsewhereCount: (n: number) => count(n, 'pedido abierto', 'pedidos abiertos'),
    elsewhereEmpty: 'No hay pedidos para llevar ni ventas rápidas abiertos.',
    newOrder: 'Nuevo pedido',
    takeout: 'Para llevar',
    counter: 'Venta rápida',
    openOrders: 'Cuentas abiertas',
    allFreeTitle: 'Todo libre',
    allFreeBody: 'Toca una mesa para abrir una cuenta.',
    statDue: 'Por cobrar',
    statTables: 'Mesas ocupadas',
    statTablesValue: (occupied: number, tables: number) => `${occupied} / ${tables}`,
    openTable: (label: string) => `Abrir mesa ${label}`,
    howMany: '¿Cuántas personas?',
    guestsLabel: 'Número de personas',
    openWithoutGuests: 'Abrir sin indicar personas',
    chooseOrder: (label: string) => `Cuentas de la mesa ${label}`,
    chooseOrderHint: 'Esta mesa tiene más de una cuenta abierta. Elige cuál abrir.',
    freed: (title: string) => `${title}: quedó libre, no tenía artículos.`,
    discarded: (title: string) => `${title}: pedido descartado, no tenía artículos.`,
  },

  /** An order that cannot be worked on, and the way back. */
  orderState: {
    title: 'Cuenta',
    backToFloor: 'Volver a mesas',
    missingTitle: 'Esta cuenta no está en este dispositivo',
    missingBody: 'Puede que se haya cerrado en otro dispositivo.',
    closedTitle: 'Esta cuenta ya está cerrada',
    closedBody: 'Se cobró o se canceló. Para verla, busca el pedido en Reportes.',
  },

  // ---- The order screen (#165): the menu ----
  menu: {
    label: 'Menú',
    search: 'Buscar platillo o bebida',
    searchLabel: 'Buscar en el menú',
    clearSearch: 'Borrar búsqueda',
    categories: 'Categorías',
    /** Read out after typing: how many dishes the search left. */
    results: (n: number) => count(n, 'resultado', 'resultados'),
    noResultsTitle: (query: string) => `Sin resultados para “${query}”`,
    noResultsBody: 'Revisa cómo está escrito o busca por categoría.',
    emptyTitle: 'El menú está vacío',
    emptyBody: 'Los platillos se dan de alta en "Menú". Aparecen aquí en cuanto se sincronizan.',
    soldOut: 'Agotado',
    soldOutToast: (name: string) => `${name} está agotado.`,
    /** Under a dish that asks for a choice: "Elige tortilla y tamaño". */
    choose: (groups: readonly string[]) =>
      `Elige ${listEs.format(groups.map((group) => group.toLowerCase()))}`,
    /** Under a dish whose choices can all be skipped. */
    optional: 'Con opciones',
    /** On a dish's button: how many of it are on the order and not sent. */
    unsentSpoken: (n: number) => `${n} sin enviar`,
  },

  // ---- The order screen: the ticket ----
  ticket: {
    title: 'Cuenta',
    /** The button of the bar under the menu on a phone, which opens the ticket. */
    see: 'Ver cuenta',
    pieces: (n: number) => count(n, 'artículo', 'artículos'),
    emptyTitle: 'La cuenta está vacía',
    emptyBody: 'Toca un platillo del menú para agregarlo.',
    sent: 'Enviado',
    toSend: 'Por enviar',
    /** "2 cocina": how many lines wait for a station. */
    forStation: (lines: number, station: string) => `${lines} ${station.toLowerCase()}`,
    sentTo: (station: string | null, time: string) =>
      station === null ? `Enviado ${time}` : `${station} ${time}`,
    cancelled: (time: string) => `Cancelado ${time}`,
    authorizedBy: (name: string) => `autorizó ${name}`,
    wasPrepared: 'ya preparado (merma)',
    seat: (n: number) => `Lugar ${n}`,
    quantity: 'Cantidad',
    oneLess: (name: string) => `Quitar uno de ${name}`,
    oneMore: (name: string) => `Agregar uno de ${name}`,
    edit: 'Editar',
    editSpoken: (name: string) => `Editar ${name}`,
    remove: (name: string) => `Quitar ${name}`,
    removed: (name: string) => `${name} quitado. No se había enviado.`,
    undo: 'Deshacer',
    /** Said to a screen reader after a dish is added: how many of it the order has now. */
    added: (qty: string, name: string) => `${qty} × ${name} en la cuenta`,
    locked: 'Esta cuenta ya tiene pagos. No se le pueden agregar artículos.',
    total: 'Total',
    tax: 'IVA incluido',
    discount: 'Descuento',
    paid: 'Pagado',
    due: 'Por cobrar',
    send: 'Enviar',
    sendCount: (n: number) => `Enviar · ${n}`,
    pay: 'Cobrar',
    askBill: 'Pedir cuenta',
    discountAction: 'Descuento',
    /** The sheet of a line a station already has. */
    lineTitle: (qty: string, name: string) => `${qty} × ${name}`,
    lineSubtitle: (sent: string, amount: string) => `${sent} · ${amount}`,
    /** In a line's options: several of one modifier. */
    modifierTimes: (qty: number, name: string) => `${qty} × ${name}`,
    lineOptions: (name: string) => `Opciones de ${name}`,
    repeat: 'Repetir: agregar 1 más',
    repeatHint: 'sin enviar',
    repeated: (name: string) => `1 × ${name} agregado, sin enviar.`,
    lineDiscount: 'Descuento o cortesía',
    voidLine: 'Cancelar artículo',
    /**
     * What each step after this screen says until it is built (`POS_CHOICES.laterSteps`): the
     * button is where it will be, and tapping it never does nothing.
     */
    later: {
      send: 'Enviar a cocina todavía no está en esta versión. Lo que agregaste ya está guardado en la cuenta.',
      pay: 'Cobrar todavía no está en esta versión.',
      bill: 'Pedir la cuenta todavía no está en esta versión.',
      discount: 'Los descuentos y cortesías todavía no están en esta versión.',
      void: 'Cancelar un artículo ya enviado todavía no está en esta versión.',
    },
  },

  // ---- The order screen: the sheet of a dish (its options, a note, how many) ----
  item: {
    /** Beside a group's name: what must or may be chosen. */
    rule: (min: number, max: number) =>
      min === 0
        ? `Opcional · hasta ${max}`
        : min === max
          ? `Obligatorio · elige ${min}`
          : `Obligatorio · elige de ${min} a ${max}`,
    included: 'Incluido',
    extra: (amount: string) => `+${amount}`,
    noteFor: (station: string | null) =>
      station === null ? 'Nota' : `Nota para ${station.toLowerCase()}`,
    optional: 'Opcional',
    notePlaceholder: 'Otra indicación',
    noteLabel: 'Nota',
    /** Notes one tap away. Tapping one adds it to the note, tapping it again takes it off. */
    quickNotes: ['Sin cebolla', 'Sin cilantro', 'Sin salsa', 'Bien dorado'],
    seat: 'Lugar en la mesa',
    seatNone: 'Sin lugar',
    seatN: (n: number) => String(n),
    seatSpoken: (n: number) => `Lugar ${n}`,
    quantity: 'Cantidad',
    less: 'Menos',
    more: 'Más',
    add: 'Agregar',
    save: 'Guardar',
    remove: 'Quitar',
    subtitle: (price: string, station: string | null) =>
      station === null ? price : `${price} · ${station}`,
  },
};

export const es = {
  appName: 'Tamal',
  modules,
  permissions,
  roles,
  groups,
  platforms,
  pos,

  common: {
    close: 'Cerrar',
    back: 'Volver',
    loading: 'Cargando…',
  },

  nav: {
    label: 'Secciones',
    skip: 'Saltar al contenido',
    more: 'Más',
    moreTitle: 'Más secciones',
    /** Read before the person's name on the account button: "Cuenta de Ana". */
    accountOf: 'Cuenta de',
  },

  connection: {
    online: 'En línea',
    offline: 'Sin conexión.',
    offlineDetail: 'Lo que necesita internet se actualiza al volver.',
    serverUnreachable: 'Sin conexión con el servidor.',
    serverUnreachableDetail: 'Seguimos intentando.',
    restored: 'Conexión restablecida.',
    retry: 'Reintentar',
    // The POS data on the device (#142). Only said when it lasts: a pull every few seconds
    // is not news.
    syncing: 'Sincronizando…',
    syncingFirst: 'Descargando el menú y las mesas…',
    /** Changes saved on the device that the server has not confirmed yet. */
    pending: (count: number) =>
      count === 1
        ? 'Hay 1 cambio guardado en este dispositivo.'
        : `Hay ${count} cambios guardados en este dispositivo.`,
    upgradeRequired: 'Hay que actualizar la app.',
    upgradeRequiredDetail: 'Puedes seguir vendiendo; lo de hoy se envía al actualizar.',
    notPaired: 'Este dispositivo ya no está vinculado.',
    notPairedDetail: 'Pide a quien administra el restaurante que lo vincule de nuevo.',
  },

  account: {
    subtitle: (role: string, tenant: string) => `${role} · ${tenant}`,
    roleNote: 'La app te muestra solo lo que tu rol puede usar.',
    theme: 'Tema',
    themes: { system: 'Sistema', light: 'Claro', dark: 'Oscuro' },
    diagnostics: 'Diagnóstico del dispositivo',
    signOut: 'Cambiar de usuario',
    about: (version: string, contract: string, platform: string) =>
      `Tamal ${version} · contrato ${contract} · ${platform}`,
  },

  signIn: {
    title: 'Elige un rol de demostración',
    lead: 'Todavía no hay inicio de sesión. Elige un rol para ver la app como esa persona, con los datos del restaurante de demostración.',
    rolesLabel: 'Roles de demostración',
    sees: (sections: string) => `Ve: ${sections}`,
    seesNothing: 'No ve ninguna sección.',
    entering: 'Entrando…',
    failed: (reason: string) => `No pudimos entrar. ${reason}`,
    serverHint: 'Si el servidor está en otra dirección, cámbiala en el diagnóstico.',
    footer: 'Acceso temporal. El inicio de sesión con cuenta y con PIN llega después.',
    sessionEnded: 'Tu sesión terminó. Vuelve a entrar.',
  },

  states: {
    errorTitle: 'Algo salió mal',
    errorBody: 'Esta pantalla tuvo un problema. Lo demás sigue funcionando.',
    loadFailedTitle: 'No se pudo cargar esta sección',
    loadFailedBody: 'Revisa tu conexión e intenta de nuevo.',
    retry: 'Intentar de nuevo',
    reload: 'Recargar la app',
    notFoundTitle: 'Esta página no existe',
    notFoundBody: 'La dirección no lleva a ninguna pantalla.',
    goHome: 'Ir al inicio',
    forbiddenTitle: 'No tienes acceso a esta sección',
    forbiddenBody:
      'Tu rol no incluye esta parte de la app. Si la necesitas, pídesela a quien administra el restaurante.',
    noModulesTitle: 'Tu rol no tiene secciones en la app',
    noModulesBody: 'Pídele a quien administra el restaurante que revise tu rol.',
  },

  placeholder: {
    tag: 'En construcción',
    lead: 'Esta pantalla todavía no existe. Aquí va a estar:',
    sectionsTitle: 'Secciones',
    chooseTitle: 'Elige una sección',
    chooseBody: 'Cada una dice lo que va a tener.',
    accessTitle: 'Tu acceso',
    accessLead: (role: string) => `Con el rol de ${role}, aquí puedes:`,
  },

  // ---- Printing: the jobs, wherever a person is in the app (#167) --------------------------
  printing: {
    /** The bar above every screen while a ticket needs a person. */
    attention: (count: number) =>
      count === 1 ? '1 ticket sin imprimir.' : `${count} tickets sin imprimir.`,
    attentionAction: 'Revisar',
    toast: (title: string) => `No se imprimió: ${title}`,
    toastUncertain: (title: string) => `Revisa el papel: ${title}`,
    toastAction: 'Ver',
    sheetTitle: 'Impresiones',
    sheetSubtitle: 'En este dispositivo',
    needsYou: 'Necesitan tu atención',
    working: 'En curso',
    recent: 'Recientes',
    empty: 'Aquí aparecen los tickets que manda este dispositivo.',
    emptyTitle: 'Todavía no se imprime nada',
    jobPrinter: (printer: string | null) => printer ?? 'Sin impresora',
    states: {
      queued: 'En espera',
      printing: 'Imprimiendo…',
      retrying: 'Reintentando…',
      printed: 'Impreso',
      sent: 'Enviado',
      failed: 'No se imprimió',
      uncertain: 'Revisa el papel',
      cancelled: 'Descartado',
    },
    sentNote: 'Esta impresora no avisa cuando termina.',
    paperLow: 'Queda poco papel.',
    copyNote: 'Reimpresión',
    /** Why a ticket did not print, and what to do. `failed`: nothing came out. */
    causes: {
      refused:
        'La impresora rechazó la conexión. Revisa que la dirección y el puerto sean los de la impresora.',
      timeout: 'La impresora no respondió. Revisa que esté encendida y conectada a la red.',
      unreachable:
        'Este dispositivo no alcanza a la impresora. Revisa que esté en el Wi-Fi del restaurante.',
      closed: 'La impresora cortó la conexión.',
      failed: 'No se pudo hablar con la impresora.',
      invalid: 'La dirección de la impresora no es válida.',
      unavailable:
        'Un navegador no puede conectarse a una impresora de red. Imprímelo con el diálogo del sistema o usa la app instalada.',
      paper_out: 'La impresora no tiene papel. Ponle un rollo.',
      cover_open: 'La tapa de la impresora está abierta. Ciérrala.',
      fault: 'La impresora reporta un error. Apágala y vuelve a encenderla.',
      offline: 'La impresora está en pausa. Revisa su botón de avance (FEED).',
      no_confirmation: 'La impresora dejó de responder.',
      no_printer: 'No hay una impresora asignada en este dispositivo.',
      interrupted: 'La app se cerró mientras se imprimía.',
      stale: 'Se quedó pendiente cuando se cerró la app.',
    },
    /** Said after the cause when part of the ticket may be on paper. */
    uncertainHint: 'Puede haber salido incompleto: revisa el papel antes de reimprimir.',
    iosHint: 'En iPhone y iPad: Ajustes, Privacidad, Red local, y activa Tamal.',
    actions: {
      retry: 'Reintentar',
      retryAll: (count: number) => `Reintentar los ${count}`,
      reprint: 'Reimprimir',
      confirm: 'Sí salió bien',
      cancel: 'Descartar',
      show: 'Ver ticket',
      hide: 'Ocultar ticket',
      system: 'Imprimir con el sistema',
      sendTo: (printer: string) => `Mandar a ${printer}`,
      otherPrinter: 'Otra impresora',
      send: 'Mandar',
    },
    preview: 'Vista previa del ticket',
    drawerTitle: 'Abrir cajón',
    systemAsk: '¿Salió el ticket?',
    systemYes: 'Sí, ya salió',
    systemNo: 'No',
  },

  // ---- The printers screen: /dispositivos/impresoras (#167) ---------------------------------
  printers: {
    add: 'Agregar impresora',
    addShort: 'Agregar',
    jobs: 'Impresiones',
    listTitle: 'Impresoras de este dispositivo',
    lead: 'Cada dispositivo guarda sus propias impresoras: la tablet de un mesero y la caja pueden imprimir en lugares distintos.',
    emptyTitle: 'Aún no hay impresoras',
    emptyBody:
      'Agrega la impresora de cocina o la de caja con su dirección en la red. La encuentras en la hoja de autoprueba: apaga la impresora y enciéndela con el botón FEED presionado.',
    address: (host: string, port: number) => (port === 9100 ? host : `${host}:${port}`),
    /** The spaces inside "80 mm" and "42 columnas" do not break: a line never ends on "80". */
    summary: (model: string, paper: number, columns: number) =>
      `${model} · ${paper}\u00A0mm · ${columns}\u00A0columnas`,
    test: 'Prueba de impresión',
    check: 'Revisar',
    edit: 'Editar',
    editing: (name: string) => `Editar ${name}`,
    openDrawer: 'Abrir cajón',
    uses: (uses: string) => `Imprime: ${uses}`,
    usesNothing: 'Todavía no imprime nada.',
    health: {
      unknown: 'Sin revisar',
      checking: 'Revisando…',
      ready: 'Lista',
      readySilent: 'Conectada',
      paperLow: 'Poco papel',
      paper_out: 'Sin papel',
      cover_open: 'Tapa abierta',
      fault: 'Con error',
      offline: 'En pausa',
      unreachable: 'No responde',
      browser: 'Solo en la app',
    },
    healthSilentNote: 'Esta impresora no avisa si le falta papel o si tiene la tapa abierta.',
    models: {
      epson: 'Epson (TM-T20, TM-T88, TM-m30…)',
      'star-escpos': 'Star en modo ESC/POS',
      'star-line': 'Star en su modo (StarPRNT, Star Line)',
      generic: 'Otra marca (compatible ESC/POS)',
    },
    modelShort: {
      epson: 'Epson',
      'star-escpos': 'Star ESC/POS',
      'star-line': 'Star',
      generic: 'Genérica',
    },
    form: {
      name: 'Nombre',
      namePlaceholder: 'Cocina',
      nameRequired: 'Ponle un nombre, por ejemplo Cocina o Caja.',
      host: 'Dirección en la red',
      hostHint: 'La IP de la impresora, por ejemplo 192.168.1.50.',
      hostInvalid: 'Escribe solo la dirección, por ejemplo 192.168.1.50.',
      hostTaken: (name: string) => `Esa dirección ya es de la impresora ${name}.`,
      port: 'Puerto',
      portHint: 'Casi siempre es 9100.',
      portInvalid: 'El puerto es un número entre 1 y 65535.',
      model: 'Marca',
      paper: 'Papel',
      paper80: '80 mm',
      paper58: '58 mm',
      advanced: 'Ajustes finos',
      columns: 'Columnas por renglón',
      columnsOption: (columns: number) => `${columns} columnas`,
      columnsHint:
        'La prueba de impresión trae una regla: si se parte en dos renglones, elige menos.',
      codePage: 'Acentos y ñ',
      codePageHint: 'Si la prueba imprime letras raras, prueba otra opción.',
      codePages: {
        cp850: 'PC850 (recomendada)',
        cp858: 'PC858',
        cp1252: 'Windows-1252',
        cp437: 'PC437 (mayúsculas sin acento)',
        ascii: 'Sin acentos (siempre se lee)',
      },
      cut: 'Corte del papel',
      cuts: { partial: 'Parcial', full: 'Completo', none: 'No tiene cortador' },
      drawer: 'Cajón de dinero',
      drawerPins: { 2: 'Conector 1 (el normal)', 5: 'Conector 2' },
      beeper: 'Timbre',
      beepers: {
        none: 'No tiene',
        builtin: 'El de la impresora',
        'drawer-port': 'Conectado donde va el cajón',
      },
      save: 'Guardar',
      remove: 'Eliminar impresora',
      removeConfirm: (name: string) => `¿Eliminar ${name}?`,
      removeBody: 'Lo que imprimía aquí se queda sin impresora en este dispositivo.',
      removeYes: 'Sí, eliminar',
      removeNo: 'Conservar',
    },
    saved: (name: string) => `${name} guardada.`,
    removed: (name: string) => `${name} eliminada.`,
    testSent: (name: string) => `Prueba enviada a ${name}.`,
    routes: {
      title: 'Qué se imprime en cada una',
      lead: 'En este dispositivo.',
      receipts: 'Cuentas y tickets de venta',
      receiptsHint: 'También el corte de caja y el cajón de dinero.',
      none: 'No imprimir',
      choose: (what: string) => `Impresora para ${what}`,
      stationKinds: { kitchen: 'Cocina', bar: 'Barra', other: 'Estación' },
      noStations:
        'Aún no hay estaciones. Se crean en Menú, Estaciones, y aquí eliges dónde imprime cada una.',
      offline: 'Sin conexión: estas son las estaciones que este dispositivo ya conocía.',
      needPrinter: 'Agrega una impresora para poder elegirla aquí.',
    },
    samples: {
      title: 'Así salen los tickets',
      open: 'Ver cómo salen los tickets',
      which: 'Ticket',
      on: 'Impresora',
      plain80: 'Papel de 80 mm',
      plain58: 'Papel de 58 mm',
      names: {
        kitchen: 'Comanda',
        kitchenAddition: 'Comanda: adición',
        kitchenVoid: 'Comanda: cancelación',
        bill: 'Precuenta',
        receipt: 'Ticket de venta',
        receiptSplit: 'Ticket: cuenta dividida',
        receiptCheck: 'Ticket: una de las cuentas',
        shiftReport: 'Corte de caja',
        testPage: 'Prueba de impresión',
      },
      print: (printer: string) => `Imprimir este ejemplo en ${printer}`,
      sent: (printer: string) => `Ejemplo enviado a ${printer}.`,
      note: 'Con datos de ejemplo. Lo que ves es lo que sale en el papel, con el ancho y los acentos de esa impresora.',
    },
    platform: {
      browserTitle: 'En el navegador no se imprime directo',
      browserBody:
        'Un navegador no puede conectarse a una impresora de red: ninguno puede. Para imprimir comandas y tickets usa la app instalada. Desde aquí puedes imprimir con el diálogo del sistema, en una impresora instalada en esta computadora.',
      whereTitle: 'Qué funciona en cada dispositivo',
      network: 'Impresora de red (cable o Wi-Fi)',
      system: 'Diálogo del sistema',
      yes: 'Sí',
      no: 'No',
      later: 'Todavía no',
      browserOnly: 'No: solo el diálogo de impresión del sistema',
      usb: 'USB y Bluetooth',
      rows: {
        ios: 'App en iPhone y iPad',
        android: 'App en Android',
        windows: 'App en Windows',
        mac: 'App en Mac',
        web: 'Navegador',
      },
      here: 'Aquí',
      trySystem: 'Probar el diálogo del sistema',
    },
  },

  // ---- The diagnostics screen (the stack proof of #138; hardware checks use it) -------------
  proofTag: 'Diagnóstico',
  diagnosticsLead:
    'Prueba de este dispositivo: descarga el menú, lo guarda aquí y manda un ticket a la impresora.',
  status: {
    starting: 'Abriendo…',
    syncing: 'Sincronizando',
    upToDate: 'Al día',
    offline: 'Sin conexión',
    attention: 'Revisar',
  },
  savedAt: (time: string) => `Datos guardados en este dispositivo: ${time}`,
  noLocalData: 'Aún no hay datos en este dispositivo. Conéctate una vez para descargarlos.',
  notPersistent: 'Este navegador no guarda los datos al cerrar. Usa la app instalada.',
  refresh: 'Actualizar',
  categories: 'Categorías',
  allCategories: 'Todo',
  unavailable: 'Agotado',
  order: {
    title: 'Comanda de prueba',
    empty: 'Toca un platillo para agregarlo. Se guarda en el dispositivo, con o sin internet.',
    total: 'Total',
    clear: 'Vaciar',
    print: 'Imprimir comanda',
    openDrawer: 'Abrir cajón',
    lastTap: (ms: number) => `Último toque guardado en ${ms} ms`,
  },
  settings: {
    title: 'Ajustes de la prueba',
    apiUrl: 'Servidor (URL del API)',
    printer: 'Impresora (IP o IP:puerto)',
    printerHint: 'Ejemplo: 192.168.1.50 — el puerto 9100 es el normal',
    paper: 'Papel',
    paper80: '80 mm',
    paper58: '58 mm',
    bigMenu: 'Menú grande (repite los platillos para probar el desplazamiento)',
    save: 'Guardar',
  },
  print: {
    sent: (bytes: number, target: string) => `Enviado a ${target}: ${bytes} bytes`,
    drawerSent: (target: string) => `Señal de cajón enviada a ${target}`,
    noPrinter: 'Escribe la IP de la impresora en los ajustes.',
    browser: 'Un navegador no puede hablar con la impresora. Usa la app instalada.',
    failed: (reason: string) => `No se pudo imprimir: ${reason}`,
    emptyOrder: 'Agrega al menos un platillo.',
  },
  // ---- The local database, as the diagnostics screen shows it (#142) ------------------------
  local: {
    title: 'Base de datos local',
    engine: 'Motor',
    durability: 'Guardado en disco',
    schema: 'Versión del esquema',
    location: 'Sucursal',
    device: 'Dispositivo',
    /** `id` is the start of the device's id; `prefix` starts its folios. */
    deviceValue: (id: string, prefix: string | null) =>
      prefix === null ? `${id} · sin vincular` : `${id} · folios ${prefix}-`,
    catalog: 'Catálogo',
    catalogValue: (items: number, tables: number, staff: number) =>
      `${items} platillos · ${tables} mesas · ${staff} personas`,
    orders: 'Pedidos',
    ordersValue: (open: number, all: number) => `${open} abiertos de ${all}`,
    cash: 'Caja',
    cashValue: (shifts: number, movements: number) => `${shifts} turnos · ${movements} movimientos`,
    pending: 'Por enviar',
    pendingValue: (count: number, refused: number) =>
      refused > 0 ? `${count} (${refused} rechazados por el servidor)` : String(count),
    synced: 'Última sincronización',
    never: 'Todavía no',
    clock: 'Reloj',
    clockOk: 'A la hora del servidor',
    clockOff: (minutes: number) =>
      `Difiere ${minutes} min del servidor. Corrige la hora de este dispositivo.`,
    problem: 'Estado',
    problems: {
      unreachable: 'Sin conexión con el servidor; se usa lo guardado aquí.',
      unauthenticated: 'El servidor ya no reconoce este dispositivo.',
      upgradeRequired: 'El servidor pide una versión más nueva de la app.',
      otherLocation: 'Hay cambios de otra sucursal sin enviar.',
      failed: 'La última sincronización falló; se intentará de nuevo.',
    },
    unmerged: (count: number) =>
      `${count} pedidos no se pudieron combinar con la versión del servidor.`,
    check: 'Revisar base de datos',
    checking: 'Revisando…',
    checkOk: (orders: number, pending: number) =>
      `Base de datos íntegra: ${orders} pedidos, ${pending} por enviar.`,
    checkFailed: (problems: number) => `La revisión encontró ${problems} problemas:`,
    burst: 'Prueba de escritura (10 s)',
    bursting: (count: number) => `Escribiendo… ${count}`,
    burstDone: (count: number, median: number, worst: number) =>
      `${count} cambios guardados. Cada uno: ${median} ms (el más lento, ${worst} ms).`,
    burstNote: 'Prueba de escritura',
    burstHint:
      'Guarda cambios sin parar. Para probar un corte: cierra la app a la mitad, ábrela de nuevo y revisa la base de datos.',
    notReady: 'Aún no hay datos para vender en este dispositivo.',
  },
  // The test ticket carries every Spanish character a printer can get wrong, in both cases
  // (the note line is printed in capitals).
  table: 'Mesa de prueba (ñ á é í ó ú ü)',
  testNote: 'Año nuevo, ¿más piña? ¡Sí!',
  defaultStation: 'Cocina',
};

const pesos = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });

/** Integer centavos to "$28.00". Division for display only; arithmetic stays in centavos. */
export function formatCentavos(centavos: number): string {
  return pesos.format(centavos / 100);
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString('es-MX', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
