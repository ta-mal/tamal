/** Every word a person reads in the app, in Mexican Spanish (tú). */
import type { Role } from '@tamal/api-client';

export const ROLE_ES: Record<Role, string> = {
  owner: 'Dueño',
  admin: 'Administración',
  manager: 'Gerente',
  cashier: 'Caja',
  waiter: 'Mesero',
  kitchen: 'Cocina',
  support: 'Soporte',
};

export function clock(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const S = {
  welcome: {
    title: 'Esta tablet todavía no está vinculada',
    body: 'Pide al gerente que abra Tamal en su teléfono y te muestre el código QR de vinculación.',
    scan: 'Escanear el QR',
    manager: 'Soy gerente: crear un QR',
  },
  scan: {
    title: 'Escanea el QR del gerente',
    hint: 'Apunta la cámara al código en el teléfono del gerente.',
    starting: 'Abriendo la cámara…',
    denied:
      'No pudimos usar la cámara. Permite el acceso a la cámara en el navegador e intenta de nuevo.',
    noCamera:
      'No encontramos una cámara. También puedes abrir el QR con la app de cámara de esta tablet.',
    notTamal: 'Ese código no es de Tamal. Escanea el QR del teléfono del gerente.',
    retry: 'Intentar de nuevo',
    cancel: 'Cancelar',
  },
  confirm: {
    looking: 'Revisando el código…',
    title: 'Vincular esta tablet',
    place: (tenant: string, location: string) => `${tenant}, ${location}`,
    expires: (time: string) => `El código vence a las ${time}.`,
    pair: 'Vincular',
    cancel: 'Cancelar',
  },
  pairing: {
    pairing: 'Vinculando…',
    downloading: 'Descargando al personal de la sucursal…',
    busy: (s: number) => `El servidor está ocupado. Lo intentamos de nuevo en ${s} s.`,
    again: 'Intentar de nuevo',
    otherQr: 'Escanear otro QR',
    offline: 'No hay conexión con el servidor. Revisa el internet de la tablet.',
  },
  lock: {
    who: '¿Quién eres?',
    nobody:
      'Nadie tiene PIN en esta sucursal todavía. El gerente puede asignarlos desde su cuenta, en Personal.',
    hello: (name: string) => `Hola, ${name}. Escribe tu PIN.`,
    wrong: (left: number) =>
      left === 1
        ? 'PIN incorrecto. Te queda 1 intento.'
        : `PIN incorrecto. Te quedan ${left} intentos.`,
    wait: (t: string) => `Demasiados intentos. Espera ${t} para volver a intentar.`,
    erase: 'Borrar',
    other: 'Cambiar de persona',
    idle: 'Se bloqueó por inactividad.',
    offline: 'Sin internet: puedes entrar igual.',
    checking: 'Revisando…',
    cantCheck: 'Este PIN no se puede revisar en esta tablet. Pide al gerente que lo cambie.',
    enter: 'Entrar',
  },
  home: {
    hello: (name: string) => `Hola, ${name}`,
    where: (role: string, location: string) => `${role} en ${location}`,
    next: 'Aquí abrirá la venta. Por ahora puedes bloquear la tablet para el siguiente turno.',
    online: 'Conectada con la oficina',
    offline: 'Sin internet: la tablet sigue funcionando.',
    lock: 'Bloquear',
  },
  unpaired: {
    revoked: 'Un gerente desvinculó esta tablet',
    unknown: 'Esta tablet ya no está vinculada',
    body: 'Ya no puede sincronizar. Para usarla otra vez, vincúlala con un QR nuevo.',
    again: 'Vincular de nuevo',
  },
  tablet: (name: string, prefix: string) => `${name} (folio ${prefix})`,
  manager: {
    signInTitle: 'Entra con tu cuenta',
    email: 'Correo',
    password: 'Contraseña',
    signIn: 'Entrar',
    badLogin: 'Correo o contraseña incorrectos.',
    demoTitle: 'Entrar al servidor de prueba',
    demoAs: (role: string) => `Entrar como ${role.toLowerCase()}`,
    signOut: 'Salir',
    pairTitle: 'Vincular una tablet',
    location: 'Sucursal',
    name: 'Nombre de la tablet',
    namePlaceholder: 'Caja 1',
    nameHint: 'Así la verás en la lista de tablets.',
    nameMissing: 'Escribe un nombre para la tablet.',
    create: 'Crear QR',
    scanThis: (name: string) => `Escanea este código con la tablet “${name}”.`,
    expiresIn: (t: string) => `Vence en ${t}`,
    expired: 'Este código ya venció.',
    newCode: 'Nuevo código',
    done: 'Listo',
    forbidden: 'Tu cuenta no puede vincular tablets. Pídeselo al dueño.',
    back: 'Volver',
  },
} as const;
