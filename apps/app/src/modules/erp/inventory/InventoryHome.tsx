import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useShowBranch } from '../../../shell/branch';
import { LocationPicker } from '../../admin/kit';
import type { SectionDefinition } from '../../types';
import '../../pos/floor.css';
import './inventory.css';
import { Purchases } from '../purchasing/PurchasingHome';
import { PURCHASING_ES as P } from '../purchasing/purchasingStrings';
import { askInventory, inventoryAsked } from './ask';
import { Counts } from './Counts';
import { INVENTORY_ES as T } from './inventoryStrings';
import type { InventoryAccess } from './kit';
import { Recipes } from './Recipes';
import { Stock } from './Stock';

const TABS = {
  stock: T.shell.insumos,
  recipes: T.shell.recetas,
  counts: T.conteos.titulo,
  purchases: P.titulo,
};
const SCREENS = { stock: Stock, recipes: Recipes, counts: Counts, purchases: Purchases };
type Tab = keyof typeof TABS;

/** Inventario (#184): what there is and what each dish costs, what was missing in each count (#208)
 * and what was bought (#202).
 * Its sections are its title. */
export function InventoryHome({
  access,
  sections,
  section,
  onSection,
}: {
  access: InventoryAccess;
  sections: readonly SectionDefinition[];
  /** The one to open on, and where the choice is told: "Volver" comes back to it. */
  section: string | undefined;
  onSection: ((id: string) => void) | undefined;
}) {
  const [asked, setAsked] = useState(inventoryAsked);
  const [place, setPlace] = useState(
    (access.locations.find((l) => l.id === asked?.place) ?? access.locations[0])?.id ?? '',
  );
  useShowBranch(access.locations.find((l) => l.id === place)?.name);
  const open = (Object.keys(TABS) as Tab[]).filter((t) => sections.some((s) => s.id === t));
  const [tab, setTab] = useState<Tab>(
    asked?.tab ?? open.find((t) => t === section) ?? open[0] ?? 'stock',
  );
  useEffect(() => {
    askInventory(null);
    onSection?.(tab); // one asked for from another page too
  }, []);
  const nav = useRef<HTMLElement | null>(null);
  /** Under 360 px the tabs scroll, and each section draws them again: the chosen one in view. */
  const shown = useCallback((row: HTMLElement | null) => {
    nav.current = row;
    const chosen = row?.querySelector('[aria-current]')?.getBoundingClientRect();
    if (row && chosen) row.scrollLeft += chosen.right - row.getBoundingClientRect().right;
  }, []);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) nav.current?.querySelector<HTMLElement>('[aria-current]')?.focus();
  }, [tab]); // each section draws the tabs again, so the one pressed is gone
  if (place === '') return <p className="notice">{T.shell.sinSucursal}</p>;
  const tabs: ReactNode = (
    <nav ref={shown} className="inv-tabs" aria-label={T.a11y.secciones}>
      {open.map((t) => (
        <button
          key={t}
          type="button"
          aria-current={t === tab ? 'page' : undefined}
          onClick={() => {
            moved.current = true;
            setTab(t);
            onSection?.(t);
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
    <div className={tab === 'purchases' ? 'inventory purchasing' : 'inventory'}>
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
