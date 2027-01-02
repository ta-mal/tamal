import { useState, useSyncExternalStore } from 'react';
import type { Alert } from '@tamal/api-client';
import { refusals } from '../../../local/availability';
import {
  agotableDishes,
  cutoffLabel,
  useMarkMenu,
  useSoldOutPlace,
} from '../../../local/kitchenMarks';
import { markDishes } from '../../../local/markDishes';
import { S } from '../../../strings';
import { Icon, type IconName } from '../../../ui/Icon';
import { PickSheet } from '../../pos/kitchen/PickSheet';
import { KS } from '../../pos/kitchen/soldOutStrings';
import { usePosContext } from '../../pos/PosContext';
import { FormSheet } from '../inventory/kit';
import { dishesOf, tell } from './alerts';
import { maySoldOut } from './agotarFromAlert';
import { ALERTS_ES as T } from './alertsStrings';

const ICONS: Record<Alert['kind'], IconName> = {
  low_stock: 'boxOpen',
  price_increase: 'rise',
  inventory_variance: 'count',
  margin_breach: 'percent',
  cash_difference: 'cash',
};

export function Kind({ alert }: { alert: Alert }) {
  return (
    <span className="alert-kind">
      <Icon name={ICONS[alert.kind]} />
      {T.tipo[alert.kind]}
    </span>
  );
}

export interface DetailProps {
  alert: Alert;
  onClose: () => void;
  onSee: (() => void) | undefined;
  onGo: (() => void) | undefined;
  /** Said to the screen under the window once the dishes are marked. */
  onSoldOut?: (text: string) => void;
}

/**
 * The window of one alert. TM-2289 (proposed, recommended default "agotar-desde-alerta", blind
 * loop r158): on a PIN tablet whose person holds `pos.sold_out`, "Queda poco" also offers
 * "Agotar platillos con <insumo>": 3 taps from the alert row, no typing.
 */
export function AlertDetail(props: DetailProps) {
  return maySoldOut(usePosContext()) ? <WithAgotar {...props} /> : <Detail {...props} />;
}

function WithAgotar(props: DetailProps) {
  const { alert, onClose, onSoldOut } = props;
  const pos = usePosContext();
  const menu = useMarkMenu();
  const place = useSoldOutPlace();
  const [picking, setPicking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const refusal = useSyncExternalStore(refusals.subscribe, refusals.get);
  const ids = dishesOf(alert).map((d) => d.id);
  const dishes = agotableDishes(menu, ids);
  const ingredient = tell(alert).title;
  const session = pos?.pinSession;
  return (
    <>
      <Detail
        {...props}
        {...(dishes.length > 0 && {
          agotar: () => {
            // a refusal left from an earlier mark is not about this one
            refusals.say(null);
            setFailed(null);
            setPicking(true);
          },
        })}
      />
      {picking && pos !== null && session !== undefined && (
        <PickSheet
          menu={menu}
          stationId=""
          cutoff={cutoffLabel(place?.cutoff ?? '05:00')}
          from={{ ids, ingredient }}
          problem={failed ?? refusal}
          onClose={() => {
            setPicking(false);
          }}
          onConfirm={async (items, until) => {
            refusals.say(null);
            setFailed(null);
            const { marked, failed: stopped } = await markDishes(pos, session, items, false, until);
            if (stopped) setFailed(S.pos.menu.mark.failed);
            if (marked.length === items.length && marked.length > 0) {
              const [only] = marked;
              // a tablet shows no notices (only the manager's browser does): Alertas says it itself
              onSoldOut?.(
                marked.length === 1 && only !== undefined
                  ? S.pos.menu.mark.markedOut(only.name)
                  : KS.markedOutMany(marked.length),
              );
              setPicking(false);
              onClose();
            }
            return marked.map((item) => item.id);
          }}
        />
      )}
    </>
  );
}

function Detail({
  alert,
  onClose,
  onSee,
  onGo,
  agotar,
}: Omit<DetailProps, 'onSoldOut'> & { agotar?: () => void }) {
  const { title, lead, more, list } = tell(alert);
  return (
    <FormSheet
      title={title}
      onClose={onClose}
      {...(onGo &&
        alert.kind !== 'cash_difference' && { main: T.abrir[alert.kind], onSubmit: onGo })}
      {...((onSee !== undefined || agotar !== undefined) && {
        second: (
          <>
            {agotar && (
              <button
                type="button"
                className="btn btn-primary"
                data-testid="alert-agotar"
                onClick={agotar}
              >
                {T.agotarCon(title)}
              </button>
            )}
            {onSee && (
              <button type="button" className="btn btn-outline" onClick={onSee}>
                {T.vista}
              </button>
            )}
          </>
        ),
      })}
    >
      <Kind alert={alert} />
      <p className="alert-lead">{lead}</p>
      {list === null && more !== '' && <p>{more}</p>}
      {list !== null && (
        <section>
          <h3>{list.title}</h3>
          <ul className="alert-list">
            {list.rows.map((r) => (
              <li key={r.id}>
                <span>{r.name}</span>
                {r.money !== null && <span className="mono inv-lost">{r.money}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </FormSheet>
  );
}
