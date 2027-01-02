import type { SoldOutUntil } from '@tamal/api-client';
import { useState } from 'react';
import { agotableDishes, dishesMatching, firstSectionFor } from '../../../local/kitchenMarks';
import type { MenuEntry, MenuSection } from '../../../local/queries';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../floor/FloorSheet';
import { KS } from './soldOutStrings';
import '../orderSheet.css';
import './kitchenSoldOut.css';

export interface PickProps {
  menu: readonly MenuSection[] | null;
  /** TM-2191: the station on screen; the sheet opens on its first category. */
  stationId: string;
  /** When "Por hoy" ends, as people read it ("5:00"). */
  cutoff: string;
  /** Marks the dishes (one fact each); answers the ids that were marked. */
  onConfirm: (items: readonly MenuEntry[], until: SoldOutUntil) => Promise<string[]>;
  onClose: () => void;
  /** A failure to say inside the sheet: the page's own notice sits under the modal layer. */
  problem: string | null;
  /**
   * TM-2289 (proposed, "agotar-desde-alerta"): opened from an alert of an ingredient that is
   * running out: only the dishes that use it, all ticked, with no search or categories to handle.
   */
  from?: { ids: readonly string[]; ingredient: string };
}

const UNTIL: readonly { value: SoldOutUntil; label: string }[] = [
  { value: 'day_end', label: KS.untilDay },
  { value: 'removed', label: KS.untilKept },
];

/**
 * Today's menu: "¿Hasta cuándo?" ("Por hoy" chosen), then a category's dishes as big buttons, or
 * what a search finds across them (a dish's name, or an ingredient its description names).
 * #1877 (proposed, "agotar-varios"): a tap ticks a dish and the sheet stays open, so several can be
 * ticked (across searches and categories); one button, "Agotar 3 platillos", marks them all.
 */
export function PickSheet({
  menu,
  stationId,
  cutoff,
  onConfirm,
  onClose,
  problem,
  from,
}: PickProps) {
  const [query, setQuery] = useState('');
  const [sectionId, setSectionId] = useState<string | null>(null);
  const [until, setUntil] = useState<SoldOutUntil>('day_end');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(from === undefined ? [] : agotableDishes(menu, from.ids).map((d) => d.id)),
  );
  const [busy, setBusy] = useState(false);
  const sections = menu ?? [];
  const searching = from === undefined && query.trim() !== '';
  // TM-2191: until a category is tapped, the first one with a dish for the station on screen;
  // none has: today's first. A search still covers the whole menu.
  const home = firstSectionFor(sections, stationId);
  const section =
    sections.find((s) => s.id === sectionId) ?? sections.find((s) => s.id === home) ?? sections[0];
  const wanted = new Set(from?.ids ?? []);
  const shown =
    from !== undefined
      ? sections.flatMap((s) => s.items).filter((item) => wanted.has(item.id))
      : searching
        ? dishesMatching(sections, query)
        : (section?.items ?? []);
  // Ticked dishes still for sale, in the menu's order (one just marked drops out by itself).
  const chosen = sections
    .flatMap((s) => s.items)
    .filter((item) => item.available && ticked.has(item.id));
  const pickable = shown.filter((item) => item.available);
  const allShownTicked = pickable.length > 0 && pickable.every((item) => ticked.has(item.id));
  const toggle = (ids: readonly string[], on: boolean) => {
    setTicked((before) => {
      const next = new Set(before);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  return (
    <Sheet
      title={KS.pickTitle}
      subtitle={from === undefined ? KS.pickSub(cutoff) : KS.pickFromSub(from.ingredient, cutoff)}
      // Not while the marks are being written: the batch would then close a later sheet.
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <button
          type="button"
          className="btn btn-primary btn-pos btn-block"
          data-testid="cocina-agotar-confirm"
          disabled={chosen.length === 0 || busy}
          onClick={() => {
            setBusy(true);
            void onConfirm(chosen, until).finally(() => {
              setBusy(false);
            });
          }}
        >
          {chosen.length === 0 ? KS.agotarNone : KS.agotarN(chosen.length)}
        </button>
      }
    >
      <div className="cocina-pick" data-testid="cocina-agotar-sheet">
        {menu !== null && sections.length === 0 ? (
          <p className="hint">{KS.noMenu}</p>
        ) : (
          <>
            <div className="pos-group" role="radiogroup" aria-labelledby="cocina-until">
              <span className="pos-label" id="cocina-until">
                {KS.untilLabel}
              </span>
              <div className="pos-quick cocina-until">
                {UNTIL.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={until === option.value}
                    className="pos-chip"
                    onClick={() => {
                      setUntil(option.value);
                    }}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            {from === undefined && (
              <div className="pos-search">
                <Icon name="search" />
                <input
                  type="search"
                  value={query}
                  placeholder={KS.search}
                  aria-label={KS.searchLabel}
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="search"
                  onChange={(event) => {
                    setQuery(event.target.value);
                  }}
                />
                {query !== '' && (
                  <button
                    type="button"
                    className="pos-search-clear"
                    onClick={() => {
                      setQuery('');
                    }}
                  >
                    <Icon name="close" />
                    <span className="pos-sr">{KS.clearSearch}</span>
                  </button>
                )}
              </div>
            )}
            {from === undefined && !searching && sections.length > 1 && (
              <div className="cocina-pick-cats" role="group" aria-label={KS.categories}>
                {sections.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="pos-chip"
                    aria-pressed={s.id === section?.id}
                    onClick={() => {
                      setSectionId(s.id);
                    }}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            )}
            {problem !== null && (
              <p className="notice notice-error" role="alert" data-testid="cocina-pick-problem">
                {problem}
              </p>
            )}
            {chosen.length > 0 && (
              <p className="cocina-pick-chosen" data-testid="cocina-pick-chosen">
                {KS.chosenNames(chosen.map((item) => item.name))}
              </p>
            )}
            {pickable.length > 1 && (
              <div className="cocina-pick-bar">
                <button
                  type="button"
                  className="pos-chip"
                  data-testid="cocina-pick-all"
                  onClick={() => {
                    toggle(
                      pickable.map((item) => item.id),
                      !allShownTicked,
                    );
                  }}
                >
                  {allShownTicked ? KS.pickNone(pickable.length) : KS.pickAll(pickable.length)}
                </button>
              </div>
            )}
            {from !== undefined && pickable.length === 0 && (
              <p className="hint" data-testid="cocina-pick-none">
                {KS.pickFromNone}
              </p>
            )}
            {searching && shown.length === 0 ? (
              <p className="hint">{KS.noMatch(query.trim())}</p>
            ) : (
              <ul className="cocina-pick-dishes">
                {shown.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="cocina-pick-dish"
                      disabled={!item.available}
                      aria-label={item.available ? KS.outFor(item.name) : undefined}
                      aria-pressed={item.available ? ticked.has(item.id) : undefined}
                      onClick={() => {
                        toggle([item.id], !ticked.has(item.id));
                      }}
                    >
                      <span>{item.name}</span>
                      {!item.available && <small>{KS.isOut}</small>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
