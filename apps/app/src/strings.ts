/** Every word a person reads in the app, in Mexican Spanish (tú). */
import type { Role } from '@tamal/api-client';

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
export function clock(ms: number): string {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return s === 1 ? '1 segundo' : `${s} segundos`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`;
}

export const S = {
  welcome: {
    title: 'Esta tablet todavía no está vinculada',
    body: 'Pide al gerente que abra Tamal en su teléfono y te muestre el QR para vincularla.',
    scan: 'Escanear el QR',
    manager: 'Entrar como gerente',
  },
  scan: {
    title: 'Escanea el QR del gerente',
    hint: 'Apunta la cámara al QR en el teléfono del gerente.',
    starting: 'Abriendo la cámara…',
    denied:
      'La cámara está bloqueada. Permite el acceso a la cámara en los ajustes de esta tablet y toca “Intentar de nuevo”.',
    noCamera:
      'Esta tablet no tiene cámara disponible. Abre la app de cámara de la tablet y escanea el QR desde ahí.',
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
    waitTitle: 'Demasiados intentos',
    wait: (name: string) => `${name} puede intentar de nuevo en`,
    erase: 'Borrar',
    other: 'Cambiar de persona',
    idle: 'La tablet se bloqueó porque nadie la usó. Escribe tu PIN para seguir.',
    alreadyPaired: (location: string) =>
      `Esta tablet ya está vinculada a ${location}. Para cambiarla de lugar, un gerente debe desvincularla primero.`,
    offline: 'Sin internet: puedes entrar con tu PIN.',
    checking: 'Revisando…',
    cantCheck: 'Esta tablet no puede revisar tu PIN. Pide al gerente que lo cambie.',
  },
  home: {
    hello: (name: string) => `Hola, ${name}`,
    where: (role: string, location: string) => `${role} en ${location}`,
    next: 'Todavía no se pueden abrir ventas desde aquí. Por ahora, bloquea la tablet al terminar tu turno.',
    online: 'Con internet',
    offline: 'Sin internet: la tablet sigue funcionando.',
    lock: 'Bloquear',
  },
  unpaired: {
    revoked: 'Un gerente desvinculó esta tablet',
    unknown: 'Esta tablet ya no está vinculada',
    body: 'Esta tablet ya no está conectada con el restaurante. Para usarla otra vez, vincúlala con un QR nuevo.',
    again: 'Vincular de nuevo',
  },
  manager: {
    signInTitle: 'Entra con tu cuenta',
    email: 'Correo',
    password: 'Contraseña',
    signIn: 'Entrar',
    badLogin: 'Correo o contraseña incorrectos.',
    notSetUp: 'La entrada con cuenta aún no está configurada. Avisa a quien instaló Tamal.',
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
    paired: (name: string) => `“${name}” quedó vinculada.`,
    isNew: 'Nueva',
  },
} as const;
