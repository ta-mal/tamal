/** A table's label that already says "Mesa" ("Mesa 5") needs no second one in front. */
const isMesa = (label: string) => /^mesa(?![a-záéíóúüñ])/i.test(label);
/** "Mesa “9”", or "“Mesa 5”" when the label says it already. */
const quotedTable = (label: string) => (isMesa(label) ? `“${label}”` : `Mesa “${label}”`);

/** The words of the floor and station screens (Mexican Spanish, tú). Part of `S.admin`. */
export const ADMIN_ES = {
  common: {
    place: 'Sucursal',
    noPlace: 'Tu cuenta no tiene sucursales. Pídele al dueño que te asigne una.',
    retry: 'Intentar de nuevo',
    save: 'Guardar',
    cancel: 'Cancelar',
    confirmYes: 'Sí, archivar',
    // Only said when no answer came: it may be stored.
    saveError: 'No se pudo guardar. Revisa tu conexión e intenta de nuevo.',
    // No answer came: it may be stored.
    saveUnknown: 'No sabemos si se guardó. Revisa tu conexión e intenta de nuevo.',
    stillUnknown: (why: string) => `No sabemos si se guardó. ${why}`,
    leftUnknown: 'No sabemos si se guardó. Revísalo en la lista.',
    gone: 'Eso ya no existe o cambió. Estamos actualizando la lista.',
    editWord: 'Editar',
    archiveWord: 'Archivar',
    up: (what: string) => `Subir ${what}`,
    down: (what: string) => `Bajar ${what}`,
    edit: (what: string) => `Editar ${what}`,
    archive: (what: string) => `Archivar ${what}`,
  },
  floor: {
    loading: 'Cargando el salón…',
    loadError: 'No se pudo cargar el salón.',
    noAreas: 'Todavía no hay áreas. Agrega la primera, por ejemplo “Salón” o “Terraza”.',
    areaName: 'Nombre del área',
    areaPlaceholder: 'Terraza',
    addArea: 'Agregar área',
    areaError: 'Escribe un nombre de hasta 120 caracteres.',
    areaAdded: (name: string) => `Área “${name}” agregada.`,
    areaSaved: (name: string) => `Área “${name}” guardada.`,
    areaMoved: (name: string) => `Área “${name}” movida.`,
    areaArchived: (name: string) => `Área “${name}” archivada.`,
    archiveAreaTitle: (name: string) => `¿Archivar el área “${name}”?`,
    archiveAreaBody:
      'Deja de aparecer en las tablets. Las ventas que ya se hicieron en ella se conservan. Si tiene mesas, archívalas primero.',
    tableLabel: 'Número o nombre de la mesa',
    tableSeats: 'Lugares (opcional)',
    addTable: 'Agregar mesa',
    tables: (n: number) => (n === 1 ? '1 mesa' : `${n} mesas`),
    upWord: 'Subir',
    downWord: 'Bajar',
    archiveTable: 'Archivar mesa',
    moveUnknown: 'No sabemos si se movió. Revisa el orden e intenta de nuevo.',
    // A label is a number or a name ("5", "T1", "Barra 1"); one that already says "Mesa" stays.
    tableName: (label: string) => (isMesa(label) ? label : `Mesa ${label}`),
    tableWhat: (label: string) => (isMesa(label) ? label : `mesa ${label}`),
    seats: (n: number) => (n === 1 ? '1 lugar' : `${n} lugares`),
    labelError: 'Escribe el número o nombre de la mesa, de hasta 20 caracteres.',
    seatsError: 'Los lugares son un número entero de 1 a 999, o déjalo vacío.',
    labelTaken: (label: string) =>
      `Ya hay una mesa “${label}” en esta sucursal. Usa otro número o nombre.`,
    tableAdded: (label: string) => `${quotedTable(label)} agregada.`,
    tableSaved: (label: string) => `${quotedTable(label)} guardada.`,
    tableMoved: (label: string) => `${quotedTable(label)} movida.`,
    tableArchived: (label: string) => `${quotedTable(label)} archivada.`,
    archiveTableTitle: (label: string) =>
      isMesa(label) ? `¿Archivar “${label}”?` : `¿Archivar la mesa “${label}”?`,
    archiveTableBody:
      'Deja de aparecer en las tablets. Las ventas que ya se hicieron en ella se conservan. Si tiene una cuenta abierta, ciérrala primero.',
    // DECISION (proposed, 2026-12-14, #873, #901): the table QR codes (pay at the table). Off note:
    // "El pago por QR está apagado en esta sucursal. Puedes imprimir los códigos ahora; funcionarán cuando se encienda."
    qr: {
      on: 'El pago por QR está encendido en esta sucursal.',
      off: 'El pago por QR está apagado en esta sucursal. Puedes imprimir los códigos ahora; funcionarán cuando se encienda.',
      loadError: 'No se pudo cargar el estado de los códigos QR.',
      title: 'Código QR',
      once: 'Mientras no salgas de Salón y mesas ni cambies de sucursal, puedes volver a abrir esta mesa para imprimirlo.',
      // Closing the panel with the code on screen.
      leaveTitle: '¿Cerrar el código?',
      leaveText:
        'Hasta que salgas de Salón y mesas o cambies de sucursal, puedes volver a abrir esta mesa para imprimirlo.',
      leaveTyped: 'También se perderá lo que escribiste.',
      leave: 'Cerrar código',
      makeUnknown:
        'No sabemos si se generó, y el código anterior puede haber dejado de funcionar. Genera uno nuevo.',
      revokeUnknown: 'No sabemos si se desactivó. Revisa tu conexión e intenta de nuevo.',
      codeOf: (what: string) => `Código QR de ${what}`,
      none: 'Esta mesa todavía no tiene código QR.',
      make: 'Generar código',
      hidden:
        'Esta mesa tiene un código activo, pegado en la mesa. Por seguridad no se puede volver a mostrar: genera uno nuevo para verlo o imprimirlo.',
      rotate: 'Generar uno nuevo',
      rotateTitle: 'El código anterior dejará de funcionar. ¿Continuar?',
      rotateBody: 'Tendrás que imprimir el código nuevo y pegarlo en la mesa.',
      rotateYes: 'Sí, generar uno nuevo',
      made: (what: string) => `Código de ${what} generado.`,
      rotated: (what: string) => `Código nuevo de ${what} listo. El anterior ya no funciona.`,
      revoke: 'Desactivar código',
      revokeTitle: (what: string) => `¿Desactivar el código de ${what}?`,
      revokeBody:
        'El código pegado en la mesa dejará de funcionar y los clientes no podrán pagar con él.',
      revokeYes: 'Sí, desactivar',
      revoked: (what: string) => `Código de ${what} desactivado.`,
      print: 'Imprimir códigos',
      printTitle: 'Códigos QR para imprimir',
      printHint: 'Imprímelos en papel adhesivo y pega cada código en su mesa.',
      printNow: 'Imprimir',
      close: 'Cerrar',
      closeTitle: '¿Cerrar los códigos?',
      closeText:
        'Puedes volver a imprimirlos hasta que salgas de Salón y mesas o cambies de sucursal.',
      closeYes: 'Cerrar códigos',
      printAsk: (n: number) =>
        n === 1
          ? 'Se imprimen todas las mesas de la sucursal. 1 ya tiene un código que no se puede volver a mostrar: se generará uno nuevo y el anterior dejará de funcionar. ¿Continuar?'
          : `Se imprimen todas las mesas de la sucursal. ${n} ya tienen un código que no se puede volver a mostrar: se generará uno nuevo para cada una y los anteriores dejarán de funcionar. ¿Continuar?`,
      printYes: 'Sí, continuar',
      noTables: 'No hay mesas para imprimir.',
      instruction:
        'Escanea el código con la cámara de tu celular para ver tu cuenta y pagar. No necesitas descargar nada.',
    },
  },
  stations: {
    loading: 'Cargando las estaciones…',
    loadError: 'No se pudieron cargar las estaciones.',
    empty: 'Todavía no hay estaciones. Agrega la primera, por ejemplo “Cocina”.',
    name: 'Nombre de la estación',
    namePlaceholder: 'Cocina',
    kind: 'Tipo',
    kinds: { kitchen: 'Cocina', bar: 'Barra', other: 'Otra' },
    add: 'Agregar estación',
    nameError: 'Escribe un nombre de hasta 120 caracteres.',
    added: (name: string) => `Estación “${name}” agregada.`,
    saved: (name: string) => `Estación “${name}” guardada.`,
    archived: (name: string) => `Estación “${name}” archivada.`,
    archiveTitle: (name: string) => `¿Archivar la estación “${name}”?`,
    archiveBody:
      'Deja de aparecer en las tablets. Si un platillo del menú se manda a esta estación, cámbialo primero.',
    // TM-2116 (proposed, recommended default "recibe-en-pantalla", waiter loop r119).
    onScreen: 'Recibe en pantalla',
    onScreenHelp:
      'Para una estación que lee sus comandas en la pantalla de Cocina, sin impresora. Si esa pantalla no se ha conectado en 2 minutos, el mesero sigue viendo el aviso para avisarle a cocina a mano.',
    onScreenOn: (name: string) => `“${name}” recibe sus comandas en pantalla.`,
    onScreenOff: (name: string) => `“${name}” ya no recibe en pantalla.`,
  },
  staff: {
    list: 'Equipo de la sucursal',
    loading: 'Cargando el equipo…',
    loadError: 'No se pudo cargar el equipo.',
    empty: 'Todavía no hay nadie en esta sucursal. Agrega a la primera persona.',
    name: 'Nombre',
    nameHint: 'Solo el nombre o un apodo, como se verá en la tablet.',
    namePlaceholder: 'Rosa',
    nameError: 'Escribe un nombre de hasta 120 caracteres.',
    role: 'Rol',
    pinOptional: 'PIN (opcional, 4 a 6 números)',
    pinNew: 'PIN nuevo (4 a 6 números)',
    pinAgain: 'Repite el PIN',
    pinHint: 'El PIN no se vuelve a mostrar. Díselo a la persona en privado.',
    pinFormat: 'El PIN lleva de 4 a 6 números.',
    pinMismatch: 'Los dos PIN no son iguales. Escríbelos otra vez.',
    add: 'Agregar persona',
    savePin: 'Guardar PIN',
    pinUnknown: (name: string) => `No sabemos si se guardó el PIN de ${name}. Ponlo otra vez.`,
    you: 'Tú',
    withPin: 'Con PIN',
    noPin: 'Sin PIN',
    // DECISION (proposed, recommended default, #1884, waiter loop r63): what "Sin PIN" means
    noPinNote: 'No puede entrar a la tablet sin un PIN.',
    notYours: 'No puedes cambiar a esta persona: su rol o alguna de sus sucursales no es tuya.',
    edit: (name: string) => `Editar a ${name}`,
    setPinWord: 'Poner PIN',
    changePinWord: 'Cambiar PIN',
    setPin: (name: string) => `Poner PIN a ${name}`,
    // A button's name starts with the words it shows ("Cambiar PIN"), for voice control.
    changePin: (name: string) => `Cambiar PIN de ${name}`,
    pinTitle: (name: string) => `PIN de ${name}`,
    deactivateWord: 'Dar de baja',
    deactivate: (name: string) => `Dar de baja a ${name}`,
    deactivateTitle: (name: string) => `¿Dar de baja a ${name}?`,
    deactivateBody:
      'Ya no podrá entrar a las tablets con su PIN. Sus ventas y turnos pasados se conservan.',
    deactivateYes: 'Sí, dar de baja',
    gone: 'No encontramos a esta persona, o también trabaja en una sucursal que no manejas. Estamos actualizando la lista.',
    added: (name: string) => `Se agregó a ${name} al equipo.`,
    saved: (name: string) => `Se guardaron los cambios de ${name}.`,
    pinSaved: (name: string) => `Se guardó el PIN de ${name}.`,
    deactivated: (name: string) => `Se dio de baja a ${name}.`,
    // TM-694: see the people who were given up (dados de baja) and bring one back.
    viewLabel: 'Equipo',
    viewActive: 'Activos',
    viewInactive: 'Dados de baja',
    emptyInactive: 'Nadie está dado de baja en esta sucursal.',
    inactiveChip: 'Dado de baja',
    reactivateWord: 'Reactivar',
    reactivate: (name: string) => `Reactivar a ${name}`,
    reactivated: (name: string) =>
      `Se reactivó a ${name}. Su PIN anterior no se conserva: ponle uno nuevo.`,
    // The places a person works at (shown when the account has more than one).
    placesLabel: 'Sucursales donde trabaja',
    placesError: 'Elige al menos una sucursal.',
    addPlaceTitle: (name: string) => `¿Agregar otra sucursal a ${name}?`,
    addPlaceBody:
      'Al agregar una sucursal se borra su PIN actual. Al guardar, te pediremos uno nuevo.',
    addPlaceYes: 'Sí, guardar y borrar el PIN',
    savedNoPin: (name: string) =>
      `Se guardaron los cambios de ${name}. Su PIN se borró: ponle uno nuevo.`,
    savedMovedNoPin: (name: string, otherPlaces: number) =>
      `Se guardaron los cambios de ${name}, que ya no está en esta sucursal. Su PIN se borró: ponle uno nuevo desde ${
        otherPlaces === 1 ? 'su otra sucursal' : 'una de sus otras sucursales'
      }.`,
  },
} as const;
