/** A table's label that already says "Mesa" ("Mesa 5") needs no second one in front. */
const isMesa = (label: string) => /^mesa(?![a-záéíóúñ])/i.test(label);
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
    saveError: 'No se pudo guardar. Revisa tu conexión e intenta de nuevo.',
    gone: 'Eso ya no existe o cambió. Estamos actualizando la lista.',
    editWord: 'Editar',
    archiveWord: 'Archivar',
    up: (what: string) => `Subir ${what}`,
    down: (what: string) => `Bajar ${what}`,
    edit: (what: string) => `Editar ${what}`,
    archive: (what: string) => `Archivar ${what}`,
  },
  floor: {
    intro: 'Las áreas del restaurante y las mesas de cada una. Así las ve el mesero en la tablet.',
    loading: 'Cargando el salón…',
    loadError: 'No se pudo cargar el salón.',
    noAreas: 'Todavía no hay áreas. Agrega la primera, por ejemplo “Salón” o “Terraza”.',
    noTables: 'Esta área todavía no tiene mesas.',
    addAreaTitle: 'Agregar un área',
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
  },
  stations: {
    intro:
      'Las estaciones son los lugares donde se prepara lo que se pide: la cocina, la barra. Cada platillo del menú se manda a una.',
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
  },
} as const;
