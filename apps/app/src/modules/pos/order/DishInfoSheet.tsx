import type { MenuItem } from '@tamal/api-client';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { allergensOf, hasAllergenData, unknownAllergens } from './dishInfo';
import { isAvailable } from './menu';

const T = S.pos.dishInfo;

/**
 * #1544: what a dish has and its allergens, as the restaurant wrote them, with the caution that
 * the kitchen confirms. Shown in the sheet the card's "i" opens and at the top of the dish's own
 * sheet. With no allergens marked it says the restaurant has not said ("Sin información de
 * alérgenos; pregunta en cocina."), never "none". An allergen this app does not know yet (a newer
 * server) is a chip "Otro alérgeno: pregunta en cocina", never left out.
 */
export function DishInfo({ item }: { item: MenuItem }) {
  const allergens = allergensOf(item);
  const unknown = unknownAllergens(item);
  const description = item.description?.trim() ?? '';
  return (
    <div className="pos-dish-info" data-testid="dish-info">
      <div className="pos-dish-info-row">
        <span className="pos-label">{T.has}</span>
        <p className={description === '' ? 'pos-dish-info-none' : undefined}>
          {description === '' ? T.noDescription : description}
        </p>
      </div>
      <div className="pos-dish-info-row">
        <span className="pos-label">{T.allergens}</span>
        {hasAllergenData(item) ? (
          <p className="pos-allergens">
            <span className="pos-sr">{T.contains}: </span>
            {allergens.map((a) => (
              <span key={a} className="pos-allergen">
                <Icon name="alert" />
                {T.allergen[a]}
              </span>
            ))}
            {unknown > 0 && (
              <span className="pos-allergen">
                <Icon name="alert" />
                {T.otherAllergen}
              </span>
            )}
          </p>
        ) : (
          <p className="pos-dish-info-none is-unknown">{T.noAllergenData}</p>
        )}
      </div>
      <p className="pos-field-hint">{T.whoSays}</p>
    </div>
  );
}

interface Props {
  item: MenuItem;
  /** Adds the dish as the card's face does (a required choice still opens its sheet). */
  onAdd: (item: MenuItem) => void;
  onClose: () => void;
}

// TODO: #1569 a menu-level "revisado por cocina" mark, so no allergen marked can read "ninguno de la lista".
/** The sheet of the card's "i": read it to the guest, then add the dish or close. */
export function DishInfoSheet({ item, onAdd, onClose }: Props) {
  const available = isAvailable(item);
  return (
    <Sheet
      onClose={onClose}
      title={T.title(item.name)}
      subtitle={available ? formatCentavos(item.price) : S.pos.menu.soldOut}
      {...(available
        ? {
            footer: (
              <button
                type="button"
                className="btn btn-primary btn-pos pos-submit"
                onClick={() => {
                  onClose();
                  onAdd(item);
                }}
              >
                {T.add}
              </button>
            ),
          }
        : {})}
    >
      <div className="pos-item-form">
        <DishInfo item={item} />
      </div>
    </Sheet>
  );
}
