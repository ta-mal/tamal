import { useId } from 'react';
import { useLocalMenu, useSyncState } from '../../local/store';
import { S } from '../../strings';

const PESOS = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });

/** Centavos as a person reads them. Dividing by 100 happens here, for display only. */
function pesos(centavos: number): string {
  return PESOS.format(centavos / 100);
}

/**
 * The menu as the tablet holds it, read from the local database and never from the network
 * (#142): it is there after a restart with no internet, and a price changed on the server shows
 * up after the next pull.
 */
// TODO: #165 the order screen takes this list over, with options and quantities.
export function LocalMenu() {
  // Only a paired tablet holds a menu; the manager's browser has no local database.
  return useSyncState().active ? <MenuOnDevice /> : null;
}

function MenuOnDevice() {
  const { sections, persistent } = useLocalMenu();
  const id = useId();
  if (sections === null) return null;
  return (
    <section className="card local-menu" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="pane-title">
        {S.localMenu.title}
      </h3>
      {!persistent && <p className="notice">{S.localMenu.notSaved}</p>}
      {sections.length === 0 ? (
        <p className="hint">{S.localMenu.empty}</p>
      ) : (
        sections.map((section) => (
          <div key={section.id} className="local-menu-section">
            <h4 className="local-menu-category">{section.name}</h4>
            <ul className="local-menu-items">
              {section.items.map((entry) => (
                <li key={entry.id} className="local-menu-item" data-item-id={entry.id}>
                  <span className="local-menu-name">{entry.name}</span>
                  {!entry.available && (
                    <span className="chip chip-neutral">{S.localMenu.soldOut}</span>
                  )}
                  <span className="local-menu-price">{pesos(entry.price)}</span>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
