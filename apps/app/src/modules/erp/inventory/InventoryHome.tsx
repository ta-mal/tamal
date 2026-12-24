import { type ReactNode, useEffect, useState } from 'react';
import { useShowBranch } from '../../../shell/branch';
import { LocationPicker } from '../../admin/kit';
import type { SectionDefinition } from '../../types';
import '../../pos/floor.css';
import './inventory.css';
import { askInventory, inventoryAsked } from './ask';
import { Counts } from './Counts';
import { INVENTORY_ES as T } from './inventoryStrings';
import type { InventoryAccess } from './kit';
import { Recipes } from './Recipes';
import { Stock } from './Stock';

const TABS = { stock: T.shell.insumos, recipes: T.shell.recetas, counts: T.conteos.titulo };
const SCREENS = { stock: Stock, recipes: Recipes, counts: Counts };
type Tab = keyof typeof TABS;

/** Inventario (#184): what there is and what each dish costs, and what was missing in each count (#208).
 * Its sections are its title. */
export function InventoryHome({
  access,
  sections,
}: {
  access: InventoryAccess;
  sections: readonly SectionDefinition[];
}) {
  const [asked, setAsked] = useState(inventoryAsked);
  useEffect(() => {
    askInventory(null);
  }, []);
  const [place, setPlace] = useState(
    (access.locations.find((l) => l.id === asked?.place) ?? access.locations[0])?.id ?? '',
  );
  useShowBranch(access.locations.find((l) => l.id === place)?.name);
  const open = (Object.keys(TABS) as Tab[]).filter((t) => sections.some((s) => s.id === t));
  const [tab, setTab] = useState<Tab>(asked?.tab ?? open[0] ?? 'stock');
  if (place === '') return <p className="notice">{T.shell.sinSucursal}</p>;
  const tabs: ReactNode = (
    <nav className="inv-tabs" aria-label={T.a11y.secciones}>
      {open.map((t) => (
        <button
          key={t}
          type="button"
          aria-current={t === tab ? 'page' : undefined}
          onClick={() => {
            setTab(t);
            setAsked(null);
          }}
        >
          {TABS[t]}
        </button>
      ))}
    </nav>
  );
  const picker = (
    <LocationPicker
      locations={access.locations}
      value={place}
      disabled={false}
      onChange={(id) => {
        setPlace(id);
        setAsked(null);
      }}
    />
  );
  const Shown = SCREENS[tab];
  return (
    <div className="inventory">
      <Shown
        key={place}
        access={access}
        place={place}
        tabs={tabs}
        picker={picker}
        asked={asked?.id ?? null}
      />
    </div>
  );
}
