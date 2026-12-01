/**
 * Everything a person reads, in Mexican Spanish, in one place. Screens never hold text of
 * their own, so wording is reviewed (and one day translated) in this file only.
 */
export const es = {
  appName: 'Tamal',
  proofTag: 'Prueba de stack',
  status: {
    starting: 'Abriendo…',
    syncing: 'Sincronizando',
    upToDate: 'Al día',
    offline: 'Sin conexión',
  },
  savedAt: (time: string) => `Datos guardados en este dispositivo: ${time}`,
  noLocalData: 'Aún no hay datos en este dispositivo. Conéctate una vez para descargarlos.',
  notPersistent: 'Este navegador no guarda los datos al cerrar. Usa la app instalada.',
  refresh: 'Actualizar',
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
  // The test ticket carries every Spanish character a printer can get wrong, in both cases
  // (the note line is printed in capitals).
  table: 'Mesa de prueba (ñ á é í ó ú ü)',
  testNote: 'Año nuevo, ¿más piña? ¡Sí!',
  defaultStation: 'Cocina',
  roles: {
    owner: 'Dueño',
    admin: 'Administrador',
    manager: 'Gerente',
    cashier: 'Cajero',
    waiter: 'Mesero',
    kitchen: 'Cocina',
  } as Readonly<Record<string, string>>,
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
