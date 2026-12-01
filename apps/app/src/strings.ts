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

export const es = {
  appName: 'Tamal',
  modules,
  permissions,
  roles,
  groups,
  platforms,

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
