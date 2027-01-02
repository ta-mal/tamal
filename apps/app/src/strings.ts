/** Every word a person reads in the app, in Mexican Spanish (tú). */
import type { Role } from '@tamal/api-client';
import { ADMIN_ES } from './modules/admin/strings';
import { COSTING_ES } from './modules/costingStrings';
import type { ModuleId } from './modules/types';

interface ModuleText {
  /** Its name in the navigation and at the top of its screen. */
  label: string;
  /** One line: what this area is for. */
  description: string;
  /** By section id (`modules/registry.ts`). `description` says what the screen will do. */
  sections: Readonly<Record<string, { label: string; description: string }>>;
}

/** The app's areas and their sections (`modules/registry.ts`). A POS entry is named by its section. */
const MODULES_ES: Readonly<Record<ModuleId, ModuleText>> = {
  pos: {
    label: 'Punto de venta',
    description: 'Tomar pedidos, mandarlos a cocina y cobrar.',
    sections: {
      floor: {
        label: 'Mesas',
        description:
          'Las mesas por área y su estado: libre, ocupada o con la cuenta pedida. Desde aquí se abre un pedido para una mesa, para llevar o como venta rápida, se manda a cocina y se cobra.',
      },
      mine: {
        label: 'Mi turno',
        description:
          'Tus mesas abiertas, lo que has vendido en este turno y tus propinas. Solo se lee: no se puede cambiar.',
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
    description: 'Lo que se vendió y los cortes de caja.',
    sections: {
      sales: {
        label: 'Ventas',
        description: 'Las ventas del periodo, por día, por hora, por platillo y por mesero.',
      },
      shifts: {
        label: 'Cortes',
        description: 'El corte de cada turno: lo que debía haber contra lo que se contó.',
      },
    },
  },
  inventory: {
    label: 'Inventario',
    description: 'Lo que hay en el almacén y cómo se movió.',
    sections: {
      stock: {
        label: 'Insumos',
        description: 'Lo que debería haber de cada insumo, según todo lo que entró y salió.',
      },
      recipes: {
        label: 'Recetas',
        description: 'Los insumos que compras y la receta de cada platillo.',
      },
      counts: {
        label: 'Conteos',
        description: 'Lo que faltó cada vez que contaste y cuánto dinero es.',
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
      expenses: {
        label: 'Gastos y nómina',
        description:
          'Los gastos del negocio por categoría, los que se repiten cada mes y lo que se paga al personal.',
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
    description: 'Los platillos que vende el punto de venta, con sus modificadores.',
    sections: {
      menu: {
        label: 'Platillos y modificadores',
        description: 'Las categorías, los platillos con su precio y sus modificadores.',
      },
    },
  },
  floor: {
    label: 'Salón y mesas',
    description: 'Las áreas del restaurante y sus mesas.',
    sections: {
      areas: { label: 'Salón y mesas', description: 'Las áreas del restaurante y sus mesas.' },
    },
  },
  stations: {
    label: 'Estaciones',
    description: 'Dónde se prepara cada cosa: cocina, barra.',
    sections: {
      list: { label: 'Estaciones', description: 'Dónde se prepara cada cosa: cocina, barra.' },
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
    description: 'Las tablets del restaurante: vincular una nueva y desvincular una perdida.',
    sections: {
      paired: {
        label: 'Tablets vinculadas',
        description: 'Las tablets que pueden vender en cada sucursal.',
      },
    },
  },
  // DECISION (proposed, 2026-12-14, #167): the printers screen is a place of the POS family, for
  // whoever may void (owner, admin, manager), because the printers belong to the tablet and a
  // PIN session never holds `devices.manage`.
  printers: {
    label: 'Impresoras',
    description:
      'Las impresoras de esta tablet: agregarlas, probarlas y elegir qué imprime cada una.',
    sections: {
      list: {
        label: 'Impresoras',
        description: 'Agregar una impresora por su dirección, probarla y elegir qué imprime.',
      },
    },
  },
  // DECISION (proposed, recommended default, 2026-12-22, TM-1407): the kitchen's screen is a
  // place of the POS family for whoever may sell. "Cocina" names it, "Listo" clears a ticket.
  kitchen: {
    label: 'Cocina',
    description: 'Las comandas enviadas a cada estación; toca Listo cuando salgan.',
    sections: {
      screen: {
        label: 'Cocina',
        description: 'Las comandas enviadas a cada estación; toca Listo cuando salgan.',
      },
    },
  },
  // #1757 (proposed, "ventas-hoy"): a manager's sales of the business day, on the tablet
  today: {
    label: 'Ventas de hoy',
    description: 'Lo vendido hoy hasta ahora: el total, cada hora y cada mesero con sus propinas.',
    sections: {
      screen: {
        label: 'Ventas de hoy',
        description:
          'Lo vendido hoy hasta ahora: el total, cada hora y cada mesero con sus propinas. Se ve en la tablet del restaurante.',
      },
    },
  },
  settings: {
    label: 'Ajustes',
    description: 'Los ajustes del restaurante: IVA, propinas y motivos.',
    sections: {
      restaurant: {
        label: 'Ajustes del restaurante',
        description: 'El IVA, las propinas sugeridas y los motivos para cancelar y descontar.',
      },
    },
  },
};

export const ROLE_ES: Record<Role, string> = {
  owner: 'Dueño',
  admin: 'Admin',
  manager: 'Gerente',
  cashier: 'Caja',
  waiter: 'Mesero',
  kitchen: 'Cocina',
  support: 'Soporte',
};

/** A wait or a countdown in words: "45 segundos", "4:59 min". Never shows 0 while waiting. */
/**
 * #1295 (proposed, recommended default): what a PIN box says. A name only when the waiter picked
 * that person on the sheet; otherwise any manager may answer, and nobody is named: "Pide a un
 * gerente que escriba su PIN para anular." ("pide su PIN" would have the waiter type a manager's).
 */
export function pinAsk(name: string, what: string): string {
  return name === ''
    ? `Pide a un gerente que escriba su PIN ${what}.`
    : `${name}, escribe tu PIN ${what}.`;
}

export function clock(ms: number): string {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return s === 1 ? '1 segundo' : `${s} segundos`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`;
}

const PESOS = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });

/** Centavos as a person reads them. Dividing by 100 happens here, for display only. */
export function formatCentavos(centavos: number): string {
  return PESOS.format(centavos / 100);
}

const FRACTIONS: Readonly<Record<number, string>> = { 2: '½', 3: '⅓', 4: '¼', 5: '⅕', 6: '⅙' };

/** #1632, #1708: a Caja row's title by the one kind of tips it pays ("mixed": several). */
const TIP_KIND_TITLE: Readonly<Record<'card' | 'cash' | 'transfer' | 'other' | 'mixed', string>> = {
  card: 'Propinas con tarjeta',
  cash: 'Propinas en efectivo',
  transfer: 'Propinas por transferencia',
  other: 'Propinas con otra forma de pago',
  mixed: 'Propinas',
};

/**
 * #1806 (proposed, "propina-quien-cobra"): what every hand-over toast adds: a tip is of who holds
 * the table when the guest pays, so the next ones are the new waiter's.
 */
const tipsFrom = (name: string) => `Las propinas que se cobren desde ahora serán de ${name}.`;
/** #1806 review round 1: a hand-over the server will not count moves no tip (null: unknown). */
const tipsStay = (holder: string | null) =>
  `Sus propinas siguen siendo de ${holder ?? 'quien la atendía'}.`;

/** #1618: one check's part of a dish `parts` checks share: "½", "⅓", then "1/7". */
export function shareFraction(parts: number): string {
  return FRACTIONS[parts] ?? `1/${String(parts)}`;
}

/** "14 min", "1 h 05": a time on a tile or a card. */
function elapsedText(minutes: number): string {
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

/** "28 min" under an hour, "2 h" after: the unsent wait on a tile, never the minutes of an hour. */
function unsentTimeText(minutes: number): string {
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
}

function elapsedSpokenText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hours = h === 0 ? '' : h === 1 ? '1 hora' : `${h} horas`;
  const mins = m === 1 ? '1 minuto' : `${m} minutos`;
  return h === 0 ? mins : m === 0 ? hours : `${hours} ${mins}`;
}

export const S = {
  /** A panel over the page (`ui/SlidePanel`). */
  panel: {
    close: 'Cerrar',
    leaveTitle: '¿Salir sin guardar?',
    leaveText: 'Se perderá lo que escribiste.',
    leave: 'Salir sin guardar',
    stay: 'Seguir aquí',
  },
  welcome: {
    title: 'Esta tablet todavía no está vinculada',
    body: 'Pide al gerente que abra Tamal en su teléfono y te muestre el QR para vincularla.',
    scan: 'Escanear el QR',
    noCamera: 'Esta caja no tiene cámara',
    manager: 'Entrar como gerente',
  },
  /** A register with no camera: the manager's phone shows a code to type (#319). */
  typeCode: {
    title: 'Escribe el código del gerente',
    hint: 'Pide al gerente que en su teléfono elija “Esta caja no tiene cámara” y te muestre el código.',
    label: 'Código',
    placeholder: 'K7QM-4XD2',
    notACode: 'Ese código no es de Tamal. Son 8 letras o números, como K7QM-4XD2.',
    next: 'Continuar',
    cancel: 'Cancelar',
  },
  scan: {
    title: 'Escanea el QR del gerente',
    hint: 'Apunta la cámara al QR en el teléfono del gerente.',
    starting: 'Abriendo la cámara…',
    denied:
      'La cámara está bloqueada. Permite el acceso a la cámara en los ajustes de esta tablet y toca “Intentar de nuevo”.',
    noCamera:
      'Esta tablet no tiene cámara disponible. Abre la app de cámara de la tablet y escanea el QR desde ahí, o toca “Esta caja no tiene cámara” para escribir un código.',
    notTamal: 'Ese código no es de Tamal. Escanea el QR del teléfono del gerente.',
    retry: 'Intentar de nuevo',
    cancel: 'Cancelar',
  },
  confirm: {
    looking: 'Revisando el QR…',
    label: 'Vincular esta tablet a',
    place: (tenant: string, location: string) => `${tenant}, ${location}`,
    expires: (minutes: number) =>
      minutes <= 1
        ? 'Este QR vence en menos de un minuto.'
        : `Este QR vence en ${minutes} minutos.`,
    // DECISION (proposed, recommended default, 2026-12-23, #1432): a typed code says "código",
    // not "QR", while it is checked and on the confirmation.
    lookingTyped: 'Revisando el código…',
    expiresTyped: (minutes: number) =>
      minutes <= 1
        ? 'Este código vence en menos de un minuto.'
        : `Este código vence en ${minutes} minutos.`,
    pair: 'Vincular',
    cancel: 'Cancelar',
  },
  pairing: {
    pairing: 'Vinculando…',
    downloading: 'Cargando al equipo de la sucursal…',
    /** While waiting as the server asked (429 too many tries, or 503 busy). */
    busy: (s: number) =>
      s === 1
        ? 'Espera un momento. Reintentamos en 1 segundo.'
        : `Espera un momento. Reintentamos en ${s} segundos.`,
    again: 'Intentar de nuevo',
    otherQr: 'Escanear otro QR',
    otherTyped: 'Escribir otro código',
    offline: 'No hay internet. Revisa la conexión de la tablet e intenta de nuevo.',
    storage:
      'La tablet no pudo leer o guardar sus datos. Revisa que tenga espacio, cierra otras ventanas de Tamal e intenta de nuevo.',
    /** Headlines of the screens a pairing can end on, by what went wrong. */
    titles: {
      used: 'Este QR ya se usó',
      expired: 'Este QR ya venció',
      invalid: 'Este QR no sirve',
      offline: 'Sin internet',
      storage: 'No se pudo usar el almacenamiento',
      tooMany: 'Demasiados intentos',
      busy: 'Tamal está muy ocupado',
      other: 'No se pudo vincular',
    },
    /** The same headlines when the code was typed, not scanned. */
    titlesTyped: {
      used: 'Este código ya se usó',
      expired: 'Este código ya venció',
      invalid: 'Este código no sirve',
    },
  },
  lock: {
    who: '¿Quién eres?',
    pick: 'Toca tu nombre para escribir tu PIN.',
    nobody:
      'Nadie tiene PIN en esta sucursal todavía. Pide al gerente que los cree desde su cuenta.',
    hello: (name: string) => `Hola, ${name}. Escribe tu PIN.`,
    wrong: (left: number) =>
      left === 1
        ? 'PIN incorrecto. Te queda 1 intento.'
        : `PIN incorrecto. Te quedan ${left} intentos.`,
    // DECISION (proposed, recommended default, 2026-12-29, #2190 "pin-aviso", waiter loop r138):
    // after a lock ends, the pad says what one more wrong PIN would make the person wait.
    nextWait: (minutes: number) => `Un error más y esperas ${minutes} min.`,
    waitTitle: 'Demasiados intentos',
    wait: (name: string) => `${name} puede intentar de nuevo en`,
    // DECISION (proposed, recommended default, 2026-12-28, #1990, waiter loop r97): from the
    // second wrong PIN, and during the wait, the lock screen says to ask a manager for a new PIN.
    forgot: '¿Olvidaste tu PIN? Pide a un gerente que te asigne uno nuevo.',
    forgotWait: (minutes: number) => `Espera ${minutes} min o pide a un gerente un PIN nuevo.`,
    // DECISION (proposed, recommended default, 2026-12-28, #1990 "pin-cuenta", waiter loop r97):
    // with either line, "Pide a un gerente" opens the manager's own account sign-in on the tablet,
    // then the people that account may change here, then the new PIN twice; the session ends.
    askManager: 'Pide a un gerente',
    resetLead:
      'Gerente: entra con tu cuenta para poner un PIN nuevo. Tu sesión se cierra al terminar.',
    resetWho: '¿A quién le pones un PIN nuevo?',
    resetPick: 'Toca el nombre de la persona.',
    resetNobody: 'No hay nadie en esta sucursal a quien puedas cambiarle el PIN.',
    resetNotAllowed: 'Esta cuenta no puede cambiar PINs. Entra con la cuenta de un gerente.',
    resetSignedOut: 'Tu sesión terminó. Entra de nuevo.',
    resetRetry: (wait: string) => `Demasiados intentos. Intenta de nuevo en ${wait}.`,
    resetDone: (name: string) => `Listo. ${name} ya puede entrar con su PIN nuevo.`,
    resetDoneStale: (name: string) =>
      `PIN nuevo de ${name} guardado, pero esta tablet no pudo actualizar la lista. Revisa el internet y toca «¿No apareces? Actualizar».`,
    resetIdle: 'Se cerró la sesión del gerente porque nadie usó la tablet.',
    // #1295: a PIN box that names no one (`pinAsk`) names no one in its countdown either.
    waitFor: (name: string) =>
      name === '' ? 'Se puede intentar de nuevo en' : `${name} puede intentar de nuevo en`,
    erase: 'Borrar',
    other: 'Cambiar de persona',
    // DECISION (proposed, recommended default, 2026-12-22, #1394): after an idle lock the same
    // person's PIN returns to the screen that was open; the button for anyone else starts on Mesas.
    resume: (name: string) => `${name}, escribe tu PIN para seguir`,
    somebodyElse: 'Soy otra persona',
    idle: 'La tablet se bloqueó porque nadie la usó. Escribe tu PIN para seguir.',
    alreadyPaired: (location: string) =>
      `Esta tablet ya está vinculada a ${location}. Para cambiarla de lugar, un gerente debe desvincularla primero.`,
    offline: 'Sin internet: puedes entrar con tu PIN.',
    checking: 'Revisando…',
    cantCheck: 'Esta tablet no puede revisar tu PIN. Pide al gerente que lo cambie.',
    // DECISION (proposed, recommended default, 2026-12-27, #1764 "personal-al-momento"): a
    // person just added in Personal shows within seconds; this link asks at once.
    refresh: '¿No apareces? Actualizar',
    refreshing: 'Buscando…',
    refreshed: 'Lista al día.',
    // DECISION (proposed, recommended default, #1884, waiter loop r63): when people are hidden
    // for lack of a PIN, "Actualizar" says how many (never who) and what to do
    refreshedHidden: (count: number) =>
      count === 1
        ? 'Lista al día. 1 persona sin PIN no aparece: pide a un gerente que le asigne uno.'
        : `Lista al día. ${count} personas sin PIN no aparecen: pide a un gerente que les asigne uno.`,
    refreshFailed: 'No se pudo actualizar. Revisa el internet e intenta de nuevo.',
    // DECISION (proposed, recommended default, 2026-12-27, #1768): a person given up in Personal
    // while signed in is signed out at the next sync; what they recorded is kept and goes up.
    accessChanged: 'Tu acceso cambió. Pide a un gerente que te ayude.',
  },
  home: {
    hello: (name: string) => `Hola, ${name}`,
    where: (role: string, location: string) => `${role} en ${location}`,
    online: 'Con internet',
    offline: 'Sin internet: la tablet sigue funcionando.',
    lock: 'Bloquear',
    // DECISION (proposed, recommended default, 2026-12-28, #1954 "caja-cerrada", waiter loop
    // r83): who may open a shift sees, beside the status chips, that this tablet's drawer is not
    // open; one tap goes to Caja with "Fondo de caja" ready
    drawerClosed: 'Caja cerrada · Abrir turno',
  },
  /** The data on the tablet compared with the server's (#142). */
  sync: {
    upToDate: 'Al día',
    syncing: 'Sincronizando…',
    // D29 (design 9, 10): said as the design words it; tapping the chip explains.
    offline: 'Sin internet · se guarda aquí',
    offlineExplain:
      'Las ventas se guardan en este equipo y se suben solas cuando vuelva el internet. Los otros equipos no ven los pedidos nuevos hasta entonces.',
    update: 'Actualiza la app para sincronizar',
    attention: 'No se pudo sincronizar',
    // DECISION (proposed, recommended default, 2026-12-26, TM-1568; design 9's words): an order
    // or cash movement the server refused, or refused for this device or location, never reads
    // "Al día"; it says so until it changes or a manager deals with it (#704).
    notUploaded: 'No se pudo subir · avisa al gerente',
    /** Changes kept on this device that the server has not confirmed (#143). */
    unsent: (n: number) => (n === 1 ? '1 sin subir' : `${n} sin subir`),
    /** The oldest of them is more than a day old: the manager must know. */
    unsentLate: 'Más de un día sin subir · avisa al gerente',
    // DECISION (proposed, recommended default, 2026-12-25, TM-1563; design addition, ERMO to
    // confirm): after orders waited with no internet, one notice says they went up.
    uploaded: (n: number) =>
      n === 1 ? 'Listo: se subió 1 pedido' : `Listo: se subieron ${n} pedidos`,
  },
  /** The POS floor (#164). */
  pos: {
    stage: {
      free: 'Libre',
      open: 'Abierta',
      bill: 'Cuenta pedida',
      // DECISION (proposed, recommended default, blind loop r161, TM-2303): the bill the guest
      // holds no longer holds (a dish, a void or a discount came after it): "Cuenta pedida · cambió".
      billChanged: 'cambió',
      paying: 'Pago parcial',
      // DECISION (proposed, 2026-12-14, #880): a guest is paying by QR; paid, only the close left.
      qr: 'Pagando por QR…',
      // DECISION (proposed, 2026-12-15, #908): the payment is in, the provider has not confirmed.
      qrCapturing: 'Cobrando por QR…',
      settled: 'Pagada · por cerrar',
    },
    // DECISION (proposed, 2026-12-14, #880): pay at the table by QR on the waiter's tablet.
    qr: {
      paying: 'Pagando por QR…',
      capturing: 'Cobrando por QR…',
      payingHint:
        'Un cliente está pagando esta cuenta por QR. Si la cambias ahora, su pago puede no coincidir.',
      paidBy: (amount: string, tip: string | null) =>
        tip === null ? `Pagado por QR · ${amount}` : `Pagado por QR · ${amount} + propina ${tip}`,
      toast: (table: string | null) =>
        table === null ? 'Una cuenta se pagó por QR' : `Mesa ${table} pagó por QR`,
      warn: 'Un cliente está pagando esta cuenta por QR. ¿Cobrar de todos modos?',
      warnGo: 'Cobrar de todos modos',
      warnWait: 'Esperar',
      overpaid: 'Cobrado dos veces',
      overpaidHint: 'La cuenta se pagó más de lo que debía. Un gerente puede reembolsar un cobro.',
      settledNote: 'La cuenta está pagada. Ciérrala para liberar la mesa.',
      closeTable: 'Cerrar mesa',
      refund: 'Reembolsar',
      refundAsked: 'Reembolso pedido. Se verá aquí en unos segundos.',
      // DECISION (proposed, 2026-12-15, #908): the provider refused; the payment stands and a
      // manager may ask again with the "Reembolsar" button next to it.
      refundRefused: 'El proveedor no aceptó el reembolso. El cobro sigue vigente.',
      refundTitle: (folio: string, what: string) => `Reembolsar ${what} en ${folio}`,
      refundSubtitle:
        'Se devuelve todo el cobro, con la propina. Un gerente debe autorizarlo con su PIN y la tablet necesita internet.',
      refundNote: 'Nota (opcional)',
      refundNotePlaceholder: 'Qué pasó',
      refundWho: 'Gerente que autoriza',
      refundChoose: 'Elige quién autoriza para escribir el PIN.',
      refundPin: (name: string) => pinAsk(name, 'para reembolsar el cobro'),
      refundOffline: 'Sin internet no se puede reembolsar. Inténtalo cuando vuelva la conexión.',
      refundFailed: 'No se pudo pedir el reembolso. Inténtalo otra vez.',
      // Why the server reversed a QR payment (contract 5.10, section 9).
      reasons: {
        qr_refund: 'Reembolso por QR',
        provider_refund: 'Reembolso hecho en el proveedor',
        capture_failed: 'No se pudo completar el cobro',
      } as Readonly<Record<string, string>>,
    },
    orderTitle: {
      table: (label: string) => `Mesa ${label}`,
      takeout: 'Para llevar',
      counter: 'Venta rápida',
      delivery: 'A domicilio',
      noTable: 'Sin mesa',
      // DECISION (proposed, recommended default (waiter loop r71), TM-1907): a guest with no table
      // is called by the order's number, on Cobrado and on the Cocina ticket.
      pickup: (number: string) => `Pedido ${number}`,
    },
    elapsed: elapsedText,
    elapsedSpoken: elapsedSpokenText,
    // DECISION (proposed, recommended default "tiempo-abierta", waiter loop r87, TM-1974): a tile
    // with no kitchen wait (only drinks sent, or the food served) says its minutes are the time the
    // table has been open. Text: "Abierta 13 min", spoken "Abierta hace 13 minutos".
    openFor: (minutes: number) => `Abierta ${elapsedText(minutes)}`,
    openForSpoken: (minutes: number) => `Abierta hace ${elapsedSpokenText(minutes)}`,
    guests: (n: number) => `${n} pers.`,
    guestsSpoken: (n: number) => (n === 1 ? '1 persona' : `${n} personas`),
    unsent: (n: number) => (n === 1 ? '1 sin enviar' : `${n} sin enviar`),
    // DECISION (proposed, recommended default "en-espera", waiter loop r29, #1714): dishes held
    // back on purpose read apart from forgotten ones, in a calm colour.
    waiting: (n: number) => `${n} en espera`,
    // DECISION (proposed, recommended default (waiter loop r133), TM-2169): the held dish says how
    // long the rest of its order has been out ("1 en espera · 12 min"); once every sent dish is
    // Listo a chip sends the held ones in one tap ("Mandar 1 en espera").
    waitingFor: (n: number, minutes: number) => `${n} en espera · ${elapsedText(minutes)}`,
    // Spoken: the minutes in words, and the amber (colour only on the screen) said as "ya puede salir".
    waitingForSpoken: (n: number, minutes: number, late: boolean) =>
      `${n} en espera desde hace ${minutes < 1 ? 'menos de un minuto' : elapsedSpokenText(minutes)}${late ? ', ya puede salir' : ''}`,
    sendWaiting: (n: number) => `Mandar ${n} en espera`,
    sendWaitingSpoken: (n: number, table: string) =>
      `Mandar ${n} en espera de Mesa ${table} a Cocina`,
    // DECISION (approved by ERMO 2026-12-27, "espera-por-mesero", waiter loop r48, #1813): a
    // dish nobody sent says how long it has waited, after the total on its line.
    // Copy detail chosen by the supervisor (proposed): after the total, on its line, "· sin enviar
    // 28 min" under an hour, "· sin enviar 2 h" after (no minutes); "· 28 min" on a tile too narrow.
    unsentFor: (minutes: number) => `· sin enviar ${unsentTimeText(minutes)}`,
    unsentForShort: (minutes: number) => `· ${unsentTimeText(minutes)}`,
    unsentForSpoken: (minutes: number) => `Sin enviar hace ${elapsedSpokenText(minutes)}`,
    // DECISION (proposed, recommended default, waiter loop r117, TM-2108, revises 08 section 5.10):
    // a quiet line on any screen while a dish of her own tables is Listo, with one tap to the table.
    readyNotice: {
      one: (table: string) => `Mesa ${table} lista`,
      many: (count: number) => `${String(count)} mesas listas`,
      seeTable: 'Ver mesa',
      seeTables: 'Ver mesas',
      /** The switch in Mi turno, saved on the tablet. */
      switchLabel: 'Avisar con sonido y vibración',
      switchHint: 'Suena y vibra cuando la cocina o la barra marca un platillo tuyo como listo.',
    },
    // DECISION (proposed, 2026-12-25, #1541): a table's tile clock counts the food's wait.
    kitchen: {
      waiting: (minutes: number) => `En cocina ${elapsedText(minutes)}`,
      waitingSpoken: (minutes: number) => `En cocina ${elapsedSpokenText(minutes)}`,
      ready: 'Lista para servir',
      // DECISION (proposed, recommended default "listo-por-platillo", waiter loop r28, #1712):
      // while the cook has marked some dishes done, not all, the tile counts plates.
      partial: (ready: number, total: number) => `${String(ready)} de ${String(total)} listos`,
      partialSpoken: (ready: number, total: number) =>
        `${String(ready)} de ${String(total)} platillos listos`,
      // DECISION (proposed, recommended default, waiter loop r11, #1600): a take-out card in
      // "Sin mesa" says its bag is ready the way a tile does, in the words of a bag.
      readyTakeout: 'Lista para entregar',
      // DECISION (proposed, recommended default, blind loop r163, TM-2309): a finished bag or
      // table says how long it has waited, from the last dish's Listo, amber from 10 minutes.
      // New Spanish: "Lista hace 6 min", "Lista hace 25 minutos, se enfría" (spoken).
      readyAge: (minutes: number) => `Lista hace ${elapsedText(minutes)}`,
      readyAgeSpoken: (minutes: number, late: boolean) =>
        `Lista hace ${elapsedSpokenText(minutes)}${late ? ', se enfría' : ''}`,
      // DECISION (proposed, recommended default "para-cuando", 2026-12-26, #1649): a take-out for
      // later says when the guest comes, and while its dishes are held from the kitchen its pill
      // reads "Programado" in place of "En cocina N min".
      held: 'Programado',
      pickup: (clock: string) => `Recoge ${clock}`,
      // DECISION (proposed, 2026-12-25, #1543): one tap on the chip marks the dishes served.
      serveSpoken: (table: string) => `Mesa ${table}, Lista para servir. Toca cuando la sirvas.`,
      // TM-2309: once its age reads on the tile ("Lista hace 12 min"), the button says it too.
      serveAgedSpoken: (table: string, minutes: number, late: boolean) =>
        `Mesa ${table}, Lista hace ${elapsedSpokenText(minutes)}${late ? ', se enfría' : ''}. Toca cuando la sirvas.`,
      served: (table: string) => `Mesa ${table}: servida.`,
    },
    floor: {
      areas: 'Áreas',
      newOrder: 'Pedido sin mesa',
      newTakeout: 'Para llevar',
      newQuickSale: 'Venta rápida',
      allAreas: 'Todas las áreas',
      tableWord: 'Mesa',
      seats: (n: number) => (n === 1 ? '1 lugar' : `${n} lugares`),
      orders: (n: number) => `${n} pedidos`,
      // DECISION (proposed, recommended default, 2026-12-20, #1259): two tablets that opened one
      // free table made two bills. The tablet that made the newer one joins it by itself when
      // nothing was sent, paid or discounted; otherwise the table and the bill say it, with a
      // one-tap "Unir". New Spanish: "2 cuentas", "Mesa 6 tiene 2 cuentas", "Unir", "La otra tablet las
      // unirá.", the failure.
      accounts: (n: number) => `${n} cuentas`,
      // DECISION (proposed, recommended default, waiter loop r52, TM-1830; design addition, ERMO to
      // confirm): a table whose bill was joined into another table's is not "Libre". Its tile says
      // "Unida a Mesa 5" (occupied style) and opens Mesa 5's order; Mesa 5's tile reads "Mesa 5 + 6".
      // An order another tablet opened on the joined table before it knew shows "Mesa unida a
      // Mesa 5 · revisar", so a manager merges or moves it. New Spanish: "Unida a Mesa 5",
      // "5 + 6", "Mesa unida a Mesa 5 · revisar".
      unitedTo: (label: string) => `Unida a Mesa ${label}`,
      alsoHolds: (labels: readonly string[]) => labels.map((label) => ` + ${label}`).join(''),
      joinedReview: (label: string) => `Mesa unida a Mesa ${label} · revisar`,
      twoBills: (label: string, n: number) => `Mesa ${label} tiene ${n} cuentas`,
      // DECISION (proposed, recommended default, 2026-12-21, #1283): both tablets say it when the
      // bills of a table were joined. New Spanish: "Mesa 5 tenía 2 cuentas: se unieron en una.",
      // "Otra tablet unió las cuentas de Mesa 5: sigues en la cuenta que quedó.".
      joinedNote: (label: string, n: number) =>
        `Mesa ${label} tenía ${n} cuentas: se unieron en una.`,
      joinedAway: (label: string) =>
        `Otra tablet unió las cuentas de Mesa ${label}: sigues en la cuenta que quedó.`,
      joinedInto: 'Otra tablet unió una cuenta a esta: aquí están todos los platillos.',
      // DECISION (proposed, recommended default, 2026-12-21, #1294): a floor that is only looked at
      // says it too. New Spanish: "Otra tablet unió cuentas de Mesa 5: revisa la mesa.",
      // "Otra tablet unió cuentas de varias mesas: revisa las mesas." (it does not say how many
      // bills are left: a join may have left some).
      joinedOnFloor: (label: string) =>
        `Otra tablet unió cuentas de Mesa ${label}: revisa la mesa.`,
      joinedOnFloorMany: 'Otra tablet unió cuentas de varias mesas: revisa las mesas.',
      joinedAwayNoTable: 'Otra tablet unió esta cuenta con otra: sigues en la que quedó.',
      // DECISION (proposed, recommended default, waiter loop r122, 2026-12-29, TM-2126): this
      // tablet's Enviar named dishes another tablet had sent first; Cocina got them once. New
      // Spanish: "Mesa 6: Ana ya envió esto." (first name only), "Ana ya envió esto." with no
      // table, "Mesa 6: otra tablet ya envió esto." when the name is not on this tablet.
      sentTwice: (label: string | null, name: string | null) => {
        const who = name ?? 'otra tablet';
        const said = `${who} ya envió esto.`;
        if (label === null) return said.charAt(0).toUpperCase() + said.slice(1);
        return `Mesa ${label}: ${said}`;
      },
      // DECISION (proposed, recommended default, waiter loop r128, 2026-12-29, TM-2147): a screen
      // opened on a free table takes the order another tablet made there, and says so. First name
      // only. New Spanish: "Ana ya abrió esta mesa a las 14:28", "Otra tablet ya abrió esta mesa a
      // las 14:28" (no name known); "a la 01:05" for one o'clock.
      openedElsewhere: (name: string | null, time: string) =>
        `${name ?? 'Otra tablet'} ya abrió esta mesa ${time.startsWith('01:') ? 'a la' : 'a las'} ${time}`,
      joinBills: 'Unir',
      otherJoins: 'La otra tablet las unirá.',
      joinBillsFor: (label: string) => `Unir las cuentas de Mesa ${label}`,
      joinFailed: 'No se pudieron unir las cuentas. Toca Unir otra vez.',
      occupied: (taken: number, tables: number) => ({
        figure: `${taken} de ${tables}`,
        rest: tables === 1 ? 'mesa ocupada' : 'mesas ocupadas',
      }),
      // DECISION (proposed, recommended default, 2026-12-25, #1535): under "Mis mesas" the
      // count is hers: "1 mesa tuya" / "2 mesas tuyas" (no "de N").
      occupiedMine: (n: number) => ({
        figure: String(n),
        rest: n === 1 ? 'mesa tuya' : 'mesas tuyas',
      }),
      due: 'por cobrar',
      // DECISION (proposed, recommended default, 2026-12-22, #1396): design 9 and 10 word for
      // many; for one: "1 pedido espera internet. Se guarda en este equipo."
      waiting: (n: number) =>
        n === 1
          ? '1 pedido espera internet. Se guarda en este equipo.'
          : `${n} pedidos esperan internet. Se guardan en este equipo.`,
      bills: (n: number) => (n === 1 ? '1 cuenta pedida' : `${n} cuentas pedidas`),
      free: (free: number, tables: number) => `${free} de ${tables} libres`,
      noTables: 'Esta área todavía no tiene mesas.',
      elsewhere: 'Sin mesa',
      elsewhereCount: (n: number) => (n === 1 ? '1 pedido' : `${n} pedidos`),
      elsewhereEmpty: 'No hay pedidos para llevar ni ventas rápidas abiertas.',
      // #1300: the orders with no table show the first few; this opens the rest in the same place.
      elsewhereAll: (n: number) => `Ver todos (${String(n)})`,
      elsewhereFewer: 'Ver menos',
      // DECISION (proposed, 2026-12-14, #727): the closed checks of the last 12 hours, where a
      // manager finds one to reopen.
      closedChecks: 'Cuentas cerradas',
      // DECISION (proposed, recommended default, TM-1844, waiter loop r56): the list keeps 7 days
      // (was 12 hours) and is searched by table, waiter or total.
      closedChecksHint: 'Los últimos 7 días',
      closedChecksEmpty: 'Todavía no se cierra ninguna cuenta en los últimos 7 días.',
      closedChecksSearch: 'Buscar por mesa, mesero o total',
      // DECISION (proposed, recommended default (waiter loop r93), #1983): the heading counts
      // every bill of the 7 days (never just the drawn page), 30 are drawn at a time and "Ver
      // 30 más" draws the next 30; a list past the read cap says "Más de".
      closedChecksCount: (count: number, capped: boolean) =>
        `${capped ? 'Más de ' : ''}${count.toLocaleString('en-US')} ${
          count === 1 ? 'cuenta' : 'cuentas'
        } · últimos 7 días`,
      closedChecksMore: (shown: number, total: number, searching: boolean) =>
        `Se muestran ${shown.toLocaleString('en-US')} de ${total.toLocaleString('en-US')}${
          searching ? ' que coinciden' : ''
        }.`,
      closedChecksShowMore: (count: number) => `Ver ${String(count)} más`,
      closedChecksNoMatch: 'Ninguna cuenta coincide con la búsqueda.',
      closedAt: (time: string) => `Cerrada a las ${time}`,
      closedOnDay: (day: string, time: string) => `Cerrada el ${day} a las ${time}`,
      // DECISION (approved by ERMO 2026-12-27, waiter loop r49, #1817 "para-llevar-en-mesas"): a
      // take-out paid before pickup waits near the top of Mesas until "Entregar".
      pickupRow: 'Para llevar',
      pickupRowHint: 'Pagados, por entregar',
      pickupPaid: (methods: string) => `Pagado · ${methods}`,
      /** #1854: a take-out closed at $0.00 has no payment to name. */
      pickupNoCharge: 'Cerrada sin cobro',
      pickupMethods: {
        cash: 'Efectivo',
        card: 'Tarjeta',
        transfer: 'Transferencia',
        voucher: 'Vales',
        other: 'Otro',
        qr: 'QR',
      } as Readonly<Record<'cash' | 'card' | 'transfer' | 'voucher' | 'other' | 'qr', string>>,
      pickupReady: 'Listo',
      pickupAdd: '+ Agregar',
      pickupAddLabel: (name: string) => `Agregar a ${name}: una cuenta aparte`,
      pickupHandOut: 'Entregar',
      pickupHandOutLabel: (name: string) => `Entregar ${name}`,
      pickupHandedOut: (name: string) => `${name}: entregado.`,
      // A bill of the bag reopened on another tablet meanwhile is back in "Sin mesa".
      pickupHandedOutPart: (name: string) =>
        `${name}: entregado. Una de sus cuentas se reabrió y sigue en Sin mesa.`,
      // DECISION (proposed, recommended default, 2026-12-29, #2168): Entregar on a bag that still
      // owes asks once. "Cobrar" opens Cobrar for that bill (a closed bill is reopened first with
      // a manager's PIN); "Entregar sin cobrar" hands it out and leaves the bill owing, for the
      // manager and the corte.
      pickupOwesAsk: (amount: string) =>
        `Falta cobrar ${amount}. ¿Cobrar ahora o entregar sin cobrar?`,
      pickupOwesPay: 'Cobrar',
      pickupOwesHandOut: 'Entregar sin cobrar',
      pickupHandedOutOwing: (name: string, amount: string) =>
        `${name}: entregado sin cobrar. Falta cobrar ${amount}; queda en Cuentas cerradas y en el corte.`,
      handedOutAt: (time: string) => `Entregada a las ${time}`,
      /** #1817 with TM-1844's week: a take-out handed over on an earlier day. */
      handedOutOnDay: (day: string, time: string) => `Entregada el ${day} a las ${time}`,
      // DECISION (proposed, recommended default, 2026-12-28, #1988): a closed check that still
      // owes is marked on its card, so a manager on Mesas sees it without opening it.
      closedDue: (amount: string) => `Falta cobrar ${amount}`,
      // DECISION (proposed, recommended default, TM-2342, blind loop r175): a bill a guest left
      // without paying says so on its card and on the closed bill, in the warning style; the
      // manager's first name only when the tablet knows it.
      closedWalkout: (amount: string, who: string | null) =>
        `Se fue sin pagar · ${amount} sin cobrar${who === null ? '' : ` · autorizó ${who}`}`,
      // DECISION (proposed, 2026-12-14, #727): a copy of a closed check's receipt from that list,
      // for people who can take payments. It never opens the cash drawer.
      reprint: 'Reimprimir recibo',
      reprinting: 'Imprimiendo el recibo…',
      reprinted: (folio: string) => `Recibo de ${folio} reimpreso.`,
      reprintFailed: (folio: string, why: string) =>
        `No salió el recibo de ${folio}: ${why} Revisa la impresora y toca Reimprimir recibo otra vez.`,
      // DECISION (proposed, recommended default, 2026-12-26, TM-1568): the same with no network.
      reprintOffline: (folio: string) =>
        `Sin internet: no salió el recibo de ${folio}. Toca Reimprimir recibo cuando vuelva.`,
      noAreasTitle: 'Todavía no hay mesas',
      noAreasBody: 'Un gerente puede crear las áreas y las mesas en Más, Salón y mesas.',
      noDataTitle: 'Esta tablet aún no tiene las mesas',
      noDataBody: 'Conéctala a internet una vez para descargar las mesas y los pedidos.',
      readFailedTitle: 'No se pudieron abrir las mesas de esta tablet',
      readFailedBody: 'Deja abierta solo una pestaña de Tamal y recarga la página.',
      loading: 'Cargando las mesas…',
      continueOrder: 'Seguir pedido',
      chooseOrder: 'Esta mesa tiene más de un pedido abierto. Elige uno.',
      close: 'Cerrar',
      // DECISION (proposed, recommended default, 2026-12-20, #1242; design 08 sections 3 and 5.7):
      // Mis mesas first (oldest first), the other waiters' tables dimmed with their initials,
      // "Todas" at full strength; the table's actions from its "⋯" or a long press.
      show: 'Mostrar',
      mine: 'Mis mesas',
      everyone: 'Todas',
      // DECISION (proposed, recommended default, 2026-12-28, waiter loop r65, TM-1890): a third
      // choice next to "Mis mesas" and "Todas" for everyone: every open table as a row, the one
      // open the longest first, with the waiter, the time and the total. New Spanish: "Abiertas",
      // "Mesas abiertas, la más antigua primero", "No hay mesas abiertas.".
      open: 'Abiertas',
      openList: 'Mesas abiertas, la más antigua primero',
      openEmpty: 'No hay mesas abiertas.',
      mineHint: (n: number) => (n === 1 ? '1 mesa tuya' : `${n} mesas tuyas`),
      ofWaiter: (name: string) => `Mesa de ${name}`,
      // DECISION (approved by ERMO 2026-12-27, "espera-por-mesero", waiter loop r48, #1813): a
      // manager's strip of waiter chips ("Ana · 3 mesas · 18 min máx"); a tap shows only that
      // waiter's tables, a second tap clears.
      byWaiter: 'Esperas por mesero',
      // DECISION (proposed, recommended default "todos-en-tira", waiter loop r81, TM-1948): a
      // waiter who signed in today and holds no table is a faded chip "Pepe · 0" at the end;
      // tapping it says "Pepe no tiene mesas abiertas".
      waiterChip: (name: string, tables: number, longest: number | null) =>
        tables === 0
          ? `${name} · 0`
          : `${name} · ${tables === 1 ? '1 mesa' : `${String(tables)} mesas`}${
              longest === null ? '' : ` · ${elapsedText(longest)} máx`
            }`,
      waiterChipSpoken: (name: string, tables: number, longest: number | null) =>
        tables === 0
          ? `${name}: sin mesas abiertas`
          : `${name}: ${tables === 1 ? '1 mesa' : `${String(tables)} mesas`}${
              longest === null ? '' : `, la espera más larga ${elapsedSpokenText(longest)}`
            }`,
      waiterNoTables: (name: string) => `${name} no tiene mesas abiertas`,
      // DECISION (proposed, recommended default, waiter loop r72, #1915): the manager's strip
      // starts with the kitchen's pace, "Cocina: 3 atrasadas · prom. 14 min" (red while any ticket
      // is late, "Cocina: al día · prom. 7 min" otherwise); a tap opens Cocina on the late ones.
      kitchenPace: (late: number, averageMin: number | null) =>
        `Cocina: ${late === 0 ? 'al día' : late === 1 ? '1 atrasada' : `${String(late)} atrasadas`}${
          averageMin === null ? '' : ` · prom. ${String(averageMin)} min`
        }`,
      kitchenPaceSpoken: (late: number, averageMin: number | null) =>
        `Cocina: ${
          late === 0
            ? 'al día'
            : late === 1
              ? '1 comanda atrasada'
              : `${String(late)} comandas atrasadas`
        }${averageMin === null ? '' : `, promedio ${String(averageMin)} minutos`}. Abrir Cocina.`,
      moreFor: (label: string) => `Acciones de Mesa ${label}`,
      // DECISION (proposed, recommended default, 2026-12-28, #1923 "apartar-mesa"): a free table
      // is kept for a guest ("Apartada 21:00 · García"), or taken out of use ("Fuera de
      // servicio"), from the table's "⋯": 3 taps. A person with the sell permission holds; one
      // with the void permission marks it out of service. Seating asks first, never forbids.
      tableMark: {
        title: (label: string) => `Mesa ${label}`,
        subtitle: 'Qué quieres hacer con esta mesa libre.',
        hold: 'Apartar',
        holdSubtitle: 'Toca la hora para apartarla.',
        nameLabel: 'A nombre de',
        namePlaceholder: 'Nombre (opcional)',
        noTime: 'Sin hora',
        clear: 'Quitar apartado',
        out: 'Fuera de servicio',
        back: 'Volver a servicio',
        backToMenu: 'Volver',
        pillHeld: 'Apartada',
        pillOut: 'Fuera de servicio',
        // "21:00 · García"; the parts that are none are left out
        heldLine: (heldFor: string | null, name: string | null) =>
          [heldFor, name].filter((part) => part !== null && part !== '').join(' · '),
        askHeld: (label: string, heldFor: string | null, name: string | null) =>
          `Mesa ${label} está apartada${heldFor === null ? '' : ` para las ${heldFor}`}${
            name === null ? '' : ` (${name})`
          }. ¿Sentar aquí de todos modos?`,
        askOut: (label: string) =>
          `Mesa ${label} está fuera de servicio. ¿Sentar aquí de todos modos?`,
        seat: 'Sentar',
        cancel: 'Cancelar',
        failed: 'No se pudo guardar el cambio de la mesa. Inténtalo de nuevo.',
        refused: (label: string, why: string) =>
          `No se guardó el cambio de la Mesa ${label}: ${why}`,
      },
      // TM-2169 (proposed, recommended default (waiter loop r133)): "Mandar 1 en espera" could not
      // confirm the ticket; the dishes are safe on the table.
      sendHeldCheck: (label: string) =>
        `Mesa ${label}: no se pudo confirmar el envío a Cocina. Abre la mesa para revisar.`,
      // DECISION (proposed, recommended default "avisar-meseros", waiter loop r68, #1903): a
      // table with a sent dish that ran out before the kitchen finished it says so on its tile,
      // in red, with no tap: "Agotado: Pozole" ("Agotado: Pozole y 1 más" for more dishes).
      soldOut: (names: readonly string[]) =>
        names.length > 1
          ? `Agotado: ${names[0] ?? ''} y ${String(names.length - 1)} más`
          : `Agotado: ${names[0] ?? ''}`,
      actions: {
        title: (label: string) => `Mesa ${label}`,
        subtitle: 'Qué quieres hacer con esta mesa.',
        chooseOrder: 'Esta mesa tiene más de un pedido abierto. Elige uno.',
        bill: 'Imprimir cuenta',
        split: 'Dividir',
        move: 'Cambiar de mesa',
        merge: 'Unir',
        waiter: 'Cambiar mesero',
        // DECISION (proposed, recommended default, waiter loop r135, TM-2172): the count of
        // people can be changed from the table's actions too.
        guests: 'Personas',
        noLines: 'Todavía no tiene platillos.',
        paidAll: 'Ya está pagada.',
        noSell: 'Tu rol no puede mover ni dividir cuentas.',
        noFree: 'No hay mesas libres.',
        noMerge: 'No hay otras cuentas abiertas.',
        waiterNow: (name: string) => `Ahora la atiende ${name}.`,
        waiterPick: 'Toca el nombre de quien la atiende.',
        noWaiters: 'No hay otras personas que puedan tomar cuentas.',
        back: 'Volver',
        // DECISION (proposed, recommended default, 2026-12-27, #1718 "pasar-todas"): at shift
        // change a manager (or the waiter herself) hands every open table of a waiter to another
        // in 3 taps from Mesas: the table's actions, this row, the name.
        handAll: 'Pasar todas sus mesas a…',
        handAllMine: 'Pasar todas mis mesas a…',
        handAllWhich: (name: string, tables: string) => `${name}: ${tables}`,
        handAllTitle: (name: string) => `Mesas de ${name}`,
        handAllPick: 'Toca el nombre de quien las atiende.',
        // DECISION (proposed, recommended default, 2026-12-27, #1806 "propina-quien-cobra"): a tip
        // is of who holds the table when the guest pays; a hand-over sheet says so before the tap,
        // by whether the server will count it (`handOverTipRule.tipRuleKind`, review round 1).
        // Review round 2: each says what works today (no screen confirms a hand-over yet, #1620).
        tipRule: {
          counts:
            'Las propinas ya cobradas no cambian de dueño; las que se cobren desde ahora serán de quien elijas.',
          // a third waiter: only taking it herself moves the tips
          self: 'Si la tomas tú, las propinas nuevas serán tuyas. Para dársela a otra persona, que la pase quien la atiende o un gerente.',
          // the floor's holder came from a hand-over the server did not count
          manager: (holder: string | null) =>
            `Las propinas siguen siendo de ${holder ?? 'quien la atendía'}. Para cambiarlas, primero regresa la mesa a ${holder ?? 'esa persona'}.`,
          // "Pasar todas": some of the tables are in that case.
          some: 'Las propinas ya cobradas no cambian de dueño. Las de alguna de estas mesas seguirán siendo de quien la atendía hasta que se la regreses.',
        },
        // #1806: and the toast after it names who.
        tipsFrom,
        // "Mesa 1, Mesa 2 y Mesa 4"; past four, "Mesa 1, Mesa 2, Mesa 4 y 3 más".
        tableList: (titles: readonly string[]) => {
          const shown = titles.length > 4 ? titles.slice(0, 3) : titles;
          const rest = titles.length - shown.length;
          if (rest > 0) return `${shown.join(', ')} y ${rest} más`;
          return shown.length < 2
            ? shown.join('')
            : `${shown.slice(0, -1).join(', ')} y ${shown.at(-1) ?? ''}`;
        },
        // DECISION (proposed, recommended default, 2026-12-20, #1242): with dishes nobody sent the
        // bill shows on the screen and no paper comes out until the waiter asks for it.
        unsentHeld:
          'Hay platillos sin enviar a cocina: la cuenta no se imprimió. Envíalos desde el pedido o imprímela así.',
        printAnyway: 'Imprimir así',
      },
      // DECISION (proposed, recommended default, 2026-12-26, #1693): a bar tab or any order with
      // no table goes to a free table from its card, as "Cambiar de mesa" does: no PIN.
      seat: {
        button: 'Pasar a una mesa',
        noFree: 'No hay mesas libres.',
        bar: (title: string) => `Toca una mesa libre para ${title}`,
        // A tab with no name is told by its folio.
        unnamed: (folio: string) => `la cuenta ${folio}`,
        done: (title: string, to: string) =>
          `${title.charAt(0).toUpperCase()}${title.slice(1)} pasó a Mesa ${to}.`,
      },
      pick: {
        bar: (label: string) => `Toca la mesa nueva para Mesa ${label}`,
        cancel: 'Cancelar',
        target: 'Libre: toca para mover aquí',
        taken: 'Ocupada',
      },
      done: {
        moved: (from: string, to: string) => `Mesa ${from} pasó a Mesa ${to}.`,
        // #1806: each hand-over toast says whose the tips are from now on; `stays` (review round
        // 1): the server will not count it, so they stay with who held the table (null: unknown).
        handed: (label: string, name: string, stays?: string | null) =>
          `Mesa ${label} ahora la atiende ${name}. ${stays === undefined ? tipsFrom(name) : tipsStay(stays)}`,
        // #1718: every table of a waiter at once; `counted` false: some move no tip (#1806).
        handedAll: (n: number, name: string, counted = true) =>
          `${n === 1 ? `1 mesa pasó a ${name}.` : `${n} mesas pasaron a ${name}.`} ${
            counted
              ? tipsFrom(name)
              : n === 1
                ? tipsStay(null)
                : 'Las propinas de alguna siguen siendo de quien la atendía.'
          }`,
        // Some did not move: how many, and why (the save's own words).
        handedSome: (n: number, why: string) =>
          n === 1 ? `1 mesa no se pasó: ${why}` : `${n} mesas no se pasaron: ${why}`,
        // Another tablet took every one of them from the waiter first: none moved.
        handedNone: 'Otra tablet ya las cambió: no se pasó ninguna.',
        // A Deshacer that gave back some, not all.
        undonePart: (back: number, left: number) =>
          `${back === 1 ? 'Se regresó 1 mesa' : `Se regresaron ${back} mesas`}; ${
            left === 1 ? '1 no se pudo regresar' : `${left} no se pudieron regresar`
          }.`,
        undo: 'Deshacer',
        undone: 'Listo, quedó como estaba.',
        changedMeanwhile: 'Otra tablet la cambió antes: no se deshizo.',
      },
    },
    order: {
      lines: 'Lo que pidieron',
      noLines: 'Todavía no tiene platillos.',
      total: 'Total',
      paid: 'Pagado',
      due: 'Por cobrar',
      by: (name: string) => `Atiende ${name}`,
    },
    /** The order screen (#165). */
    menu: {
      label: 'Menú',
      search: 'Buscar platillo o bebida',
      searchLabel: 'Buscar en el menú',
      clearSearch: 'Borrar búsqueda',
      categories: 'Categorías',
      // DECISION (proposed, 2026-12-21, #1284): the arrow at the right of the tabs when some
      // are cut off.
      moreCategories: 'Ver más categorías',
      // DECISION (proposed, recommended default, 2026-12-29, TM-2211): a mirror arrow on the left,
      // and a "Todas" chip at the end of a scrolling row that opens a sheet of every category.
      earlierCategories: 'Ver categorías anteriores',
      allCategories: 'Todas',
      topSellers: 'Lo más pedido',
      results: (n: number) => (n === 1 ? '1 resultado' : `${n} resultados`),
      // DECISION (proposed, recommended default (waiter loop r112), 2026-12-29, TM-2090): the
      // search now forgives a slip, so the empty state says plainly that nothing matched.
      noResultsTitle: (query: string) => `No encontré “${query}”`,
      noResultsBody: 'Prueba con menos letras o busca por categoría.',
      emptyTitle: 'El menú está vacío',
      emptyBody: 'Los platillos aparecen aquí en cuanto la tablet los descargue.',
      // DECISION (proposed, 2026-12-25, #1544): the "i" on a dish's card, read "Qué lleva".
      info: 'Qué lleva',
      loading: 'Cargando el menú…',
      soldOut: 'Agotado',
      soldOutToast: (name: string) => `${name} está agotado.`,
      // DECISION (proposed, recommended default "platillo-libre", waiter loop r78, #1930): a
      // dish the menu does not have is rung from an empty search, as "Fuera de menú".
      offMenuButton: (typed: string) => `Agregar «${typed}» fuera de menú`,
      // DECISION (proposed, 2026-12-20, #1244): a long press on a dish asks a manager's PIN to
      // mark it sold out ("Marcar agotado") or back ("Hay de nuevo"); same words for both ways.
      mark: {
        // DECISION (proposed, 2026-12-21, #1278): the card says it: "⋯" (read "Marcar agotado")
        // beside Nota, and "Hay de nuevo" on a sold-out card; the long press stays.
        out: 'Marcar agotado',
        back: 'Hay de nuevo',
        outTitle: (name: string) => `Marcar agotado: ${name}`,
        outSub: 'Nadie podrá agregarlo a un pedido hasta que vuelva a haber.',
        backTitle: (name: string) => `Hay de nuevo: ${name}`,
        backSub: 'Se podrá vender otra vez en todas las tablets.',
        who: 'Gerente que autoriza',
        // DECISION (proposed, 2026-12-21, #1278): with no one picked the box does not name
        // a person: "Pide a un gerente que escriba su PIN" (never "pide su PIN": the waiter would
        // type a manager's PIN and the mark would be credited to the manager).
        typePin: (name: string) =>
          name === '' ? 'Pide a un gerente que escriba su PIN.' : `${name}, escribe tu PIN.`,
        choose: 'Elige quién autoriza para escribir el PIN.',
        waitAny: 'Se puede intentar de nuevo en',
        noManagers: 'En esta tablet nadie tiene PIN de gerente. Pídelo en Equipo.',
        failed: 'No se pudo guardar. Inténtalo de nuevo.',
        markedOut: (name: string) => `${name} quedó agotado.`,
        markedBack: (name: string) => `Ya hay ${name} de nuevo.`,
        // The server refused a mark made on this tablet: the dish shows as it was before.
        refused: (name: string, why: string) =>
          `No se pudo marcar ${name}: quedó como estaba. ${why}`,
        refusedOk: 'Entendido',
      },
      choose: (groups: readonly string[]) => `Elige ${groups.join(', ').toLowerCase()}`,
      optional: 'Con opciones',
      unsentSpoken: (n: number) => `${n} en el pedido`,
    },
    /**
     * #1544 (DECISION proposed, 2026-12-25, recommended default): what a dish has and its
     * allergens. A dish with no allergens marked says so and never reads as "free of"; a search
     * for an allergen that finds nothing never says "revisa cómo está escrito".
     */
    dishInfo: {
      title: (name: string) => `Qué lleva: ${name}`,
      has: 'Qué lleva',
      noDescription: 'El restaurante no ha escrito qué lleva.',
      allergens: 'Alérgenos',
      contains: 'Contiene',
      noAllergenData: 'Sin información de alérgenos; pregunta en cocina.',
      whoSays: 'Lo escribe el restaurante. Si es por una alergia, confírmalo en cocina.',
      add: 'Agregar al pedido',
      noneMention: (query: string) => `Ningún platillo menciona “${query}”`,
      noneMentionBody:
        'Eso no quiere decir que no lo lleve. Si es por una alergia, pregunta en cocina.',
      onlyMention:
        'Solo salen los platillos que lo mencionan. Si es por una alergia, pregunta en cocina por los demás.',
      otherAllergen: 'Otro alérgeno: pregunta en cocina',
      allergen: {
        peanut: 'Cacahuate',
        tree_nuts: 'Nueces',
        milk: 'Leche',
        egg: 'Huevo',
        gluten: 'Trigo/gluten',
        soy: 'Soya',
        fish: 'Pescado',
        shellfish: 'Mariscos',
        sesame: 'Ajonjolí',
        mustard: 'Mostaza',
        celery: 'Apio',
        sulfites: 'Sulfitos',
      },
    },
    // DECISION (proposed, recommended default, design addition ERMO to confirm, 2026-12-25,
    // #1547): the note sheet's red "Alergia" row offers the dish's own allergens and "Otra"; a
    // chip tap adds the dish marked, as a quick note does; "Otra" asks for the note.
    allergy: {
      label: 'Alergia',
      other: 'Otra',
      otherHint: 'Escribe en la nota a qué es alérgico.',
      writeOther: 'Escribe la alergia en la nota',
      chip: (name: string) => `Alergia: ${name}`,
      otherRead: 'Otra (ver nota)',
      andOther: (names: string) => `${names} y otra (ver nota)`,
      line: (text: string) => `Alergia: ${text}`,
      checked: 'Revisado por cocina',
      // DECISION (proposed, recommended default, waiter loop r39, 2026-12-27, #1775): the row
      // always offers the common allergens; what was typed as "Otra" on this table comes back as
      // a chip; a table mark that names nothing tells the kitchen to ask.
      unnamed: 'Pregunta al mesero',
      typedChip: (name: string) => `Alergia: ${name} (escrita antes)`,
      atTable: (text: string) => `En la mesa: ${text}`,
    },
    // DECISION (proposed, recommended default, design departure ERMO was asked about, waiter loop
    // r39, 2026-12-27, #1775): "Alergia" in the order's header marks a guest's allergy once for
    // the whole table; every dish of the table, sent or not, shows it on the kitchen and bar
    // tickets. A mark is never taken off.
    tableAllergy: {
      open: 'Alergia',
      marked: (text: string) => `Alergia: ${text}`,
      title: 'Alergia en la mesa',
      sub: 'Sale en cada platillo de la mesa, en cocina y en barra.',
      other: 'Otra',
      otherLabel: '¿A qué es alérgico?',
      otherPlaceholder: 'Ej. fresa',
      already: (text: string) => `Ya marcada: ${text}. Puedes agregar otra.`,
      keep: 'Una alergia marcada no se quita.',
      save: 'Marcar alergia',
      pickOne: 'Elige o escribe la alergia',
      banner: (text: string) => `Alergia en la mesa: ${text}`,
      failed: 'No se pudo marcar la alergia. Intenta otra vez.',
    },
    item: {
      rule: (min: number, max: number) =>
        min === 0
          ? `Opcional, hasta ${max}`
          : min === max
            ? `Obligatorio, elige ${min}`
            : `Obligatorio, de ${min} a ${max}`,
      included: 'Incluido',
      extra: (amount: string) => `+${amount}`,
      note: 'Nota para cocina',
      optional: 'Opcional',
      notePlaceholder: 'Otra indicación',
      // TM-2271 "nota-contador" (ERMO's choice; the wording is proposed): a full dish note.
      noteFull: 'Nota llena · sigue en nota de mesa',
      noteMoved: 'Pasó a la nota de mesa',
      noteTableFull:
        'No se pudo pasar a la nota de mesa (máximo 500 caracteres). Intenta otra vez.',
      noteDropped: (count: number) => `Nota llena · se quitaron ${count} caracteres`,
      // #1883 (proposed, recommended default, waiter loop r62): "Porción de niño" is a note only;
      // the price does not change.
      quickNotes: [
        'Sin cebolla',
        'Sin cilantro',
        'Sin salsa',
        'Bien dorado',
        'Empacar',
        'Porción de niño',
      ],
      // DECISION (proposed, 2026-12-19, #1173; design 08 section 5.2): the two buttons under a
      // dish's face, the sheets they open, and the notice after an extra.
      extrasButton: '+ Extras',
      noteButton: 'Nota',
      extrasTitle: 'Extras',
      // DECISION (proposed, recommended default, 2026-12-20, #1222; design 08 section 5.2): before
      // an extra is picked the button says what a tap on one does, and a line under the extras
      // says that more can follow; it replaces "Elige un extra".
      pickExtra: 'Toca un extra para agregarlo',
      // DECISION (proposed, recommended default, 2026-12-21, #1306): the hint no longer names a
      // button that does not exist yet ("Otro extra" appears in the notice after the first extra).
      extrasHint: 'Cada extra se agrega al momento; después puedes sumar otro.',
      writeNote: 'Escribe una nota',
      // DECISION (proposed, recommended default, blind loop r165, TM-2317; replaces "¿A cuántos?"
      // of #1865): a note chip on a dish of more than one unit is for all of them at once; the
      // notice after the add says so and offers "Solo 2 · Solo 1" to narrow it.
      noteForAll: (quick: string, units: number) => `${quick} en ${String(units)}`,
      noteOnly: (count: number) => `Solo ${String(count)}`,
      anotherExtra: 'Otro extra',
      // DECISION (proposed, recommended default, 2026-12-20, #1174; design 08 section 5.2): the
      // notice after a face tap, with the way to take that one off for 5 s.
      addedOne: (name: string) => `1 × ${name} en el pedido`,
      // DECISION (proposed, recommended default, waiter loop r34, #1737): after a split by dish
      // the notice names the check the dish went on, first, since the notice is one row and a
      // long dish name is cut at its end: "Cuenta 2 · 1 × Cerveza Corona".
      addedOneIn: (name: string, check: string) => `${check} · 1 × ${name}`,
      undo: 'Deshacer',
      addedWith: (name: string, extras: readonly string[]) =>
        `${name} + ${extras.join(' + ')} en el pedido`,
      addedWithIn: (name: string, extras: readonly string[], check: string) =>
        `${check} · ${name} + ${extras.join(' + ')}`,
      quantity: 'Cantidad',
      less: 'Menos',
      more: 'Más',
      // DECISION (proposed, recommended default, waiter loop r70, #1905): the "−" beside an option
      // taken in a group of several ("elige 2") takes one of it off.
      oneLess: (name: string) => `Uno menos de ${name}`,
      add: 'Agregar',
      save: 'Guardar',
      estimate: (amount: string) => `Aprox. ${amount}`,
      remove: 'Quitar del pedido',
      // DECISION (proposed, 2026-12-14, #720): weight, open price and seat on the dish sheet.
      weight: 'Peso en kilos',
      weightPlaceholder: 'Ej. 0.350',
      perKilo: (amount: string) => `${amount} por kilo`,
      // DECISION (proposed, 2026-12-14, #750): what the sheet says under an open price below the
      // dish's floor.
      priceTooLowAt: (minimum: string) => `El precio mínimo de este platillo es ${minimum}.`,
      // DECISION (proposed, 2026-12-14, #750): under the floor, a manager may allow the price
      // with their PIN: what the sheet says, the button, and the pad's lines.
      priceNeedsManager: (minimum: string) =>
        `El precio mínimo de este platillo es ${minimum}. Un gerente puede autorizar un precio menor con su PIN.`,
      // DECISION (proposed, 2026-12-14, #796): the sheet checks what the line charges and the
      // price net of money-off options, as the server does, and says when no manager can allow.
      chargeTooLow: (minimum: string) =>
        `Con sus opciones, este platillo cobraría menos de ${minimum}.`,
      netNeedsManager: (minimum: string) =>
        `Con las opciones, el precio queda bajo el mínimo de este platillo (${minimum}). Un gerente puede autorizarlo con su PIN.`,
      priceNoApprover: (minimum: string) =>
        `El precio mínimo de este platillo es ${minimum}. En esta tablet no hay un gerente con PIN que pueda autorizar uno menor.`,
      askManager: 'Pedir PIN de gerente',
      // DECISION (proposed, recommended default "platillo-libre", waiter loop r78, #1930): the
      // sheet of a dish that is not on the menu, and its marker on the ticket, the kitchen's
      // screen and the paper.
      offMenuTag: 'Fuera de menú',
      offMenuSubtitle: 'Un platillo que no está en el menú',
      offMenuName: 'Nombre del platillo',
      offMenuNamePlaceholder: 'Ej. Quesadillas de flor',
      offMenuStation: 'Se prepara en',
      offMenuNeedsManager: (limit: string) => `Más de ${limit}: lo autoriza un gerente con su PIN.`,
      offMenuNoApprover: (limit: string) =>
        `Más de ${limit}: en esta tablet no hay un gerente con PIN que pueda autorizarlo.`,
      approvalWho: 'Gerente que autoriza',
      approvalChoose: 'Elige quién autoriza para escribir el PIN.',
      approvalTypePin: (name: string) => pinAsk(name, 'para autorizar este precio'),
      // DECISION (proposed, recommended default, TM-2117, waiter loop r120): Cambiar on a dish
      // with a discount says so at the top; a new price asks a manager's PIN in the same sheet.
      discountKept: (what: string, reason: string) => `Tiene ${what} de descuento (${reason})`,
      courtesyKept: (reason: string) => `Es cortesía (${reason})`,
      courtesyUnitsKept: (count: number, reason: string) =>
        `Tiene ${count === 1 ? '1 cortesía' : `${String(count)} cortesías`} (${reason})`,
      discountTypePin: (name: string) =>
        pinAsk(name, 'para mantener el descuento con el nuevo precio'),
      discountNoApprover:
        'Con el nuevo precio, un gerente debe autorizar otra vez el descuento y en esta tablet no hay un gerente con PIN. Quita el descuento o deja el artículo como estaba.',
      discountOverPrice: (amount: string) =>
        `El descuento de ${amount} es mayor que el nuevo precio. Quita el descuento antes de cambiar el artículo.`,
      price: 'Precio',
      priceKilo: 'Precio por kilo',
      pricePlaceholder: 'Ej. 125.50',
      seat: 'Asiento',
      noSeat: 'Sin asiento',
      seatN: (n: number) => `Asiento ${n}`,
      seatSpoken: (n: number) => `Asiento ${n}`,
      moreSeats: 'Otro asiento',
      // DECISION (proposed, recommended default, #1201, design 08 section 5.2): the seat strip
      // "Mesa · 1 · 2 · 3 · 4" above the order's lines, only when the location turned seats on.
      // The seat tapped is the seat of every dish added after it; "Mesa" is no seat (the whole
      // table). Text: "Asiento", "Mesa", "Toda la mesa", "Otro asiento".
      seatStripLabel: 'Asiento',
      seatStripTable: 'Mesa',
      seatStripTableSpoken: 'Toda la mesa, sin asiento',
    },
    ticket: {
      label: 'Pedido',
      emptyTitle: 'El pedido está vacío',
      emptyBody: 'Toca un platillo del menú para agregarlo.',
      pieces: (n: number) => (n === 1 ? '1 artículo' : `${n} artículos`),
      added: (qty: number, name: string) => `${qty} × ${name} en el pedido`,
      // DECISION (proposed, recommended default, waiter loop r123, 2026-12-29, TM-2129): a dish
      // whose price changed while lines of it were unsent; one sentence per dish.
      priceUpdated: (name: string, price: number, lines: number) =>
        `${name} ahora cuesta ${formatCentavos(price)}. ${
          lines === 1
            ? 'Se actualizó 1 línea sin enviar.'
            : `Se actualizaron ${String(lines)} líneas sin enviar.`
        }`,
      // #1737: after a split by dish, the check the dish went on ("en la Cuenta 2").
      addedIn: (qty: number, name: string, where: string) => `${qty} × ${name} ${where}`,
      // DECISION (proposed, 2026-12-14, #720): what a screen reader hears after a weighed dish.
      addedKilos: (kilos: string, name: string) => `${kilos} de ${name} en el pedido`,
      oneLess: (name: string) => `Quitar uno de ${name}`,
      oneMore: (name: string) => `Agregar uno de ${name}`,
      edit: 'Cambiar',
      editSpoken: (name: string) => `Cambiar ${name}`,
      remove: (name: string) => `Quitar ${name}`,
      taxIncluded: 'IVA incluido',
      times: '×',
      // DECISION (proposed, 2026-12-13): the send button and what the waiter reads after it.
      send: (n: number) => `Enviar (${n})`,
      sending: 'Enviando…',
      // DECISION (proposed, recommended default, 2026-12-23, D11; design 5.3, 9): while a ticket
      // is at the printer the Enviar button names the station, "Imprimiendo en Cocina…".
      printingAt: (station: string) => `Imprimiendo en ${station}…`,
      allSent: 'Todo enviado',
      // DECISION (proposed, recommended default, blind loop r161, TM-2303): the order panel when
      // the total changed after the bill was shown or printed, with one tap to show it again.
      billStale: (shown: string, now: string) => `La cuenta de ${shown} ya no vale: ahora ${now}`,
      billReshow: 'Enseñar de nuevo',
      sentAt: (time: string) => `Enviado ${time}`,
      // DECISION (proposed, recommended default "pasar-a-estacion", waiter loop r47, 2026-12-27,
      // #1811): a sent dish the kitchen moved to another station says where it is now.
      movedTo: (station: string) => ` · En ${station}`,
      // DECISION (proposed, recommended default, waiter loop r73, #1916): a sent line the
      // kitchen marked done says so on the order, a green chip beside "Enviado".
      lineReady: 'Listo para llevar',
      // DECISION (proposed, recommended default, waiter loop r80, #1935): a round says who rang it,
      // by first name ("Ronda de 14:51 · Ana · 2 artículos"); when one round holds the dishes of
      // two people, each dish says whose it is ("Enviado 14:51 · Beto").
      sentBy: (time: string, who: string) => `Enviado ${time} · ${who}`,
      // DECISION (proposed, recommended default, 2026-12-20, #1241; design 08 section 5.2): the
      // button on each sent round and what the waiter reads after it.
      repeatButton: 'Repetir',
      repeatSpoken: (time: string) => `Repetir la ronda de ${time}`,
      roundOf: (time: string) => `Ronda de ${time}`,
      // DECISION (proposed, recommended default, waiter loop r14, #1621): after two tables are
      // joined, each round and each dish says where it came from: "Ronda de 09:58 · de Mesa 2",
      // "De Mesa 2" under the dish; what was asked for after the join is "Compartido" (a round of
      // it "compartida"). A bill this tablet does not hold reads "otra mesa".
      origin: {
        dish: (table: string | null) => (table === null ? 'De otra mesa' : `De Mesa ${table}`),
        round: (table: string | null) => (table === null ? 'de otra mesa' : `de Mesa ${table}`),
        shared: 'Compartido',
        sharedRound: 'compartida',
      },
      // DECISION (proposed, recommended default, 2026-12-21, #1261): with two sends or more every
      // round has its header, with how many dishes it holds (two sends in one minute read the
      // same time); the button in the head says it is the last one.
      repeatLastButton: 'Repetir última',
      repeatLastSpoken: (time: string, count: number) =>
        `Repetir última ronda, de las ${time}, ${count === 1 ? '1 artículo' : `${String(count)} artículos`}`,
      roundSpoken: (time: string, count: number) =>
        `Repetir la ronda de ${time}, ${count === 1 ? '1 artículo' : `${String(count)} artículos`}`,
      // DECISION (proposed, recommended default, 2027-01-01, TM-2272): the ⋯ of a round's header.
      roundMoreSpoken: (time: string) => `Más opciones de la ronda de ${time}`,
      repeat: {
        done: (n: number) => (n === 1 ? 'Se repitió 1' : `Se repitieron ${n}`),
        none: 'No se repitió nada',
        sold_out: (names: string, n: number) =>
          n === 1 ? `${names} está agotado` : `${names} están agotados`,
        gone: (names: string, n: number) =>
          n === 1 ? `${names} ya no está en el menú` : `${names} ya no están en el menú`,
        other: (names: string, n: number) =>
          n === 1 ? `${names} no se pudo repetir` : `${names} no se pudieron repetir`,
      },
      // DECISION (proposed, 2026-12-20, #1144): on the phone the ticket is a bar (what waits to
      // go, the total) that opens the order as a sheet, and a close button on the sheet.
      barUnsent: (n: number) => `${n} sin enviar`,
      // DECISION (proposed, recommended default, #1626): the phone's bar counts a sold-out dish
      // apart ("1 agotado"), never as waiting to go.
      barSoldOut: (n: number) => (n === 1 ? '1 agotado' : `${n} agotados`),
      // DECISION (proposed, 2026-12-22, #1306): an empty order's bar on a phone says "Pedido vacío"
      // and shows $0.00; recommended default.
      barEmpty: 'Pedido vacío',
      seeOrder: (what: string, total: string) => `Ver pedido: ${what}, ${total}`,
      closeOrder: 'Cerrar pedido',
      // DECISION (proposed, 2026-12-13, #174): the button that prints the bill before payment
      // and what the waiter reads after it. The check stays open either way.
      bill: 'Cuenta',
      billing: 'Imprimiendo…',
      billPrinted: 'Cuenta impresa.',
      // DECISION (ERMO decided 2026-12-19, #1131): Cuenta always opens the bill on screen so the
      // waiter can turn the tablet to the guest; it prints too when a printer is there.
      billSheetTitle: 'Cuenta',
      billSheetCheck: (seq: number) => `Cuenta ${seq}`,
      // DECISION (proposed, 2026-12-20, #1148): the screen says what the paper bill says: the
      // table's total on one part of an equal split, and what another check's payment covers.
      billTableTotal: 'Total de la mesa',
      // DECISION (proposed, recommended default, #1289): on a check split by seat, the row with
      // its part of the dishes with no seat, named like a dish (#1429): "Tacos de bistec
      // (compartido entre 3)".
      billShared: (names: string, checks: number) => `${names} (compartido entre ${checks})`,
      billPaid: 'Pagado',
      billCredit: 'Abonado en otra cuenta',
      billDue: 'Por pagar',
      billTotal: 'Total',
      billSubtotal: 'Subtotal',
      billTax: 'IVA',
      billDiscount: 'Descuento',
      billTips: 'Propina sugerida',
      billTipLine: (percent: string, amount: string) => `${percent}: ${amount}`,
      billClose: 'Listo',
      billPrintAgain: 'Imprimir otra vez',
      billNotPrinted: (why: string) =>
        `No se imprimió la cuenta: ${why} Enséñasela en la pantalla.`,
      billFailed: (why: string) =>
        `No salió la cuenta: ${why} El pedido sigue abierto. Revisa la impresora y toca Cuenta otra vez.`,
      // DECISION (proposed, 2026-12-13, #168): the words of a void of a sent dish. "Anular" is
      // the button; the waiter says why and whether it was made, a manager types their PIN.
      voidButton: 'Anular',
      void: (name: string) => `Anular ${name}`,
      voided: 'Anulados',
      voidedMark: 'Anulado',
      // DECISION (proposed, 2026-12-23, #1430): voided dishes wait behind one line, and the
      // reprints behind one "Reimprimir" button, so the order's lines keep the room.
      voidedCount: (n: number) => (n === 1 ? '1 anulado' : `${String(n)} anulados`),
      reprintMenu: 'Reimprimir',
      aManager: 'un gerente',
      // DECISION (proposed, 2026-12-20, #1216): a void by someone who may void names only them.
      voidedBy: (by: string, allowed: string, time: string) =>
        allowed === '' ? `${time} · Anuló ${by}` : `${time} · Anuló ${by} · Autorizó ${allowed}`,
      // DECISION (proposed, recommended default "anulacion-rapida", 2026-12-29, #2049): the trail
      // of a void the sender made within 90 s with no PIN.
      voidedByQuick: (by: string, time: string) =>
        `${time} · Anuló ${by} · sin PIN (menos de 90 s)`,
      // #2049: the row's fourth button for 90 s; "Cambiar" keeps the four on one phone row (the
      // full words are its accessible name).
      swapQuick: 'Cambiar',
      swapQuickLine: (name: string) => `Cambiar ${name} por otro`,
      voidedWhy: (reason: string, prepared: boolean) =>
        prepared ? `${reason} · Ya estaba preparado (merma)` : `${reason} · No se preparó`,
      // DECISION (proposed, 2026-12-16, #166): the copy of a kitchen ticket (design 5.8). With
      // more than one station the button names it. The copy prints REIMPRESIÓN at the station.
      reprint: 'Reimprimir comanda',
      reprintStation: (station: string) => `Reimprimir comanda · ${station}`,
      reprinted: (station: string) => `Copia de la comanda de ${station} impresa.`,
      reprintFailed: (station: string, why: string) =>
        `No salió la copia de la comanda de ${station}: ${why} Revisa la impresora y toca Reimprimir comanda otra vez.`,
      // DECISION (proposed, recommended default, 2026-12-26, TM-1568): a reprint, a cancellation
      // copy or the bill tapped with no network at all says the internet is out (yellow, as the
      // "Sin internet" chip), never "Revisa la impresora": the printer is out of reach for it.
      reprintOffline: (station: string) =>
        `Sin internet: no salió la copia de la comanda de ${station}. Avísale a ${station.toLowerCase()} a mano y toca Reimprimir comanda cuando vuelva.`,
      voidOffline: (station: string) =>
        `Sin internet: no salió la cancelación en ${station}. Avísale a ${station.toLowerCase()} a mano y toca Reimprimir cancelación cuando vuelva.`,
      billOffline:
        'Sin internet: no se imprimió la cuenta. Enséñasela en la pantalla o toca Imprimir otra vez cuando vuelva.',
      // DECISION (proposed, 2026-12-16, #1036): the cancellation ticket of a void at its station
      // (CANCELACIÓN, the dish, who, the note) and its copy.
      reprintVoid: 'Reimprimir cancelación',
      reprintVoidStation: (station: string) => `Reimprimir cancelación · ${station}`,
      reprintedVoid: (station: string) => `Copia de la cancelación de ${station} impresa.`,
      voidTicketFailed: (station: string, why: string) =>
        `No salió la cancelación en ${station}: ${why} Avisa a cocina y toca Reimprimir cancelación.`,
      // DECISION (proposed, 2026-12-16, #168): the note typed on a void, under its trail.
      voidedNote: (note: string) => `Nota: ${note}`,
      sentTo: (stations: string) => `Enviado a ${stations}.`,
      // DECISION (proposed, recommended default, 2026-12-20, #1259): "Enviar" tapped while the
      // tablet joined this bill into the table's older one sends nothing; the screen is on the
      // bill that stays, with this note, so the waiter checks it and taps Enviar again.
      joinedBeforeSend:
        'Esta cuenta se unió con la otra de la mesa. Revisa y toca Enviar otra vez.',
      // DECISION (proposed, 2026-12-16, #1038; design 5.3): after "Enviar" the waiter is back on
      // Mesas, a toast says where it went for 5 s with a way back to the table.
      sentToast: (table: string, stations: string) => `${table}: enviado a ${stations}`,
      // DECISION (proposed, recommended default, 2026-12-27, #1854 "cerrar-en-cero", waiter loop
      // r58): a bill its discounts or courtesies leave at $0.00 (a staff meal) closes with one
      // tap in Cobrar's place, no payment; back on Mesas a toast says it closed and why.
      closeAtZero: (amount: string) => `Cerrar cuenta · ${amount}`,
      closedAtZeroToast: (table: string, reason: string | null) =>
        reason === null
          ? `${table}: cuenta cerrada sin cobro.`
          : `${table}: cuenta cerrada sin cobro. Quedó como ${reason}.`,
      // DECISION (proposed, 2026-12-18, #1070): when a ticket came out at another printer the toast
      // names it, so the waiter knows where to pick it up. Alone: "Mesa 7: la comanda de Cocina
      // salió en Impresora Barra"; after the usual "enviado a ..." it adds `rerouted` below.
      sentToastRerouted: (table: string, station: string, printer: string) =>
        `${table}: la comanda de ${station} salió en ${printer}`,
      backToTable: 'Volver a la mesa',
      // DECISION (proposed, 2026-12-16, #1038; design 5.3): a circle holds a dish back from the
      // send, and the button says how many stay. #1714 (proposed, recommended default
      // "en-espera"): the hold is kept with the order, so the button says it in the hold's word.
      sendSome: (sending: number, staying: number) => `Enviar (${sending}) · ${staying} en espera`,
      // #1714: with only dishes "En espera" left, the button sends them (2 taps from Mesas).
      sendWaiting: (n: number) => `Enviar en espera (${n})`,
      // #1714: the chip of a held dish.
      waitingChip: 'En espera',
      // #1714: Enviar tapped just after the last dish to go was put "En espera": nothing goes,
      // the button now reads "Enviar en espera" and the waiter taps it if that is what she meant.
      allWaiting: 'Todo quedó en espera: no se envió nada.',
      // #1714: "Enviar en espera" tapped just after a dish was let go sends that one; the note
      // after "Enviado a Cocina." says the held ones are still waiting.
      stillWaiting: (n: number) =>
        n === 1 ? '1 platillo sigue en espera.' : `${n} platillos siguen en espera.`,
      // DECISION (proposed, recommended default (waiter loop r15, design addition), #1623): an
      // unsent dish that ran out wears a red chip, waits by itself (Enviar leaves it out), and
      // "Cambiar" opens the menu to swap it.
      soldOutChip: 'Agotado',
      soldOutHint: (n: number) =>
        n === 1
          ? '1 platillo agotado: quítalo o cámbialo'
          : `${n} platillos agotados: quítalos o cámbialos`,
      soldOutNotSent: (n: number) =>
        n === 1 ? '1 platillo agotado no se envió' : `${n} platillos agotados no se enviaron`,
      swap: 'Cambiar',
      swapSpoken: (name: string) => `Cambiar ${name} por otro platillo`,
      swapPick: (name: string) => `Toca el platillo que sustituye a ${name}`,
      swapCancel: 'Cancelar',
      // DECISION (proposed, recommended default "avisar-meseros", waiter loop r68, #1903): a dish
      // already sent that ran out before the kitchen finished it reads this on its line, with
      // "Cambiar" (the menu opens; the dish tapped is added and the old one asks to be voided)
      // and "Quitar" (the void sheet with "Se acabó" and "No, no se preparó" already chosen; a
      // manager's PIN unless the person may void).
      soldOutSent: 'Agotado: ofrece otra cosa',
      dropSent: 'Quitar',
      dropSentSpoken: (name: string) => `Quitar ${name} de la cuenta`,
      // DECISION (proposed, recommended default, #1626): a dish nobody sent that ran out is never
      // charged. Cobrar and Cuenta ask (a counter order too) and say it comes off the bill;
      // whichever answer is tapped takes it off first. With nothing else unsent the one answer is
      // "Quitar y cobrar" / "Quitar y ver cuenta".
      soldOutUnsentTitle: (n: number) =>
        n === 1 ? 'Hay 1 platillo agotado sin enviar' : `Hay ${n} platillos agotados sin enviar`,
      soldOutOffBill: (n: number) =>
        n === 1
          ? '1 platillo agotado no se envió: se quita de la cuenta'
          : `${n} platillos agotados no se enviaron: se quitan de la cuenta`,
      paySoldOutDrop: 'Quitar y cobrar',
      billSoldOutDrop: 'Quitar y ver cuenta',
      // DECISION (proposed, recommended default, 2026-12-24, TM-1451): the box at the left of an
      // unsent dish is named by what ticking it does and says its state in a word under it:
      // "Enviar" (ticked, goes now) / "Espera" (unticked, stays). Its name no longer flips.
      sendLine: (name: string) => `Enviar ${name}`,
      holdWordSend: 'Enviar',
      holdWordWait: 'Espera',
      // DECISION (proposed, recommended default, 2026-12-24, TM-1451): a second line on the Enviar
      // button names the stations the send goes to, and the station with no printer here before
      // the tap (a button line, so no screen gets taller). Text: "a Barra y Cocina",
      // "Barra sin impresora" (some), "Sin impresora: Barra y Cocina" (all).
      sendTo: (stations: string) => `a ${stations}`,
      sendNoPrinter: (stations: string) => `${stations} sin impresora`,
      sendNoPrinterAll: (stations: string) => `Sin impresora: ${stations}`,
      // DECISION (proposed, 2026-12-16, #1038; design 5.3 and 10): leaving with dishes unsent.
      leaveUnsent: (n: number) =>
        n === 1 ? 'Hay 1 platillo sin enviar' : `Hay ${n} platillos sin enviar`,
      leaveSend: 'Enviar',
      leaveKeep: 'Dejar sin enviar',
      // DECISION (proposed, 2026-12-20, #1194): Cobrar with dishes unsent asks once; the title
      // is `leaveUnsent`.
      payUnsentSend: 'Enviar y cobrar',
      payUnsentKeep: 'Cobrar sin enviar',
      // DECISION (proposed, recommended default, waiter loop r134, #2170): with dishes "En espera"
      // Cobrar and Cuenta name them and what they add to the bill, and offer "Enviar y cobrar"
      // (sends them now) or "Quitar y cobrar" (takes them off); never "Cobrar sin enviar". Other
      // unsent dishes are said under the title: "Quitar" leaves them on the bill.
      heldUnsentTitle: (n: number, amount: string) =>
        n === 1
          ? `Hay 1 platillo en espera · ${amount}`
          : `Hay ${n} platillos en espera · ${amount}`,
      heldOthersUnsent: (n: number) =>
        n === 1
          ? 'Y 1 platillo sin enviar: ese no se quita'
          : `Y ${n} platillos sin enviar: esos no se quitan`,
      // A held dish on a part already paid cannot come off: only "Enviar y cobrar".
      heldPaid: 'Ya se pagó en parte: no se puede quitar',
      payHeldDrop: 'Quitar y cobrar',
      billHeldDrop: 'Quitar y ver cuenta',
      // DECISION (proposed, 2026-12-20, #1214): Cuenta with dishes unsent asks the same way, and
      // the bill on screen marks each unsent dish.
      billUnsentSend: 'Enviar y ver cuenta',
      billUnsentKeep: 'Ver cuenta sin enviar',
      billRowUnsent: 'sin enviar',
      // DECISION (proposed, 2026-12-16, #1038; design 5.3 and 10): a ticket that may have come out.
      printUnsure: (station: string) =>
        `¿Salió la comanda de ${station}? No sabemos si se imprimió.`,
      // DECISION (proposed, 2026-12-17, #1038): the same question after it was sent to another
      // printer names that printer; "Reimprimir" prints there.
      printUnsureAt: (station: string, printer: string) =>
        `¿Salió la comanda de ${station} en ${printer}? No sabemos si se imprimió.`,
      printUnsureYes: 'Sí, salió',
      printUnsureAgain: 'Reimprimir',
      // DECISION (proposed, 2026-12-17, #1038): when a ticket did not come out, one tap sends it to
      // another printer of the location, under the red note.
      rerouteTo: (station: string, printer: string) =>
        `Enviar la comanda de ${station} a ${printer}`,
      rerouted: (station: string, printer: string) =>
        `La comanda de ${station} salió en ${printer}.`,
      // DECISION (ERMO decided 2026-12-19, #1130): with no working printer Enviar still sends; the
      // banner says no ticket came out so the waiter tells the kitchen herself.
      // DECISION (proposed, recommended default, 2026-12-24, TM-1451): the tail names the station
      // whose ticket did not come out ("avísale a barra a mano"), never always "cocina".
      unprinted: (station: string, why: string) =>
        `No se imprimió la comanda de ${station}: ${why} Quedó como enviada; avísale a ${station.toLowerCase()} a mano.`,
      // #1129: with several stations the note is one short entry per station (title + its own
      // "Reimprimir"), and the shared tail once under them.
      unprintedTitle: (station: string) => `No se imprimió la comanda de ${station}`,
      // DECISION (proposed, recommended default, supervisor, 2026-12-28, TM-1968): on a tablet,
      // two stations or more that did not print are one row with one "Reimprimir" for all.
      unprintedAll: (stations: string) => `No se imprimió: ${stations}`,
      unprintedTail: (stations: string) => `Quedó enviada; avísale a ${stations} a mano.`,
      // DECISION (proposed, recommended default, 2026-12-24, TM-1451): on a phone's collapsed bar
      // the entries are only station chips, so the bar's left label says what happened (the
      // dishes went, no ticket came out) in place of "2 artículos"; no extra row.
      unprintedBrief: 'Enviado, no se imprimió',
      // DECISION (proposed, recommended default, 2026-12-25, TM-1563): Enviar with no internet
      // says first that the order is kept on this device and goes up by itself (D29's words),
      // never that the printer failed for want of a connection; a printer fault of its own is
      // still said, apart. The phone's bar says it in short.
      offlineSaved:
        'Sin internet: el pedido quedó guardado en este equipo y se sube solo cuando vuelva.',
      offlineBrief: 'Guardado, sin internet',
      // DECISION (proposed, recommended default, waiter loop r66, TM-1895): the foot of an order
      // that only this tablet holds, in place of "Todo enviado" (the bar says offlineBrief).
      offlineFoot: 'Se enviará al volver el internet',
      offlineTail: (stations: string) =>
        `Avísale a ${stations} a mano mientras vuelve el internet.`,
      sendFailedTitle: (station: string) => `No salió el ticket de ${station}`,
      sendFailedTail:
        'Esos artículos siguen sin enviar. Revisa la impresora y toca Enviar otra vez.',
      reprintCopy: 'Reimprimir',
      sendFailed: (station: string, why: string) =>
        `No salió el ticket de ${station}: ${why} Esos artículos siguen sin enviar. Revisa la impresora y toca Enviar otra vez.`,
      printFailure: {
        offline: 'la impresora no responde.',
        paper_out: 'se acabó el papel.',
        cover_open: 'la tapa de la impresora está abierta.',
        timeout: 'la impresora tardó demasiado.',
        // TM-1451: said on a phone too, so it names no device.
        no_printer: 'aquí no hay una impresora conectada.',
      } as Readonly<Record<string, string>>,
    },
    // DECISION (proposed, 2026-12-14, #172): splitting the bill. "Dividir cuenta" opens a sheet
    // with two ways, "En partes iguales" (2 to 20, the first parts take the extra centavos) and
    // "Por platillo" (each dish on one check; every check needs a dish). Each check prints and
    // is paid on its own. Once any payment exists the split is fixed.
    split: {
      button: 'Dividir cuenta',
      change: 'Cambiar división',
      // #1054: the split is fixed once a payment exists; the button only shows it.
      view: 'Ver división',
      title: 'Dividir cuenta',
      subtitle: 'Cada cuenta se imprime y se cobra por separado.',
      list: 'Cuentas',
      equal: 'En partes iguales',
      byItem: 'Por platillo',
      // DECISION (proposed, recommended default, #1201, design 08 section 5.5): "Por asiento", 1
      // tap, one check per seat in use, shown only when the location turned seats on. A dish with
      // no seat is shared evenly by all the checks (#1289, contract 0.75.0 `by_seat`, the extra
      // centavo to the first check), so the split is still 1 tap. Text: "Por asiento",
      // "2 asientos", "2 asientos · lo sin asiento se reparte".
      bySeat: 'Por asiento',
      bySeatCount: (count: number) => `${count} asientos`,
      bySeatShared: (count: number) => `${count} asientos · lo sin asiento se reparte`,
      // DECISION (proposed, recommended default, waiter loop r14, #1621): after a join, "Por mesa
      // de origen", 1 tap: one check per table the dishes came from, named "Mesa 2" on the strip
      // and in Cobrar. Text: "Por mesa de origen", "Mesa 1 · Mesa 2".
      byOrigin: 'Por mesa de origen',
      byOriginTables: (names: string) => names,
      // DECISION (proposed, recommended default, #1625): what was asked for after the join is
      // shared by every table's check in equal parts (TM-1618's shared dish). Text: "Mesa 1 ·
      // Mesa 2 · lo compartido se divide entre las mesas".
      byOriginShared: (names: string) => `${names} · lo compartido se divide entre las mesas`,
      originName: (table: string | null) => (table === null ? 'Otra mesa' : `Mesa ${table}`),
      mode: 'Cómo dividir',
      // DECISION (proposed, recommended default "entre-mitad", waiter loop r91, TM-1974): the
      // split sheet says "Entre 2" like the payment sheet, and the 2-part chip says "Entre 2
      // (mitad)" so "mitad" is findable. Was "Partes" and "2 partes".
      parts: 'Entre',
      // #1165 (proposed): tapping a number splits at once (design 5.5); "Otro" opens the stepper.
      partsChip: (count: number) => (count === 2 ? 'Entre 2 (mitad)' : `Entre ${count}`),
      partsChipText: (count: number) => (count === 2 ? '2 (mitad)' : String(count)),
      other: 'Otro',
      fewer: 'Una parte menos',
      more: 'Una parte más',
      addCheck: 'Agregar cuenta',
      // DECISION (proposed, 2026-12-21, #1321): a split by seat names its checks "Asiento 1",
      // "Asiento 3" (the seat of its dishes), on the strip, in Cobrar and on the printed note.
      seatName: (seat: number) => `Asiento ${seat}`,
      seatPrinted: (name: string) => `Cuenta del ${name.toLowerCase()} impresa.`,
      // TM-2333: the word a narrow strip leaves out, keeping the number ("1", "2"): see ChecksStrip.
      checkWord: 'Cuenta',
      checkOf: (seq: number, count: number) => `Cuenta ${seq} de ${count}`,
      partOf: (part: number, parts: number) => `Parte ${part} de ${parts}`,
      // #1054: one check left in the split (another one was dropped): no "de 1".
      checkAlone: (seq: number) => `Cuenta ${seq}`,
      // #838: a check another tablet's split dropped while a payment or a dish was on it.
      leftover: (paid: string | null, owed: string | null) =>
        [
          'Cuenta anterior',
          ...(paid === null ? [] : [`cobrado ${paid}`]),
          ...(owed === null ? [] : [`por cobrar ${owed}`]),
          'el gerente lo revisa',
        ].join(' · '),
      pickCheck: (name: string) => `Cuenta de ${name}`,
      // DECISION (proposed, recommended default, waiter loop r13, #1618): in "Por platillo" a dish
      // can be shared by two or more checks in equal parts, as Toast does: "Compartir" on its row,
      // then a tap on each check that shares it. Each check pays "½ Guacamole"; the first check
      // takes the leftover centavo. Text: "Compartir", "½ en cada cuenta",
      // "Toca otra cuenta para compartir el platillo.".
      share: 'Compartir',
      shareDish: (name: string) => `Compartir ${name}`,
      shareChecks: (name: string) => `Cuentas que comparten ${name}`,
      sharedIn: (parts: number) => `${shareFraction(parts)} en cada cuenta`,
      shareOne: 'Toca otra cuenta para compartir el platillo.',
      // DECISION (proposed, recommended default, waiter loop r34, #1737, design addition to 5.5):
      // after a split by dish a tap on a check of the Cuentas strip makes it the current one (lit)
      // and the next dishes go there; each line names its check; "Pasar a Cuenta 2" on a line
      // moves it. Text: "Pasar a Cuenta 2", "Cuenta 2 · 1 × …" (heard: "en la Cuenta 2", "en la
      // cuenta de Asiento 6"),
      // "Cerveza Corona pasó a la Cuenta 2.".
      moveTo: (name: string) => `Pasar a ${name}`,
      inCheck: (name: string) =>
        name.startsWith('Cuenta ') ? `en la ${name}` : `en la cuenta de ${name}`,
      moved: (dish: string, name: string) =>
        name.startsWith('Cuenta ')
          ? `${dish} pasó a la ${name}.`
          : `${dish} pasó a la cuenta de ${name}.`,
      confirm: 'Dividir',
      saving: 'Guardando…',
      single: 'Volver a una cuenta',
      // DECISION (proposed, recommended default, waiter loop r26, #1695): what stays fixed after a
      // payment, and the way on: the checks not paid yet split equally from Cobrar.
      locked:
        'Ya hay un cobro en esta mesa: lo cobrado se queda como está. Para repartir lo que falta en partes iguales, abre Cobrar y toca «Juntar cuentas».',
      // DECISION (proposed, recommended default, waiter loop r103, #2018, design addition to 5.5):
      // after a cobro "Dividir" still regroups what is not paid ("Por platillo" only); the paid
      // check and its dishes stay. A dish with no seat ("Mesa", or "Al centro" on the strip) is
      // shared by the checks with no cobro. Text: "Lo ya cobrado se queda como está: reparte lo
      // que falta entre las cuentas sin cobro.", "Cuenta 1 · ya cobrada", "Al centro", "Entre 4
      // cuentas".
      afterPay:
        'Lo ya cobrado se queda como está: reparte lo que falta entre las cuentas sin cobro.',
      paidRow: (seq: number) => `Cuenta ${seq} · ya cobrada`,
      owingCheck: (seq: number) =>
        `La Cuenta ${seq} tiene un cobro a medias: termina de cobrarla y luego cambia la división.`,
      seatShared:
        'Hay platillos sin asiento repartidos también en la cuenta ya cobrada, así que la división se queda como está. Para repartir lo que falta en partes iguales, abre Cobrar y toca «Juntar cuentas».',
      center: 'Al centro',
      centerSpoken: 'Al centro: lo que agregues se reparte entre las cuentas sin cobro',
      sharedAmong: (parts: number) => `Entre ${parts} cuentas`,
      emptyCheck: (seq: number) => `La cuenta ${seq} no tiene ningún platillo.`,
      paid: 'Pagada',
      open: 'Por cobrar',
      // #1058 (proposed): a check that another check's payment covers in part or in full.
      owed: (amount: string) => `Por cobrar ${amount}`,
      covered: 'Cubierta',
      print: 'Imprimir',
      printing: 'Imprimiendo…',
      billPrinted: (seq: number) => `Cuenta ${seq} impresa.`,
      split: (count: number) => `Cuenta dividida en ${count}.`,
      joined: 'Cuenta de nuevo en una sola.',
      refusals: {
        split_locked:
          'Ya hay un cobro en esta mesa: lo cobrado se queda como está. Para repartir lo que falta en partes iguales, abre Cobrar y toca «Juntar cuentas».',
        invalid_parts: 'Elige de 2 a 20 partes.',
        nothing_to_split: 'Agrega un platillo antes de dividir la cuenta.',
        empty_check: 'Cada cuenta necesita al menos un platillo.',
        line_without_check: 'Elige la cuenta de cada platillo.',
        // #2018: after a cobro, what stays as it is.
        regroup_line_paid: 'Ese platillo ya se cobró, así que se queda en su cuenta.',
        regroup_check_paid: 'Esa cuenta ya se cobró: no se le pueden pasar platillos.',
        regroup_drops_paid: 'Una cuenta que ya tiene un cobro no se puede quitar.',
        regroup_paid_moved: 'Ese cambio movería lo que ya pagó una cuenta cobrada.',
        regroup_not_split:
          'Ya hay un cobro en esta mesa: lo cobrado se queda como está. Para repartir lo que falta en partes iguales, abre Cobrar y toca «Juntar cuentas».',
        regroup_closed: 'Esta cuenta ya está cerrada.',
      } as Readonly<Record<string, string>>,
    },
    pay: {
      button: 'Cobrar',
      title: 'Cobrar',
      due: (amount: string) => `Por cobrar ${amount}`,
      // TM-1963 (proposed, recommended default, waiter loop r85): sent dishes the kitchen has not
      // marked done; one line on Cobrar, no question.
      kitchenMissing: (n: number) =>
        n === 1
          ? 'Falta 1 platillo por salir de cocina'
          : `Faltan ${String(n)} platillos por salir de cocina`,
      // DECISION (proposed, recommended default, 2026-12-28, #1954 "caja-cerrada", waiter loop
      // r83): cash on a tablet whose own drawer is not open offers the shift right here; with
      // another drawer of the location open the cash still goes through and counts there
      drawerClosedElsewhere: (name: string | null) =>
        name === null
          ? 'Caja cerrada. Si cobras así, el efectivo cuenta en la otra caja abierta.'
          : `Caja cerrada. Si cobras así, el efectivo cuenta en la caja de ${name}.`,
      // with no drawer open anywhere no method can be charged (`no_open_shift`)
      drawerClosedNone: 'Caja cerrada. Abre el turno para cobrar.',
      drawerOpen: 'Abrir turno',
      paid: 'Pagado',
      dueLabel: 'Por cobrar',
      tipLabel: 'Propina',
      check: 'Cuenta',
      checkName: (seq: number) => `Cuenta ${seq}`,
      // #1054: a check another tablet's split dropped that still owes, charged from Cobrar.
      previousCheck: 'Cuenta anterior',
      method: 'Forma de pago',
      cash: 'Efectivo',
      card: 'Tarjeta',
      // DECISION (proposed, 2026-12-14, #173): transfer and other payments; both need a
      // reference so no money is untraceable.
      methodNames: {
        cash: 'Efectivo',
        card: 'Tarjeta',
        transfer: 'Transferencia',
        other: 'Otro',
      } as Readonly<Record<'cash' | 'card' | 'transfer' | 'other', string>>,
      // DECISION (proposed, recommended default (waiter loop r64), 2026-12-28, #1888): an order
      // named for a delivery app opens Cobrar on that app (an "Otro" payment that says the app),
      // with this line in place of "Qué es".
      appPays: 'Lo paga la app. No entra efectivo al cajón.',
      // DECISION (proposed, 2026-12-23, #1399): asked only when two or more terminals are in use.
      terminal: '¿En qué terminal cobraste?',
      referenceLabel: {
        cash: '',
        // Optional since D21 (decided 2026-12-15); the corte lists a card payment with none.
        card: 'Últimos 4 dígitos o código de aprobación (opcional)',
        // #1770 (waiter loop r38 nit): required, and the label says so from the start
        transfer: 'Clave de rastreo de la transferencia (obligatoria)',
        other: 'Qué es (por ejemplo, Vale 123)',
      } as Readonly<Record<'cash' | 'card' | 'transfer' | 'other', string>>,
      referenceBad: {
        cash: '',
        card: 'Escribe los últimos 4 dígitos o el código de aprobación del voucher. Nunca el número de la tarjeta.',
        // DECISION (proposed, recommended default, waiter loop r66, TM-1895): at least 4.
        transfer:
          'Escribe la clave de rastreo de la transferencia: de 4 a 30 letras y números. Nunca un número de tarjeta ni una CLABE.',
        other:
          'Escribe en pocas palabras qué es (hasta 30 letras y números, por ejemplo Vale 123).',
      } as Readonly<Record<'cash' | 'card' | 'transfer' | 'other', string>>,
      amount: 'Monto a cobrar',
      amountHint: 'Cobra solo una parte para dividir el pago.',
      all: 'Todo',
      // Wording proposed (D22), not yet approved.
      divide: 'Dividir el pago',
      divideBy: (parts: number) => `Entre ${parts}`,
      // DECISION (proposed, recommended default "dividir-sigue", #2206): after a share is paid,
      // the guests left and what each pays, chosen when the sheet opens. `even` false: the shares
      // left still differ by a leftover centavo, so only the next one is said.
      divideLeft: (left: number, parts: number, next: string, even: boolean) =>
        left === 1
          ? `Falta 1 de ${parts} personas · ${next}`
          : even
            ? `Faltan ${left} de ${parts} personas · ${next} c/u`
            : `Faltan ${left} de ${parts} personas · la siguiente ${next}`,
      // DECISION (proposed, recommended default, waiter loop r26, #1695): "Juntar cuentas". Two or
      // more checks that have not paid split what they owe in equal parts, also after other
      // checks paid; the first by number takes the leftover centavo.
      join: 'Juntar cuentas',
      joinSeats: 'Juntar asientos',
      joinHint: 'Toca las cuentas que se juntan. Lo que pidieron se divide en partes iguales.',
      joinPaidOut: 'Las cuentas que ya tienen un cobro no se juntan.',
      joinConfirm: (parts: number, each: string) => `Dividir entre ${parts} · ${each} c/u`,
      // A dish one of them shares with a check left out stays apart, so they do not owe the same.
      joinUneven: (dues: string) =>
        `Comparten platillos con otra cuenta, así que no quedan iguales: ${dues}.`,
      joinUnevenConfirm: (parts: number) => `Juntar ${parts} cuentas`,
      joinCancel: 'Cancelar',
      otherAmount: 'Otro monto',
      tip: 'Propina',
      noTip: 'Sin propina',
      otherTip: 'Otra',
      tipAmount: 'Monto de la propina',
      tipPlaceholder: 'Monto de propina',
      tendered: 'Recibido',
      exact: 'Exacto',
      tenderedHint: 'Déjalo vacío si el cliente paga exacto.',
      reference: 'Últimos 4 dígitos o código de aprobación',
      change: 'Cambio',
      noChange: 'Sin cambio',
      // #1924 (proposed, recommended default): why Cobrar is greyed while the cash typed is short.
      short: (missing: string) => `Faltan ${missing}`,
      confirm: (amount: string) => `Cobrar ${amount}`,
      doneTitle: 'Cobrado',
      // DECISION (proposed, recommended default (waiter loop r71), TM-1907): the number of a sale
      // with no table, big on Cobrado.
      pickupTell: 'Dile este número al cliente.',
      // DECISION (proposed, recommended default, 2026-12-21, #1287): after a whole cash payment
      // closes the check, its taker may take it back for 10 seconds with no PIN.
      undo: {
        button: 'Deshacer cobro',
        shown: (table: string) => `${table}: cobro cerrado.`,
        done: (table: string) => `${table}: cobro deshecho. La cuenta está abierta otra vez.`,
        // DECISION (proposed, recommended default, 2026-12-21, TM-1319): a part or split-part cash
        // payment has the same button, on the Cobrado sheet only; no toast, which for 10 seconds
        // would cover the bar of the order that is still open.
        open: 'Abrir cuenta',
      },
      // DECISION (proposed, recommended default (waiter loop r130), 2026-12-29, TM-2151): the
      // person whose payment came after another tablet had already charged the whole bill is told
      // on whatever screen she is on, first names only, and takes her own payment back with one
      // tap while "Deshacer cobro" still could; after that a manager does it from the closed bill.
      double: {
        title: (table: string) => `${table}: cobrada dos veces`,
        body: (first: string | null, clock: string, charged: string) =>
          `${first === null ? 'Esta cuenta ya la cobró otra persona' : `Esta cuenta ya la cobró ${first}`} a las ${clock}. Tu cobro de ${charged} sobra.`,
        cash: 'Si recibiste el efectivo, devuélveselo al cliente.',
        undo: 'Deshacer mi cobro',
        late: 'Ya no puedes deshacerlo tú: pide a un gerente que revierta tu cobro desde la cuenta cerrada.',
        dismiss: 'Entendido',
        done: (table: string, charged: string, cash: boolean) =>
          `${table}: tu cobro de ${charged} se deshizo.${cash ? ' Devuélvele el efectivo al cliente.' : ''}`,
        // The undo saved but the bill did not close again (someone changed it meanwhile).
        stillOpen: (table: string, cash: boolean) =>
          `${table}: tu cobro se deshizo, pero la cuenta sigue abierta. Revísala en Mesas.${cash ? ' Devuélvele el efectivo al cliente.' : ''}`,
        // Alertas and Caja (managers and cashiers), until the extra payment is taken back.
        alertsTitle: 'Cobros dobles',
        alertLine: (table: string, extra: string) => `${table} cobrada dos veces · ${extra} de más`,
        alertWho: (first: string | null, second: string | null) =>
          `Cobró ${first ?? 'alguien'} y luego ${second ?? 'alguien'}. Se resuelve al deshacer el segundo cobro.`,
        corteTitle: 'Cobros dobles por resolver',
        corteLine: (who: string | null, table: string, extra: string) =>
          `${who ?? 'Sin nombre'} · ${table} · ${extra} de más`,
      },
      giveChange: (amount: string) => `Da de cambio ${amount}`,
      exactDone: 'Pago exacto, sin cambio.',
      // DECISION (proposed, recommended default, 2026-12-26, #1610): a tip inside the total is
      // said in words, on the pay sheet before charging and on Cobrado after.
      tipIncluded: (tip: string) => `Incluye propina ${tip}`,
      sumWithTip: (bill: string, tip: string, total: string) =>
        `Cuenta ${bill} + Propina ${tip} = ${total}`,
      // DECISION (ERMO's choice "propina-total", 2027-01-01, TM-2259; the wording is proposed):
      // once part of the bill is paid, the tip chips are a percent of the whole bill minus the
      // tips already taken, and a line under them says so.
      tipBase: (percent: string | null, bill: string, tipped: string | null) =>
        `${percent ?? 'Porcentajes'} de la cuenta completa (${bill})${tipped === null ? '' : `, menos la propina ya cobrada (${tipped})`}`,
      // DECISION (proposed, recommended default, 2026-12-26, #1610): Cobrar on Tarjeta only writes
      // down what the terminal took.
      cardFirst: 'Cobra primero en la terminal. Aquí solo se anota el pago.',
      remaining: (amount: string) => `Falta cobrar ${amount}`,
      payRest: 'Cobrar el resto',
      allPaid: 'La cuenta está pagada.',
      // DECISION (proposed, 2026-12-15, #908): paid in full, but a guest's QR checkout of
      // another check still holds, so the table stays open.
      allPaidQrOpen:
        'La cuenta está pagada, pero un cliente sigue pagando por QR. La mesa sigue abierta.',
      finish: 'Listo',
      // DECISION (proposed, 2026-12-13, #174): what the cashier reads when the last payment
      // closes the check. A printer that fails never undoes the close.
      closed: 'Cuenta cerrada. La mesa quedó libre.',
      closedTakeout: 'Cuenta cerrada.',
      kitchenFailed: (why: string) =>
        `No salió a cocina: ${why} Esos artículos siguen sin enviar. Toca el botón para intentar otra vez.`,
      receiptPrinting: 'Imprimiendo el recibo…',
      receiptPrinted: 'Recibo impreso.',
      receiptFailed: (why: string) =>
        `No salió el recibo: ${why} La cuenta ya está cerrada y el cobro quedó guardado.`,
      receiptRetry: 'Intentar otra vez',
      cashPaid: (amount: string) => `Efectivo ${amount}`,
      cardPaid: (amount: string) => `Tarjeta ${amount}`,
      // DECISION (proposed, 2026-12-14, #858): a tip over 30 % of the check needs a manager's PIN.
      bigTip: {
        title: 'Propina grande',
        subtitle: (percent: number) =>
          `La propina pasa del ${percent} % de la cuenta. Un gerente debe autorizarla con su PIN.`,
        who: 'Gerente que autoriza',
        choose: 'Elige quién autoriza para escribir el PIN.',
        typePin: (name: string) => pinAsk(name, 'para autorizar esta propina'),
        noManagers: 'No hay un gerente con PIN en esta tableta. Baja la propina o pide ayuda.',
        back: 'Cambiar la propina',
      },
      problems: {
        amount_bad: 'Escribe cuánto vas a cobrar.',
        amount_over: 'Es más de lo que falta por cobrar.',
        tip_bad: 'Escribe la propina en pesos, por ejemplo 20 o 20.50.',
        tip_over: 'La propina no puede ser más que el total de la cuenta.',
        reference_bad:
          'Escribe los últimos 4 dígitos o el código de aprobación del voucher. Nunca el número de la tarjeta.',
        terminal_missing: 'Elige en qué terminal cobraste la tarjeta.',
        terminals_loading: 'Un momento, revisando las terminales.',
        tendered_bad: 'Escribe cuánto te dieron, por ejemplo 500.',
        cash_short: (missing: string) => `Faltan ${missing} para cubrir el cobro.`,
      },
    },
    remake: {
      // DECISION (proposed, recommended default "rehacer-libre", 2026-12-26, #1597): "Rehacer" on a
      // sent dish sends it again to the kitchen with what changes, marked as a remake. The price
      // does not change, no manager's PIN, and a paid check stays closed.
      button: 'Rehacer',
      buttonLine: (name: string) => `Rehacer ${name}`,
      title: (name: string) => `Rehacer ${name}`,
      helper: 'Se manda otra vez a cocina. El precio no cambia.',
      // #1757 (waiter loop r36): a dish made at the bar or another station says that station
      helperTo: (station: string) => `Se manda otra vez a ${station}. El precio no cambia.`,
      change: 'Qué cambia',
      reason: '¿Por qué? (opcional)',
      // DECISION (proposed, recommended default "combo-por-estacion", 2026-12-27, #1725): a combo
      // whose parts go to different stations asks which part is made again; the dish's own part
      // is chosen already, so remaking only the drink is one more tap and goes to Barra alone.
      part: '¿Qué se rehace?',
      partOption: (what: string, station: string) => `${what} · ${station}`,
      sendTo: (station: string) => `Enviar a ${station}`,
      send: 'Enviar a cocina',
      sending: 'Enviando…',
      sentToast: 'Rehacer enviado a cocina.',
      sentToastTo: (station: string) => `Rehacer enviado a ${station}.`,
      // DECISION (proposed, recommended default (waiter loop r113), 2026-12-29, #2095): after
      // "Rehacer" on a closed (paid) bill, a note on the bill says it went and nothing was charged.
      // A closed bill that still owes (#1988, "Falta cobrar") leaves out "La cuenta sigue pagada."
      sentClosed: 'Se mandó a cocina otra vez.',
      sentClosedTo: (station: string) => `Se mandó a ${station} otra vez.`,
      stillPaid: 'La cuenta sigue pagada.',
      printFailed: (why: string) =>
        `El rehacer quedó guardado, pero no salió el ticket: ${why} Avisa a cocina.`,
      // DECISION (proposed, recommended default "cambiar-extras", waiter loop r53, 2026-12-27,
      // #1831): Rehacer never changes the price, so it says where a change of extras goes, and
      // typing "Sin aguacate" for an extra the guest pays for points there instead of sending.
      extrasHint: '¿Quitó o agregó un extra? Usa Cambiar extras: el precio sí cambia.',
      pricedExtra: (extra: string, price: string) =>
        `${extra} cuesta ${price}. Para quitarlo usa Cambiar extras y la cuenta baja; Rehacer no cambia el precio.`,
      toChangeExtras: 'Cambiar extras',
    },
    changeExtras: {
      // DECISION (proposed, recommended default "cambiar-extras", waiter loop r53, 2026-12-27,
      // #1831): a sent dish's extras change in one flow: tap the dish, "Cambiar extras", tick or
      // untick, "Enviar cambio". The bill follows at once; a lower price asks a manager's PIN.
      button: 'Cambiar extras',
      buttonLine: (name: string) => `Cambiar extras de ${name}`,
      subtitle: 'Ya está en cocina: les llega el cambio.',
      send: 'Enviar cambio',
      sendWith: (amount: string) => `Enviar cambio · ${amount}`,
      noChange: 'Marca o quita un extra',
      pinTitle: (name: string) => `Cambiar extras de ${name}`,
      pinSubtitle: (amount: string) => `La cuenta baja ${amount}: un gerente lo autoriza.`,
      sentToast: 'Cambio enviado a cocina.',
      printFailed: (why: string) =>
        `El cambio quedó guardado, pero no salió el ticket: ${why} Avisa a cocina.`,
    },
    voidSheet: {
      // DECISION (proposed, 2026-12-13, #168): the sheet where a manager allows a void.
      title: (name: string) => `Anular ${name}`,
      // DECISION (proposed, 2026-12-21, #1302): a line of several says what it is and how many
      // of them the void takes, one chip each, the first one chosen.
      titleOf: (qty: string, name: string) => `Anular ${qty} × ${name}`,
      howMany: '¿Cuántos?',
      // DECISION (proposed, 2026-12-22, #1306): over the keypad, so the count chosen stays in
      // view on a short phone while the PIN is typed; recommended default.
      countOver: (count: number, units: number) => `Se anulan ${String(count)} de ${String(units)}`,
      allOf: (qty: number) => `Todos (${String(qty)})`,
      voidedToastPart: (qty: number, name: string) => `${String(qty)} × ${name} anulado.`,
      subtitle: 'Ya se envió a cocina. Un gerente debe autorizarlo con su PIN.',
      reason: 'Motivo',
      prepared: '¿Ya se preparó?',
      preparedYes: 'Sí, ya se preparó (merma)',
      preparedNo: 'No, no se preparó',
      // DECISION (proposed, 2026-12-16, #168): the optional note on a void, like a reopen's.
      note: 'Nota (opcional)',
      notePlaceholder: 'Qué pasó',
      who: 'Gerente que autoriza',
      choose: 'Elige el motivo, si ya se preparó y quién autoriza para escribir el PIN.',
      // DECISION (proposed, 2026-12-20, #1216): with nobody to pick, the PIN says who.
      chooseNoPick: 'Elige el motivo y si ya se preparó para escribir el PIN.',
      subtitleSelf: 'Ya se envió a cocina.',
      // DECISION (proposed, recommended default "anulacion-rapida", 2026-12-29, #2049): the
      // sender's own dish, less than 90 seconds after Enviar and not started: no PIN, no question.
      subtitleQuick:
        'Se envió hace menos de 90 segundos y cocina no la ha empezado. No hace falta PIN.',
      ownRefused: 'Esta tablet no te deja anular solo. Pide a un gerente que escriba su PIN.',
      typePin: (name: string) =>
        name === ''
          ? 'Pide a un gerente que escriba su PIN para anular.'
          : `${name}, escribe tu PIN para anular.`,
      waitAny: 'Se puede intentar de nuevo en',
      noManagers:
        'Nadie con permiso para anular tiene PIN en esta sucursal. Pide al dueño que lo configure.',
      noReasons: 'No hay motivos de anulación. Pide a un gerente que los agregue en Ajustes.',
      voidedToast: (name: string) => `${name} anulado.`,
      // DECISION (proposed, recommended default "avisar-meseros", #1903): a sold-out dish's void
      // opens with "Se acabó" and "No, no se preparó" chosen; who may void confirms with this.
      confirmOut: 'Quitar de la cuenta',
      // DECISION (proposed, 2026-12-21, #1280): said before any question or PIN when the dish's
      // check already holds a payment that this void would leave overpaid.
      paidFirst:
        'Esta cuenta ya tiene un cobro y el platillo ya está pagado. Para anularlo, un gerente debe revertir el cobro primero.',
    },
    // DECISION (proposed, recommended default (waiter loop r74), 2026-12-28, #1922 "liberar-mesa"):
    // the last unsent dish taken off a table nothing came of frees it at once, with Deshacer for
    // 5 s ("Mesa 5 liberada · Deshacer"); the table's "..." menu frees an empty one ("Liberar
    // mesa"). Another tablet's dish the release did not see stays on the freed bill.
    release: {
      toast: (title: string) => `${title} liberada`,
      undo: 'Deshacer',
      action: 'Liberar mesa',
      done: (title: string) => `${title} liberada.`,
      overTitle: 'Otra tablet liberó esta mesa',
      overBody:
        'Tu platillo quedó en una cuenta ya liberada y un gerente lo revisará. Si los clientes siguen en la mesa, avisa al gerente antes de volver a pedirlo.',
    },
    // DECISION (proposed, 2026-12-16, #168): cancelling a whole check. One tap when nothing was
    // sent or paid; otherwise a reason, an optional note and a manager's PIN. It stays on the trail.
    cancelSheet: {
      open: 'Cancelar cuenta',
      title: (folio: string) => `Cancelar la cuenta ${folio}`,
      freeBody: 'No se ha enviado nada a cocina ni se ha cobrado. Se cancela sin PIN.',
      confirmFree: 'Sí, cancelar la cuenta',
      keep: 'No, volver a la cuenta',
      subtitle:
        'Ya hay platillos en cocina. Un gerente debe autorizarlo con su PIN. Queda en el historial.',
      // DECISION (proposed, 2026-12-18, #1036): nothing was sent, but a payment was taken and reversed.
      subtitlePaid:
        'Esta cuenta tuvo un cobro. Un gerente debe autorizarlo con su PIN. Queda en el historial.',
      // DECISION (proposed, 2026-12-18, #1036): dishes were sent but every one is already voided.
      subtitleVoided:
        'Ya se mandaron platillos a cocina. Un gerente debe autorizarlo con su PIN. Queda en el historial.',
      reason: 'Motivo',
      note: 'Nota (opcional)',
      notePlaceholder: 'Qué pasó',
      who: 'Gerente que autoriza',
      // DECISION (proposed, 2026-12-16, #1036): "was it made" is asked once for the whole check.
      prepared: '¿Ya se prepararon los platillos?',
      preparedYes: 'Sí, ya se prepararon (merma)',
      preparedNo: 'No se prepararon',
      choose: 'Elige el motivo, si ya se prepararon y quién autoriza para escribir el PIN.',
      // DECISION (proposed, 2026-12-16, #1036): the check was cancelled but a station's ticket did not print.
      printFailed: (stations: string) =>
        `La cuenta se canceló, pero no salió la cancelación en ${stations}. Avisa a cocina.`,
      done: 'Listo',
      typePin: (name: string) => pinAsk(name, 'para cancelar la cuenta'),
      noManagers:
        'Nadie con permiso para anular tiene PIN en esta sucursal. Pide al dueño que lo configure.',
    },
    // DECISION (proposed, 2026-12-28, #1994): "Se fue sin pagar", in the order foot's menu with
    // "Descuento a la cuenta": a manager's PIN every time closes the bill; what was paid stays a
    // sale, the rest is listed on the corte, and nothing is charged to the waiter.
    walkoutSheet: {
      open: 'Se fue sin pagar',
      title: (where: string) => `Se fue sin pagar · ${where}`,
      due: (amount: string) => `Falta por cobrar ${amount}`,
      paid: (amount: string) => `Ya se cobró ${amount}: se queda como venta.`,
      body: 'La cuenta se cierra y queda en el corte como «se fue sin pagar». No se le cobra al mesero.',
      note: 'Nota (opcional)',
      notePlaceholder: 'Qué pasó',
      who: 'Gerente que autoriza',
      choose: 'Elige quién autoriza para escribir el PIN.',
      typePin: (name: string) => pinAsk(name, 'para cerrar la cuenta'),
      noManagers:
        'Nadie con permiso para anular tiene PIN en esta sucursal. Pide al dueño que lo configure.',
      // round 1: a dish nobody sent was never cooked; said before any PIN
      unsent: 'Primero envía o quita los platillos sin enviar.',
      toast: (where: string, amount: string) =>
        `${where}: cuenta cerrada, el cliente se fue sin pagar. Quedó registrado: ${amount}.`,
    },
    // DECISION (proposed, 2026-12-14, #170): moving an order to a free table, joining it into
    // another open order and handing it to another waiter. Anyone who may sell does the first
    // and the last; joining dishes the kitchen has needs `pos.void` or a manager's PIN.
    transferSheet: {
      open: 'Mover o unir',
      subtitle: 'Cambia la cuenta de mesa, únela con otra o pásala a otro mesero.',
      modes: {
        move: 'Cambiar de mesa',
        merge: 'Unir cuentas',
        waiter: 'Cambiar mesero',
      },
      moveHint: 'Elige una mesa libre.',
      noFreeTables: 'No hay mesas libres.',
      moveConfirm: (label: string) => `Mover a Mesa ${label}`,
      mergeHint: 'Los platillos pasan a la cuenta que elijas y esta cuenta se cierra sin cobrar.',
      noOthers: 'No hay otras cuentas abiertas.',
      // #1327: with a manager's PIN to type, the chosen order stands alone so the keys fit.
      mergeChange: 'Elegir otra cuenta',
      // The button's name for screen readers; its words are `mergeYes` (TM-2197).
      mergeConfirm: (name: string) => `Unir con ${name}`,
      // DECISION (proposed, recommended default, 2026-12-29, TM-2197, waiter loop r141): a join
      // has no Deshacer, so the pair is named before the button and the toast says it again.
      mergeAsk: (first: string, second: string) =>
        `¿Unir ${first} con ${second}? No se puede deshacer.`,
      mergeYes: 'Unir',
      mergeCancel: 'Cancelar',
      joinedToast: (from: string, to: string) => `${from} pasó a ${to}. Unir no se puede deshacer.`,
      // DECISION (proposed, recommended default "unir-con-cobros", 2026-12-28, #1996): a bill
      // with a payment stays and the other bill joins into it; a payment never moves.
      mergeHintStays:
        'Esta cuenta ya tiene cobros y se queda: los platillos de la cuenta que elijas pasan a esta y esa se cierra sin cobrar.',
      otherPaid: 'Ya tiene un pago',
      otherDiscounted: 'Tiene descuento en toda la cuenta',
      noneJoinable: 'Ninguna cuenta abierta se puede unir con esta; cada una dice por qué.',
      mergePaidAll:
        'Esta cuenta ya tiene cobros y ninguna otra cuenta abierta se puede unir con ella. Cobra cada una por su lado.',
      mergeManagerReopenedOther:
        'La cuenta que se une se reabrió y tuvo platillos enviados a cocina: un gerente debe escribir su PIN para unirla.',
      mergeSplit: 'Una cuenta dividida por platillo debe volver a una sola cuenta antes de unirse.',
      mergeDiscounted:
        'Esta cuenta tiene un descuento sobre toda la cuenta. Quítalo antes de unirla; los descuentos de platillos sí pasan.',
      mergeManager:
        'Hay platillos enviados a cocina o con descuento: un gerente debe autorizarlo con su PIN.',
      // DECISION (proposed, 2026-12-18, #1096): a manager joining a check that was reopened and had
      // dishes sent types his own PIN, the one that signs the cancel of the joined check.
      mergeManagerReopened:
        'Esta cuenta se reabrió y tuvo platillos enviados a cocina: un gerente debe escribir su PIN para unirla.',
      mergeNoManagers:
        'Nadie con permiso para anular y dar descuentos tiene PIN en esta sucursal. Pide al dueño que lo configure.',
      // DECISION (proposed, 2026-12-15, #929): which permission nobody with a PIN holds, and the
      // discounts the manager signs for.
      mergeNoVoiders:
        'Nadie con permiso para anular tiene PIN en esta sucursal. Pide al dueño que lo configure.',
      mergeNoGivers:
        'Nadie con permiso para dar descuentos tiene PIN en esta sucursal. Pide al dueño que lo configure.',
      mergeSigns: 'Descuentos que autorizas al unir',
      mergeSignsLine: (name: string, tag: string) => `${name}: ${tag}`,
      // DECISION (proposed, 2026-12-29, #2001, "unir-con-descuento"): the bill picked has a
      // discount on all of it, which would cover the dishes that come in: a person who may not
      // discount needs a manager's PIN, as for a dish discount that goes with its copy.
      mergeManagerBill:
        'La cuenta que elegiste tiene un descuento sobre toda la cuenta y también se aplicará a los platillos que pasan: un gerente debe autorizarlo con su PIN.',
      mergeSignsBill: (tag: string) => `Toda la cuenta: ${tag}`,
      who: 'Gerente que autoriza',
      choose: 'Elige la cuenta y quién autoriza para escribir el PIN.',
      typePin: (name: string) => pinAsk(name, 'para unir'),
      waiterHint: 'Elige quién atiende esta cuenta.',
      waiterNow: (name: string) => `Ahora la atiende ${name}.`,
      noWaiters: 'No hay otras personas que puedan tomar cuentas.',
    },
    // DECISION (proposed, 2026-12-14, #169): discounts and courtesies. Anyone selling may ask;
    // a person who may discount (`pos.discount`) gives it, anyone else needs a manager's PIN.
    // The reason is mandatory and the trail says who gave it and who allowed it.
    discount: {
      lineTitle: (name: string) => `Descuento en ${name}`,
      orderTitle: 'Descuento a la cuenta',
      lineSubtitle:
        'Un porcentaje, un monto o una cortesía (gratis). Queda con tu nombre y el motivo.',
      orderSubtitle:
        'Un porcentaje o un monto sobre toda la cuenta. Queda con tu nombre y el motivo.',
      kind: 'Tipo',
      percent: 'Porcentaje',
      amount: 'Monto',
      courtesy: 'Cortesía',
      courtesyNote: 'La cortesía deja el artículo en $0.00.',
      // DECISION (proposed, recommended default "cortesia-por-plato", waiter loop r35, #1744): on a
      // dish of 2 or more, Cortesía asks how many with a stepper that starts at 1.
      howMany: '¿Cuántos?',
      unitsOf: (count: number, units: number) => `${String(count)} de ${String(units)}`,
      fewer: 'Uno menos',
      more: 'Uno más',
      courtesyNoteSome: (count: number) =>
        count === 1
          ? 'La cortesía deja sin costo 1 artículo.'
          : `La cortesía deja sin costo ${String(count)} artículos.`,
      courtesyPreview: (count: number, units: number, off: string, total: string) =>
        `Cortesía en ${String(count)} de ${String(units)} · −${off} · la cuenta queda en ${total}`,
      courtesyUnitsTag: (count: number) =>
        count === 1 ? '1 cortesía' : `${String(count)} cortesías`,
      percentLabel: 'Porcentaje de descuento',
      percentOther: 'Otro porcentaje',
      percentPlaceholder: 'Ej. 12.5',
      amountLabel: 'Monto del descuento (pesos)',
      amountPlaceholder: 'Ej. 50.00',
      reason: 'Motivo',
      noReasons: 'No hay motivos de descuento. Pide a un gerente que los agregue en Ajustes.',
      noManagers:
        'Tu puesto no puede dar descuentos y nadie con permiso tiene PIN en esta sucursal. Pide al dueño que lo configure.',
      who: 'Gerente que autoriza',
      choose: 'Elige el tipo, el motivo y quién autoriza para escribir el PIN.',
      typePin: (name: string) => pinAsk(name, 'para autorizar el descuento'),
      preview: (off: string, left: string) => `Descuento ${off} · quedaría en ${left}`,
      // DECISION (proposed, recommended default "tope-descuento", waiter loop r118, TM-2111): a
      // manager's PIN for a percent off the whole bill allows the pesos shown, on the bill as it
      // is now; a dish added later never takes the discount past them.
      capPreview: (percent: string, off: string, left: string) =>
        `${percent} % = ${off} sobre lo pedido ahora · quedaría en ${left}`,
      // TM-2277 (ERMO's choice "descuento-grupo", 2027-01-01, waiter loop r155): a whole-bill percent for
      // the food alone or the drinks alone ("20 % en comida, no aplica en bebidas").
      scope: 'Aplica a',
      scopes: { all: 'Todo', food: 'Solo comida', drinks: 'Solo bebidas' },
      scopeGroup: { food: 'la comida', drinks: 'las bebidas' },
      scopeTag: { food: 'comida', drinks: 'bebidas' },
      scopedPreview: (percent: string, group: string, off: string, left: string) =>
        `${percent} % de ${group} = ${off} · quedaría en ${left}`,
      scopedCapPreview: (percent: string, group: string, off: string, left: string) =>
        `${percent} % de ${group} = ${off} sobre lo pedido ahora · quedaría en ${left}`,
      rowScoped: (tag: string) => `Descuento ${tag}`,
      // TM-2277 (ERMO's choice "descuento-grupo"): one Descuento, one manager PIN, for several dishes; each dish
      // keeps its own trail ("Lo dio Ana · Autorizó Marisol").
      also: 'También a',
      linesTitle: (count: number) => `Descuento en ${String(count)} platillos`,
      linesPreview: (count: number, off: string) => `${String(count)} platillos · −${off}`,
      linesToast: (count: number) => `Descuento en ${String(count)} platillos`,
      skipped: (names: string) => `No se aplicó a: ${names}.`,
      skippedWhy: (name: string, why: string) => `${name} (${why})`,
      skipReasons: {
        courtesy_kept: 'ya es cortesía',
        line_voided: 'ya no está en el pedido',
        paid_over_total: 'ya está pagado',
      } as Readonly<Record<string, string>>,
      skipOther: 'no se pudo',
      capFoot: (cap: string) => `Descuento hasta ${cap}`,
      widen: 'Pedir PIN para ampliar',
      apply: 'Aplicar descuento',
      invalid: 'Revisa el valor del descuento.',
      amountTooBig: 'El monto es mayor que lo que cuesta.',
      button: 'Descuento',
      buttonLine: (name: string) => `Descuento en ${name}`,
      remove: 'Quitar',
      removeLine: (name: string) => `Quitar el descuento de ${name}`,
      orderButton: 'Descuento a la cuenta',
      orderRemove: 'Quitar descuento a la cuenta',
      appliedToast: (what: string) => `${what} aplicado.`,
      removedToast: 'Descuento quitado.',
      row: 'Descuento',
      subtotal: 'Subtotal',
      percentTag: (percent: string) => `${percent} %`,
      amountTag: (amount: string) => `${amount} menos`,
      courtesyTag: 'Cortesía',
      trail: (by: string, allowed: string) =>
        allowed === '' ? `Lo dio ${by}` : `Lo dio ${by} · Autorizó ${allowed}`,
      orderTrail: (tag: string, reason: string, by: string, allowed: string) =>
        `${tag} · ${reason} · ${allowed === '' ? `Lo dio ${by}` : `Lo dio ${by} · Autorizó ${allowed}`}`,
    },
    // DECISION (proposed, 2026-12-14, #727): reopening a closed check. A manager allows it with
    // their PIN and a reason; it stays on the check's trail.
    reopenSheet: {
      title: (folio: string) => `Reabrir la cuenta ${folio}`,
      subtitle: 'Un gerente debe autorizarlo con su PIN. Queda en el historial de la cuenta.',
      reason: 'Motivo',
      reasons: [
        { code: 'add_items', label: 'El cliente pidió algo más' },
        { code: 'fix_order', label: 'Corregir un platillo o una cantidad' },
        // DECISION (proposed, recommended default, 2026-12-26, #1610): after the minute in which a
        // card can be undone with no PIN, a manager reopens for this reason.
        { code: 'card_failed', label: 'El pago con tarjeta no pasó' },
        { code: 'other', label: 'Otro motivo' },
      ] as readonly { code: string; label: string }[],
      // DECISION (proposed, 2026-12-14, #803): the optional note on a reopen.
      note: 'Nota (opcional)',
      notePlaceholder: 'Qué pasó o qué falta cambiar',
      who: 'Gerente que autoriza',
      choose: 'Elige el motivo y quién autoriza para escribir el PIN.',
      typePin: (name: string) => pinAsk(name, 'para reabrir'),
      noManagers:
        'Nadie con permiso para reabrir tiene PIN en esta sucursal. Pide al dueño que lo configure.',
    },
    // DECISION (proposed, 2026-12-14, #803): reversing a payment. A cashier (`pos.pay`) asks, a
    // manager who may void (`pos.void`) allows it with their PIN and a reason; the payment stays
    // on the check, struck out, with who and why. Only on an open check (reopen a closed one).
    reversePayment: {
      list: 'Cobros de la cuenta',
      button: 'Revertir',
      // DECISION (proposed, 2026-12-21, #1319): "Deshacer cobro" shows as "Cobro deshecho", never
      // as its internal code; any other code that looks internal reads "Otro motivo".
      // DECISION (proposed, 2026-12-21, #1326): a closed account shows what was paid and how:
      // "Cobró Beto · 11:10 · Cambio $345.00".
      chargedBy: (who: string) => `Cobró ${who}`,
      // DECISION (proposed, recommended default, 2026-12-27, #1787 "propina-en-cuenta-cerrada"):
      // a closed account's payment says its tip and what it charged, and cash what was handed over
      // and the change, so the figures add up: "Efectivo $85.00 + propina $8.50 · recibido
      // $200.00 · cambio $106.50", "Tarjeta $130.00 + propina $19.50 = $149.50 cobrados".
      // Cash handed over says "recibido" (and "cambio" when there was some) in place of what it
      // charged; a payment with nothing handed over says what it charged when it has a tip.
      closedPayment: (
        label: string,
        tip: string | null,
        charged: string | null,
        received: string | null,
        change: string | null,
      ) =>
        `${label}${tip === null ? '' : ` + propina ${tip}`}${
          received !== null
            ? ` · recibido ${received}`
            : charged === null
              ? ''
              : ` = ${charged} cobrados`
        }${change === null ? '' : ` · cambio ${change}`}`,
      // #1787: a QR payment's own words, with what it charged when it has a tip
      closedQr: (text: string, charged: string | null) =>
        charged === null ? text : `${text} = ${charged} cobrados`,
      undoneReason: 'Cobro deshecho',
      undone: 'Cobro deshecho.',
      otherReason: 'Otro motivo',
      reversed: (reason: string, who: string | null) =>
        who === null ? `Revertido: ${reason}.` : `Revertido: ${reason}. Autorizó ${who}.`,
      methods: {
        cash: 'Efectivo',
        card: 'Tarjeta',
        transfer: 'Transferencia',
        other: 'Otro',
        qr: 'Pago con QR',
      } as Readonly<Record<string, string>>,
      title: (folio: string, what: string) => `Revertir el cobro de ${what} en ${folio}`,
      subtitle:
        'Un gerente debe autorizarlo con su PIN. El cobro queda en el historial y la cuenta vuelve a deber ese dinero.',
      reason: 'Motivo',
      reasons: [
        { code: 'charged_wrong', label: 'Se cobró mal' },
        { code: 'wrong_method', label: 'Método de pago equivocado' },
        { code: 'customer_changed', label: 'El cliente cambió de forma de pago' },
        // #1610: the reopen's reason has its reversal twin; a closed bill needs both steps.
        { code: 'card_failed', label: 'El pago con tarjeta no pasó' },
        { code: 'other', label: 'Otro motivo' },
      ] as readonly { code: string; label: string }[],
      note: 'Nota (opcional)',
      notePlaceholder: 'Qué pasó',
      who: 'Gerente que autoriza',
      choose: 'Elige el motivo y quién autoriza para escribir el PIN.',
      typePin: (name: string) => pinAsk(name, 'para revertir el cobro'),
      noManagers:
        'Nadie con permiso para anular tiene PIN en esta sucursal. Pide al dueño que lo configure.',
      // DECISION (proposed, recommended default, 2026-12-26, #1592 "pagada-sin-ganar"): before
      // the PIN, a payment whose tip a cashier already paid a waiter says so
      tipPaidOut: (tip: string, waiter: string) =>
        `La propina de ${tip} ya se le pagó en efectivo a ${waiter}. Si reviertes, queda en el corte como pagada y revertida, y el gerente decide si la devuelve.`,
      unknownWaiter: 'un mesero',
    },
    // DECISION (proposed, recommended default "devolver-platillo", 2026-12-26, #1679): "Devolver
    // un platillo" on a closed bill: the dish, the reason, the payment the money goes back on and
    // one manager's PIN; the bill stays closed. The tablet only writes it down: the card is
    // refunded on the terminal, the cash comes out of the drawer. No drawer figure is shown.
    refund: {
      button: 'Devolver un platillo',
      title: (folio: string) => `Devolver un platillo de ${folio}`,
      subtitle: 'Un gerente debe autorizarlo con su PIN. La cuenta sigue cerrada.',
      dishes: 'Platillo',
      howMany: '¿Cuántos?',
      left: (count: number) => `Quedan ${count}`,
      reason: 'Motivo',
      reasons: [
        { code: 'no_llego', label: 'No llegó a la mesa' },
        { code: 'calidad', label: 'Problema de calidad' },
        { code: 'cobro_de_mas', label: 'Se cobró de más' },
        { code: 'otro', label: 'Otro motivo' },
      ] as readonly { code: string; label: string }[],
      payment: 'Devolver en el cobro',
      paymentChip: (method: string, amount: string) => `${method} ${amount}`,
      // DECISION (proposed, recommended default (waiter loop r104), 2026-12-29, #2019): on a bill
      // split into checks each dish chip says its seat and check ("Asiento 5 · Cuenta 2"), each
      // payment chip its check ("Cuenta 2"); a dish preselects its own check's payment, and a
      // payment of another check asks first.
      where: (parts: readonly string[]) => parts.join(' · '),
      otherCheck: (several: boolean, where: string, paidWith: string | null, chosen: string) =>
        `${several ? 'Estos platillos se cobraron' : 'Este platillo se cobró'} ${where}${
          paidWith === null ? '' : ` (${paidWith})`
        }. ¿Devolver en ${chosen}?`,
      // "Tarjeta $140.00 de la Cuenta 3", "Tarjeta $140.00 de la cuenta de Asiento 3"
      paymentOf: (payment: string, check: string) =>
        check.startsWith('Cuenta ')
          ? `${payment} de la ${check}`
          : `${payment} de la cuenta de ${check}`,
      otherCheckYes: 'Sí, devolver ahí',
      otherCheckChange: 'Cambiar',
      otherCheckFirst: 'Contesta si se devuelve en ese cobro para escribir el PIN.',
      back: (amount: string, how: 'card' | 'cash' | 'other', method: string) =>
        how === 'card'
          ? `Se devuelven ${amount} a la tarjeta`
          : how === 'cash'
            ? `Se devuelven ${amount} en efectivo`
            : `Se devuelven ${amount} (${method})`,
      withTip: (tip: string) => `Devolver también la propina (${tip})`,
      tipPaidOut: (tip: string, waiter: string) =>
        `La propina de ${tip} ya se le pagó a ${waiter}. Si la devuelves, queda en el corte como pagada y devuelta, y el gerente decide.`,
      unknownWaiter: 'un mesero',
      who: 'Gerente que autoriza',
      choose: 'Elige el platillo y el motivo para escribir el PIN.',
      typePin: (name: string) => pinAsk(name, 'para devolver el platillo'),
      noManagers:
        'Nadie con permiso para anular tiene PIN en esta sucursal. Pide al dueño que lo configure.',
      doneTitle: 'Devolución anotada',
      doneCard: (amount: string) =>
        `Devuelve ${amount} en la terminal de tarjeta. Aquí solo se anota.`,
      doneCash: (amount: string) => `Entrega ${amount} del cajón.`,
      doneOther: (amount: string, method: string) =>
        `Devuelve ${amount} por ${method}. Aquí solo se anota.`,
      done: 'Listo',
      // the closed bill, under the payment: "Devuelto $30.00 de Tarjeta · 1 Coca-Cola"
      returned: (amount: string, method: string, dishes: string, tip: string | null) =>
        `Devuelto ${amount} de ${method} · ${dishes}${tip === null ? '' : ` · propina ${tip}`}`,
      // DECISION (proposed, recommended default, 2026-12-27, #1787): under a refunded bill's
      // total, what the refunds gave back and what the bill is worth now.
      billRefunded: 'Devuelto',
      // a refund that does not fit the bill (over): the server flags it, a manager checks it
      billRefundedReview: 'Devuelto · revisar',
      billNow: 'Total actual',
    },
    // DECISION (proposed, recommended default "cambiar-forma-de-pago", 2026-12-27, #1829, waiter
    // loop r51): on a closed bill, a manager changes how a payment was paid with one PIN: tap the
    // payment, "Cambiar forma de pago", the method, the PIN, then "Listo" on what to do with the
    // money. The bill stays closed and shows the change with who allowed it and when. No drawer
    // figure is shown (a cashier counts blind).
    changeMethod: {
      button: 'Cambiar forma de pago',
      // the payment's line on the closed bill is a button that shows the action under it
      pick: (what: string) => `${what}: ver acciones`,
      title: (folio: string, what: string) => `Cambiar forma de pago de ${what} en ${folio}`,
      subtitle: 'Un gerente lo autoriza con su PIN. La cuenta sigue cerrada.',
      to: 'Nueva forma de pago',
      cardReference: 'Últimos 4 dígitos de la tarjeta (opcional)',
      transferReference: 'Clave de rastreo de la transferencia',
      who: 'Gerente que autoriza',
      choose: 'Elige la nueva forma de pago para escribir el PIN.',
      chooseTransfer: 'Escribe la clave de rastreo para escribir el PIN.',
      chooseWho: 'Elige la forma de pago y quién autoriza para escribir el PIN.',
      typePin: (name: string) => pinAsk(name, 'para cambiar la forma de pago'),
      noManagers:
        'Nadie con permiso para anular tiene PIN en esta sucursal. Pide al dueño que lo configure.',
      // #1592: the tip already left the drawer for a waiter; a new payment would owe it again
      tipPaidOut: (tip: string, waiter: string) =>
        `La propina de ${tip} ya se le pagó a ${waiter}. Para cambiar este cobro, un gerente reabre la cuenta.`,
      unknownWaiter: 'un mesero',
      doneTitle: 'Forma de pago cambiada',
      // what to do with the money, the new method first: "Cobra $154.00 en la terminal de
      // tarjeta. Devuelve al cliente los $154.00 en efectivo."
      take: (money: string, to: string) =>
        to === 'card'
          ? `Cobra ${money} en la terminal de tarjeta.`
          : to === 'cash'
            ? `Recibe ${money} en efectivo y guárdalos en el cajón.`
            : `Confirma que llegó la transferencia de ${money}.`,
      back: (money: string, from: string, waiter: string | null) =>
        from === 'card'
          ? `Devuelve ${money} en la terminal de tarjeta. Aquí solo se anota.`
          : from === 'cash'
            ? waiter === null
              ? `Devuelve al cliente los ${money} en efectivo del cajón.`
              : `${waiter} devuelve al cliente los ${money} en efectivo que cobró: ya no los entrega en caja.`
            : `Devuelve ${money} al cliente. Aquí solo se anota.`,
      done: 'Listo',
      // the closed bill: under the old payment and under the new one
      changedTo: (method: string, time: string, who: string | null) =>
        `Cambiado a ${method}${time === '' ? '' : ` a las ${time}`}.${who === null ? '' : ` Autorizó ${who}.`}`,
      changedFrom: (method: string) => `En lugar de ${method}.`,
    },
    // DECISION (proposed, recommended default, TM-1844, waiter loop r56): a closed bill has "Pedir
    // lo mismo": the waiter picks a table and every dish with its extras and notes comes back as
    // an unsent order at today's prices. Text: "¿En qué mesa?", "Sin mesa (para llevar)",
    // "Se copiaron 3 platillos. No se copió: Pozole (agotado).".
    same: {
      button: 'Pedir lo mismo',
      title: '¿En qué mesa?',
      subtitle: 'Se copian los platillos de esta cuenta, con sus extras y notas, a precios de hoy.',
      noTable: 'Sin mesa (para llevar)',
      noFreeTables: 'No hay mesas libres. Puedes pedirlo para llevar.',
      copied: (n: number) =>
        n === 1 ? 'Se copió 1 platillo' : `Se copiaron ${String(n)} platillos`,
      nothing: 'No se copió nada',
      nothingBecause: (items: string) => `No se copió nada: ${items}`,
      notCopied: (items: string) => `No se copió: ${items}`,
      why: { sold_out: 'agotado', gone: 'ya no está en el menú', other: 'no se puede copiar' },
    },
    // DECISION (proposed, recommended default "devolver-toda", 2026-12-27, #1851, waiter loop
    // r57): a closed bill is given back whole with one reason and one PIN; the sheet says one
    // amount per payment, tip included; a bill worth $0.00 offers neither refunds nor Reabrir.
    wholeRefund: {
      button: 'Devolver toda la cuenta',
      title: (folio: string) => `Devolver toda la cuenta de ${folio}`,
      subtitle: 'Se devuelve todo lo que queda, con la propina. Un gerente lo autoriza con su PIN.',
      back: 'Se devuelve',
      // one line per payment: "Tarjeta: devolver $201.25 en la terminal"
      part: (amount: string, how: 'card' | 'cash' | 'other', method: string) =>
        how === 'card'
          ? `${method}: devolver ${amount} en la terminal`
          : how === 'cash'
            ? `${method}: entregar ${amount} del cajón`
            : `${method}: devolver ${amount}`,
      choose: 'Elige el motivo para escribir el PIN.',
      typePin: (name: string) => pinAsk(name, 'para devolver toda la cuenta'),
      // the payment's line on the closed bill: "Devuelto $175.00 de Tarjeta · toda la cuenta"
      dishes: 'toda la cuenta',
      allBack: 'Cuenta devuelta por completo',
    },
    // DECISION (proposed, recommended default "corregir-cambio", 2026-12-27, #1810): "Corregir
    // cambio" on a paid cash sale: the change the guest really got. The person who took the
    // payment says it with no PIN while the drawer is open; anyone else needs a manager's PIN.
    changeFix: {
      button: 'Corregir cambio',
      title: 'Corregir cambio',
      subtitle: (folio: string) => `Cuenta ${folio}`,
      paid: (paid: string, change: string) => `Pagó ${paid} · Cambio ${change}`,
      amount: '¿Cuánto cambio diste?',
      missing: (amount: string) => `Faltan ${amount} de cambio al cliente.`,
      tooMuch: (amount: string) => `Diste ${amount} de más.`,
      right: 'El cambio está bien.',
      alreadyGave: 'Ya se los di',
      guestLeft: 'El cliente se fue',
      save: 'Guardar',
      who: 'Gerente que autoriza',
      typePin: (name: string) => pinAsk(name, 'para corregir el cambio'),
      needManager: 'Esta corrección necesita el PIN de un gerente.',
      noManagers:
        'Nadie con permiso para reabrir tiene PIN en esta sucursal. Pide al dueño que lo configure.',
      // under the payment of the bill: "Cambio corregido: dio $5.00"
      fixed: (given: string) => `Cambio corregido: dio ${given}`,
      // Caja: the movement form's hint and the list of sales to pick from
      hint: '¿Diste cambio de más o de menos? Usa «Corregir cambio» en la venta.',
      pick: 'Elige la venta',
      noSales: 'Todavía no hay ventas en efectivo en este turno.',
      sale: (folio: string, total: string, change: string) =>
        `${folio} · ${total} · cambio ${change}`,
      ledger: (folio: string, amount: string) => `Cambio corregido · ${folio} · ${amount}`,
    },
    reopen: {
      button: 'Reabrir cuenta',
      closedTitle: 'Cuenta cerrada',
      closedBody: 'Ya está pagada. Para cambiarla, un gerente puede reabrirla con su PIN.',
      // DECISION (proposed, 2026-12-21, #1326): a closed account is read on screen: the dishes,
      // the total, the payments with who charged and the change, "Reimprimir recibo" and, for a
      // manager's PIN, "Reabrir cuenta". Text: "Cerrada a las 11:14", "Cobros", "Platillos".
      closedAt: (time: string) => `Cerrada a las ${time}`,
      // DECISION (proposed, recommended default, 2026-12-27, #1854 "cerrar-en-cero"): a bill
      // closed at $0.00 with no payment says so on its closed account, with why it was free.
      closedFree: (reason: string | null) =>
        reason === null ? 'Cerrada sin cobro' : `Cerrada sin cobro · ${reason}`,
      // DECISION (proposed, recommended default, 2026-12-28, #1988, waiter loop r96): a closed
      // bill that still owes (a dish another tablet rang offline before the close) says so in
      // red at its head and in its sums; "Reabrir cuenta" (a manager's PIN) is how it is charged.
      closedDue: (amount: string) => `Falta cobrar ${amount}`,
      closedDueHint: 'Se cerró sin cobrar todo. Reabre la cuenta para cobrarlo.',
      closedDueRow: 'Falta cobrar',
      closedDishes: 'Platillos',
      closedPayments: 'Cobros',
      closedNoDishes: 'Esta cuenta no tiene platillos.',
      reopenedNote: 'Cuenta reabierta. Agrega o corrige lo necesario y vuelve a cobrar.',
      paidNote: 'La cuenta reabierta ya está pagada. Ciérrala para liberar la mesa.',
      closeAgain: 'Cerrar de nuevo',
      // DECISION (proposed, 2026-12-15, #174): the band of a reopened check says who reopened it
      // and when, who allowed it and why, on one line.
      trailWho: (who: string | null, time: string) =>
        `${who === null ? 'Reabierta' : `Reabierta por ${who}`}${time === '' ? '' : ` a las ${time}`}`,
      trailAllowed: (who: string) => `Autorizó ${who}`,
      trailReason: (reason: string) => `Motivo: ${reason}`,
      // DECISION (proposed, 2026-12-15, #174): on a tablet the band shows at most two lines of
      // its sentence and two of the trail; when anything is cut, "Ver detalle" opens it whole.
      more: 'Ver detalle',
      detailTitle: 'Cuenta reabierta',
    },
    orderScreen: {
      // DECISION (ERMO decided 2026-12-19, #1134): the guests are optional and said later with
      // one tap on a chip; opening a table goes straight to the menu. Text: "¿Cuántas
      // personas?", chips 1 to 6 and "+" (one more, from 7), "Más personas" read aloud.
      guestsAsk: '¿Cuántas personas?',
      // DECISION (proposed, recommended default, waiter loop r82, #1951): on a tablet 721 to 1100 px
      // wide the guests' row and the seats' row each start with a short label of one width, so the
      // two rows of numbers are told apart: "Personas" and "Asiento".
      guestsAskShort: 'Personas',
      guestsMore: 'Más personas',
      // DECISION (proposed, recommended default, waiter loop r135, TM-2172): after the first
      // send the folded title "Mesa 2 · 4 pers." reopens the count as a sheet; with no count a
      // dashed "+ Personas" chip takes its place.
      guestsSheet: {
        title: 'Personas',
        add: '+ Personas',
        change: 'Cambiar personas',
        done: 'Listo',
      },
      // DECISION (proposed, recommended default, waiter loop r157, TM-2287): "+" opens a small
      // number pad "¿Cuántos?" (1 to 99): a party of 14 is "+", 1, 4, OK.
      guestPad: { title: '¿Cuántos?', ok: 'OK', erase: 'Borrar' },
      guestsChip: (n: number) => `${n} ${n === 1 ? 'persona' : 'personas'}`,
      // DECISION (proposed, recommended default, #1246, D5): an order with no table takes an
      // optional name (up to 40 characters, free text), never required. Text: "Nombre
      // (opcional)", "Cambiar nombre", "Nombre del pedido", "Barra 1", "Guardar", "Quitar nombre".
      name: {
        chip: 'Nombre (opcional)',
        change: 'Cambiar nombre',
        title: 'Nombre del pedido',
        subtitle: 'Para distinguirlo de los demás. No es obligatorio.',
        label: 'Nombre',
        placeholder: 'Ej. Ana o Barra 2',
        quick: ['Barra 1', 'Barra 2', 'Barra 3'] as readonly string[],
        // DECISION (proposed, recommended default (waiter loop r64), 2026-12-28, #1888): on an
        // order with no table one chip per delivery app ("Rappi", "Uber Eats", "DiDi Food") after the
        // Barra ones; a tap picks the app and asks for its order number, optional. Text: "Apps
        // de reparto", "Número del pedido en Rappi (opcional)", "Ej. 4821".
        apps: 'Apps de reparto',
        appNumber: (app: string) => `Número del pedido en ${app} (opcional)`,
        appNumberPlaceholder: 'Ej. 4821',
        save: 'Guardar',
        clear: 'Quitar nombre',
        // DECISION (proposed, 2026-12-21, #1325): the limit of 40 stays; the bar and the floor
        // already show a name whole (up to three lines, #1306), so the field counts the letters
        // left once 30 are typed and says when there is no room. Text: "8 letras más" /
        // "1 letra más" / "Ya no caben más letras".
        left: (n: number) =>
          n === 0 ? 'Ya no caben más letras' : n === 1 ? '1 letra más' : `${n} letras más`,
      },
      // DECISION (proposed, recommended default "nota-de-mesa", 2026-12-28, #1883, waiter loop
      // r62): a note for the whole table, in the bar of a table's order. Text: "Nota de mesa",
      // "Nota de la mesa", "La ven los meseros en Mesas y la cocina en la comanda.", chips
      // "Silla para bebé" "Cumpleaños" "Prisa", "Otra indicación", "Guardar", "Quitar nota".
      tableNote: {
        chip: 'Nota de mesa',
        title: 'Nota de la mesa',
        subtitle: 'La ven los meseros en Mesas y la cocina en la comanda.',
        // DECISION (proposed, recommended default (waiter loop r132), TM-2156): once the order is
        // sent, no printed comanda follows a note: Cocina's screen marks it new. Text: "La ven
        // los meseros en Mesas. La cocina la verá marcada como nueva en su pantalla."
        subtitleSent:
          'La ven los meseros en Mesas. La cocina la verá marcada como nueva en su pantalla.',
        label: 'Nota',
        placeholder: 'Otra indicación',
        quick: ['Silla para bebé', 'Cumpleaños', 'Prisa'] as readonly string[],
        save: 'Guardar',
        clear: 'Quitar nota',
        tip: (note: string) => `Nota de mesa: ${note}`,
      },
      // DECISION (proposed, recommended default "para-cuando", 2026-12-26, #1649): a take-out can
      // be for later. One chip in the order's bar, "Ahora" (default) or "Recoge 13:40", opens
      // "¿Para cuándo?": "Ahora" "15 min" "30 min" "45 min" and "Otra hora"; the dishes reach the
      // kitchen 15 minutes before; "Mandar ya" sends them at once.
      pickup: {
        group: '¿Para cuándo?',
        now: 'Ahora',
        preset: (minutes: number) => `${minutes} min`,
        presets: [15, 30, 45] as readonly number[],
        other: 'Otra hora',
        at: (clock: string) => `Recoge ${clock}`,
        atWord: 'Recoge',
        heldChip: 'Programado',
        subtitle: 'La hora de hoy en que viene el cliente.',
        save: 'Guardar',
        past: 'Esa hora ya pasó. Elige una hora que falte.',
        fireNow: 'Mandar ya',
        fireNowFor: (clock: string) => `Mandar ya a cocina (recoge ${clock})`,
        held: (fireClock: string) => `Programado: sale a cocina a las ${fireClock}`,
        heldNoFire: (pickupClock: string) =>
          `Programado para las ${pickupClock}: sale a cocina 15 min antes`,
        heldToast: (label: string, text: string) => `${label}: ${text}`,
        understood: 'Entendido',
        printFailed: (who: string) =>
          `No se imprimió la comanda programada de ${who}: avísale a cocina`,
      },
      back: 'Volver a las mesas',
      loading: 'Abriendo el pedido…',
      missingTitle: 'No encontramos este pedido',
      missingBody: 'Puede que otra tablet lo haya cerrado. Vuelve a las mesas.',
      closedTitle: 'Este pedido ya no está abierto',
      closedBody: 'Vuelve a las mesas para abrir otro.',
      // DECISION (proposed, recommended default, 2026-12-22, #1397): design 9 and 10 words for
      // the panel that replaces an order another device closed. The saved sentence shows only
      // when this device added dishes after that close; otherwise "Ya no se puede agregar nada
      // a esta cuenta." Buttons: "Abrir otra cuenta en Mesa N" / "Volver a las mesas".
      closedElsewhereTitle: 'Otro equipo cerró esta cuenta',
      closedElsewhereSaved: 'Lo que agregaste aquí se guardó y el gerente lo revisa.',
      closedElsewhereNothing: 'Ya no se puede agregar nada a esta cuenta.',
      // DECISION (proposed, recommended default, 2026-12-28, #1988, waiter loop r96): the closed
      // bill still owes what the closing tablet never saw (a dish rung offline): the panel says
      // how much and, when the newest dishes add up to it, which. "Se guardó en la cuenta y el
      // gerente lo revisa." when the dishes are not this tablet's.
      closedElsewhereDue: (amount: string, items: string | null) =>
        items === null
          ? `Falta cobrar ${amount} en esta cuenta.`
          : `Falta cobrar ${amount}: ${items}.`,
      closedElsewhereKept: 'Se guardó en la cuenta y el gerente lo revisa.',
      // #1988: a dish rung again on the new bill would be cooked and charged twice.
      closedElsewhereNoAgain: 'No lo vuelvas a pedir ni a cobrar en otra cuenta.',
      openAnother: (table: string) => `Abrir otra cuenta en Mesa ${table}`,
      // DECISION (proposed, 2026-12-19, #1128): another tablet cancelled the order, or joined it
      // to another table, while the cashier had the pay sheet open; nothing was charged here.
      lostWhilePayingTitle: 'Esta cuenta se cerró en otra tablet',
      lostWhilePayingBody:
        'Aquí no se cobró nada. La cancelaron o la juntaron con otra mesa: revisa las mesas antes de cobrar.',
      lostWhilePayingQr:
        'Un pago con QR de esta cuenta puede seguir en curso. Revisa las mesas antes de cobrar.',
      // DECISION (proposed, 2026-12-19, #1142): the order was cancelled on another tablet but
      // still holds a payment, so money WAS taken; say so and what to do.
      cancelledPaidTitle: 'Cuenta cancelada, pero con un cobro',
      cancelledPaidBody: (amount: string) =>
        `Se cobraron ${amount} y el cobro sigue registrado. No cobres más. Avisa a un gerente para reembolsar el dinero o revisar la cuenta.`,
      noNetwork: 'Se guarda en esta tablet.',
    },
    // DECISION (proposed, recommended default, 2026-12-20, #1245): "Mi turno" is read-only, own
    // numbers only (a manager sees theirs too), from the orders this tablet holds.
    mine: {
      title: 'Mi turno',
      noShiftTitle: 'Todavía no hay turno de caja abierto',
      noShiftBody: 'Tus ventas y propinas aparecen aquí cuando abran la caja.',
      // DECISION (proposed, recommended default, 2026-12-24, #1449): the cash a waiter took at
      // the table is hers to hand over; the cashier taps "Recibir" in Caja.
      // #1510: "Traes $X por entregar" in pieces, so the amount can be as big as "Mis ventas".
      // DECISION (proposed, recommended default, 2026-12-26, #1576 "propina-tuya"): she keeps
      // her cash tips, so what she hands in is the cash for her sales alone, said in so many
      // words; the cashier pays her card tips when she receives it.
      toHandInParts: { before: 'Entrega', after: 'al cajero' },
      toHandInHint: '(tus ventas en efectivo)',
      cashTipsKept: (amount: string) => `Propinas en efectivo: ${amount}, son tuyas`,
      cardTipsOwed: (amount: string) =>
        `Propinas con tarjeta: ${amount}, te las paga el cajero al recibir`,
      cardTipsPaid: (amount: string) => `Propinas con tarjeta: ${amount}, ya te las pagó`,
      // DECISION (proposed, recommended default, 2026-12-26, #1632 "como-tarjeta"): a cash tip
      // taken at the register on her table is in the drawer, and the cashier pays it to her
      drawerCashTipsOwed: (amount: string) =>
        `Propinas en efectivo en caja: ${amount}, te las paga el cajero`,
      drawerCashTipsPaid: (amount: string) =>
        `Propinas en efectivo en caja: ${amount}, ya te las pagó`,
      // DECISION (proposed, recommended default, 2026-12-27, #1708 "spei-caja"): a tip paid by
      // transfer, voucher or "Otro" is in the restaurant's bank; the cashier pays it like a card's
      transferTipsOwed: (amount: string) =>
        `Propinas por transferencia: ${amount}, te las paga el cajero al recibir`,
      transferTipsPaid: (amount: string) => `Propinas por transferencia: ${amount}, ya te las pagó`,
      otherTipsOwed: (amount: string) =>
        `Propinas con otra forma de pago: ${amount}, te las paga el cajero al recibir`,
      otherTipsPaid: (amount: string) =>
        `Propinas con otra forma de pago: ${amount}, ya te las pagó`,
      // DECISION (proposed, recommended default, 2026-12-26, #1592 "pagada-sin-ganar"): a tip
      // the cashier paid her whose payment was refunded since stays hers until the manager says
      paidReversedTips: (amount: string, folios: readonly string[]) =>
        `Propinas de cobros revertidos (${folios.join(', ')}): ${amount}, ya te las pagaron. Tu gerente decide si las devuelves.`,
      // DECISION (proposed, recommended default, 2026-12-25, #1511 "cualquier-turno"): the open
      // shift her cash counts in, named by who opened it; any cashier can receive it.
      toHandInShift: (amount: string, cashier: string | null) =>
        cashier === null
          ? `En otra caja abierta: ${amount}`
          : `En la caja de ${cashier}: ${amount}`,
      // DECISION (proposed, recommended default, 2026-12-29, TM-2100 "entregaste", waiter loop
      // r114): once the cashier received her cash, a read-only line per receipt stays where the
      // ENTREGA card was: "Entregaste $170.00 a Beto a las 12:00 p. m.".
      // The receipt of an earlier calendar day of the same business day (after midnight) says its
      // date first: "Entregaste $170.00 a Beto el dom 28 dic a las 11:30 p. m.".
      handedIn: (
        amount: string,
        cashier: string | null,
        when: { date: string | null; time: string } | null,
      ) =>
        `Entregaste ${amount} ${cashier === null ? 'al cajero' : `a ${cashier}`}${
          when === null ? '' : `${when.date === null ? '' : ` el ${when.date}`} a las ${when.time}`
        }`,
      // DECISION (proposed, recommended default, 2026-12-24, #1474): what a closed corte left with
      // her stays on Mi turno. #1487 ("siguiente-turno", 2026-12-25): the next cashier receives it
      // with a manager's PIN, and then it goes.
      toHandInClosed: (amount: string) =>
        `${amount} son de un corte ya cerrado: entrégaselo al cajero; lo recibe con el PIN de un gerente.`,
      // DECISION (proposed, recommended default, 2026-12-25, #1502 "dar-por-perdido"): what a
      // manager wrote off is shown to her as written off, never as owed.
      writtenOffClosed: (amount: string) =>
        `Un gerente dio por perdidos ${amount} de un corte cerrado. Ya no los debes entregar.`,
      sales: 'Mis ventas',
      salesHint: (bills: number, tables: number) =>
        // #1935 (proposed, recommended default, waiter loop r80): "2 mesas atendidas" says the
        // tables include one still open, so it no longer contradicts "1 cuenta cobrada".
        `${bills === 1 ? '1 cuenta cobrada' : `${bills} cuentas cobradas`} · ${tables === 1 ? '1 mesa atendida' : `${tables} mesas atendidas`}`,
      // DECISION (proposed, recommended default, 2026-12-21, #1287): what each total counts.
      // #1507 (proposed, "dia-de-negocio-mi-turno", 2026-12-25): her business day, not the open
      // cash shift, so a cashier's close does not take them away.
      // #1640 (proposed, recommended default "venta-por-cobro", 2026-12-26): each payment is the
      // sale of who held the table when it was taken, as tips are; the bill is the cuenta of who
      // held it when it closed.
      salesExplain:
        'Cuentas ya cobradas hoy: lo que se cobró en tus mesas mientras eran tuyas, aunque ya se haya cerrado la caja. Las mesas incluyen las que siguen abiertas.',
      handedGave: (label: string, amount: string, name: string | null) =>
        `${label} · ${amount} cobrados antes de pasarla a ${name ?? 'otra persona'}`,
      handedGot: (label: string, amount: string, name: string | null) =>
        `${label} · ${amount} tuyos · te la pasó ${name ?? 'otra persona'}`,
      tipsExplain: 'Propinas de los cobros de tus mesas hoy, sin las revertidas.',
      tips: 'Mis propinas',
      tipsNone: 'Todavía sin propinas.',
      openTitle: 'Mesas abiertas',
      openCount: (n: number) => (n === 1 ? '1 mesa abierta' : `${n} mesas abiertas`),
      openNone: 'No tienes mesas abiertas.',
      owed: (amount: string) => `Por cobrar ${amount}`,
      takeout: 'Para llevar',
      quick: 'Venta rápida',
      handOver: 'Cambiar mesero',
      handOverTitle: (label: string) => `Pasar ${label}`,
      handOverTo: 'Toca el nombre de quien la atiende.',
      handed: (label: string, name: string, stays?: string | null) =>
        `${label} pasó a ${name}. ${stays === undefined ? tipsFrom(name) : tipsStay(stays)}`,
      // DECISION (proposed, recommended default, 2026-12-27, #1806 "propina-quien-cobra"): the
      // tables she handed on today that someone else holds now, and whose their tips are.
      handedAwayTitle: 'Mesas que ya no atiendes',
      handedAwayExplain:
        'Las propinas cobradas mientras atendías estas mesas siguen siendo tuyas; las de después son de quien las atiende.',
      handedAway: (label: string, name: string | null) =>
        `${label} · propina: ${name ?? 'otra persona'}`,
      pending: (n: number) =>
        n === 1
          ? '1 cuenta todavía solo en esta tablet'
          : `${n} cuentas todavía solo en esta tablet`,
      pendingExplain: 'Se sube sola cuando vuelva el internet.',
      synced: 'Todo está guardado en el servidor.',
      refused: (n: number) =>
        n === 1
          ? '1 cuenta que el servidor no aceptó. Avísale a un gerente.'
          : `${n} cuentas que el servidor no aceptó. Avísale a un gerente.`,
      methods: {
        cash: 'Efectivo',
        card: 'Tarjeta',
        transfer: 'Transferencia',
        voucher: 'Vales',
        other: 'Otro',
        qr: 'QR',
      } as Readonly<Record<string, string>>,
      // TM-2046 (proposed, recommended default, waiter loop r107, revises #1245): Bloquear locks at
      // once; the hand-over reminder (design 5.9, text `shift.handOverFirst`) is a line here.
      handOverNote: (n: number) =>
        n === 1
          ? 'Tienes 1 mesa abierta. Pásala a otro mesero antes de irte.'
          : `Tienes ${n} mesas abiertas. Pásalas a otro mesero antes de irte.`,
    },
    cash: {
      title: 'Caja',
      noShiftTitle: 'No hay un turno abierto',
      // #1954 (waiter loop r83): true whether or not another drawer of the location is open
      // (with one open, a tablet with none of its own charges into it)
      noShiftBody: 'Cuenta el efectivo que dejas en el cajón y ábrelo para llevar el corte de hoy.',
      // #1954 (proposed, "caja-cerrada"): cash this tablet charged into another register's open
      // drawer before opening its own: that drawer's corte counts it (contract 5.5, #1250)
      earlyCash: (amount: string) => `Efectivo cobrado antes de abrir caja · ${amount}`,
      // a record, not a task: nothing on the tablet says it was handed over (skeptic review R1)
      earlyCashWhere: (name: string | null) =>
        name === null
          ? 'Lo cuenta el corte de la otra caja abierta, no el de esta caja.'
          : `Lo cuenta el corte de ${name}, no el de esta caja.`,
      floatLabel: 'Fondo de caja',
      open: 'Abrir turno',
      openedAt: (time: string) => `Turno abierto a las ${time}`,
      // DECISION (proposed, recommended default, 2026-12-27, #1736 "caja-con-fondo", waiter loop
      // r33): the drawer says who opened it and when; the float only to who may reopen (a
      // cashier's count stays blind, design 08 section 6.2), and who works today to a manager
      openedWithFloat: (amount: string, name: string, time: string) =>
        `Fondo inicial ${amount} · abrió ${name} ${time}`,
      openedWithFloatNoName: (amount: string, time: string) =>
        `Fondo inicial ${amount} · turno abierto a las ${time}`,
      openedBy: (name: string, time: string) => `Abrió ${name} a las ${time}`,
      staffToday: (names: string, count: number) =>
        count === 1 ? `Hoy trabaja: ${names}` : `Hoy trabajan: ${names}`,
      // DECISION (proposed, recommended default, #1884, waiter loop r63): a person with no PIN
      // never shows on "¿Quién eres?", so a manager's Caja names them and says what to do
      noPin: (names: string, count: number) =>
        count === 1 ? `Sin PIN, no puede entrar: ${names}` : `Sin PIN, no pueden entrar: ${names}`,
      noPinHint: (count: number) =>
        count === 1
          ? 'Un gerente le pone el PIN en Personal.'
          : 'Un gerente les pone el PIN en Personal.',
      // DECISION (proposed, recommended default, 2026-12-27, #1770 "caja-de-ayer", waiter loop
      // r38): a drawer opened on another date names it ("el sáb 26 dic"); one of an earlier
      // business day (the corte's cutoff, on the server's clock) is a warning with "Cerrar caja"
      openedOn: {
        withFloat: (amount: string, name: string, date: string, time: string) =>
          `Fondo inicial ${amount} · abrió ${name} el ${date}, ${time}`,
        withFloatNoName: (amount: string, date: string, time: string) =>
          `Fondo inicial ${amount} · turno abierto el ${date} a las ${time}`,
        by: (name: string, date: string, time: string) => `Abrió ${name} el ${date} a las ${time}`,
        at: (date: string, time: string) => `Turno abierto el ${date} a las ${time}`,
      },
      // "ayer" and "hace N días" count calendar days, as the date beside them; a drawer of the
      // day before opened after midnight (before the cutoff) has today's date
      stale: (calendarDays: number, date: string, time: string) =>
        `${
          calendarDays > 1
            ? `Esta caja se abrió hace ${calendarDays} días (${date}, ${time}).`
            : calendarDays === 1
              ? `Esta caja se abrió ayer (${date}, ${time}).`
              : `Esta caja es del día anterior (se abrió el ${date} a las ${time}).`
        } Ciérrala antes de empezar el día.`,
      staleClose: 'Cerrar caja',
      inDrawer: 'Movimientos de efectivo',
      noMovements: 'Todavía no hay entradas ni salidas.',
      cashIn: 'Entrada',
      cashOut: 'Salida',
      withdrawal: 'Retiro',
      correction: 'Corrección',
      newIn: 'Entrada de efectivo',
      newOut: 'Salida de efectivo',
      // DECISION (proposed, recommended default, 2026-12-26, #1656 "retiro-fuerte", waiter loop
      // r19): a drop to the safe is its own action: the amount (a chip) and Confirmar, no reason
      cashNow: 'Efectivo en caja ahora',
      safeDrop: 'Retiro a caja fuerte',
      safeDropReason: 'Retiro a caja fuerte',
      safeDropHint: 'Sale del cajón y queda en la caja fuerte. No es un gasto.',
      safeDropRest: 'Todo menos fondo',
      safeDropOther: 'Otro monto',
      safeDropConfirm: 'Confirmar',
      safeDropOver: (cashNow: string) =>
        `Es más de lo que hay en caja (${cashNow}). Se guarda y queda marcado en el corte.`,
      // #1666 (proposed, "conteo-ciego"): to one who does not see the drawer, after the save,
      // in words with no amount, so the count stays blind
      safeDropOverSaved:
        'El retiro fue de más de lo que debería haber en caja. Se guardó y queda marcado en el corte.',
      // DECISION (proposed, recommended default, 2027-01-01, TM-2278 "salida-aviso", waiter loop
      // r156): a Salida follows Retiro's rule: `safeDropOver` while typing (to one who sees the
      // drawer), and this after the save to one who does not
      cashOutOverSaved:
        'La salida fue de más de lo que debería haber en caja. Se guardó y queda marcada en el corte.',
      // DECISION (proposed, recommended default, 2026-12-26, #1669 "retiro-contado"): a cashier
      // drops what she counts (no "Todo menos fondo"), and a drop someone else made in her
      // drawer shows her no amount until the count
      safeDropCount: 'Cuenta lo que sacas y elige o escribe esa cantidad.',
      dropAmountLater: 'El monto se ve en el corte.',
      // DECISION (proposed, recommended default, 2026-12-24, #1449 "entrega-caja"): the cash a
      // waiter takes at the table is handed over to the cashier, who receives it here; until then
      // it is not in the drawer's count and not a shortage.
      handInsTitle: 'Efectivo por recibir de meseros',
      handInOwes: (name: string, amount: string) => `Por entregar: ${name} ${amount}`,
      unknownWaiter: 'Un mesero',
      receive: 'Recibir',
      receiveAria: (name: string) => `Recibir el efectivo de ${name}`,
      handInReason: 'Entrega de mesero',
      handInsHint: 'No cuenta en el cajón hasta que lo recibas.',
      // DECISION (proposed, recommended default, 2026-12-26, #1592 "pagada-sin-ganar"): a tip
      // paid to a waiter whose payment was refunded since is listed for the manager to decide;
      // nothing is owed again and no payout is undone
      reversedTipRow: (name: string, amount: string, folio: string) =>
        `Propina pagada y revertida: ${name} ${amount} (${folio})`,
      reversedTipNobody: 'un mesero',
      reversedTipsHint:
        'El cobro se revirtió después de pagar la propina. El mesero ya la tiene: el gerente decide si la devuelve (anótala como entrada de efectivo) o si la absorbe el restaurante.',
      // DECISION (proposed, recommended default, 2026-12-27, #1824 "revertido-no-se-entrega"):
      // cash a waiter handed over of a payment reversed since is in the drawer, which gives it
      // back; Caja says so on its own line (no button), so it is never silently lost
      revertedHandInRow: (name: string, amount: string) =>
        `${name} entregó ${amount} de un cobro revertido: devuélvelo o regístralo como ajuste.`,
      revertedHandInNobody: 'Un mesero',
      // DECISION (proposed, recommended default, 2026-12-26, #1576 "propina-tuya"): the same
      // "Recibir" pays her card tips from the drawer; said on her row before the tap.
      handInPayTips: (amount: string) =>
        `Al recibir, págale ${amount} de propinas con tarjeta del cajón.`,
      // DECISION (proposed, recommended default, 2026-12-26, #1632 "como-tarjeta"): and the cash
      // tips taken at the register on her tables, in the same tap; the row names what it pays
      handInPayCashTips: (amount: string) =>
        `Al recibir, págale ${amount} de propinas en efectivo que entraron al cajón.`,
      // DECISION (proposed, recommended default, 2026-12-27, #1708 "spei-caja"): and her transfer,
      // voucher and "Otro" tips, each kind on its own line, in the same tap
      handInPayTransferTips: (amount: string) =>
        `Al recibir, págale ${amount} de propinas por transferencia del cajón.`,
      handInPayOtherTips: (amount: string) =>
        `Al recibir, págale ${amount} de propinas con otra forma de pago del cajón.`,
      // a row of one kind of tips names it; of several, "Propinas"
      tipsOnlyOwed: (name: string, kind: 'card' | 'cash' | 'transfer' | 'other' | 'mixed') =>
        `${TIP_KIND_TITLE[kind]}: ${name}`,
      payTips: 'Pagar',
      payTipsAria: (name: string, kind: 'card' | 'cash' | 'transfer' | 'other' | 'mixed') =>
        `Pagar las ${TIP_KIND_TITLE[kind].toLowerCase()} de ${name}`,
      tipPayout: 'Propinas pagadas a mesero',
      tipPayoutReason: 'Pago a mesero',
      // DECISION (proposed, recommended default, 2026-12-25, #1511 "cualquier-turno"): her tablet
      // charged it into another open shift; "Recibir" here takes it into this drawer's count.
      handInElsewhere: (amount: string, cashier: string | null) =>
        cashier === null
          ? `${amount} los cobró en otra caja abierta.`
          : `${amount} los cobró en la caja de ${cashier}.`,
      // DECISION (proposed, recommended default, 2026-12-25, #1487 "siguiente-turno"): the cash a
      // closed corte left with a waiter is received here, in the next open shift, with a
      // manager's PIN; it enters this drawer's count.
      leftOwes: (name: string, amount: string) => `De un corte cerrado: ${name} ${amount}`,
      leftAria: (name: string) => `Recibir el efectivo de ${name} de un corte cerrado`,
      leftTitle: 'Recibir de un corte cerrado',
      leftHint: (name: string, amount: string) =>
        `${name} entrega ${amount} de un corte ya cerrado. Entra al conteo de este cajón.`,
      leftTypePin: (name: string) => pinAsk(name, 'para recibir este efectivo'),
      leftNoApprovers:
        'Ningún gerente con PIN puede autorizarlo desde esta tablet. Pide a un gerente que lo reciba.',
      // DECISION (proposed, recommended default, 2026-12-25, #1502 "dar-por-perdido"): a manager
      // writes off a closed corte's cash nobody will hand over, with a reason; it enters no drawer
      // and the corte shows it as written off.
      writeOff: 'Dado por perdido',
      writeOffAction: 'Dar por perdido',
      writeOffAria: (name: string) => `Dar por perdido el efectivo de ${name} de un corte cerrado`,
      writeOffTitle: 'Dar por perdido',
      writeOffHint: (name: string, amount: string) =>
        `${name} no entregará ${amount} de un corte cerrado. No entra al cajón y ya no se le pide. ¿Por qué?`,
      writeOffReason: {
        write_off_left: 'Ya no trabaja aquí',
        write_off_mistake: 'Se anotó por error',
      },
      writeOffTypePin: (name: string) => pinAsk(name, 'para darlo por perdido'),
      writeOffNoApprovers:
        'Ningún gerente con PIN puede autorizarlo desde esta tablet. Pide a un gerente que lo haga.',
      // DECISION (proposed, recommended default, 2026-12-25, #1496 "marcar-y-corregir"): two
      // drawers received the same cash of a closed corte; both count it until the one without
      // it corrects its receipt.
      // #1508 (proposed, 2026-12-25): "Quitar de este cajón" is one tap (a correction to $0.00
      // with the receipt's own reason), so the note no longer sends her through Corregir.
      receivedTwice: 'Otro cajón también recibió este efectivo. Si no está en este cajón, quítalo.',
      removeFromDrawer: 'Quitar de este cajón',
      // #1510 (proposed): the receipt names who handed it over; the corte, who closed it and what
      // is still owed next to "Cuadra".
      fromWaiter: (name: string) => `de ${name}`,
      resultOwed: (amount: string, names: string) =>
        `Quedan ${amount} por entregar de meseros (${names}). No cuentan en el cajón.`,
      // DECISION (proposed, recommended default (blind loop r160), 2027-01-02, TM-2298): the
      // close also names the tips the drawer still owes each waiter ("con tarjeta" is left out:
      // cash tips rung at the register and transfer tips are owed the same way, #1632, #1708)
      resultTipsOwedOne: (amount: string, name: string) => `Debes ${amount} de propinas a ${name}.`,
      resultTipsOwedMany: (amount: string, each: string) => `Debes ${amount} de propinas: ${each}.`,
      resultTipsOwedMore: (count: number) =>
        count === 1 ? '1 mesero más' : `${String(count)} meseros más`,
      resultTipsOwedNobody: 'un mesero',
      // TM-2298: the amount on the button (no confirm step, design section 12): the cash Recibir
      // takes in (the tips it pays are said above it), or every tip Pagar pays
      receiveAmount: (amount: string) => `Recibir ${amount}`,
      payTipsAmount: (amount: string) => `Pagar ${amount}`,
      // DECISION (proposed, recommended default, 2026-12-25, #1513): a movement the server
      // refused stays listed, counted nowhere; a refused receipt is received again.
      movementRefused:
        'El servidor no aceptó este movimiento: no cuenta en el cajón. Si era efectivo de un mesero, vuelve a recibirlo.',
      // DECISION (proposed, recommended default, 2026-12-27, #1758 "pago-sin-corregir"): a pago de
      // propinas is never corrected; a correction another tablet wrote of one counts nowhere.
      payoutFixIgnored:
        'No cuenta en el cajón: un pago de propinas no se corrige. Si se pagó de más o de menos, se verá al contar.',
      // DECISION (proposed, recommended default, 2026-12-27, #1760 "corrige-su-cajon"): a
      // correction counts only when it corrects a movement of this drawer the server stored.
      fixElsewhere: 'No cuenta en el cajón: corrige un movimiento que este cajón no tiene.',
      // DECISION (proposed, recommended default, 2026-12-24, #1474): the close sheet receives it
      // too; a close that leaves some is a manager's.
      handInsCloseBlocked:
        'Recibe el efectivo de meseros antes de cerrar. Si un mesero ya no está, pide a un gerente que cierre la caja con su PIN.',
      handInsCloseLeaves: (amount: string) =>
        `Si cierras así, ${amount} quedan por entregar en el corte. No cuenta en el cajón: no lo incluyas al contar.`,
      // #1576 (proposed, skeptic review): a waiter owed only card tips waits on the close too;
      // a manager may close leaving them, and is told they stay unpaid. #1632: card tips and
      // cash tips taken at the register alike
      tipsCloseBlocked:
        'Paga las propinas de los meseros antes de cerrar. Si un mesero ya no está, pide a un gerente que cierre la caja con su PIN.',
      tipsCloseLeaves: (amount: string) =>
        `Si cierras así, ${amount} de propinas quedan sin pagar a los meseros.`,
      amount: 'Monto',
      reason: 'Motivo',
      reasonPick: 'Elige un motivo',
      note: 'Nota (opcional)',
      save: 'Guardar',
      cancel: 'Cancelar',
      correct: 'Corregir',
      correctTitle: 'Corregir un movimiento',
      correctHint: (amount: string) => `Se capturó ${amount}. Escribe el monto correcto.`,
      rightAmount: 'Monto correcto',
      correctionOf: 'Corrige un movimiento anterior',
      // DECISION (proposed, recommended default, 2026-12-25, #1530): correcting a receipt of a
      // closed corte's cash asks a manager's PIN before it saves, never a held correction after
      correctClosedNote:
        'Este efectivo es de un corte cerrado: para corregirlo se necesita el PIN de un gerente.',
      correctTypePin: (name: string) => pinAsk(name, 'para corregir este recibo'),
      correctNoApprovers:
        'Ningún gerente con PIN puede autorizarlo desde esta tablet. Pide a un gerente que lo corrija.',
      // #1028 (proposed): a person without the cash permission asks a manager's PIN on the spot
      approvalWho: 'Gerente que autoriza',
      approvalChoose:
        'Escribe el monto, elige el motivo y elige quién autoriza para escribir el PIN.',
      approvalTypePin: (name: string) => pinAsk(name, 'para autorizar este movimiento'),
      noApprovers:
        'Tú no puedes registrar movimientos de caja y ningún gerente con PIN puede autorizarlo desde esta tablet. Pide a un gerente que lo registre.',
      close: 'Cerrar turno',
      // #1822 (proposed, "mesas-abiertas"): asked once before the count when tables are open
      // DECISION (proposed, recommended default "cerrar-por-que", waiter loop r91, TM-1974): the
      // same warning also counts the dishes nobody sent and the bills paid in part. Text: "Hay 1
      // mesa abierta · 2 platillos sin enviar · 1 cuenta con pago parcial. ¿Cerrar el turno de
      // todos modos?" (each extra only when above 0).
      openTablesAsk: (count: number, unsent = 0, partial = 0) => {
        const facts = [
          count === 1 ? 'Hay 1 mesa abierta' : `Hay ${count} mesas abiertas`,
          ...(unsent > 0
            ? [unsent === 1 ? '1 platillo sin enviar' : `${unsent} platillos sin enviar`]
            : []),
          ...(partial > 0
            ? [partial === 1 ? '1 cuenta con pago parcial' : `${partial} cuentas con pago parcial`]
            : []),
        ];
        return `${facts.join(' · ')}. ¿Cerrar el turno de todos modos?`;
      },
      openTablesHint: 'Su venta cuenta en el corte en que se cierren.',
      openTablesGo: 'Cerrar de todos modos',
      openTablesBack: 'Volver',
      // #994, #1000: the drawer sum is too big to add up (the float, the cash payments or the
      // movements); the close waits for a manager to look at it
      tooBig:
        'El efectivo de este turno suma más de lo que el sistema puede contar, así que no se puede cerrar. Pide a un gerente que revise el fondo, los cobros en efectivo y los movimientos de caja: puede haber un monto mal escrito.',
      closeTitle: 'Contar el cajón',
      closeHint: 'Cuenta billetes y monedas. El sistema te dirá la diferencia cuando termines.',
      denomination: 'Denominación',
      howMany: 'Cuántos',
      // Wording proposed (D23), not yet approved: the stepper buttons of each denomination.
      less: 'Menos',
      more: 'Más',
      countedTotal: 'Contado',
      closeConfirm: 'Cerrar y ver el corte',
      // DECISION (proposed, recommended default "falta-motivo", 2026-12-28, #1998): when the count
      // differs from what the drawer should hold, one step asks why before the turno closes; above
      // $100.00 a reason is required, "Otro" always needs text. The manager reads it in Alertas.
      reasonTitle: 'Diferencia en el cajón',
      reasonAsk: '¿Por qué hay diferencia?',
      reasonChipChange: 'Cambio mal dado',
      reasonChipUnrecorded: 'Pago sin registrar',
      reasonChipOther: 'Otro',
      reasonNote: 'Nota',
      reasonOptional: '(opcional)',
      reasonNeedChip: 'Elige un motivo para cerrar.',
      reasonNeedText: 'Escribe el motivo.',
      reasonConfirm: 'Cerrar turno',
      closedTitle: 'Turno cerrado',
      // DECISION (proposed, recommended default, 2026-12-28, #1970, waiter loop r90): the corte's
      // top card says who closed the shift, not only the paper's "Cajero" below
      closedBy: (name: string, time: string) => `Cerró ${name} a las ${time}`,
      expected: 'Debía haber',
      counted: 'Contaste',
      difference: 'Diferencia',
      over: 'Sobra',
      short: 'Falta',
      exact: 'Cuadra',
      report: 'Corte de caja',
      reportClose: 'Listo',
      // DECISION (proposed, recommended default "corte-con-detalle", 2026-12-26, #1686): above the
      // corte, the day's voids, remakes and reversed payments as groups with their count, each
      // opening with one tap to who did what, who allowed it and when.
      casesTitle: 'Para revisar',
      casesVoids: 'Cancelaciones',
      casesRemakes: 'Rehechos',
      casesReversed: 'Cobros revertidos',
      casesTip: (amount: string) => `Propina ${amount}`,
      casesCost: (amount: string) => `costo ${amount}`,
      // DECISION (proposed, recommended default "descuentos-en-corte", 2026-12-27, #1800): the
      // discounts and courtesies as two more groups, by reason with their subtotals, then each
      // one with its bill, who gave it and when, and who allowed it. "Descuentos" counts the
      // courtesies too, so its list ends with them as one subtotal.
      casesDiscounts: 'Descuentos',
      casesCourtesies: 'Cortesías',
      casesCourtesiesApart: 'Cortesías (ver abajo)',
      newShift: 'Abrir otro turno',
      // DECISION (proposed, 2026-12-15, #175): counting a closed shift's drawer again.
      recount: 'Volver a contar el cajón',
      // DECISION (proposed, 2026-12-16, #1019): shown while the close is still going to the server.
      recountSending: 'Enviando el cierre al servidor. En cuanto llegue podrás volver a contar.',
      // DECISION (proposed, recommended default, 2026-12-28, #1970, waiter loop r90): the button
      // only shows the last corte again (its own "Volver a contar el cajón" recounts). #2000's
      // "Corregir conteo del último turno" gave way to it at the merge; reading or reprinting an
      // older corte is "Ver cortes anteriores"
      recountLast: 'Ver el corte del último turno',
      // #1028 (proposed): why the button above is missing while the last shift is held
      lastHeld:
        'El último turno cerrado está detenido: un gerente debe revisarlo antes de poder contarlo otra vez.',
      // DECISION (proposed, 2026-12-17, #175): shown on the closed shift's corte while it is held.
      closedHeld: 'Este turno quedó detenido: un gerente debe revisarlo. El conteo queda guardado.',
      recountTitle: 'Contar el cajón otra vez',
      recountHint:
        'Cuenta billetes y monedas de nuevo y di por qué. El conteo anterior queda en el historial.',
      recountWhy: 'Por qué lo cuentas otra vez',
      recountWhyPlaceholder: 'Por ejemplo: faltó contar un billete',
      recountConfirm: 'Guardar el nuevo conteo',
      recountDone: 'Conteo nuevo guardado.',
      // DECISION (proposed, 2026-12-26, #175 "recontar-pin"): the closer already saw what the
      // drawer should hold, so another manager's PIN saves the new count; the first count stays.
      recountPinNote:
        'Ya viste lo que debía haber. Para cambiar tu conteo, otro gerente lo autoriza con su PIN. El primer conteo queda en el corte.',
      recountChoose: 'Cuenta el cajón, di por qué y elige quién autoriza para escribir el PIN.',
      recountTypePin: (name: string) => pinAsk(name, 'para autorizar el nuevo conteo'),
      recountNoApprovers:
        'Ningún otro gerente con PIN puede autorizarlo desde esta tablet. Tu primer conteo queda guardado; pide a un gerente que revise el turno.',
      // DECISION (proposed, recommended default "recuento-marcado", TM-2264, blind loop r152): with
      // no other manager with a PIN here, the closer who may reopen saves it with her own PIN; the
      // corte says "Recontado sin segundo gerente" and the owner sees it in Alertas
      recountAloneNote:
        'Ya viste lo que debía haber. No hay otro gerente con PIN aquí: guarda el nuevo conteo con tu propio PIN. El corte dirá "Recontado sin segundo gerente" y el dueño lo verá en Alertas.',
      recountAloneChoose: 'Cuenta el cajón, di por qué y toca tu nombre para escribir tu PIN.',
      recountAloneTypePin: (name: string) => pinAsk(name, 'para guardar tu nuevo conteo'),
      // TM-2264: on the corte, beside the disabled "Volver a contar el cajón", before any counting
      recountNobody:
        'No se puede cambiar tu conteo desde esta tablet: ningún gerente con PIN puede autorizarlo.',
      noNetwork: 'Se guarda en esta tablet.',
    },
    errors: {
      prepared_needed: 'Di si los platillos ya se prepararon.',
      // #1831 (proposed): the dish was rung on a tablet whose clock was ahead of this one, so a
      // change from here would read as a cancellation; nothing is saved.
      change_clock:
        'No se pudo cambiar: la hora de esta tablet va atrás de la de la tablet que pidió el platillo. Revisa la hora o usa Anular y pídelo de nuevo.',
      nothing_voided: 'Esa estación no tiene platillos cancelados.',
      table_taken: 'Esa mesa ya tiene una cuenta abierta. Elige una mesa libre o une las cuentas.',
      not_dine_in: 'Esta cuenta no tiene mesa que cambiar.',
      bad_guests: 'Las personas son un número del 1 al 99.',
      bad_name: 'El nombre puede tener hasta 40 caracteres.',
      not_table_less: 'Las cuentas con mesa se llaman por su mesa.',
      bad_pickup: 'No se entendió la hora. Elige otra.',
      waiter_not_allowed: 'Esa persona no puede tomar cuentas.',
      merge_same: 'Elige otra cuenta: una cuenta no se une consigo misma.',
      // #1996: never a manager to "un gerente": what to do instead.
      merge_paid:
        'Una cuenta con cobros no se pasa a otra: une la otra con ella. Si las dos tienen cobros, cobra cada una por su lado.',
      merge_split:
        'Una cuenta dividida por platillo debe volver a una sola cuenta antes de unirse.',
      merge_location: 'Esas cuentas son de sucursales distintas.',
      merge_discounted:
        'Esta cuenta tiene un descuento sobre toda la cuenta. Quítalo antes de unirla; los descuentos de platillos sí pasan.',
      // DECISION (proposed, 2026-12-15, #929): the PIN's owner may not allow the join; a copy id
      // that cannot happen with an honest tablet.
      approver_not_allowed: 'Esa persona no puede autorizar esto. Elige a otro gerente.',
      // #2049 (proposed): the quick void no longer holds (90 s passed, the kitchen started it, or
      // the send has not reached the server yet): the sheet falls back to today's flow.
      quick_void_closed: 'Ya no se puede anular sin PIN. Contesta si se preparó y pide el PIN.',
      merge_copy_ids: 'No se pudo unir las cuentas. Inténtalo otra vez.',
      merge_note_long:
        'Las notas de las dos cuentas juntas son muy largas. Acorta una antes de unirlas.',
      shift_already_open: 'Esta tablet ya tiene un turno abierto.',
      permission_missing: 'No tienes permiso para hacer esto. Pide a un gerente que lo haga.',
      invalid_amount: 'Revisa el monto: debe ser en pesos y centavos, y mayor que cero.',
      reason_required: 'Elige el motivo.',
      nothing_to_correct: 'Ese ya es el monto que quedó registrado.',
      shift_closed: 'Este turno ya está cerrado.',
      count_required: 'Cuenta el efectivo antes de cerrar.',
      shift_not_closed: 'Este turno todavía está abierto.',
      // DECISION (proposed, 2026-12-15, #175): a recount waits until the server has the close it follows.
      shift_unsent:
        'Este turno todavía no llega al servidor. Espera a que la tablet se conecte y vuelve a intentarlo.',
      // DECISION (proposed, 2026-12-16, #1019): the close still going to the server, and a tablet
      // the server says is not paired to this location.
      shift_misplaced:
        'El servidor dice que esta tablet no está vinculada a este local, y por eso no recibe el cierre. Pide a un gerente que la vincule otra vez.',
      shift_refused:
        'El servidor no aceptó el cierre de este turno. Pide a un gerente que lo revise.',
      shift_resolved:
        'Un gerente ya fijó el conteo de este turno. Pídele que lo revise si hay que cambiarlo.',
      // DECISION (proposed, 2026-12-16, #1034): names no one, because the tablet no longer knows
      // who closed the shift, so this reaches the closer and anyone else who may close alike.
      recount_by_other:
        'Este cajón ya se contó otra vez. Un gerente debe revisar el turno antes de contarlo de nuevo.',
      shift_held:
        'Este turno está detenido: un gerente debe revisarlo antes de poder contarlo otra vez.',
      // DECISION (proposed, 2026-12-18, #1085): the same three refusals for a manager, who is the
      // one the plain texts above send the reader to.
      shift_held_manager:
        'Este turno está detenido. Revísalo y resuélvelo antes de contar el cajón otra vez.',
      // DECISION (proposed, 2026-12-18, #1105): no "revisión del turno" screen exists (only the
      // server's list, with no client yet), so this names none; and the same for the two
      // refusals of a close that never reached the server.
      shift_resolved_manager:
        'Un gerente ya fijó el conteo de este turno, y ya no se puede contar otra vez desde la tablet.',
      shift_refused_manager:
        'El servidor no aceptó el cierre de este turno. Avisa al equipo de Tamal para que lo revise.',
      shift_misplaced_manager:
        'El servidor dice que esta tablet no está vinculada a este local, y por eso no recibe el cierre. Desvincúlala y vuelve a vincularla desde Tamal en tu teléfono.',
      recount_by_other_manager:
        'Este cajón ya se contó otra vez. Revisa el turno antes de contarlo de nuevo.',
      // DECISION (proposed, 2026-12-26, #175 "recontar-pin")
      recount_needs_manager:
        'Ya viste lo que debía haber: otro gerente debe autorizar el nuevo conteo con su PIN.',
      // DECISION (proposed, "recuento-marcado", TM-2264): the server knows another manager with a
      // PIN at this location that the tablet did not, and kept the first count
      recount_refused_second:
        'El servidor no guardó tu nuevo conteo: en este local hay otro gerente con PIN. Tu primer conteo queda en el corte; pide a ese gerente que lo revise.',
      item_unavailable: 'Ese platillo está agotado.',
      // DECISION (proposed, 2026-12-29, #2131): an archived dish is "ya no está en el menú".
      item_archived: 'Ese platillo ya no está en el menú.',
      // DECISION (proposed, 2026-12-14, #720): refusals of a weight or a price typed on the sheet.
      weight_required: 'Escribe el peso en kilos.',
      weight_invalid: 'Revisa el peso: en kilos, de 0.001 a 1000, con hasta 3 decimales.',
      weight_too_small: 'Ese peso es menor al mínimo de este platillo.',
      price_required: 'Escribe el precio.',
      price_invalid: 'Revisa el precio: en pesos y centavos, mayor que cero.',
      // DECISION (proposed, 2026-12-14, #750): the tablet refuses an open price under the dish's floor.
      price_too_low: 'Ese precio es menor al mínimo de este platillo.',
      // DECISION (proposed, recommended default "platillo-libre", #1930): a dish not on the menu.
      name_required: 'Escribe el nombre del platillo.',
      price_needs_manager: 'Ese precio lo autoriza un gerente con su PIN.',
      // DECISION (proposed, 2026-12-14, #796): the line would charge under 1 peso.
      charge_too_low: 'Con sus opciones y cantidad, este platillo cobraría menos de $1.00.',
      modifiers_required: 'Falta elegir una opción obligatoria.',
      modifiers_too_many: 'Elegiste más opciones de las permitidas.',
      modifier_unavailable: 'Una de las opciones ya no está disponible.',
      line_sent: 'Ese artículo ya se envió a cocina.',
      line_voided: 'Ese artículo ya no está en el pedido.',
      line_not_sent: 'Ese artículo todavía no se envió: quítalo del pedido.',
      authorization_needed: 'Falta el PIN de un gerente para autorizarlo.',
      reason_needed: 'Elige el motivo.',
      // DECISION (proposed, 2026-12-14, #169): refusals of a discount.
      discount_invalid: 'Revisa el descuento: un porcentaje de 0 a 100 o un monto en pesos.',
      // DECISION (proposed, TM-2277): every ticked dish was already free.
      courtesy_kept: 'Ese platillo ya es cortesía: no se le puede dar otro descuento.',
      // DECISION (proposed, recommended default, TM-2117, waiter loop r120): a new price on a dish
      // with a discount is changed with the pencil, where a manager allows the discount again.
      line_discounted:
        'Ese artículo tiene un descuento y cambia de precio. Cámbialo con el lápiz para que un gerente vuelva a autorizar el descuento.',
      discount_over_price:
        'El descuento es mayor que el nuevo precio. Quita el descuento antes de cambiar el artículo.',
      // DECISION (proposed, recommended default "cortesia-por-plato", #1744)
      courtesy_qty_invalid: 'Elige cuántos son de cortesía: desde 1 y menos que los del platillo.',
      // A unit already paid (or given back) cannot be made free: the existing guards, in words.
      courtesy_paid:
        'Ese platillo ya está pagado, así que no se puede dar de cortesía. Si lo regresan después de cerrar la cuenta, usa Devolver un platillo.',
      courtesy_closed:
        'La cuenta ya está cerrada: no se puede dar una cortesía. Para regresar un platillo pagado usa Devolver un platillo.',
      pay_permission_missing: 'Tu puesto no puede cobrar. Pide a un cajero o gerente que lo haga.',
      sell_permission_missing:
        'Tu puesto no puede tomar pedidos. Pide a un mesero, cajero o gerente que lo haga.',
      // DECISION (proposed, 2026-12-23, TM-1441): "Listo" without `pos.kitchen`.
      kitchen_permission_missing: 'Tu puesto no puede marcar platillos como listos en Cocina.',
      order_not_open: 'Este pedido ya no está abierto.',
      not_awaiting_pickup: 'Este pedido ya se entregó o todavía no se cobra.',
      // DECISION (proposed, recommended default, waiter loop r26, #1695): "Juntar cuentas" refused.
      group_check_paid:
        'Esa cuenta ya tiene un cobro y se queda como está. Junta solo las que no han pagado.',
      group_too_few: 'Toca al menos dos cuentas para juntarlas.',
      group_not_split:
        'Para juntar cuentas, la mesa debe estar dividida por asiento o por platillo.',
      group_not_in_split: 'Una de esas cuentas ya no está en la división. Cierra y abre Cobrar.',
      group_nothing_to_group:
        'Esas cuentas ya se dividen platillos con otras cuentas; no hay nada solo de ellas que juntar.',
      group_closed: 'Este pedido ya no está abierto.',
      // DECISION (proposed, 2026-12-16, #168): a check with a payment that stands is not cancelled.
      order_has_payments:
        'Esta cuenta tiene un cobro. Revierte el cobro primero y luego cancela la cuenta.',
      // DECISION (proposed, recommended default (waiter loop r74), 2026-12-28, #1922): "Liberar
      // mesa" refused because another tablet added, sent or charged something meanwhile.
      table_not_empty: 'Esta mesa ya tiene algo en la cuenta y no se puede liberar.',
      // DECISION (proposed, 2026-12-18, #1036): a guest paying by QR is its own refusal.
      qr_in_progress:
        'Un invitado está pagando por QR. Espera a que termine y luego cancela la cuenta.',
      // DECISION (proposed, recommended default (waiter loop r58), #1854): "Cerrar cuenta ·
      // $0.00" refused, in its own words.
      zero_close_qr:
        'Un invitado está pagando por QR. Espera a que termine; si su pago no pasa, cierra la cuenta.',
      not_free: 'Esta cuenta ya no está en $0.00. Revísala y cóbrala.',
      // DECISION (proposed, 2026-12-28, #1994): "Se fue sin pagar" refused, in its own words.
      walkout_unsent: 'Primero envía o quita los platillos sin enviar.',
      nothing_due: 'Esta cuenta ya no debe nada. Ciérrala como siempre.',
      order_not_closed: 'Este pedido todavía no está cerrado.',
      payment_not_found: 'No encontramos ese cobro en el pedido.',
      already_reversed: 'Ese cobro ya se revirtió.',
      // #1610: a card can be undone for a minute, cash for 10 seconds: no number in the words.
      undo_expired: 'Ya pasó el tiempo para deshacerlo. Un gerente puede revertir el cobro.',
      undo_not_closed: 'Esta cuenta ya no está cerrada.',
      undo_reversed: 'Ese cobro ya se revirtió.',
      undo_not_method:
        'Solo se deshace un cobro en efectivo o con tarjeta. Un gerente puede revertir este.',
      undo_not_yours: 'Solo quien hizo el cobro puede deshacerlo. Un gerente puede revertirlo.',
      undo_not_last:
        'Solo se deshace el cobro que cerró la cuenta. Un gerente puede revertir este.',
      undo_not_found: 'No encontramos ese cobro en la cuenta.',
      qr_refund_only: 'Un cobro por QR no se revierte: un gerente lo reembolsa.',
      not_found: 'No encontramos ese platillo en el pedido.',
      not_saved:
        'Esta pestaña no guarda los pedidos. Cierra las otras pestañas de Tamal y recarga; si sigue igual, usa Chrome.',
      no_stations:
        'Este restaurante no tiene estaciones (cocina, barra). Un gerente puede agregarlas en Más, Estaciones.',
      device_not_ready: 'La tablet todavía no descarga el menú. Espera un momento.',
      no_open_shift: 'No hay un turno de caja abierto. Abre el turno en Caja antes de cobrar.',
      // DECISION (proposed, recommended default, 2026-12-24, #1449): a waiter's cash is handed to
      // the cashier, so it needs the cashier's open shift.
      no_open_shift_waiter:
        'No hay un turno de caja abierto. Pídele al cajero que abra la caja y vuelve a cobrar.',
      // DECISION (proposed, recommended default "devolver-platillo", 2026-12-26, #1679): a refund
      // of a dish of a closed bill is paid from this tablet's drawer, so it needs its open shift.
      no_open_shift_refund: 'Abre turno primero: la devolución sale del cajón de esta caja.',
      // DECISION (proposed, recommended default "cambiar-forma-de-pago", 2026-12-27, #1829): the
      // drawer that took the payment gives it back, so it is changed only there, while its shift
      // is open; else a manager reopens the bill.
      no_open_shift_change:
        'No hay turno abierto: un cobro solo se cambia en el cajón que lo recibió, con su turno abierto. Un gerente puede reabrir la cuenta.',
      other_drawer:
        'Ese cobro entró a otro cajón (otra caja o un turno ya cerrado): cámbialo desde esa caja, o un gerente reabre la cuenta.',
      tip_paid_out:
        'La propina de ese cobro ya se le pagó al mesero. Para cambiarlo, un gerente reabre la cuenta.',
      same_method: 'Ese cobro ya es de esa forma de pago.',
      change_refunded:
        'A ese cobro ya se le devolvió un platillo: para cambiarlo, un gerente reabre la cuenta.',
      change_fixed:
        'A ese cobro ya se le corrigió el cambio: para cambiarlo, un gerente reabre la cuenta.',
      dish_not_refundable: 'Ese platillo ya no se puede devolver. Revisa la cuenta.',
      refund_over_payment: 'Es más de lo que queda por devolver en ese cobro.',
      // #1851: another tablet's refund arrived while the sheet was open
      refund_changed:
        'La cuenta cambió mientras la veías. Revisa el monto y vuelve a escribir el PIN.',
      nothing_to_refund: 'Ya no queda nada por devolver en esta cuenta.',
      payment_reversed: 'Ese cobro ya se revirtió: no hay nada que devolver.',
      nothing_to_receive: 'Ya no hay efectivo por recibir de esa persona.',
      // DECISION (proposed, recommended default, 2026-12-24, #1474)
      hand_ins_pending:
        'Todavía hay efectivo de meseros por recibir. Recíbelo antes de cerrar, o pide a un gerente que cierre la caja con su PIN.',
      over_due: 'Es más de lo que falta por cobrar.',
      amount_invalid: 'Revisa el monto: debe ser en pesos y centavos.',
      tip_invalid: 'Revisa la propina: debe ser en pesos y centavos.',
      tendered_short: 'El efectivo recibido no alcanza para el cobro.',
      check_not_found: 'No encontramos esa cuenta en el pedido.',
      reference_invalid:
        'Escribe los últimos 4 dígitos o el código de aprobación del voucher. Nunca el número de la tarjeta.',
      transfer_reference_invalid:
        'Escribe la clave de rastreo de la transferencia: de 4 a 30 letras y números. Nunca un número de tarjeta ni una CLABE.',
      other_reference_invalid:
        'Escribe en pocas palabras qué es (hasta 30 letras y números, por ejemplo Vale 123).',
      paid_over_total:
        'Ese cambio dejaría la cuenta con más pagado de lo que cuesta. Cobra de menos o pide a un gerente que lo corrija.',
      check_paid_reopen:
        'Ese cambio volvería a abrir una cuenta que ya está pagada. Agrega el platillo en una cuenta sin pagar.',
      check_paid_discount:
        'Por el descuento de todo el pedido, ese platillo cambiaría lo que ya pagó una cuenta cobrada. Cóbralo en un pedido aparte.',
      // DECISION (proposed, recommended default, waiter loop r34, #1737): "Pasar a Cuenta 2"
      // refused. A payment is never rewritten, so what a check with a cobro holds stays.
      move_line_paid:
        'Ese platillo está en una cuenta que ya tiene un cobro, así que se queda ahí. Lo cobrado no se cambia.',
      move_check_paid:
        'Esa cuenta ya tiene un cobro: no se le pueden pasar platillos. Pásalo a una cuenta sin cobro.',
      move_not_split: 'Los platillos se pasan entre cuentas solo en una división por platillo.',
      move_not_in_split:
        'Esa cuenta ya no está en la división. Revisa las cuentas e intenta de nuevo.',
      move_line_gone: 'Ese platillo ya no está en el pedido.',
      move_same_check: 'Ese platillo ya está en esa cuenta.',
      invalid: 'No se pudo guardar el cambio. Intenta de nuevo.',
      unknown: 'No se pudo guardar el cambio. Intenta de nuevo.',
    },
  },
  unpaired: {
    revoked: 'Un gerente desvinculó esta tablet',
    unknown: 'Esta tablet ya no está vinculada',
    body: 'Esta tablet ya no está conectada con el restaurante. Para usarla otra vez, vincúlala con un QR nuevo.',
    again: 'Vincular de nuevo',
    leftover:
      'Esta pestaña no pudo borrar los datos del restaurante guardados en la tablet. Cierra las otras pestañas de Tamal y recarga esta página para que se borren.',
  },
  manager: {
    signInTitle: 'Entra con tu cuenta',
    email: 'Correo',
    password: 'Contraseña',
    signIn: 'Entrar',
    badLogin: 'Correo o contraseña incorrectos.',
    notSetUp: 'La entrada con cuenta aún no está configurada. Avisa a quien instaló Tamal.',
    sessionEnded: 'Tu sesión terminó. Entra de nuevo; lo que tu caja no ha enviado sigue guardado.',
    restoring: 'Abriendo tu sesión…',
    restoreOffline: 'No pudimos abrir tu sesión porque no hay internet. Revisa la conexión.',
    signInAgain: 'Entrar con mi contraseña',
    pickPlaceTitle: '¿En qué sucursal trabajas?',
    pickPlaceHint: 'Puedes cambiarla después con “Cambiar sucursal”.',
    changePlace: 'Cambiar sucursal',
    demoTitle: 'Entrar en modo de prueba',
    demoManager: 'Probar como gerente',
    demoOwner: 'Probar como dueño',
    signOut: 'Salir',
    pairTitle: 'Vincular una tablet',
    location: 'Sucursal',
    name: 'Nombre de la tablet',
    namePlaceholder: 'Caja 1',
    nameHint: 'Así la verás en la lista de tablets.',
    nameMissing: 'Escribe un nombre para la tablet.',
    nameTaken: (name: string) => `Ya hay una tablet llamada “${name}”. Usa otro nombre.`,
    create: 'Crear QR',
    noCamera: 'Esta caja no tiene cámara',
    noCameraHint: 'Te damos un código para escribirlo en la caja, en lugar del QR.',
    createTyped: 'Crear código',
    typeThis: (name: string) => `Escribe este código en la caja “${name}”.`,
    typedExpired: 'Este código ya venció. Toca “Nuevo código”.',
    newTyped: 'Nuevo código',
    scanThis: (name: string) => `Escanea este QR con la tablet “${name}”.`,
    expiresIn: 'Vence en',
    expired: 'Este QR ya venció. Toca “Nuevo QR”.',
    newCode: 'Nuevo QR',
    done: 'Cerrar',
    settingsTitle: 'Faltan los ajustes del restaurante',
    retry: 'Intentar de nuevo',
    toSettings: 'Ir a ajustes',
    forbidden: 'Tu cuenta no puede vincular tablets. Pídeselo al dueño.',
    back: 'Volver',
    settingsSaved: 'Ajustes guardados. Ya puedes crear el QR.',
  },
  settings: {
    title: 'Ajustes del restaurante',
    intro:
      'Guárdalos una vez para que las tablets puedan vincularse. Los puedes cambiar cuando quieras.',
    loading: 'Cargando los ajustes…',
    loadError: 'No se pudieron cargar los ajustes.',
    saveError: 'No se pudieron guardar los ajustes.',
    // No answer came: they may be stored.
    saveUnknown: 'No sabemos si se guardaron los ajustes. Revisa tu conexión e intenta de nuevo.',
    leftUnknown: 'No sabemos si se guardaron los ajustes. Ábrelos para revisarlos.',
    leaveSent: 'Lo que escribiste ya se envió, pero todavía no sabemos si se guardó.',
    saved: 'Ajustes guardados.',
    alsoChanged: (what: string) =>
      `También cambió: ${what}. Aquí sigue lo que escribiste; si guardas, se queda lo tuyo.`,
    views: 'Partes de Ajustes',
    restaurantView: 'Restaurante',
    colorsView: 'Tipos de gasto y colores',
    retry: 'Intentar de nuevo',
    iva: 'IVA',
    iva16: '16 % (general)',
    iva8: '8 % (zona fronteriza)',
    ivaHint: 'Se aplica a los platillos nuevos. Lo ya vendido conserva su IVA.',
    tips: 'Propinas sugeridas (%)',
    tipsHint: 'Separa con comas. Por ejemplo: 10, 15, 20.',
    tipsError: 'Escribe de 1 a 10 porcentajes entre 0 y 100, separados por comas.',
    voidReasons: 'Motivos para cancelar',
    discountReasons: 'Motivos de descuento',
    reason: 'Motivo',
    remove: (label: string) => (label.trim() === '' ? 'Quitar motivo' : `Quitar “${label.trim()}”`),
    add: 'Agregar motivo',
    reasonsError: 'Deja al menos un motivo en esta lista.',
    save: 'Guardar ajustes',
    cancel: 'Volver sin guardar',
  },
  tablets: {
    title: 'Tablets vinculadas',
    loading: 'Cargando las tablets…',
    empty: 'Todavía no hay tablets vinculadas. Crea un QR para vincular la primera.',
    loadError: 'No se pudo cargar la lista de tablets.',
    retry: 'Intentar de nuevo',
    unpair: 'Desvincular',
    confirmTitle: (name: string) => `¿Desvincular “${name}”?`,
    confirmBody:
      'La tablet deja de funcionar la próxima vez que se conecte. Lo que no haya enviado se queda guardado en ella y llega cuando la vincules de nuevo con un QR nuevo.',
    confirmYes: 'Sí, desvincular',
    cancel: 'Cancelar',
    unpaired: (name: string) => `“${name}” quedó desvinculada.`,
    unpairUnknown: (name: string) =>
      `No sabemos si “${name}” quedó desvinculada. Revisa la lista e intenta de nuevo.`,
    paired: (name: string) => `“${name}” quedó vinculada.`,
    isNew: 'Nueva',
  },
  menu: {
    title: 'Platillos',
    search: 'Buscar platillo',
    allCategories: 'Todas las categorías',
    categoryFilter: 'Filtrar por categoría',
    newItem: 'Nuevo platillo',
    loading: 'Cargando el menú…',
    loadError: 'No se pudo cargar el menú.',
    retry: 'Intentar de nuevo',
    empty: 'Todavía no hay platillos. Crea el primero.',
    emptySearch: 'Ningún platillo coincide con lo que buscas.',
    listLabel: 'Platillos del menú',
    noCategory: 'Sin categoría',
    soldOut: 'Agotado',
    createTitle: 'Nuevo platillo',
    name: 'Nombre',
    nameError: 'Escribe un nombre de hasta 120 letras.',
    nameTaken: 'Ya existe un platillo con ese nombre.',
    category: 'Categoría',
    pickCategory: 'Elige una categoría',
    categoryArchived: (name: string) => `${name} (archivada)`,
    categoryError: 'Elige una categoría.',
    newCategory: 'Nueva categoría',
    newCategoryName: 'Nombre de la categoría nueva',
    price: 'Precio con IVA',
    // DECISION (proposed, 2026-12-14, TM-820): with several locations, an existing dish's price
    // is edited for "Todas las sucursales" (the default, as before) or for one location. Picking
    // another replaces the price shown with the one that place sells at; the label and the hint
    // name the place, and the notice after saving says where the new price holds.
    priceAtLabel: 'Precio para',
    priceAtAll: 'Todas las sucursales',
    priceAtAllHint: 'El precio nuevo vale en todas las sucursales.',
    priceAtHint: (place: string) =>
      `Solo cambia el precio en ${place}. Las demás sucursales no cambian.`,
    priceIn: (place: string) => `Precio con IVA en ${place}`,
    priceReading: 'Leyendo el precio de esa sucursal…',
    priceReadError: 'No se pudo leer el precio de esa sucursal. Se muestra el de todas.',
    savedPriceAt: (name: string, place: string, price: string) =>
      `“${name}” se guardó: ${price} en ${place}.`,
    priceError: 'Escribe un precio en pesos, con hasta dos decimales.',
    // DECISION (proposed, 2026-12-14, #750): the floor of an open-price dish, shown only for one.
    minPrice: 'Precio mínimo',
    minPriceHint:
      'La tablet no deja vender este platillo por menos. Déjalo vacío para no poner mínimo.',
    minPriceError: 'Escribe un precio mínimo en pesos, mayor que cero, o déjalo vacío.',
    // DECISION (proposed, 2026-12-25, #1544): what the dish has and its allergens, for the waiters.
    description: 'Qué lleva',
    descriptionHint:
      'Lo leen los meseros cuando un cliente pregunta. Ej.: tortilla de maíz, pastor, piña.',
    descriptionError: 'Escribe hasta 240 caracteres.',
    allergensLegend: 'Alérgenos que contiene',
    allergensHint:
      'Si no marcas ninguno, el punto de venta dice “Sin información de alérgenos; pregunta en cocina”.',
    // DECISION (proposed, 2026-12-14, #158): the dish form's tax and station fields.
    tax: 'IVA',
    taxDefault: 'Como el restaurante',
    taxOption: (percent: string) => (percent === '0' ? 'Sin IVA (0 %)' : `IVA ${percent} %`),
    station: 'Estación',
    stationNone: 'Ninguna: no se imprime',
    stationArchived: 'Estación archivada',
    // DECISION (proposed, 2026-12-14, TM-743): when the server refuses a dish for every location
    // (a manager limited to one of several), the dish is made for that location and the notice
    // says so.
    // DECISION (proposed, 2026-12-14, TM-765): a manager limited to several locations is refused
    // a dish for every location; the form asks in which one the dish is sold. A new category is
    // every location's, so it is refused too and the text says who can make it.
    placeNeeded:
      'Tu cuenta no puede crear platillos para todas las sucursales. Elige en cuál se venderá.',
    placeLabel: 'Sucursal del platillo',
    placePick: 'Elige una sucursal',
    categoryLimited:
      'Una categoría nueva es de todo el restaurante y tu cuenta solo ve algunas sucursales. Pídele a un dueño o administrador que la cree.',
    createdHere: (name: string, place: string) => `“${name}” quedó en el menú, solo en ${place}.`,
    create: 'Crear platillo',
    save: 'Guardar cambios',
    cancel: 'Cancelar',
    nothingChanged: 'No cambiaste nada.',
    duplicate: 'Duplicar',
    duplicateUnsaved: 'Guarda tus cambios antes de duplicar.',
    archive: 'Archivar',
    archiveTitle: (name: string) => `¿Archivar “${name}”?`,
    archiveBody: 'Ya no se podrá vender, pero sigue en los reportes de lo que ya se vendió.',
    archiveYes: 'Sí, archivar',
    created: (name: string) => `“${name}” quedó en el menú.`,
    saved: (name: string) => `“${name}” se guardó.`,
    archived: (name: string) => `“${name}” se archivó.`,
    saveError: 'No se pudo guardar. Intenta de nuevo.',
    changedMeanwhile:
      'Este platillo cambió desde que lo viste. Lo que escribiste se conservó y lo demás ya está al día: revisa y guarda otra vez.',
    noAnswer: 'No llegó la respuesta: puede que sí se haya guardado. Intenta de nuevo.',
    sentBefore: 'Lo que mandaste antes sí se guardó.',
    saveOrClose: 'Guarda otra vez para dejarlo como lo ves aquí, o cierra.',
    restNotSaved: 'Lo demás no se guardó.',
    restNotRead: 'Lo demás no se guardó. Intenta de nuevo.',
    unread:
      'Sigue sin saberse si se guardó lo que mandaste. Intenta de nuevo, o cierra y revísalo en la lista.',
    markChanged:
      '“Agotado” cambió desde que abriste el platillo y quedó como está ahora. Revisa y guarda otra vez.',
    bothChanged:
      'El platillo y su “Agotado” cambiaron desde que lo viste. Lo que escribiste se conservó y lo demás ya está al día: revisa y guarda otra vez.',
    archivedMeanwhile: (name: string) =>
      `“${name}” ya no está en el menú: se archivó mientras lo editabas.`,
    changesNotSaved: 'Tus cambios no se guardaron.',
    notArchived: 'No se archivó: el platillo sigue en el menú. Intenta de nuevo.',
    notReread: 'No se pudo leer cómo está el platillo y no se guardó nada. Intenta de nuevo.',
    panelTabs: 'Secciones del platillo',
    tabInfo: 'Datos',
    tabRecipe: 'Receta',
    // #2066: the recipe and the cost of a dish, in its panel. Facts only: no target, no advice.
    recipe: {
      loading: 'Cargando la receta…',
      loadError: 'No se pudo cargar la receta.',
      search: 'Agregar insumo',
      already: 'Ya está en la receta',
      unpriced: 'Sin precio',
      usable: (pct: string) => `se aprovecha ${pct} %`,
      qtyOf: (name: string) => `Cantidad de ${name}`,
      unitOf: (name: string) => `Unidad de ${name}`,
      priceOf: (name: string, unit: string) => `Precio de ${name} por ${unit}`,
      price: 'Precio',
      portions: 'Porciones que salen',
      portionsError: 'Escribe cuántas porciones salen.',
      perPortion: 'por porción',
      none: 'Sin receta',
      withCard: 'Utilidad con tarjeta',
      failed: (why: string) => `La receta no se guardó. ${why}`,
      priceFailed: (name: string, why: string, recipe: boolean) =>
        recipe
          ? `El precio de ${name} y la receta no se guardaron. ${why}`
          : `El precio de ${name} no se guardó. ${why}`,
      noAnswer:
        'No llegó la respuesta de la receta: puede que sí se haya guardado. Intenta de nuevo.',
      priceNoAnswer: (name: string, recipe: boolean) =>
        `No llegó la respuesta del precio de ${name}: puede que sí se haya guardado. ${recipe ? 'La receta todavía no se guarda. ' : ''}Intenta de nuevo.`,
      priceSaved: (name: string, price: string) => `El precio de ${name} se guardó: ${price}.`,
      review: 'Revisa y guarda otra vez.',
      costChanged: (cost: string | null) =>
        `El costo cambió mientras editabas: ahora ${cost === null ? 'está incompleto' : `es ${cost}`}. Revisa y guarda otra vez.`,
      archivedLine: (name: string) => `${name} está archivado: así no se puede guardar la receta.`,
      unitGone: (name: string, unit: string) =>
        `${name} ya no tiene la unidad “${unit}”: así no se puede guardar la receta.`,
      unread: (what: string) =>
        `Sigue sin saberse si se guardó ${what}. Intenta de nuevo, o cierra y revísalo después.`,
      theRecipe: 'la receta',
      thePrice: (name: string) => `el precio de ${name}`,
      notRead: 'No se pudo leer cómo está la receta y no se guardó nada. Intenta de nuevo.',
      changed:
        'Esta receta cambió desde que la viste. Lo que escribiste se conservó y lo demás ya está al día: revisa y guarda otra vez.',
      priced: (name: string, price: string) =>
        `${name} ya tiene otro precio: ${price}. Revisa y guarda otra vez.`,
    },
    tabsLabel: 'Qué quieres editar',
    tabDishes: 'Platillos',
    tabGroups: 'Modificadores',
    tabCategories: 'Categorías',
    // DECISION (proposed, recommended default, TM-1934, waiter loop r79): the "Categorías" tab
    // of Menú. Words as the issue proposed them; hiding a category the server refuses while it
    // still has dishes on sale, so the button waits and says why.
    categories: {
      list: 'Categorías del menú',
      hint: 'Así salen en la tablet, de izquierda a derecha.',
      firstNote: '“Lo más pedido” siempre va primero.',
      loading: 'Cargando las categorías…',
      loadError: 'No se pudieron cargar las categorías.',
      empty: 'Todavía no hay categorías. Crea la primera con “Nueva categoría”.',
      newCategory: 'Nueva categoría',
      newLabel: 'Nombre de la nueva categoría',
      create: 'Crear',
      created: (name: string) => `Categoría “${name}” creada. Sale al final de la lista.`,
      undo: 'Deshacer',
      undone: 'Listo, quedó como estaba.',
      dishes: (n: number) => (n === 1 ? '1 platillo' : `${String(n)} platillos`),
      hiddenTag: 'Oculta: no sale en la tablet',
      first: 'Poner primero',
      firstWhat: (name: string) => `Poner ${name} primero`,
      rename: 'Renombrar',
      renameWhat: (name: string) => `Renombrar ${name}`,
      renameLabel: 'Nombre de la categoría',
      nameError: 'Escribe un nombre de hasta 120 caracteres.',
      hide: 'Ocultar',
      hideWhat: (name: string) => `Ocultar ${name}`,
      show: 'Mostrar',
      showWhat: (name: string) => `Mostrar ${name}`,
      hideBlocked:
        'Tiene platillos a la venta. Para ocultarla, archívalos o cámbialos de categoría.',
      movedFirst: (name: string) => `“${name}” va primero.`,
      moved: (name: string) => `“${name}” se movió.`,
      renamed: (name: string) => `Categoría “${name}” guardada.`,
      hidden: (name: string) => `“${name}” ya no sale en la tablet.`,
      shown: (name: string) => `“${name}” vuelve a salir en la tablet.`,
    },
    groupsLegend: 'Modificadores que se preguntan',
    groupsHint: 'Se preguntan en el orden en que los marques.',
    groupsNone: 'Todavía no hay grupos de modificadores. Créalos en la pestaña Modificadores.',
    groupArchived: 'archivado',
    groupOrder: (n: number) => `Se pregunta en el lugar ${String(n)}`,
    soldOutTitle: 'Agotado',
    onSale: 'A la venta',
    markSoldOut: 'Marcar como agotado',
    backOnSale: 'Volver a vender',
    soldOutLocation: 'Sucursal',
    soldOutReadError: 'No se pudo leer si está agotado en esa sucursal.',
    soldOutDone: (name: string) => `“${name}” quedó agotado.`,
    backOnSaleDone: (name: string) => `“${name}” se vende otra vez.`,
    // #1967 (proposed, recommended default "agotados", waiter loop r88)
    soldOutChip: (n: number) => `Agotados (${String(n)})`,
    soldOutNone: 'Nada está agotado.',
    backAvailable: 'Volver a disponible',
    backAvailableFor: (name: string) => `Volver a disponible: ${name}`,
  },
  modifiers: {
    newGroup: 'Nuevo grupo',
    loading: 'Cargando los modificadores…',
    loadError: 'No se pudieron cargar los modificadores.',
    retry: 'Intentar de nuevo',
    empty: 'Todavía no hay grupos de modificadores. Crea el primero.',
    listLabel: 'Grupos de modificadores',
    required: 'Obligatorio',
    optional: 'Opcional',
    options: (n: number) => (n === 1 ? '1 opción' : `${String(n)} opciones`),
    createTitle: 'Nuevo grupo',
    editTitle: 'Editar grupo',
    name: 'Nombre del grupo',
    nameError: 'Escribe un nombre de hasta 120 letras.',
    nameHint: 'Por ejemplo: Término de la carne, Extras, Tamaño.',
    min: 'Mínimo por elegir',
    max: 'Máximo por elegir',
    minHint: '0 si no es obligatorio; 1 si siempre hay que elegir.',
    minError: 'Escribe un número entero, que no pase del máximo ni de las opciones que hay.',
    maxError: 'Escribe un número entero de 1 en adelante, que no pase de las opciones que hay.',
    optionsLegend: 'Opciones',
    optionName: (n: number) => `Nombre de la opción ${String(n)}`,
    optionPrice: (n: number) => `Precio extra de la opción ${String(n)}`,
    optionPriceHint: 'En pesos. Vacío si no cuesta; con un signo menos si descuenta.',
    optionRowError: 'Cada opción necesita un nombre y, si lleva precio, un monto en pesos.',
    optionsError: 'Agrega al menos una opción con nombre.',
    addOption: 'Agregar opción',
    removeOption: (n: number) => `Quitar la opción ${String(n)}`,
    moveUp: (n: number) => `Subir la opción ${String(n)}`,
    moveDown: (n: number) => `Bajar la opción ${String(n)}`,
    create: 'Crear grupo',
    save: 'Guardar cambios',
    cancel: 'Cancelar',
    nothingChanged: 'No cambiaste nada.',
    archive: 'Archivar',
    archiveTitle: (name: string) => `¿Archivar “${name}”?`,
    archiveBody:
      'Si algún platillo activo todavía lo usa, no se podrá archivar: quítaselo primero. Lo ya vendido no cambia.',
    archiveYes: 'Sí, archivar',
    created: (name: string) => `El grupo “${name}” quedó creado.`,
    saved: (name: string) => `El grupo “${name}” se guardó.`,
    archived: (name: string) => `El grupo “${name}” se archivó.`,
    saveError: 'No se pudo guardar. Intenta de nuevo.',
    changedMeanwhile:
      'Este grupo cambió desde que lo viste. Lo que escribiste se conservó y lo demás ya está al día: revisa y guarda otra vez.',
  },
  modules: MODULES_ES,
  admin: ADMIN_ES,
  dishCosts: COSTING_ES,
  shell: {
    /** The navigation's name, read by screen readers. */
    nav: 'Secciones',
    more: 'Más',
    /** From the office to the tables, and back to the page that was open. */
    toPos: 'Punto de venta',
    back: 'Volver',
    backLabel: 'Volver a administración',
    /** The way to the office for who started on the tables (a manager's PIN). */
    toOffice: 'Negocio',
    pending: 'pendientes',
    // TM-2140 (proposed, recommended default; waiter loop r127): the first system Back on a place
    exitHint: 'Toca Atrás otra vez para salir',
    building: 'En construcción',
    notYet: 'Esta pantalla todavía no existe. Aquí va a estar:',
    // #1859 (proposed, "mas-vendido"; waiter loop r59): Reportes on a PIN tablet is no dead end
    reportsOnTablet: 'Reportes completos: en Tamal web.',
    reportsToday: 'Lo vendido hoy, por hora, por mesero y por platillo, está en Ventas de hoy.',
    reportsOpenToday: 'Ver Ventas de hoy',
    sectionsOf: (module: string) => `Secciones de ${module}`,
    loadFailedTitle: 'No se pudo cargar esta sección',
    loadFailedBody: 'Revisa tu conexión e intenta de nuevo.',
    reload: 'Recargar la app',
    noModulesTitle: 'Tu rol no tiene secciones en la app',
    noModulesBody: 'Pídele a quien administra el restaurante que revise tu rol.',
    /** A tablet whose person has no POS place, before the server has answered for the PIN. */
    loadPlacesFailedTitle: 'No pudimos cargar tus secciones',
    loadPlacesFailedBody:
      'Lo intentamos de nuevo cada minuto. Si sigue igual, avisa a quien administra el restaurante.',
    waiting: 'Tus secciones aparecen cuando la tablet se conecte con Tamal.',
    offline: 'Sin conexión. Lo que necesita internet se actualiza al volver.',
    serverUnreachable: 'Sin conexión con el servidor. Seguimos intentando.',
  },
} as const;

/** The screen for a browser engine too old for the layouts (#1207; `engineCheck.ts`). */
export const ENGINE_ES = {
  title: 'Hay que actualizar esta tablet',
  lead: 'Tamal necesita una versión más nueva del navegador de la tablet para mostrarse bien.',
  stepsTitle: 'Qué hacer',
  steps: [
    'Abre Google Play en la tablet.',
    'Busca «Android System WebView» y toca Actualizar.',
    'Busca «Google Chrome» y toca Actualizar.',
    'Vuelve a abrir Tamal.',
  ],
  help: 'Si no aparece Actualizar, avisa a quien administra el restaurante.',
  /** The same screen on an iPad or iPhone (#1209; the Android steps do not exist there). */
  apple: {
    steps: [
      'Abre Ajustes, toca General y luego Actualización de software.',
      'Actualiza a iPadOS 16 o iOS 16, o a una versión más nueva.',
      'Vuelve a abrir Tamal.',
    ],
    help: 'Si el aparato no se puede actualizar, avisa a quien administra el restaurante.',
  },
} as const;
