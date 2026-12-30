/**
 * #1927 (proposed, recommended default "tablets-al-dia"; waiter loop r77): the words of a
 * manager's "¿todo al día?" of every tablet, from the sync chip. Mexican Spanish; recorded in
 * docs/decisions/pos-sync.md. Kept apart from `strings.ts` so other lanes' copy edits there do not
 * clash with these.
 */
export const TABLETS_ES = {
  /** The panel's name for a screen reader. */
  title: 'Tablets de la sucursal',
  allSynced: 'Todas las tablets al día',
  unsentTablets: (n: number) =>
    n === 1 ? '1 tablet sin subir ventas' : `${n} tablets sin subir ventas`,
  offlineTablets: (n: number) => (n === 1 ? '1 tablet sin conexión' : `${n} tablets sin conexión`),
  /** Connected, but the server does not know what it holds (a push under way, an older app). */
  unknownTablets: (n: number) =>
    n === 1 ? '1 tablet sin confirmar' : `${n} tablets sin confirmar`,
  unconfirmed: 'Conectada · sin confirmar',
  none: 'No hay tablets vinculadas',
  thisOne: 'esta tablet',
  synced: 'Al día',
  connected: 'Conectada',
  offlineSince: (when: string) => `Sin conexión desde ${when}`,
  neverSeen: 'Sin conexión',
  /** Same words as this tablet's own chip ("1 sin subir"). */
  unsent: (n: number) => (n === 1 ? '1 sin subir' : `${n} sin subir`),
  loading: 'Revisando las tablets…',
  failed: 'No se pudo revisar las tablets. Revisa el internet e intenta de nuevo.',
  updated: (when: string) => `Actualizado ${when}`,
};
