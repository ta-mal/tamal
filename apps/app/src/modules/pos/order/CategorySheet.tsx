import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';

export interface CategoryTab {
  id: string;
  name: string;
  count: number;
}

interface Props {
  /** Every category, "Lo más pedido" first when there is one, as the tabs have them. */
  tabs: readonly CategoryTab[];
  chosen: string;
  onPick: (id: string) => void;
  onClose: () => void;
}

/** TM-2211: the "Todas" chip's sheet: every category as a 48 px button; one tap jumps there. */
export function CategorySheet({ tabs, chosen, onPick, onClose }: Props) {
  return (
    <Sheet onClose={onClose} title={S.pos.menu.categories}>
      <div className="pos-cat-sheet" data-testid="cat-sheet">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className="pos-chip"
            aria-pressed={tab.id === chosen}
            onClick={() => {
              onPick(tab.id);
              onClose();
            }}
          >
            {tab.name} <small>{tab.count}</small>
          </button>
        ))}
      </div>
    </Sheet>
  );
}
